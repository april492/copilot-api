/* eslint-disable max-lines */
import consola from "consola"
import { Hono, type Context } from "hono"

import {
  addAccount,
  getAccountById,
  getAccounts,
  getActiveAccount,
  removeAccount,
  reorderAccounts,
  setActiveAccount,
  type Account,
} from "~/lib/accounts"
import {
  canManageAdminSecretInApp,
  checkAdminLoginRateLimit,
  clearAdminLoginFailures,
  clearAdminSession,
  createAdminSession,
  getAdminAuthStatus,
  getAdminSessionState,
  isSameOriginAdminRequest,
  recordAdminLoginFailure,
  revokeAdminSession,
  saveAdminSecret,
  validateAdminSecret,
  verifyAdminSecret,
} from "~/lib/admin-auth"
import {
  ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MAX,
  ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MIN,
  getConfig,
  getAccountSelectionConfig,
  getContextManagementConfig,
  getReasoningEffortForModel,
  getUsageLogCountMode,
  isValidAccountPoolScope,
  isValidAccountSelectionMode,
  isValidAccountSelectorStrategy,
  isValidReasoningEffort,
  isValidUsageLogCountMode,
  normalizeAccountSelectionConfig,
  updateConfig,
  type AccountPoolScope,
  type AccountSelectionMode,
  type ContextManagementConfig,
  type ModelCardMetadata,
  type ReasoningEffort,
  type ResolvedAccountSelectionConfig,
  type UsageLogCountMode,
} from "~/lib/config"
import { copilotTokenManager } from "~/lib/copilot-token-manager"
import { normalizeApiKeys } from "~/lib/request-auth"
import { runtimeManager } from "~/lib/runtime-manager"
import { state } from "~/lib/state"
import {
  clearAllUsageLogs,
  clearUsageLogs,
  listUsageLogEndpoints,
  listUsageLogs,
  type UsageLogCursor,
  type UsageLogSourceFilter,
} from "~/lib/usage-log-store"
import { cacheModels } from "~/lib/utils"
import { resolveModelTokenLimits } from "~/services/copilot/get-models"
import {
  getCopilotUsage,
  type QuotaDetail,
} from "~/services/github/get-copilot-usage"
import { getDeviceCode } from "~/services/github/get-device-code"
import { getGitHubUser } from "~/services/github/get-user"
import { pollAccessTokenOnce } from "~/services/github/poll-access-token"

export const adminApiRoutes = new Hono()

async function isKnownModel(modelId: string): Promise<boolean> {
  if (!state.models || state.models.data.length === 0) {
    try {
      await cacheModels()
    } catch {
      return false
    }
  }

  if (!state.models) {
    return false
  }

  return state.models.data.some((model) => model.id === modelId)
}

interface PremiumModelConfigSnapshot {
  multipliers: Record<string, number>
  modelCardMetadata: Record<string, ModelCardMetadata>
  hiddenModels: Array<string>
  reasoningEfforts: Record<string, ReasoningEffort>
  modelSupportedReasoningEfforts: Record<string, Array<string>>
}

interface ModelVisibilityRequestBody {
  hidden?: boolean
}

interface ModelReasoningEffortRequestBody {
  effort?: ReasoningEffort
}

interface AccountUsageSuccess {
  status: "ok"
  premiumPercent: number
  chatPercent: number
  completionsPercent: number
  premiumUnlimited: boolean
  chatUnlimited: boolean
  completionsUnlimited: boolean
}

interface AccountUsageError {
  status: "error"
}

type AccountUsage = AccountUsageSuccess | AccountUsageError

interface ReorderAccountsRequestBody {
  accountIds: Array<string>
}

interface AdminSettingsRequestBody {
  rateLimitSeconds?: number | null
  rateLimitWait?: boolean
  adminSessionTtlDays?: number | null
  usageTestIntervalMinutes?: number | null
  usageLogCountMode?: UsageLogCountMode
  disableHiddenModels?: boolean
  contextManagement?: {
    enabled?: boolean
    summarizeAtPercent?: number | null
    keepRecentTurns?: number | null
    summarizerModel?: string | null
  }
  anthropicApiKey?: string | null
  clearAnthropicApiKey?: boolean
  authApiKey?: string | null
  clearAuthApiKey?: boolean
}

interface AccountSelectionRequestBody {
  mode?: unknown
  poolScope?: unknown
  selectedAccountIds?: unknown
  stickySessions?: unknown
  stickySessionTtlMinutes?: unknown
  failoverOnRequestError?: unknown
  selectorStrategy?: unknown
}

interface AdminLoginRequestBody {
  secret?: string
}

interface AdminSetupRequestBody {
  secret?: string
  confirmSecret?: string
}

const DEFAULT_USAGE_LOG_LIMIT = 50
const MAX_USAGE_LOG_LIMIT = 200

function parseUsageLogsLimit(value: string | undefined): number | null {
  if (value === undefined) {
    return DEFAULT_USAGE_LOG_LIMIT
  }

  const parsed = Number(value)
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return null
  }

  return Math.min(MAX_USAGE_LOG_LIMIT, parsed)
}

function normalizeUsageLogSourceQuery(
  value: string | undefined,
): UsageLogSourceFilter | null {
  if (value === undefined || value === "" || value === "all") {
    return "all"
  }

  if (value === "request") {
    return "request"
  }

  return null
}

function normalizeUsageLogEndpointQuery(
  value: string | undefined,
): string | null {
  if (value === undefined || value === "") {
    return null
  }

  const normalized = value.trim()
  return normalized.length > 0 ? normalized : null
}

function decodeUsageLogsCursor(
  value: string | undefined,
): UsageLogCursor | null {
  if (!value) {
    return null
  }

  const normalized = value.replaceAll("-", "+").replaceAll("_", "/")
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")

  try {
    const decoded = Buffer.from(padded, "base64").toString("utf8")
    const parsed = JSON.parse(decoded) as {
      createdAt?: unknown
      id?: unknown
    }

    if (typeof parsed.createdAt !== "string" || typeof parsed.id !== "string") {
      return null
    }

    const createdAt = parsed.createdAt.trim()
    const id = parsed.id.trim()
    if (!createdAt || !id || Number.isNaN(Date.parse(createdAt))) {
      return null
    }

    return {
      createdAt,
      id,
    }
  } catch {
    return null
  }
}

function encodeUsageLogsCursor(cursor: UsageLogCursor | null): string | null {
  if (!cursor) {
    return null
  }

  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url")
}

function getQuotaUsagePercent(quota: QuotaDetail): number {
  if (quota.unlimited) {
    return 100
  }

  if (Number.isFinite(quota.percent_remaining)) {
    const usedPercent = 100 - quota.percent_remaining
    return Math.min(100, Math.max(0, usedPercent))
  }

  if (quota.entitlement <= 0) {
    return 0
  }

  const used = quota.entitlement - quota.remaining
  const rawPercent = (used / quota.entitlement) * 100

  return Math.min(100, Math.max(0, rawPercent))
}

async function getAccountUsage(account: Account): Promise<AccountUsage> {
  try {
    const usage = await getCopilotUsage({ githubTokenOverride: account.token })

    return {
      status: "ok",
      premiumPercent: getQuotaUsagePercent(
        usage.quota_snapshots.premium_interactions,
      ),
      chatPercent: getQuotaUsagePercent(usage.quota_snapshots.chat),
      completionsPercent: getQuotaUsagePercent(
        usage.quota_snapshots.completions,
      ),
      premiumUnlimited: usage.quota_snapshots.premium_interactions.unlimited,
      chatUnlimited: usage.quota_snapshots.chat.unlimited,
      completionsUnlimited: usage.quota_snapshots.completions.unlimited,
    }
  } catch {
    return { status: "error" }
  }
}

function collectModelFeatures(modelSupports: unknown): Array<string> {
  if (!modelSupports || typeof modelSupports !== "object") {
    return []
  }

  const supports = modelSupports as {
    tool_calls?: boolean
    parallel_tool_calls?: boolean
    streaming?: boolean
    structured_outputs?: boolean
    vision?: boolean
    dimensions?: boolean
    max_thinking_budget?: number
    min_thinking_budget?: number
  }

  const features: Array<string> = []

  if (supports.tool_calls === true) {
    features.push("tool calls")
  }
  if (supports.parallel_tool_calls === true) {
    features.push("parallel tool calls")
  }
  if (supports.streaming === true) {
    features.push("streaming")
  }
  if (supports.structured_outputs === true) {
    features.push("structured outputs")
  }
  if (supports.vision === true) {
    features.push("vision")
  }
  if (supports.dimensions === true) {
    features.push("embeddings")
  }
  if (
    typeof supports.max_thinking_budget === "number"
    || typeof supports.min_thinking_budget === "number"
  ) {
    features.push("thinking")
  }

  return features
}

function isSameStringArray(
  left?: Array<string>,
  right?: Array<string>,
): boolean {
  if (!left && !right) {
    return true
  }

  if (!left || !right || left.length !== right.length) {
    return false
  }

  return left.every((value, index) => value === right[index])
}

function normalizeStringList(value: unknown): Array<string> {
  if (!Array.isArray(value)) {
    return []
  }

  const deduplicated = new Set<string>()
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue
    }

    const normalized = entry.trim()
    if (!normalized) {
      continue
    }

    deduplicated.add(normalized)
  }

  return Array.from(deduplicated)
}

async function ensureModelsCachedIfNeeded(): Promise<void> {
  if (!state.models || state.models.data.length === 0) {
    try {
      await cacheModels()
    } catch {
      // Continue with persisted config if model list is unavailable
    }
  }
}

function resolveModelCapabilities(model: unknown): {
  contextWindowTokens?: number
  maxOutputTokens?: number
  maxPromptTokens?: number
  features: Array<string>
} {
  const capabilities = (
    model as {
      capabilities?: {
        limits?: {
          max_context_window_tokens?: number
          max_output_tokens?: number
          max_prompt_tokens?: number
        }
        supports?: unknown
      }
    }
  ).capabilities

  return {
    ...resolveModelTokenLimits({ capabilities }),
    features: collectModelFeatures(capabilities?.supports),
  }
}

function getModelMetadataIfExists(
  metadata: Record<string, ModelCardMetadata>,
  modelId: string,
): ModelCardMetadata | undefined {
  if (!Object.hasOwn(metadata, modelId)) {
    return undefined
  }

  return metadata[modelId]
}

function shouldUpdateModelMetadata(
  currentMetadata: ModelCardMetadata | undefined,
  nextMetadata: ModelCardMetadata,
): boolean {
  if (!currentMetadata) {
    return true
  }

  if (
    currentMetadata.contextWindowTokens !== nextMetadata.contextWindowTokens
    || currentMetadata.maxOutputTokens !== nextMetadata.maxOutputTokens
    || currentMetadata.maxPromptTokens !== nextMetadata.maxPromptTokens
  ) {
    return true
  }

  return !isSameStringArray(currentMetadata.features, nextMetadata.features)
}

function resolveNullableConfigValue<T>(
  value: T | null | undefined,
  currentValue: T | undefined,
): T | undefined {
  if (value === null) {
    return undefined
  }

  if (value !== undefined) {
    return value
  }

  return currentValue
}

function isValidPositiveNumber(value: number | undefined): boolean {
  return value === undefined || (Number.isFinite(value) && value > 0)
}

function isValidPositiveInteger(value: number | undefined): boolean {
  return (
    isValidPositiveNumber(value)
    && (value === undefined || Number.isInteger(value))
  )
}

function resolveUsageTestIntervalMinutes(
  value: number | null | undefined,
  currentValue: number | null | undefined,
): number | null | undefined {
  if (value !== undefined) {
    return value
  }

  return currentValue === undefined ? 10 : currentValue
}

function isValidUsageTestIntervalMinutes(
  value: number | null | undefined,
): boolean {
  if (value === null) {
    return true
  }

  return isValidPositiveInteger(value)
}

function resolveContextManagementConfig(
  body: AdminSettingsRequestBody,
  config: ReturnType<typeof getConfig>,
): ContextManagementConfig {
  const existing = config.contextManagement ?? {}
  const resolved = getContextManagementConfig()
  const bodyContext = body.contextManagement

  if (!bodyContext) {
    return existing
  }

  const enabled = bodyContext.enabled ?? resolved.mode === "summarize_then_trim"
  const summarizeAtPercent =
    bodyContext.summarizeAtPercent ?? resolved.summarizeAtRatio * 100
  const keepRecentTurns =
    bodyContext.keepRecentTurns ?? resolved.keepRecentTurns
  const summarizerModel =
    bodyContext.summarizerModel === undefined ?
      existing.summarizerModel
    : bodyContext.summarizerModel?.trim() || undefined

  return {
    ...existing,
    mode: enabled ? "summarize_then_trim" : "trim",
    summarizeAtRatio: summarizeAtPercent / 100,
    keepRecentTurns,
    summarizerModel,
  }
}

function validateContextManagementBody(
  c: Context,
  body: AdminSettingsRequestBody,
): Response | null {
  const bodyContext = body.contextManagement
  if (!bodyContext) {
    return null
  }

  const summarizeAtPercent = bodyContext.summarizeAtPercent
  if (
    summarizeAtPercent !== undefined
    && summarizeAtPercent !== null
    && (!Number.isFinite(summarizeAtPercent)
      || summarizeAtPercent < 50
      || summarizeAtPercent > 95)
  ) {
    return createValidationErrorResponse(
      c,
      '"contextManagement.summarizeAtPercent" must be between 50 and 95',
    )
  }

  const keepRecentTurns = bodyContext.keepRecentTurns
  if (
    keepRecentTurns !== undefined
    && keepRecentTurns !== null
    && (!Number.isFinite(keepRecentTurns)
      || !Number.isInteger(keepRecentTurns)
      || keepRecentTurns < 1
      || keepRecentTurns > 20)
  ) {
    return createValidationErrorResponse(
      c,
      '"contextManagement.keepRecentTurns" must be an integer between 1 and 20',
    )
  }

  return null
}

function resolveAnthropicApiKey(
  body: AdminSettingsRequestBody,
  currentValue: string | undefined,
): string | undefined {
  if (body.clearAnthropicApiKey === true) {
    return undefined
  }

  if (body.anthropicApiKey === undefined || body.anthropicApiKey === null) {
    return currentValue
  }

  const nextValue = body.anthropicApiKey.trim()
  return nextValue || currentValue
}

function getCurrentAuthApiKey(
  config: ReturnType<typeof getConfig>,
): string | undefined {
  const singleApiKey = config.auth?.apiKey?.trim()
  if (singleApiKey) {
    return singleApiKey
  }

  return normalizeApiKeys(config.auth?.apiKeys)[0]
}

function resolveAuthApiKey(
  body: AdminSettingsRequestBody,
  currentValue: string | undefined,
): string | undefined {
  if (body.clearAuthApiKey === true) {
    return undefined
  }

  if (body.authApiKey === undefined || body.authApiKey === null) {
    return currentValue
  }

  const nextValue = body.authApiKey.trim()
  return nextValue || currentValue
}

function syncRateLimitState(
  rateLimitSeconds: number | undefined,
  rateLimitWait: boolean,
): void {
  state.rateLimitSeconds =
    process.env.RATE_LIMIT === undefined ?
      rateLimitSeconds
    : state.rateLimitSeconds
  state.rateLimitWait =
    process.env.RATE_LIMIT_WAIT === undefined ?
      rateLimitWait
    : state.rateLimitWait
}

function buildHiddenModelDisabledValidationError(modelId: string): {
  error: { message: string; type: "validation_error" }
} {
  return {
    error: {
      message: `Hidden model is disabled by global policy: ${modelId}`,
      type: "validation_error",
    },
  }
}

function isHiddenModelBlockedByPolicy(modelId: string): boolean {
  const config = getConfig()
  if (config.disableHiddenModels !== true) {
    return false
  }

  return normalizeStringList(config.hiddenModels).includes(modelId)
}

function getModelSupportedReasoningEfforts(model: {
  capabilities?: { supports?: { reasoning_effort?: Array<string> } }
}): Array<string> {
  return model.capabilities?.supports?.reasoning_effort ?? []
}

async function getPremiumModelConfigSnapshot(): Promise<PremiumModelConfigSnapshot> {
  await ensureModelsCachedIfNeeded()

  const config = getConfig()
  const rawHiddenModels =
    Array.isArray(config.hiddenModels) ? config.hiddenModels : undefined
  const multipliers =
    config.premiumModelMultipliers ? { ...config.premiumModelMultipliers } : {}
  const modelCardMetadata: Record<string, ModelCardMetadata> =
    config.modelCardMetadata ?
      Object.fromEntries(
        Object.entries(config.modelCardMetadata).map(([modelId, metadata]) => [
          modelId,
          {
            ...(typeof metadata.contextWindowTokens === "number" && {
              contextWindowTokens: metadata.contextWindowTokens,
            }),
            ...(typeof metadata.maxOutputTokens === "number" && {
              maxOutputTokens: metadata.maxOutputTokens,
            }),
            ...(typeof metadata.maxPromptTokens === "number" && {
              maxPromptTokens: metadata.maxPromptTokens,
            }),
            ...(metadata.features && {
              features: [...metadata.features],
            }),
          } satisfies ModelCardMetadata,
        ]),
      )
    : {}
  const modelReasoningEfforts =
    config.modelReasoningEfforts ? { ...config.modelReasoningEfforts } : {}
  const normalizedHiddenModels = normalizeStringList(rawHiddenModels)
  const reasoningEfforts: Record<string, ReasoningEffort> = {}
  const modelSupportedReasoningEfforts: Record<string, Array<string>> = {}
  let hiddenModels = normalizedHiddenModels
  let changed = false

  if (!isSameStringArray(rawHiddenModels, normalizedHiddenModels)) {
    changed = true
  }

  if (state.models) {
    const knownModelIds = new Set(state.models.data.map((model) => model.id))

    hiddenModels = normalizedHiddenModels.filter((modelId) =>
      knownModelIds.has(modelId),
    )
    if (!isSameStringArray(hiddenModels, normalizedHiddenModels)) {
      changed = true
    }

    for (const model of state.models.data) {
      if (!Object.hasOwn(multipliers, model.id)) {
        multipliers[model.id] = 0
        changed = true
      }

      // 获取模型支持的推理等级列表
      const supportedEfforts = getModelSupportedReasoningEfforts(model)
      if (supportedEfforts.length > 0) {
        modelSupportedReasoningEfforts[model.id] = supportedEfforts

        // 获取配置的推理等级，如果没有则使用默认值
        const effort = getReasoningEffortForModel(model.id)
        reasoningEfforts[model.id] = effort

        if (modelReasoningEfforts[model.id] !== effort) {
          modelReasoningEfforts[model.id] = effort
          changed = true
        }
      }

      const nextMetadata: ModelCardMetadata = {
        ...resolveModelCapabilities(model),
      }

      const currentMetadata = getModelMetadataIfExists(
        modelCardMetadata,
        model.id,
      )
      if (shouldUpdateModelMetadata(currentMetadata, nextMetadata)) {
        modelCardMetadata[model.id] = nextMetadata
        changed = true
      }
    }
  }

  if (changed) {
    await updateConfig((config) => ({
      ...config,
      premiumModelMultipliers: multipliers,
      modelCardMetadata,
      hiddenModels,
      modelReasoningEfforts,
    }))
  }

  return {
    multipliers,
    modelCardMetadata,
    hiddenModels,
    reasoningEfforts,
    modelSupportedReasoningEfforts,
  }
}

function getAdminSettingsResponse(config: ReturnType<typeof getConfig>): {
  rateLimitSeconds: number | null
  rateLimitWait: boolean
  adminSessionTtlDays: number
  usageTestIntervalMinutes: number | null
  usageLogCountMode: UsageLogCountMode
  disableHiddenModels: boolean
  contextManagement: {
    enabled: boolean
    summarizeAtPercent: number
    keepRecentTurns: number
    summarizerModel: string | null
  }
  hasAnthropicApiKey: boolean
  hasAuthApiKey: boolean
  adminAuth: {
    configured: boolean
    secretSource: ReturnType<typeof getAdminAuthStatus>["secretSource"]
    secretManagedInApp: boolean
    sessionTtlDays: number
    enforceHttps: boolean
  }
  envOverride: {
    rateLimitSeconds: boolean
    rateLimitWait: boolean
  }
} {
  const authApiKey = getCurrentAuthApiKey(config)
  const usageTestIntervalMinutes =
    config.usageTestIntervalMinutes === undefined ?
      10
    : config.usageTestIntervalMinutes
  const adminAuthStatus = getAdminAuthStatus()
  const contextManagement = getContextManagementConfig()

  return {
    rateLimitSeconds: config.rateLimitSeconds ?? null,
    rateLimitWait: config.rateLimitWait ?? false,
    adminSessionTtlDays: config.adminAuth?.sessionTtlDays ?? 5,
    usageTestIntervalMinutes,
    usageLogCountMode: getUsageLogCountMode(),
    disableHiddenModels: config.disableHiddenModels ?? false,
    contextManagement: {
      enabled: contextManagement.mode === "summarize_then_trim",
      summarizeAtPercent: Math.round(contextManagement.summarizeAtRatio * 100),
      keepRecentTurns: contextManagement.keepRecentTurns,
      summarizerModel: contextManagement.summarizerModel ?? null,
    },
    hasAnthropicApiKey: Boolean(config.anthropicApiKey?.trim()),
    hasAuthApiKey: Boolean(authApiKey),
    adminAuth: {
      configured: adminAuthStatus.configured,
      secretSource: adminAuthStatus.secretSource,
      secretManagedInApp: adminAuthStatus.secretManagedInApp,
      sessionTtlDays: adminAuthStatus.sessionTtlDays,
      enforceHttps: adminAuthStatus.enforceHttps,
    },
    envOverride: {
      rateLimitSeconds: process.env.RATE_LIMIT !== undefined,
      rateLimitWait: process.env.RATE_LIMIT_WAIT !== undefined,
    },
  }
}

function createValidationErrorResponse(c: Context, message: string): Response {
  return c.json(
    {
      error: {
        message,
        type: "validation_error",
      },
    },
    400,
  )
}

function getAccountSelectionAccount(
  account: Account,
  activeAccountId: string | null,
): {
  id: string
  login: string
  avatarUrl: string
  accountType: "individual" | "business" | "enterprise"
  createdAt: string
  isActive: boolean
} {
  return {
    id: account.id,
    login: account.login,
    avatarUrl: account.avatarUrl,
    accountType: account.accountType,
    createdAt: account.createdAt,
    isActive: account.id === activeAccountId,
  }
}

async function getAccountSelectionResponse(): Promise<{
  accountSelection: ResolvedAccountSelectionConfig
  accounts: Array<ReturnType<typeof getAccountSelectionAccount>>
}> {
  const data = await getAccounts()
  return {
    accountSelection: normalizeAccountSelectionConfig(
      getConfig().accountSelection,
      data.accounts,
    ),
    accounts: data.accounts.map((account) =>
      getAccountSelectionAccount(account, data.activeAccountId),
    ),
  }
}

function isValidIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number"
    && Number.isFinite(value)
    && Number.isInteger(value)
    && value >= min
    && value <= max
  )
}

const BOOLEAN_ACCOUNT_SELECTION_FIELDS: Array<{
  key: "failoverOnRequestError" | "stickySessions"
  name: string
}> = [
  { key: "stickySessions", name: '"stickySessions"' },
  { key: "failoverOnRequestError", name: '"failoverOnRequestError"' },
]

function validateBooleanAccountSelectionFields(
  body: AccountSelectionRequestBody,
): string | null {
  for (const field of BOOLEAN_ACCOUNT_SELECTION_FIELDS) {
    const value = body[field.key]
    if (value !== undefined && typeof value !== "boolean") {
      return `${field.name} must be a boolean`
    }
  }

  return null
}

function validateAccountSelectionScalarFields(
  body: AccountSelectionRequestBody,
): string | null {
  if (body.mode !== undefined && !isValidAccountSelectionMode(body.mode)) {
    return '"mode" must be either "active_only" or "account_pool"'
  }

  if (
    body.poolScope !== undefined
    && !isValidAccountPoolScope(body.poolScope)
  ) {
    return '"poolScope" must be either "all_accounts" or "selected_accounts"'
  }

  const booleanFieldError = validateBooleanAccountSelectionFields(body)
  if (booleanFieldError) {
    return booleanFieldError
  }

  if (
    body.stickySessionTtlMinutes !== undefined
    && !isValidIntegerInRange(
      body.stickySessionTtlMinutes,
      ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MIN,
      ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MAX,
    )
  ) {
    return `"stickySessionTtlMinutes" must be an integer between ${ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MIN} and ${ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MAX}`
  }

  if (
    body.selectorStrategy !== undefined
    && !isValidAccountSelectorStrategy(body.selectorStrategy)
  ) {
    return '"selectorStrategy" must be "least_recently_used", "round_robin", or "quota_aware"'
  }

  return null
}

function resolveSelectedAccountIds(
  body: AccountSelectionRequestBody,
  current: ResolvedAccountSelectionConfig,
):
  | {
      errorMessage: string
    }
  | {
      selectedAccountIds: Array<string>
    } {
  if (body.selectedAccountIds === undefined) {
    return { selectedAccountIds: current.selectedAccountIds }
  }

  if (
    !Array.isArray(body.selectedAccountIds)
    || body.selectedAccountIds.some(
      (accountId) => typeof accountId !== "string",
    )
  ) {
    return {
      errorMessage: '"selectedAccountIds" must be an array of strings',
    }
  }

  return {
    selectedAccountIds: normalizeStringList(body.selectedAccountIds),
  }
}

function getUnknownAccountIds(
  selectedAccountIds: Array<string>,
  accounts: Array<Account>,
): Array<string> {
  const knownAccountIds = new Set(accounts.map((account) => account.id))
  return selectedAccountIds.filter(
    (accountId) => !knownAccountIds.has(accountId),
  )
}

function resolveAccountSelectionModeValue(
  value: unknown,
  fallback: AccountSelectionMode,
): AccountSelectionMode {
  return isValidAccountSelectionMode(value) ? value : fallback
}

function resolveAccountPoolScopeValue(
  value: unknown,
  fallback: AccountPoolScope,
): AccountPoolScope {
  return isValidAccountPoolScope(value) ? value : fallback
}

function buildAccountSelectionCandidate(options: {
  accounts: Array<Account>
  body: AccountSelectionRequestBody
  current: ResolvedAccountSelectionConfig
  selectedAccountIds: Array<string>
}): ResolvedAccountSelectionConfig {
  const { accounts, body, current, selectedAccountIds } = options

  return normalizeAccountSelectionConfig(
    {
      mode: resolveAccountSelectionModeValue(body.mode, current.mode),
      poolScope: resolveAccountPoolScopeValue(
        body.poolScope,
        current.poolScope,
      ),
      selectedAccountIds,
      stickySessions:
        typeof body.stickySessions === "boolean" ?
          body.stickySessions
        : current.stickySessions,
      stickySessionTtlMinutes:
        (
          isValidIntegerInRange(
            body.stickySessionTtlMinutes,
            ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MIN,
            ACCOUNT_SELECTION_STICKY_TTL_MINUTES_MAX,
          )
        ) ?
          body.stickySessionTtlMinutes
        : current.stickySessionTtlMinutes,
      failoverOnRequestError:
        typeof body.failoverOnRequestError === "boolean" ?
          body.failoverOnRequestError
        : current.failoverOnRequestError,
      selectorStrategy:
        isValidAccountSelectorStrategy(body.selectorStrategy) ?
          body.selectorStrategy
        : current.selectorStrategy,
    },
    accounts,
  )
}

function validateAccountSelectionCandidates(
  accountSelection: ResolvedAccountSelectionConfig,
  accounts: Array<Account>,
): string | null {
  if (
    accountSelection.mode === "account_pool"
    && accountSelection.poolScope === "selected_accounts"
    && accountSelection.selectedAccountIds.length === 0
  ) {
    return '"selectedAccountIds" must contain at least one existing account when "poolScope" is "selected_accounts"'
  }

  const accountPoolCandidateCount =
    accountSelection.poolScope === "all_accounts" ?
      accounts.length
    : accountSelection.selectedAccountIds.length
  if (
    accountSelection.mode === "account_pool"
    && accountPoolCandidateCount === 0
  ) {
    return '"account_pool" mode requires at least one available account'
  }

  return null
}

function resolveAccountSelectionBody(
  c: Context,
  body: AccountSelectionRequestBody,
  accounts: Array<Account>,
):
  | {
      accountSelection: ResolvedAccountSelectionConfig
    }
  | Response {
  const scalarFieldError = validateAccountSelectionScalarFields(body)
  if (scalarFieldError) {
    return createValidationErrorResponse(c, scalarFieldError)
  }

  const current = getAccountSelectionConfig()
  const selectedResult = resolveSelectedAccountIds(body, current)
  if ("errorMessage" in selectedResult) {
    return createValidationErrorResponse(c, selectedResult.errorMessage)
  }

  const unknownAccountIds = getUnknownAccountIds(
    selectedResult.selectedAccountIds,
    accounts,
  )
  if (unknownAccountIds.length > 0) {
    return createValidationErrorResponse(
      c,
      `Unknown account ids: ${unknownAccountIds.join(", ")}`,
    )
  }

  const accountSelection = buildAccountSelectionCandidate({
    accounts,
    body,
    current,
    selectedAccountIds: selectedResult.selectedAccountIds,
  })
  const candidateError = validateAccountSelectionCandidates(
    accountSelection,
    accounts,
  )
  if (candidateError) {
    return createValidationErrorResponse(c, candidateError)
  }

  return { accountSelection }
}

function validateAdminSettings(
  c: Context,
  body: AdminSettingsRequestBody,
  config: ReturnType<typeof getConfig>,
):
  | {
      adminSessionTtlDays: number | undefined
      anthropicApiKey: string | undefined
      authApiKey: string | undefined
      contextManagement: ContextManagementConfig
      disableHiddenModels: boolean
      rateLimitSeconds: number | undefined
      rateLimitWait: boolean
      usageLogCountMode: UsageLogCountMode
      usageTestIntervalMinutes: number | null | undefined
    }
  | Response {
  const rateLimitSeconds = resolveNullableConfigValue(
    body.rateLimitSeconds,
    config.rateLimitSeconds,
  )

  if (!isValidPositiveNumber(rateLimitSeconds)) {
    return createValidationErrorResponse(
      c,
      '"rateLimitSeconds" must be a number greater than 0',
    )
  }

  const adminSessionTtlDays = resolveNullableConfigValue(
    body.adminSessionTtlDays,
    config.adminAuth?.sessionTtlDays,
  )
  if (!isValidPositiveInteger(adminSessionTtlDays)) {
    return createValidationErrorResponse(
      c,
      '"adminSessionTtlDays" must be an integer greater than 0',
    )
  }

  const usageTestIntervalMinutes = resolveUsageTestIntervalMinutes(
    body.usageTestIntervalMinutes,
    config.usageTestIntervalMinutes,
  )
  if (!isValidUsageTestIntervalMinutes(usageTestIntervalMinutes)) {
    return createValidationErrorResponse(
      c,
      '"usageTestIntervalMinutes" must be an integer greater than 0',
    )
  }

  if (
    body.usageLogCountMode !== undefined
    && !isValidUsageLogCountMode(body.usageLogCountMode)
  ) {
    return createValidationErrorResponse(
      c,
      '"usageLogCountMode" must be either "request" or "conversation"',
    )
  }

  const contextValidationError = validateContextManagementBody(c, body)
  if (contextValidationError) {
    return contextValidationError
  }

  return {
    rateLimitSeconds,
    rateLimitWait: body.rateLimitWait ?? config.rateLimitWait ?? false,
    adminSessionTtlDays,
    usageTestIntervalMinutes,
    usageLogCountMode: body.usageLogCountMode ?? getUsageLogCountMode(),
    disableHiddenModels:
      body.disableHiddenModels ?? config.disableHiddenModels ?? false,
    contextManagement: resolveContextManagementConfig(body, config),
    anthropicApiKey: resolveAnthropicApiKey(
      body,
      config.anthropicApiKey?.trim() || undefined,
    ),
    authApiKey: resolveAuthApiKey(body, getCurrentAuthApiKey(config)),
  }
}

async function updateAdminSettings(settings: {
  adminSessionTtlDays: number | undefined
  anthropicApiKey: string | undefined
  authApiKey: string | undefined
  contextManagement: ContextManagementConfig
  disableHiddenModels: boolean
  rateLimitSeconds: number | undefined
  rateLimitWait: boolean
  usageLogCountMode: UsageLogCountMode
  usageTestIntervalMinutes: number | null | undefined
}): Promise<void> {
  await updateConfig((config) => ({
    ...config,
    auth: {
      ...config.auth,
      apiKey: settings.authApiKey,
      apiKeys: settings.authApiKey ? [settings.authApiKey] : [],
    },
    adminAuth: {
      ...config.adminAuth,
      sessionTtlDays: settings.adminSessionTtlDays,
    },
    rateLimitSeconds: settings.rateLimitSeconds,
    rateLimitWait: settings.rateLimitWait,
    usageTestIntervalMinutes: settings.usageTestIntervalMinutes,
    usageLogCountMode: settings.usageLogCountMode,
    disableHiddenModels: settings.disableHiddenModels,
    contextManagement: settings.contextManagement,
    anthropicApiKey: settings.anthropicApiKey,
  }))
}

function createAdminSettingsSuccessResponse(
  c: Context,
  settings: {
    adminSessionTtlDays: number | undefined
    anthropicApiKey: string | undefined
    authApiKey: string | undefined
    contextManagement: ContextManagementConfig
    disableHiddenModels: boolean
    rateLimitSeconds: number | undefined
    rateLimitWait: boolean
    usageLogCountMode: UsageLogCountMode
    usageTestIntervalMinutes: number | null | undefined
  },
): Response {
  return c.json({
    success: true,
    settings: {
      rateLimitSeconds: settings.rateLimitSeconds ?? null,
      rateLimitWait: settings.rateLimitWait,
      adminSessionTtlDays: settings.adminSessionTtlDays ?? 5,
      usageTestIntervalMinutes: settings.usageTestIntervalMinutes ?? null,
      usageLogCountMode: settings.usageLogCountMode,
      disableHiddenModels: settings.disableHiddenModels,
      contextManagement: getAdminSettingsResponse({
        ...getConfig(),
        contextManagement: settings.contextManagement,
      }).contextManagement,
      hasAnthropicApiKey: Boolean(settings.anthropicApiKey),
      hasAuthApiKey: Boolean(settings.authApiKey),
    },
  })
}

adminApiRoutes.get("/api/session", async (c) => {
  const sessionState = await getAdminSessionState(c)
  return c.json(getAdminAuthStatus(sessionState))
})

adminApiRoutes.post("/api/session/login", async (c) => {
  const adminStatus = getAdminAuthStatus()
  if (!adminStatus.configured) {
    return c.json(
      {
        error: {
          message:
            "Admin secret is not configured yet. Complete setup from /admin/setup first.",
          type: "setup_required",
        },
      },
      428,
    )
  }

  if (!isSameOriginAdminRequest(c)) {
    return c.json(
      {
        error: {
          message: "Forbidden: Cross-origin admin login request rejected",
          type: "forbidden",
        },
      },
      403,
    )
  }

  const rateLimitState = checkAdminLoginRateLimit(c)
  if (rateLimitState.limited) {
    c.header("Retry-After", String(rateLimitState.retryAfterSeconds))
    return c.json(
      {
        error: {
          message:
            "Too many failed login attempts. Please wait before trying again.",
          type: "rate_limit_error",
        },
      },
      429,
    )
  }

  const body = await c.req
    .json<AdminLoginRequestBody>()
    .catch(() => ({}) as AdminLoginRequestBody)
  const validation = validateAdminSecret(body.secret ?? "")
  if (!validation.valid) {
    recordAdminLoginFailure(c)
    return c.json(
      {
        error: {
          message: "Invalid management secret",
          type: "authentication_error",
        },
      },
      401,
    )
  }

  const verified = await verifyAdminSecret(validation.normalizedSecret)
  if (!verified) {
    recordAdminLoginFailure(c)
    return c.json(
      {
        error: {
          message: "Invalid management secret",
          type: "authentication_error",
        },
      },
      401,
    )
  }

  clearAdminLoginFailures(c)
  const sessionPayload = await createAdminSession(c)

  return c.json({
    success: true,
    expiresAt:
      sessionPayload ? new Date(sessionPayload.exp * 1000).toISOString() : null,
  })
})

adminApiRoutes.post("/api/session/logout", async (c) => {
  const sessionState = await getAdminSessionState(c)
  revokeAdminSession(sessionState.payload)
  clearAdminSession(c)
  return c.json({ success: true })
})

adminApiRoutes.post("/api/setup", async (c) => {
  const adminStatus = getAdminAuthStatus(await getAdminSessionState(c))
  if (adminStatus.configured && !adminStatus.secretManagedInApp) {
    return c.json(
      {
        error: {
          message:
            "Admin secret is managed by environment variables and cannot be changed from the web UI.",
          type: "forbidden",
        },
      },
      403,
    )
  }

  if (!isSameOriginAdminRequest(c)) {
    return c.json(
      {
        error: {
          message: "Forbidden: Cross-origin admin setup request rejected",
          type: "forbidden",
        },
      },
      403,
    )
  }

  const body = await c.req
    .json<AdminSetupRequestBody>()
    .catch(() => ({}) as AdminSetupRequestBody)
  const validation = validateAdminSecret(body.secret ?? "")
  if (!validation.valid) {
    return c.json(
      {
        error: {
          message: validation.message ?? "Invalid admin secret",
          type: "validation_error",
        },
      },
      400,
    )
  }

  if (body.confirmSecret?.trim() !== validation.normalizedSecret) {
    return c.json(
      {
        error: {
          message: "The confirmation secret does not match",
          type: "validation_error",
        },
      },
      400,
    )
  }

  if (adminStatus.configured && !canManageAdminSecretInApp()) {
    return c.json(
      {
        error: {
          message:
            "Admin secret is managed by environment variables and cannot be changed from the web UI.",
          type: "forbidden",
        },
      },
      403,
    )
  }

  await saveAdminSecret(validation.normalizedSecret)
  const sessionPayload = await createAdminSession(c)

  return c.json({
    success: true,
    expiresAt:
      sessionPayload ? new Date(sessionPayload.exp * 1000).toISOString() : null,
  })
})

// Get all accounts
adminApiRoutes.get("/api/accounts", async (c) => {
  const data = await getAccounts()

  // Return accounts without tokens for security
  const safeAccounts: Array<{
    id: string
    login: string
    avatarUrl: string
    accountType: "individual" | "business" | "enterprise"
    createdAt: string
    isActive: boolean
    usage: AccountUsage
  }> = []

  for (let index = 0; index < data.accounts.length; index += 5) {
    const chunk = data.accounts.slice(index, index + 5)
    const chunkSafeAccounts = await Promise.all(
      chunk.map(async (account) => ({
        id: account.id,
        login: account.login,
        avatarUrl: account.avatarUrl,
        accountType: account.accountType,
        createdAt: account.createdAt,
        isActive: account.id === data.activeAccountId,
        usage: await getAccountUsage(account),
      })),
    )

    safeAccounts.push(...chunkSafeAccounts)
  }

  return c.json({
    activeAccountId: data.activeAccountId,
    accounts: safeAccounts,
  })
})

// Get current active account
adminApiRoutes.get("/api/accounts/active", async (c) => {
  const account = await getActiveAccount()

  if (!account) {
    return c.json({ account: null })
  }

  return c.json({
    account: {
      id: account.id,
      login: account.login,
      avatarUrl: account.avatarUrl,
      accountType: account.accountType,
      createdAt: account.createdAt,
    },
  })
})

// Reorder accounts
adminApiRoutes.put("/api/accounts/reorder", async (c) => {
  const body = await c.req.json<ReorderAccountsRequestBody>()

  if (
    !Array.isArray(body.accountIds)
    || body.accountIds.some((accountId) => typeof accountId !== "string")
  ) {
    return c.json(
      {
        error: {
          message: "accountIds must be an array of strings",
          type: "validation_error",
        },
      },
      400,
    )
  }

  const reordered = await reorderAccounts(body.accountIds)
  if (!reordered) {
    return c.json(
      {
        error: {
          message: "Invalid account order",
          type: "validation_error",
        },
      },
      400,
    )
  }

  return c.json({ success: true })
})

// Switch to a different account
adminApiRoutes.post("/api/accounts/:id/activate", async (c) => {
  const accountId = c.req.param("id")

  const account = await getAccountById(accountId)

  if (!account) {
    return c.json(
      {
        error: {
          message: "Account not found",
          type: "not_found",
        },
      },
      404,
    )
  }

  try {
    const candidateContext = await runtimeManager.prepareAccountContext(account)
    await setActiveAccount(accountId)
    runtimeManager.commitActiveContext(candidateContext)
  } catch {
    return c.json(
      {
        error: {
          message: "Failed to prepare runtime for the selected account",
          type: "token_error",
        },
      },
      500,
    )
  }

  return c.json({
    success: true,
    account: {
      id: account.id,
      login: account.login,
      avatarUrl: account.avatarUrl,
      accountType: account.accountType,
    },
  })
})

// Delete an account
adminApiRoutes.delete("/api/accounts/:id", async (c) => {
  const accountId = c.req.param("id")
  const accountsData = await getAccounts()
  const isRemovingActiveAccount = accountsData.activeAccountId === accountId
  const fallbackAccount =
    isRemovingActiveAccount ?
      (accountsData.accounts.find((account) => account.id !== accountId)
      ?? null)
    : null
  let fallbackContext = null
  if (fallbackAccount) {
    try {
      fallbackContext =
        await runtimeManager.prepareAccountContext(fallbackAccount)
    } catch {
      return c.json(
        {
          error: {
            message: "Failed to prepare runtime for the fallback account",
            type: "token_error",
          },
        },
        500,
      )
    }
  }

  const removed = await removeAccount(accountId)

  if (!removed) {
    return c.json(
      {
        error: {
          message: "Account not found",
          type: "not_found",
        },
      },
      404,
    )
  }

  runtimeManager.clearAccount(accountId)

  if (fallbackContext) {
    runtimeManager.commitActiveContext(fallbackContext)
  } else if (isRemovingActiveAccount) {
    runtimeManager.clearActiveContext()
  }

  return c.json({ success: true })
})

adminApiRoutes.get("/api/account-selection", async (c) => {
  return c.json(await getAccountSelectionResponse())
})

adminApiRoutes.put("/api/account-selection", async (c) => {
  const body = await c.req.json<AccountSelectionRequestBody>()
  const accountsData = await getAccounts()
  const result = resolveAccountSelectionBody(c, body, accountsData.accounts)

  if (result instanceof Response) {
    return result
  }

  await updateConfig((config) => ({
    ...config,
    accountSelection: normalizeAccountSelectionConfig(
      result.accountSelection,
      config.accounts ?? [],
    ),
  }))

  return c.json({
    success: true,
    ...(await getAccountSelectionResponse()),
  })
})

// Initiate device code flow for adding new account
adminApiRoutes.post("/api/auth/device-code", async (c) => {
  try {
    const response = await getDeviceCode()

    return c.json({
      deviceCode: response.device_code,
      userCode: response.user_code,
      verificationUri: response.verification_uri,
      expiresIn: response.expires_in,
      interval: response.interval,
    })
  } catch (error) {
    consola.error("[AdminAuth] Failed to get device code:", error)
    const message =
      error instanceof Error ?
        `Failed to get device code: ${error.message}`
      : "Failed to get device code"

    return c.json(
      {
        error: {
          message,
          type: "auth_error",
        },
      },
      500,
    )
  }
})

interface PollRequestBody {
  deviceCode: string
  interval: number
  accountType?: string
}

type CreateAccountResult =
  | { success: true; account: Account }
  | { success: false; error: string }

/**
 * Create and save account after successful authorization
 */
async function createAccountFromToken(
  token: string,
  accountType: string,
): Promise<CreateAccountResult> {
  let user
  try {
    user = await getGitHubUser(token)
  } catch {
    return { success: false, error: "Failed to get user info" }
  }

  const resolvedAccountType =
    accountType === "business" || accountType === "enterprise" ?
      accountType
    : "individual"

  const account: Account = {
    id: user.id.toString(),
    login: user.login,
    avatarUrl: user.avatar_url,
    token,
    accountType: resolvedAccountType,
    createdAt: new Date().toISOString(),
  }

  const accountsData = await getAccounts()
  const shouldActivateAccount = !accountsData.activeAccountId
  let candidateContext = null
  if (shouldActivateAccount) {
    try {
      candidateContext = await runtimeManager.prepareAccountContext(account)
    } catch {
      return {
        success: false,
        error: "Failed to prepare runtime for the first account",
      }
    }
  }

  await addAccount(account, {
    activateIfNone: false,
  })

  if (candidateContext) {
    await setActiveAccount(account.id)
    runtimeManager.commitActiveContext(candidateContext)
  }

  return { success: true, account }
}

// Poll for access token after user authorizes

adminApiRoutes.post("/api/auth/poll", async (c) => {
  const body = await c.req.json<PollRequestBody>()

  if (!body.deviceCode) {
    return c.json(
      {
        error: { message: "deviceCode is required", type: "validation_error" },
      },
      400,
    )
  }

  const result = await pollAccessTokenOnce(body.deviceCode)

  if (result.status === "pending") {
    return c.json({ pending: true, message: "Waiting for user authorization" })
  }

  if (result.status === "slow_down") {
    return c.json({
      pending: true,
      slowDown: true,
      interval: result.interval,
      message: "Rate limited, please slow down",
    })
  }

  if (result.status === "expired") {
    return c.json(
      {
        error: {
          message: "Device code expired. Please start over.",
          type: "expired",
        },
      },
      400,
    )
  }

  if (result.status === "denied") {
    return c.json(
      {
        error: { message: "Authorization was denied by user.", type: "denied" },
      },
      400,
    )
  }

  if (result.status === "error") {
    return c.json({ error: { message: result.error, type: "auth_error" } }, 500)
  }

  const accountResult = await createAccountFromToken(
    result.token,
    body.accountType ?? "individual",
  )

  if (!accountResult.success) {
    return c.json(
      { error: { message: accountResult.error, type: "auth_error" } },
      500,
    )
  }

  return c.json({
    success: true,
    account: {
      id: accountResult.account.id,
      login: accountResult.account.login,
      avatarUrl: accountResult.account.avatarUrl,
      accountType: accountResult.account.accountType,
    },
  })
})

// Get current auth status
adminApiRoutes.get("/api/auth/status", async (c) => {
  const activeAccount = await getActiveAccount()
  const activeContext = runtimeManager.getActiveContext()

  return c.json({
    authenticated:
      activeContext ? copilotTokenManager.hasValidToken(activeContext) : false,
    hasAccounts: Boolean(activeAccount),
    activeAccount:
      activeAccount ?
        {
          id: activeAccount.id,
          login: activeAccount.login,
          avatarUrl: activeAccount.avatarUrl,
          accountType: activeAccount.accountType,
        }
      : null,
  })
})

adminApiRoutes.get("/api/usage-logs", (c) => {
  const limit = parseUsageLogsLimit(c.req.query("limit"))
  if (limit === null) {
    return c.json(
      {
        error: {
          message: '"limit" must be a positive integer',
          type: "validation_error",
        },
      },
      400,
    )
  }

  const source = normalizeUsageLogSourceQuery(c.req.query("source"))
  if (source === null) {
    return c.json(
      {
        error: {
          message: '"source" must be one of: all, request',
          type: "validation_error",
        },
      },
      400,
    )
  }

  const endpoint = normalizeUsageLogEndpointQuery(c.req.query("endpoint"))

  const rawCursor = c.req.query("cursor")
  const cursor = decodeUsageLogsCursor(rawCursor)
  if (rawCursor && cursor === null) {
    return c.json(
      {
        error: {
          message: '"cursor" is invalid',
          type: "validation_error",
        },
      },
      400,
    )
  }

  const activeAccountId = getConfig().activeAccountId ?? null
  const result = listUsageLogs({
    limit,
    accountId: activeAccountId,
    source,
    endpoint,
    cursor,
  })
  const endpoints = listUsageLogEndpoints({
    accountId: activeAccountId,
    source,
  })

  return c.json({
    logs: result.logs,
    pagination: {
      limit,
      hasMore: result.hasMore,
      nextCursor: encodeUsageLogsCursor(result.nextCursor),
      source,
      endpoint,
      endpoints,
    },
  })
})

adminApiRoutes.post("/api/usage-logs/clear", (c) => {
  const activeAccountId = getConfig().activeAccountId ?? null
  const deletedCount = clearUsageLogs(activeAccountId)

  return c.json({
    success: true,
    deletedCount,
    activeAccountId,
  })
})

adminApiRoutes.post("/api/usage-logs/clear-all", (c) => {
  const deletedCount = clearAllUsageLogs()

  return c.json({
    success: true,
    deletedCount,
  })
})

// Model Mapping API
adminApiRoutes.get("/api/model-mappings", (c) => {
  const config = getConfig()
  return c.json({ modelMapping: config.modelMapping ?? {} })
})

// Premium model multipliers API
adminApiRoutes.get("/api/premium-multipliers", async (c) => {
  const snapshot = await getPremiumModelConfigSnapshot()
  return c.json(snapshot)
})

adminApiRoutes.put("/api/premium-multipliers/:model", async (c) => {
  const modelId = c.req.param("model")
  const body = await c.req.json<{ multiplier?: number }>()

  if (
    typeof body.multiplier !== "number"
    || !Number.isFinite(body.multiplier)
    || body.multiplier < 0
  ) {
    return c.json(
      {
        error: {
          message: '"multiplier" must be a number greater than or equal to 0',
          type: "validation_error",
        },
      },
      400,
    )
  }

  if (!(await isKnownModel(modelId))) {
    return c.json(
      {
        error: {
          message: `Unknown model: ${modelId}`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  const config = getConfig()
  const premiumModelMultipliers =
    config.premiumModelMultipliers ? { ...config.premiumModelMultipliers } : {}
  premiumModelMultipliers[modelId] = body.multiplier

  await updateConfig((config) => ({
    ...config,
    premiumModelMultipliers,
  }))

  return c.json({ success: true, model: modelId, multiplier: body.multiplier })
})

adminApiRoutes.delete("/api/premium-multipliers/:model", async (c) => {
  const modelId = c.req.param("model")

  if (!(await isKnownModel(modelId))) {
    return c.json(
      {
        error: {
          message: `Unknown model: ${modelId}`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  const config = getConfig()
  const currentMultipliers =
    config.premiumModelMultipliers ? { ...config.premiumModelMultipliers } : {}
  const { [modelId]: _removed, ...premiumModelMultipliers } = currentMultipliers

  await updateConfig((config) => ({
    ...config,
    premiumModelMultipliers,
  }))

  return c.json({ success: true, model: modelId })
})

adminApiRoutes.put("/api/reasoning-efforts/:model", async (c) => {
  const modelId = c.req.param("model")
  const body = await c.req.json<ModelReasoningEffortRequestBody>()

  if (!(await isKnownModel(modelId))) {
    return c.json(
      {
        error: {
          message: `Unknown model: ${modelId}`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  // 获取模型支持的推理等级列表
  const model = state.models?.data.find((m) => m.id === modelId)
  const supportedEfforts = model ? getModelSupportedReasoningEfforts(model) : []

  if (supportedEfforts.length === 0) {
    return c.json(
      {
        error: {
          message: `Model ${modelId} does not support reasoning effort configuration`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  if (!body.effort || !isValidReasoningEffort(body.effort)) {
    return c.json(
      {
        error: {
          message: `"effort" must be a valid reasoning effort value`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  // 检查模型是否支持该推理等级
  if (!supportedEfforts.includes(body.effort)) {
    return c.json(
      {
        error: {
          message: `Model ${modelId} does not support reasoning effort "${body.effort}". Supported values: ${supportedEfforts.join(", ")}`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  const config = getConfig()
  const modelReasoningEfforts =
    config.modelReasoningEfforts ? { ...config.modelReasoningEfforts } : {}
  modelReasoningEfforts[modelId] = body.effort

  await updateConfig((config) => ({
    ...config,
    modelReasoningEfforts,
  }))

  return c.json({
    success: true,
    model: modelId,
    effort: body.effort,
  })
})

adminApiRoutes.put("/api/model-visibility/:model", async (c) => {
  const modelId = c.req.param("model")
  const body = await c.req.json<ModelVisibilityRequestBody>()

  if (typeof body.hidden !== "boolean") {
    return c.json(
      {
        error: {
          message: '"hidden" must be a boolean',
          type: "validation_error",
        },
      },
      400,
    )
  }

  if (!(await isKnownModel(modelId))) {
    return c.json(
      {
        error: {
          message: `Unknown model: ${modelId}`,
          type: "validation_error",
        },
      },
      400,
    )
  }

  const config = getConfig()
  const hiddenSet = new Set(normalizeStringList(config.hiddenModels))

  if (body.hidden) {
    hiddenSet.add(modelId)
  } else {
    hiddenSet.delete(modelId)
  }

  const hiddenModels = Array.from(hiddenSet)

  await updateConfig((config) => ({
    ...config,
    hiddenModels,
  }))

  return c.json({
    success: true,
    model: modelId,
    hidden: body.hidden,
    hiddenModels,
  })
})

adminApiRoutes.get("/api/settings", (c) => {
  return c.json(getAdminSettingsResponse(getConfig()))
})

adminApiRoutes.put("/api/settings", async (c) => {
  const body = await c.req.json<AdminSettingsRequestBody>()
  const config = getConfig()
  const settings = validateAdminSettings(c, body, config)

  if (settings instanceof Response) {
    return settings
  }

  await updateAdminSettings(settings)
  syncRateLimitState(settings.rateLimitSeconds, settings.rateLimitWait)

  return createAdminSettingsSuccessResponse(c, settings)
})

adminApiRoutes.get("/api/models", async (c) => {
  try {
    if (!state.models) {
      await cacheModels()
    }

    const models = state.models?.data.map((model) => ({
      id: model.id,
      object: "model",
      type: "model",
      created: 0,
      created_at: new Date(0).toISOString(),
      owned_by: model.vendor,
      display_name: model.name,
    }))

    return c.json({
      object: "list",
      data: models,
      has_more: false,
    })
  } catch (error) {
    return c.json(
      {
        error: {
          message: `Failed to load models: ${String(error)}`,
          type: "server_error",
        },
      },
      500,
    )
  }
})

adminApiRoutes.get("/api/usage-summary", async (c) => {
  try {
    const usage = await getCopilotUsage()
    return c.json(usage)
  } catch (error) {
    return c.json(
      {
        error: {
          message: `Failed to fetch usage summary: ${String(error)}`,
          type: "server_error",
        },
      },
      500,
    )
  }
})

adminApiRoutes.put("/api/model-mappings/:from", async (c) => {
  const from = c.req.param("from")
  const body = await c.req.json<{ to: string }>()

  if (!body.to || typeof body.to !== "string") {
    return c.json(
      {
        error: { message: '"to" field is required', type: "validation_error" },
      },
      400,
    )
  }

  if (isHiddenModelBlockedByPolicy(body.to)) {
    return c.json(buildHiddenModelDisabledValidationError(body.to), 400)
  }

  const config = getConfig()
  const modelMapping = { ...config.modelMapping, [from]: body.to }
  await updateConfig((config) => ({
    ...config,
    modelMapping,
  }))
  return c.json({ success: true, from, to: body.to })
})

adminApiRoutes.delete("/api/model-mappings/:from", async (c) => {
  const from = c.req.param("from")
  const config = getConfig()

  if (!config.modelMapping || !(from in config.modelMapping)) {
    return c.json(
      { error: { message: "Mapping not found", type: "not_found" } },
      404,
    )
  }

  const { [from]: _removed, ...rest } = config.modelMapping
  await updateConfig((config) => ({
    ...config,
    modelMapping: rest,
  }))
  return c.json({ success: true })
})
