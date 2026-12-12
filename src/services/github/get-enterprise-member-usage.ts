import consola from "consola"

import { readUpstreamUsage, type UpstreamUsage } from "~/lib/upstream-usage"

import {
  type EnterpriseSeat,
  type EnterpriseSummary,
  EnterpriseApiError,
  enterprisePath,
  getEnterpriseJson,
  getEnterprises,
  isPermissionError,
  listEnterpriseSeats,
} from "./enterprise-api"

const REPORT_TIMEOUT_MS = 30_000
const MAX_USER_CREDIT_LOOKUPS = 100
const USER_CREDIT_CONCURRENCY = 4
const RECENT_REQUEST_LIMIT = 25
const NANO_AIU_PER_CREDIT = 1e9

export type SectionStatus =
  | "ok"
  | "not_ready"
  | "permission_required"
  | "unavailable"

export interface ModelCredits {
  model: string
  credits: number
}

export interface MemberMetrics {
  aiCreditsUsed: number
  interactions: number
  codeGenerations: number
  codeAcceptances: number
  locAdded: number
  locDeleted: number
  /** Surfaces the member used, e.g. "chat", "agent", "cli" */
  features: Array<string>
}

export interface EnterpriseMember {
  id: number
  login: string
  avatarUrl: string | null
  planType: string
  team: string | null
  seatCreatedAt: string | null
  pendingCancellationDate: string | null
  lastActivityAt: string | null
  lastActivityEditor: string | null
  /** AI credits used this month; null = could not be read */
  creditsUsed: number | null
  topModels: Array<ModelCredits>
  /** 28-day activity from the usage metrics report */
  metrics: MemberMetrics | null
}

export interface RecentRequest {
  timestamp: string
  login: string
  endpoint: string
  model: string | null
  credits: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
}

export interface EnterpriseDailyActivity {
  day: string
  activeUsers: number
  interactions: number
  codeGenerations: number
  codeAcceptances: number
}

export interface EnterpriseUsageDetail {
  slug: string
  name: string
  period: { year: number; month: number }
  seatCount: number
  activeThisMonth: number
  creditsUsed: number
  billedCredits: number
  models: Array<ModelCredits>
  members: Array<EnterpriseMember>
  metrics: {
    status: SectionStatus
    startDay: string | null
    endDay: string | null
    daily: Array<EnterpriseDailyActivity>
  }
  recentRequests: {
    status: SectionStatus
    items: Array<RecentRequest>
  }
}

export type EnterpriseUsage =
  | {
      status: "ok"
      generatedAt: string
      stale: boolean
      enterprises: Array<EnterpriseUsageDetail>
    }
  | { status: "permission_required" | "unavailable" | "not_configured" }

interface UsageItem {
  grossQuantity?: number
  model?: string
  netQuantity?: number
}

interface ReportLinks {
  download_links?: Array<string>
  report_end_day?: string
  report_start_day?: string
}

type ReportRecord = Record<string, unknown>

const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0

function sumByModel(items: Array<UsageItem>): Array<ModelCredits> {
  const byModel = new Map<string, number>()
  for (const item of items) {
    const model = item.model?.trim() || "unknown"
    byModel.set(model, (byModel.get(model) ?? 0) + num(item.grossQuantity))
  }
  return [...byModel]
    .map(([model, credits]) => ({ model, credits }))
    .filter((entry) => entry.credits > 0)
    .sort((a, b) => b.credits - a.credits)
}

const sumCredits = (models: Array<ModelCredits>): number =>
  models.reduce((sum, entry) => sum + entry.credits, 0)

const FEATURE_FLAGS: Array<[string, string]> = [
  ["used_chat", "chat"],
  ["used_agent", "agent"],
  ["used_cli", "cli"],
  ["used_copilot_cloud_agent", "cloud_agent"],
  ["used_copilot_code_review_active", "code_review"],
  ["used_copilot_app", "app"],
  ["used_vscode_agent", "vscode_agent"],
]

/**
 * Per-user reports may contain one record per user or one per user per day,
 * so records are summed by login.
 */
export function summarizeUserMetrics(
  records: Array<ReportRecord>,
): Map<string, MemberMetrics> {
  const result = new Map<string, MemberMetrics>()
  for (const record of records) {
    const login =
      typeof record.user_login === "string" ?
        record.user_login.toLowerCase()
      : null
    if (!login) continue
    const current = result.get(login) ?? {
      aiCreditsUsed: 0,
      interactions: 0,
      codeGenerations: 0,
      codeAcceptances: 0,
      locAdded: 0,
      locDeleted: 0,
      features: [],
    }
    current.aiCreditsUsed += num(record.ai_credits_used)
    current.interactions += num(record.user_initiated_interaction_count)
    current.codeGenerations += num(record.code_generation_activity_count)
    current.codeAcceptances += num(record.code_acceptance_activity_count)
    current.locAdded += num(record.loc_added_sum)
    current.locDeleted += num(record.loc_deleted_sum)
    for (const [field, feature] of FEATURE_FLAGS) {
      if (record[field] === true && !current.features.includes(feature)) {
        current.features.push(feature)
      }
    }
    result.set(login, current)
  }
  return result
}

export function summarizeEnterpriseDaily(
  records: Array<ReportRecord>,
): Array<EnterpriseDailyActivity> {
  const days = records.flatMap((record) =>
    Array.isArray(record.day_totals) ?
      (record.day_totals as Array<ReportRecord>)
    : [record],
  )
  return days
    .filter((day) => typeof day.day === "string")
    .map((day) => ({
      day: day.day as string,
      activeUsers: num(day.daily_active_users),
      interactions: num(day.user_initiated_interaction_count),
      codeGenerations: num(day.code_generation_activity_count),
      codeAcceptances: num(day.code_acceptance_activity_count),
    }))
    .sort((a, b) => a.day.localeCompare(b.day))
}

interface CopilotUsageBlock {
  token_details?: Array<{
    model?: string
    token_count?: number
    token_type?: string
  }>
  total_nano_aiu?: number
}

function findUsageBlock(value: unknown): CopilotUsageBlock | null {
  if (!value || typeof value !== "object") return null
  const payload = value as {
    copilot_usage?: CopilotUsageBlock
    response?: { copilot_usage?: CopilotUsageBlock }
    message?: { copilot_usage?: CopilotUsageBlock }
  }
  return (
    payload.copilot_usage
    ?? payload.response?.copilot_usage
    ?? payload.message?.copilot_usage
    ?? null
  )
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Response bodies of usage records are the raw (often SSE) model responses;
 * only the billing block GitHub appends is read, never the content.
 */
export function parseUsageRecordBody(
  body: string,
): Omit<RecentRequest, "endpoint" | "login" | "timestamp"> {
  const payloads =
    body.trimStart().startsWith("{") ?
      [parseJson(body)]
    : body
        .split("\n")
        .filter((line) => line.startsWith("data: {"))
        .map((line) => parseJson(line.slice(6)))

  let usage: CopilotUsageBlock | null = null
  const measured: UpstreamUsage = {
    nanoAiu: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  }
  let model: string | null = null
  for (const payload of payloads) {
    usage = findUsageBlock(payload) ?? usage
    const next = readUpstreamUsage(payload)
    for (const key of Object.keys(next) as Array<keyof UpstreamUsage>) {
      if (next[key] !== null) measured[key] = next[key] ?? measured[key]
    }
    const payloadModel = (payload as { model?: unknown } | null)?.model
    if (typeof payloadModel === "string" && payloadModel) model = payloadModel
  }

  for (const detail of usage?.token_details ?? []) {
    if (detail.model) model = detail.model
  }

  return {
    model,
    credits:
      typeof usage?.total_nano_aiu === "number" ?
        usage.total_nano_aiu / NANO_AIU_PER_CREDIT
      : null,
    inputTokens: measured.inputTokens,
    outputTokens: measured.outputTokens,
    cacheReadTokens: measured.cacheReadTokens,
    cacheWriteTokens: measured.cacheWriteTokens,
  }
}

const sectionStatusOf = (error: unknown): SectionStatus => {
  if (error instanceof EnterpriseApiError && error.status === 404) {
    return "not_ready"
  }
  return isPermissionError(error) ? "permission_required" : "unavailable"
}

const isRecord = (value: unknown): value is ReportRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)

async function downloadReport(url: string): Promise<Array<ReportRecord>> {
  // Signed blob URLs reject GitHub credentials, so no auth header is sent.
  const response = await fetch(url, {
    signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new EnterpriseApiError(
      `Report download returned ${response.status}`,
      response.status,
    )
  }
  const text = (await response.text()).trim()
  if (text.startsWith("[")) {
    const parsed = parseJson(text)
    return Array.isArray(parsed) ?
        parsed.filter((record) => isRecord(record))
      : []
  }
  return text
    .split("\n")
    .map((line) => parseJson(line))
    .filter((record) => isRecord(record))
}

async function getReport(
  path: string,
  githubToken: string,
): Promise<{
  records: Array<ReportRecord>
  startDay: string | null
  endDay: string | null
}> {
  const { data } = await getEnterpriseJson<ReportLinks>(path, githubToken)
  const files = await Promise.all(
    (data.download_links ?? []).map((link) => downloadReport(link)),
  )
  return {
    records: files.flat(),
    startDay: data.report_start_day ?? null,
    endDay: data.report_end_day ?? null,
  }
}

async function mapWithConcurrency<T, R>(
  items: Array<T>,
  limit: number,
  task: (item: T) => Promise<R>,
): Promise<Array<R>> {
  const results: Array<R> = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index])
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  )
  return results
}

const isActiveSince = (seat: EnterpriseSeat, since: number): boolean =>
  typeof seat.last_activity_at === "string"
  && Date.parse(seat.last_activity_at) >= since

async function getMemberCredits({
  basePath,
  githubToken,
  monthStart,
  query,
  seats,
}: {
  basePath: string
  githubToken: string
  monthStart: number
  query: string
  seats: Array<EnterpriseSeat>
}): Promise<Map<number, Array<ModelCredits> | null>> {
  // Query recently active members; an unread billing total stays unknown.
  const active = seats
    .filter((seat) => isActiveSince(seat, monthStart))
    .slice(0, MAX_USER_CREDIT_LOOKUPS)
  const lookups = await mapWithConcurrency(
    active,
    USER_CREDIT_CONCURRENCY,
    async (seat) => {
      try {
        const { data } = await getEnterpriseJson<{
          usageItems?: Array<UsageItem>
        }>(
          `${basePath}/settings/billing/ai_credit/usage?${query}&user=${encodeURIComponent(seat.assignee.login)}`,
          githubToken,
        )
        return sumByModel(data.usageItems ?? [])
      } catch {
        return null
      }
    },
  )
  const result = new Map<number, Array<ModelCredits> | null>()
  for (const seat of seats) {
    result.set(seat.assignee.id, null)
  }
  for (const [index, seat] of active.entries()) {
    result.set(seat.assignee.id, lookups[index] ?? null)
  }
  return result
}

async function getRecentRequests(
  basePath: string,
  logins: Map<number, string>,
  githubToken: string,
): Promise<EnterpriseUsageDetail["recentRequests"]> {
  try {
    const phrase = encodeURIComponent("type:response")
    const { data } = await getEnterpriseJson<
      Array<{
        "@timestamp"?: number
        body?: string
        endpoint?: string
        user_id?: number
      }>
    >(
      `${basePath}/copilot/usage-records?per_page=${RECENT_REQUEST_LIMIT}&phrase=${phrase}`,
      githubToken,
    )
    return {
      status: "ok",
      items: data.map((record) => ({
        timestamp: new Date(num(record["@timestamp"])).toISOString(),
        login: logins.get(num(record.user_id)) ?? String(record.user_id ?? ""),
        endpoint: record.endpoint ?? "",
        ...parseUsageRecordBody(record.body ?? ""),
      })),
    }
  } catch (error) {
    return { status: sectionStatusOf(error), items: [] }
  }
}

async function getMetricsSection(
  basePath: string,
  githubToken: string,
): Promise<{
  section: EnterpriseUsageDetail["metrics"]
  users: Map<string, MemberMetrics>
}> {
  const [users, enterprise] = await Promise.allSettled([
    getReport(
      `${basePath}/copilot/metrics/reports/users-28-day/latest`,
      githubToken,
    ),
    getReport(
      `${basePath}/copilot/metrics/reports/enterprise-28-day/latest`,
      githubToken,
    ),
  ])
  if (users.status === "rejected") {
    return {
      section: {
        status: sectionStatusOf(users.reason),
        startDay: null,
        endDay: null,
        daily: [],
      },
      users: new Map(),
    }
  }
  return {
    section: {
      status: "ok",
      startDay: users.value.startDay,
      endDay: users.value.endDay,
      daily:
        enterprise.status === "fulfilled" ?
          summarizeEnterpriseDaily(enterprise.value.records)
        : [],
    },
    users: summarizeUserMetrics(users.value.records),
  }
}

const toMember = (
  seat: EnterpriseSeat,
  credits: Array<ModelCredits> | null | undefined,
  metrics: MemberMetrics | undefined,
): EnterpriseMember => ({
  id: seat.assignee.id,
  login: seat.assignee.login,
  avatarUrl: seat.assignee.avatar_url ?? null,
  planType: seat.plan_type,
  team: seat.assigning_team?.name ?? null,
  seatCreatedAt: seat.created_at ?? null,
  pendingCancellationDate: seat.pending_cancellation_date ?? null,
  lastActivityAt: seat.last_activity_at ?? null,
  lastActivityEditor: seat.last_activity_editor ?? null,
  creditsUsed: credits ? sumCredits(credits) : null,
  topModels: credits?.slice(0, 3) ?? [],
  metrics: metrics ?? null,
})

/**
 * GitHub's unfiltered enterprise aggregate can lag behind the per-user
 * queries by hours, so whichever source has seen more usage wins.
 */
function pickFresherModels(
  aggregate: Array<ModelCredits>,
  memberEntries: Array<ModelCredits>,
): Array<ModelCredits> {
  const fromMembers = sumByModel(
    memberEntries.map((entry) => ({
      grossQuantity: entry.credits,
      model: entry.model,
    })),
  )
  return sumCredits(fromMembers) > sumCredits(aggregate) ?
      fromMembers
    : aggregate
}

const compareMembers = (a: EnterpriseMember, b: EnterpriseMember): number =>
  (b.creditsUsed ?? -1) - (a.creditsUsed ?? -1)
  || (b.lastActivityAt ?? "").localeCompare(a.lastActivityAt ?? "")
  || a.login.localeCompare(b.login)

async function getEnterpriseDetail(
  enterprise: EnterpriseSummary,
  githubToken: string,
  now: Date,
): Promise<EnterpriseUsageDetail> {
  const basePath = enterprisePath(enterprise.slug)
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() + 1
  const query = `year=${year}&month=${month}`
  const monthStart = Date.UTC(year, month - 1, 1)

  const [seats, usage] = await Promise.all([
    listEnterpriseSeats(enterprise.slug, githubToken),
    getEnterpriseJson<{ usageItems?: Array<UsageItem> }>(
      `${basePath}/settings/billing/ai_credit/usage?${query}`,
      githubToken,
    ),
  ])
  const logins = new Map(
    seats.map((seat) => [seat.assignee.id, seat.assignee.login]),
  )
  const [credits, metrics, recentRequests] = await Promise.all([
    getMemberCredits({ basePath, githubToken, monthStart, query, seats }),
    getMetricsSection(basePath, githubToken),
    getRecentRequests(basePath, logins, githubToken),
  ])

  const usageItems = usage.data.usageItems ?? []
  const models = pickFresherModels(
    sumByModel(usageItems),
    [...credits.values()].flatMap((entries) => entries ?? []),
  )
  const members = seats
    .map((seat) =>
      toMember(
        seat,
        credits.get(seat.assignee.id),
        metrics.users.get(seat.assignee.login.toLowerCase()),
      ),
    )
    .sort(compareMembers)

  return {
    slug: enterprise.slug,
    name: enterprise.name,
    period: { year, month },
    seatCount: seats.length,
    activeThisMonth: seats.filter((seat) => isActiveSince(seat, monthStart))
      .length,
    creditsUsed: sumCredits(models),
    billedCredits: usageItems.reduce(
      (sum, item) => sum + num(item.netQuantity),
      0,
    ),
    models,
    members,
    metrics: metrics.section,
    recentRequests,
  }
}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))

async function fetchEnterpriseUsage(
  githubTokens: Array<string>,
): Promise<EnterpriseUsage> {
  const now = new Date()
  const seen = new Set<string>()
  const enterprises = new Array<EnterpriseUsageDetail>()
  let permissionFailures = 0
  let firstError: Error | null = null

  for (const githubToken of githubTokens) {
    try {
      const visible = (await getEnterprises(githubToken)).filter(
        (enterprise) => !seen.has(enterprise.slug),
      )
      for (const enterprise of visible) seen.add(enterprise.slug)
      const results = await Promise.allSettled(
        visible.map((enterprise) =>
          getEnterpriseDetail(enterprise, githubToken, now),
        ),
      )
      for (const result of results) {
        if (result.status === "fulfilled") enterprises.push(result.value)
        else if (isPermissionError(result.reason)) permissionFailures += 1
        else firstError ??= toError(result.reason)
      }
    } catch (error) {
      if (isPermissionError(error)) permissionFailures += 1
      else firstError ??= toError(error)
    }
  }

  if (enterprises.length > 0) {
    return {
      status: "ok",
      generatedAt: now.toISOString(),
      stale: false,
      enterprises,
    }
  }
  if (firstError) {
    consola.warn(`Enterprise usage unavailable: ${firstError.message}`)
    return { status: "unavailable" }
  }
  return permissionFailures > 0 ?
      { status: "permission_required" }
    : {
        status: "ok",
        generatedAt: now.toISOString(),
        stale: false,
        enterprises,
      }
}

const CACHE_TTL_MS = 5 * 60_000
const FAILURE_CACHE_TTL_MS = 30_000
let cache: {
  key: string
  expiresAt: number
  promise: Promise<EnterpriseUsage>
} | null = null
let lastGood: {
  key: string
  value: EnterpriseUsage & { status: "ok" }
} | null = null

export function clearEnterpriseUsageCache(): void {
  cache = null
  lastGood = null
}

/**
 * Builds the per-member enterprise view. Reports and per-user billing calls
 * are slow, so results are cached for a few minutes and the last good result
 * is served while GitHub is failing.
 */
export async function getEnterpriseUsage(
  githubTokens: Array<string>,
  { refresh = false }: { refresh?: boolean } = {},
): Promise<EnterpriseUsage> {
  if (githubTokens.length === 0) return { status: "not_configured" }

  const key = githubTokens.join("\n")
  if (!refresh && cache?.key === key && cache.expiresAt > Date.now()) {
    return await cache.promise
  }

  const promise = fetchEnterpriseUsage(githubTokens).then((result) => {
    if (result.status === "ok") {
      lastGood = { key, value: result }
      return result
    }
    const fallback: EnterpriseUsage =
      result.status === "unavailable" && lastGood?.key === key ?
        { ...lastGood.value, stale: true }
      : result
    cache = {
      key,
      expiresAt: Date.now() + FAILURE_CACHE_TTL_MS,
      promise: Promise.resolve(fallback),
    }
    return fallback
  })
  cache = { key, expiresAt: Date.now() + CACHE_TTL_MS, promise }
  return await promise
}
