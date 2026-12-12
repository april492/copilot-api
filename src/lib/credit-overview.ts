import type { QuotaDetail } from "~/services/github/get-copilot-usage"
import type {
  EnterpriseCreditPool,
  EnterpriseCreditUsage,
} from "~/services/github/get-enterprise-credit-usage"

/**
 * Combines the three layers that can cap AI Credits usage:
 *   1. account   – the per-user quota/budget reported by copilot_internal
 *   2. included  – the enterprise's shared included-credit pool
 *   3. budget    – the enterprise AI credits budget for paid usage
 * `null` in any "available"/"remaining" field means "no cap".
 */

export type CreditLimitSource = "account" | "enterprise" | "none" | "unknown"

export interface CreditOverviewAccountInput {
  id: string
  login: string
  accountType: "individual" | "business" | "enterprise"
  isActive: boolean
  quota: {
    detail: QuotaDetail
    plan: string
    resetDate: string
  } | null
  enterprise: EnterpriseCreditUsage | { status: "not_applicable" }
}

export interface CreditOverviewPool {
  slug: string
  name: string
  resetDate: string
  seatCount: number
  includedEntitlement: number | null
  includedUsed: number
  includedRemaining: number | null
  additionalUsed: number
  budget: EnterpriseCreditPool["budget"]
  /** Paid credits still allowed by the budget; null = uncapped */
  additionalRemaining: number | null
  /** included remaining + paid remaining; null = uncapped */
  available: number | null
  accountIds: Array<string>
  /** Served from the last good result because GitHub is failing */
  stale: boolean
}

export interface CreditOverviewAccount {
  id: string
  login: string
  accountType: CreditOverviewAccountInput["accountType"]
  isActive: boolean
  status: "ok" | "error"
  plan: string | null
  resetDate: string | null
  /** AI credits this account consumed this month */
  used: number
  accountLimit: {
    entitlement: number
    remaining: number
  } | null
  overagePermitted: boolean
  enterpriseStatus:
    | "ok"
    | "permission_required"
    | "unavailable"
    | "not_applicable"
    | "none"
  poolSlugs: Array<string>
  /** Credits this account can still use; null = uncapped */
  available: number | null
  limitedBy: CreditLimitSource
}

export interface CreditOverview {
  resetDate: string | null
  accounts: Array<CreditOverviewAccount>
  pools: Array<CreditOverviewPool>
  total: {
    used: number
    /** Credits all accounts can still use together; null = uncapped */
    available: number | null
    /** Free credits left before anything is billed; null = unknown/uncapped */
    includedAvailable: number | null
    limitedBy: CreditLimitSource
    hasErrors: boolean
  }
}

const minNullable = (
  values: Array<number | null>,
): { value: number | null; index: number } => {
  let result: { value: number | null; index: number } = {
    value: null,
    index: -1,
  }
  for (const [index, value] of values.entries()) {
    if (value === null) continue
    if (result.value === null || value < result.value) {
      result = { value, index }
    }
  }
  return result
}

const sumNullable = (values: Array<number | null>): number | null =>
  values.includes(null) ? null : (
    values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
  )

function toPool(
  pool: EnterpriseCreditPool,
  stale: boolean,
): CreditOverviewPool {
  const includedRemaining =
    pool.entitlement === null ? null : Math.max(0, pool.entitlement - pool.used)
  let additionalRemaining: number | null = null
  if (pool.budget?.preventFurtherUsage) {
    additionalRemaining = Math.max(
      0,
      pool.budget.credits - pool.budget.consumedCredits,
    )
  }

  return {
    slug: pool.slug,
    name: pool.name,
    resetDate: pool.resetDate,
    seatCount: pool.seatCount,
    includedEntitlement: pool.entitlement,
    includedUsed: pool.used,
    includedRemaining,
    additionalUsed: pool.additionalUsed,
    budget: pool.budget,
    additionalRemaining,
    available:
      additionalRemaining === null || includedRemaining === null ?
        null
      : includedRemaining + additionalRemaining,
    accountIds: [],
    stale,
  }
}

function getEnterpriseStatus(
  enterprise: CreditOverviewAccountInput["enterprise"],
): CreditOverviewAccount["enterpriseStatus"] {
  if (enterprise.status !== "ok") return enterprise.status
  return enterprise.pools.length > 0 ? "ok" : "none"
}

function getAccountLimit(
  detail: QuotaDetail,
): CreditOverviewAccount["accountLimit"] {
  if (detail.unlimited) return null
  return {
    entitlement: Math.max(0, detail.entitlement),
    remaining: Math.max(0, detail.quota_remaining),
  }
}

function getAccountUsed(
  detail: QuotaDetail,
  accountLimit: CreditOverviewAccount["accountLimit"],
): number {
  if (typeof detail.credits_used === "number") {
    return Math.max(0, detail.credits_used)
  }
  return accountLimit ?
      Math.max(0, accountLimit.entitlement - accountLimit.remaining)
    : 0
}

const isEnterpriseUnresolved = (
  status: CreditOverviewAccount["enterpriseStatus"],
): boolean => status === "permission_required" || status === "unavailable"

function resolveAccount(
  input: CreditOverviewAccountInput,
  pools: Map<string, CreditOverviewPool>,
): CreditOverviewAccount {
  const detail = input.quota?.detail
  const enterpriseStatus = getEnterpriseStatus(input.enterprise)
  const poolSlugs =
    input.enterprise.status === "ok" ?
      input.enterprise.pools.map((pool) => pool.slug)
    : []

  const base = {
    id: input.id,
    login: input.login,
    accountType: input.accountType,
    isActive: input.isActive,
    plan: input.quota?.plan ?? null,
    resetDate: input.quota?.resetDate ?? null,
    enterpriseStatus,
    poolSlugs,
  }

  if (!detail) {
    return {
      ...base,
      status: "error",
      used: 0,
      accountLimit: null,
      overagePermitted: false,
      available: null,
      limitedBy: "unknown",
    }
  }

  const accountLimit = getAccountLimit(detail)
  const candidates: Array<{ source: CreditLimitSource; value: number | null }> =
    []
  if (accountLimit) {
    candidates.push({ source: "account", value: accountLimit.remaining })
  }
  for (const slug of poolSlugs) {
    const pool = pools.get(slug)
    if (!pool) continue
    candidates.push({
      source: "enterprise",
      value: detail.overage_permitted ? pool.available : pool.includedRemaining,
    })
  }

  const limit = minNullable(candidates.map((c) => c.value))
  let limitedBy: CreditLimitSource = candidates[limit.index]?.source ?? "none"
  const unknownPools = poolSlugs.some((slug) => {
    const pool = pools.get(slug)
    return (
      pool
      && (pool.budget === undefined
        || (pool.includedRemaining === null
          && (!detail.overage_permitted || pool.budget?.preventFurtherUsage)))
    )
  })
  if (isEnterpriseUnresolved(enterpriseStatus) || unknownPools) {
    limitedBy = "unknown"
    limit.value = null
  }

  return {
    ...base,
    status: "ok",
    used: getAccountUsed(detail, accountLimit),
    accountLimit,
    overagePermitted: detail.overage_permitted,
    available: limit.value,
    limitedBy,
  }
}

/**
 * Accounts sharing an enterprise pool cannot together exceed that pool, so
 * they are grouped by their first pool; standalone accounts form their own
 * group.
 */
function sumAcrossGroups(
  accounts: Array<CreditOverviewAccount>,
  pools: Map<string, CreditOverviewPool>,
): { available: number | null; included: number | null } {
  const groups = new Map<string, Array<CreditOverviewAccount>>()
  for (const account of accounts) {
    const key = account.poolSlugs[0] ?? `account:${account.id}`
    groups.set(key, [...(groups.get(key) ?? []), account])
  }

  const available: Array<number | null> = []
  const included: Array<number | null> = []
  for (const [key, members] of groups) {
    const memberSum = sumNullable(members.map((member) => member.available))
    const pool = pools.get(key)
    available.push(
      pool ? minNullable([memberSum, pool.available]).value : memberSum,
    )
    let includedRemaining = memberSum
    if (pool) {
      includedRemaining =
        pool.includedRemaining === null ?
          null
        : minNullable([memberSum, pool.includedRemaining]).value
    }
    included.push(includedRemaining)
  }

  return {
    available: accounts.length > 0 ? sumNullable(available) : 0,
    included: accounts.length > 0 ? sumNullable(included) : 0,
  }
}

function getTotalLimitSource(
  accounts: Array<CreditOverviewAccount>,
): CreditLimitSource {
  const sources = new Set(accounts.map((account) => account.limitedBy))
  if (sources.has("unknown")) return "unknown"
  if (sources.has("enterprise")) return "enterprise"
  if (sources.has("account")) return "account"
  return "none"
}

export function buildCreditOverview(
  inputs: Array<CreditOverviewAccountInput>,
): CreditOverview {
  const pools = new Map<string, CreditOverviewPool>()
  for (const input of inputs) {
    if (input.enterprise.status !== "ok") continue
    for (const pool of input.enterprise.pools) {
      if (!pools.has(pool.slug)) {
        pools.set(pool.slug, toPool(pool, input.enterprise.stale === true))
      }
    }
  }

  const accounts = inputs.map((input) => resolveAccount(input, pools))
  for (const account of accounts) {
    for (const slug of account.poolSlugs) {
      pools.get(slug)?.accountIds.push(account.id)
    }
  }

  const usable = accounts.filter((account) => account.status === "ok")
  const limitedBy = getTotalLimitSource(usable)
  const totals = sumAcrossGroups(usable, pools)
  const unknown = limitedBy === "unknown"
  const resetDates = accounts
    .map((account) => account.resetDate)
    .filter(Boolean)
    .sort() as Array<string>

  return {
    resetDate: resetDates[0] ?? null,
    accounts,
    pools: [...pools.values()],
    total: {
      used: usable.reduce((sum, account) => sum + account.used, 0),
      available: unknown ? null : totals.available,
      includedAvailable: unknown ? null : totals.included,
      limitedBy,
      hasErrors: accounts.some((account) => account.status === "error"),
    },
  }
}
