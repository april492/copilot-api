import type { FetchFunction } from "@ai-sdk/provider-utils"

import consola from "consola"

import type { RuntimeAccountContext } from "~/lib/runtime-types"
import type { SubagentMarker } from "~/routes/messages/subagent-marker"

import {
  AccountSelectionError,
  markAccountUnavailable,
  selectAccountForRequest,
} from "~/lib/account-selector"
import { getAccounts, type Account } from "~/lib/accounts"
import {
  copilotBaseUrl,
  copilotHeaders,
  prepareSubagentHeaders,
} from "~/lib/api-config"
import {
  getAccountSelectionConfig,
  getConfig,
  getUsageLogCountMode,
} from "~/lib/config"
import { ContextOverflowError, isContextOverflow } from "~/lib/copilot-error"
import { copilotTokenManager } from "~/lib/copilot-token-manager"
import { HTTPError } from "~/lib/error"
import { createHandlerLogger } from "~/lib/logger"
import { resolveUpstreamModelId } from "~/lib/model-context-tiers"
import { getRequestEffort, requestContext } from "~/lib/request-context"
import { runtimeContext } from "~/lib/runtime-context"
import { runtimeManager } from "~/lib/runtime-manager"
import { state } from "~/lib/state"
import { readResponseUsage } from "~/lib/upstream-usage"
import {
  appendUsageRequestLog,
  recordRequestUsage,
  updateRequestUsageLogSummary,
} from "~/lib/usage-log-store"
import { getCopilotUsage } from "~/services/github/get-copilot-usage"

const usageLogger = createHandlerLogger("usage-log")
const failoverLogger = createHandlerLogger("account-failover")
const FAILOVER_STATUSES = new Set([401, 402, 403, 408, 429, 500, 502, 503, 504])

/**
 * Create a custom fetch that handles Copilot token refresh on 401/403.
 * When the initial request fails with 401/403, it clears the token,
 * gets a fresh one, and retries with the updated Authorization header.
 */
function createCopilotFetch(runtime: RuntimeAccountContext): FetchFunction {
  const RETRYABLE_STATUSES = new Set([401, 403])

  const copilotFetch = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const response = await globalThis.fetch(input, init)

    if (RETRYABLE_STATUSES.has(response.status)) {
      copilotTokenManager.clear(runtime.accountId)
      const refreshedToken = await copilotTokenManager.getToken(runtime)

      // Replace Authorization header with new token
      const currentHeaders = new Headers(init?.headers)
      currentHeaders.set("Authorization", `Bearer ${refreshedToken}`)
      return globalThis.fetch(input, {
        ...init,
        headers: Object.fromEntries(currentHeaders.entries()),
      })
    }

    return response
  }

  return copilotFetch as FetchFunction
}

function getRequestModel(body: unknown): string | undefined {
  if (!body || typeof body !== "object") {
    return undefined
  }

  const model = (body as { model?: unknown }).model
  if (typeof model !== "string" || model.length === 0) {
    return undefined
  }

  return model
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ?
      (value as Record<string, unknown>)
    : null
}

function getPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined
  }

  return Math.floor(value)
}

function getRequestReasoning(body: unknown): {
  reasoningEffort?: string
  thinkingBudget?: number
  thinkingType?: string
} {
  const payload = getRecord(body)
  if (!payload) {
    return {}
  }

  const thinking = getRecord(payload.thinking)
  const reasoningEffort = getRequestEffort(body)
  const thinkingBudget = getPositiveInteger(
    payload.thinking_budget ?? thinking?.budget_tokens,
  )
  const result: {
    reasoningEffort?: string
    thinkingBudget?: number
    thinkingType?: string
  } = {}
  if (typeof thinking?.type === "string") result.thinkingType = thinking.type

  if (reasoningEffort) {
    result.reasoningEffort = reasoningEffort
  }

  if (thinkingBudget) {
    result.thinkingBudget = thinkingBudget
  }

  return result
}

function resolveRequestRuntime(): RuntimeAccountContext | null {
  const runtime = runtimeContext.getStore()
  if (runtime) {
    return runtime
  }

  if (!state.githubToken) {
    return null
  }

  return {
    accountId: getConfig().activeAccountId ?? "__legacy__",
    accountType:
      state.accountType === "business" || state.accountType === "enterprise" ?
        state.accountType
      : "individual",
    githubToken: state.githubToken,
    login: "legacy",
    revision: 0,
  }
}

interface CreditSnapshot {
  completionsUsed: number
  creditEntitlement: number
  creditRemaining: number
  creditUsed: number
  chatUsed: number
}

function getUsed(entitlement: number, remaining: number): number {
  return Math.max(0, entitlement - remaining)
}

function toCreditSnapshot(
  usage: Awaited<ReturnType<typeof getCopilotUsage>>,
): CreditSnapshot {
  const premium = usage.quota_snapshots.premium_interactions
  const chat = usage.quota_snapshots.chat
  const completions = usage.quota_snapshots.completions
  const creditRemaining = premium.quota_remaining

  // Unlimited/budget-less accounts report entitlement = remaining = 0, so
  // only credits_used reflects real consumption.
  const creditUsed =
    typeof premium.credits_used === "number" ?
      Math.max(0, premium.credits_used)
    : getUsed(premium.entitlement, creditRemaining)

  return {
    creditUsed,
    creditRemaining,
    creditEntitlement: premium.entitlement,
    chatUsed:
      chat.unlimited ? 0 : getUsed(chat.entitlement, chat.quota_remaining),
    completionsUsed:
      completions.unlimited ? 0 : (
        getUsed(completions.entitlement, completions.quota_remaining)
      ),
  }
}

async function getCreditSnapshot(
  runtime: RuntimeAccountContext,
): Promise<CreditSnapshot | null> {
  try {
    return toCreditSnapshot(
      await getCopilotUsage({ githubTokenOverride: runtime.githubToken }),
    )
  } catch {
    return null
  }
}

function scheduleRequestUsageSummaryRefresh(
  logId: string,
  runtime: RuntimeAccountContext,
  response: Response,
): void {
  void (async () => {
    const usage = await readResponseUsage(response)
    recordRequestUsage(logId, usage)
    await new Promise<void>((resolve) => setTimeout(resolve, 1000))
    const snapshot = await getCreditSnapshot(runtime)

    if (snapshot) {
      updateRequestUsageLogSummary(logId, snapshot)
    }
  })().catch((error: unknown) =>
    usageLogger.warn("Failed to collect upstream usage", error),
  )
}

// ─── Low-level request function ──────────────────────────────────────────────

export interface CopilotRequestOptions {
  /** API path, e.g. "/chat/completions", "/responses", "/v1/messages" */
  path: string
  /** Request body (will be JSON.stringify'd). Omit for GET requests. */
  body?: unknown
  /** HTTP method, defaults to "POST" */
  method?: "GET" | "POST"
  /** Enable vision headers */
  vision?: boolean
  /** Request initiator: "agent" or "user" */
  initiator?: "agent" | "user"
  /** Subagent marker for conversation-subagent headers */
  subagentMarker?: SubagentMarker | null
  /** Session ID for x-interaction-id header */
  sessionId?: string
  /** Additional headers to merge (e.g. anthropic-beta) */
  extraHeaders?: Record<string, string>
}

function buildCopilotRequestHeaders(
  options: CopilotRequestOptions,
  copilotToken: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    ...copilotHeaders(copilotToken, options.vision),
  }

  if (options.initiator) {
    headers["X-Initiator"] = options.initiator
  }

  prepareSubagentHeaders(
    options.sessionId,
    Boolean(options.subagentMarker),
    headers,
  )

  if (options.extraHeaders) {
    Object.assign(headers, options.extraHeaders)
  }

  return headers
}

async function throwRequestError(
  options: CopilotRequestOptions,
  response: Response,
): Promise<never> {
  const errorText = await response
    .clone()
    .text()
    .catch(() => "")
  if (isContextOverflow(errorText)) {
    throw new ContextOverflowError(errorText, {
      statusCode: response.status,
      responseBody: errorText,
    })
  }
  consola.error(
    `Failed to request ${options.path}: ${response.status}`,
    errorText,
  )
  throw new HTTPError(`Failed to request ${options.path}`, response)
}

function getResponseType(response: Response): "streaming" | "non_streaming" {
  const responseContentType = response.headers.get("content-type")
  const isStreamingResponse =
    typeof responseContentType === "string"
    && responseContentType.toLowerCase().includes("text/event-stream")

  return isStreamingResponse ? "streaming" : "non_streaming"
}

function logConversationUsageDecision({
  options,
  model,
  response,
  responseType,
  requestLog,
}: {
  options: CopilotRequestOptions
  model: string | undefined
  response: Response
  responseType: "streaming" | "non_streaming"
  requestLog: ReturnType<typeof appendUsageRequestLog>
}): void {
  if (!state.isDevelopment) {
    return
  }

  usageLogger.info("Usage log decision for conversation-mode request:", {
    path: options.path,
    model: model ?? null,
    responseType,
    statusCode: response.status,
    requestedConversationId: options.sessionId ?? null,
    effectiveConversationId: requestLog.conversationId,
    conversationVariantKey: requestLog.conversationVariantKey,
    effectiveCountMode: requestLog.effectiveCountMode,
    inserted: requestLog.inserted,
    reason: requestLog.reason,
    logId: requestLog.logId,
  })

  usageLogger.info("Scheduled usage summary refresh for conversation log:", {
    logId: requestLog.logId,
    path: options.path,
    reason: requestLog.reason,
  })
}

function persistUsageLogForPostRequest({
  options,
  response,
  runtime,
}: {
  options: CopilotRequestOptions
  response: Response
  runtime: RuntimeAccountContext
}): void {
  try {
    const model = getRequestModel(options.body)
    const reasoning = getRequestReasoning(options.body)
    const countMode = getUsageLogCountMode()
    const responseType = getResponseType(response)
    const requestLog = appendUsageRequestLog({
      accountId: runtime.accountId,
      endpoint: options.path,
      responseType,
      statusCode: response.status,
      model,
      ...reasoning,
      requestedEffort: requestContext.getStore()?.requestedEffort,
      countMode,
      conversationId: options.sessionId ?? null,
    })

    if (countMode === "conversation") {
      logConversationUsageDecision({
        options,
        model,
        response,
        responseType,
        requestLog,
      })
    }

    scheduleRequestUsageSummaryRefresh(requestLog.logId, runtime, response)
  } catch (error) {
    usageLogger.warn("Failed to persist request usage", error)
  }
}

/**
 * Low-level Copilot API request function.
 *
 * Combines the provider's auth/retry infrastructure with the project's
 * existing header construction. Returns a raw Response object that can
 * be consumed directly via `events(response)` for SSE or `.json()` for
 * non-streaming.
 *
 * This replaces `fetchCopilotWithRetry()` as the single entry point
 * for all Copilot API calls.
 */
export async function copilotRequest(
  options: CopilotRequestOptions,
): Promise<Response> {
  const initialRuntime = resolveRequestRuntime()
  if (!initialRuntime) {
    throw new Error("No runtime account context available for Copilot request")
  }
  let runtime: RuntimeAccountContext = initialRuntime

  const method = options.method ?? "POST"
  const upstreamBody = resolveUpstreamRequestBody(options.body)
  const reasoning = getRequestReasoning(upstreamBody)
  const model = runtimeManager
    .getCurrentModels()
    ?.data.find((candidate) => candidate.id === getRequestModel(options.body))
  const supported = model?.capabilities.supports.reasoning_effort
  if (
    reasoning.reasoningEffort
    && supported
    && !supported.includes(reasoning.reasoningEffort)
  ) {
    throw new HTTPError(
      "Unsupported reasoning effort",
      Response.json(
        {
          error: {
            type: "invalid_request_error",
            message: `Model ${model.id} does not support effort '${reasoning.reasoningEffort}'. Supported: ${supported.join(", ")}.`,
          },
        },
        { status: 400 },
      ),
    )
  }
  const attemptedAccountIds = new Set<string>()

  while (true) {
    const requestRuntime = runtime
    attemptedAccountIds.add(requestRuntime.accountId)
    const response = await runtimeContext.run(requestRuntime, async () => {
      const token = await copilotTokenManager.getToken(requestRuntime)
      const headers = buildCopilotRequestHeaders(options, token)
      const copilotFetch = createCopilotFetch(requestRuntime)
      const baseUrl =
        copilotTokenManager.getApiEndpoint(requestRuntime)
        ?? copilotBaseUrl(requestRuntime)
      const url = `${baseUrl}${options.path}`

      return await copilotFetch(url, {
        method,
        headers,
        ...(upstreamBody !== undefined && {
          body: JSON.stringify(upstreamBody),
        }),
      })
    })

    if (method === "POST") {
      const usageResponse = response.clone() as Response
      setTimeout(
        () =>
          persistUsageLogForPostRequest({
            options: { ...options, body: upstreamBody },
            response: usageResponse,
            runtime: requestRuntime,
          }),
        0,
      )
    }

    if (response.ok) {
      return response
    }

    if (response.status === 402) {
      markAccountUnavailable(requestRuntime.accountId, getNextUtcMonthStart())
    }

    const nextAccount = await selectFailoverAccount({
      attemptedAccountIds,
      currentRuntime: requestRuntime,
      options,
      status: response.status,
    })
    if (!nextAccount) {
      return await throwRequestError(options, response)
    }

    runtime = toRuntimeAccountContext(nextAccount, requestRuntime.revision)
  }
}

function getNextUtcMonthStart(now: Date = new Date()): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
}

function toRuntimeAccountContext(
  account: Account,
  revision: number,
): RuntimeAccountContext {
  return {
    accountId: account.id,
    accountType: account.accountType,
    githubToken: account.token,
    login: account.login,
    revision,
  }
}

async function selectFailoverAccount({
  attemptedAccountIds,
  currentRuntime,
  options,
  status,
}: {
  attemptedAccountIds: Set<string>
  currentRuntime: RuntimeAccountContext
  options: CopilotRequestOptions
  status: number
}): Promise<Account | null> {
  const config = getAccountSelectionConfig()
  if (
    config.mode !== "account_pool"
    || !config.failoverOnRequestError
    || !FAILOVER_STATUSES.has(status)
  ) {
    return null
  }

  const accountsData = await getAccounts()
  const remainingAccounts = accountsData.accounts.filter(
    (account) => !attemptedAccountIds.has(account.id),
  )

  try {
    const result = selectAccountForRequest({
      activeAccount: remainingAccounts[0] ?? null,
      accounts: remainingAccounts,
      config,
      request: {
        conversationId: options.sessionId,
        method: options.method ?? "POST",
        path: options.path,
      },
    })

    failoverLogger.warn("Retrying request with another account:", {
      fromAccountId: currentRuntime.accountId,
      path: options.path,
      status,
      toAccountId: result.account.id,
    })
    return result.account
  } catch (error) {
    if (error instanceof AccountSelectionError) {
      return null
    }
    throw error
  }
}

function resolveUpstreamRequestBody(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return body
  }

  const model = (body as { model?: unknown }).model
  if (typeof model !== "string") {
    return body
  }

  const upstreamModel = resolveUpstreamModelId(model)
  return upstreamModel === model ? body : { ...body, model: upstreamModel }
}
