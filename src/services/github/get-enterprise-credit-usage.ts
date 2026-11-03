import consola from "consola"

import {
  type EnterpriseSeat,
  type EnterpriseSummary,
  enterprisePath,
  getEnterpriseJson,
  getEnterprises,
  isPermissionError,
  listEnterpriseSeats,
} from "./enterprise-api"

const PROMOTION_START = Date.parse("2026-06-01T00:00:00Z")
const PROMOTION_END = Date.parse("2026-09-01T00:00:00Z")

// Item shape of GET /enterprises/{e}/settings/billing/ai_credit/usage
interface AiCreditUsageItem {
  discountQuantity: number
  netAmount: number
  netQuantity: number
  pricePerUnit: number
}

interface BillingBudget {
  budget_amount: number
  budget_product_sku?: string
  budget_scope: string
  consumed_amount?: number
  prevent_further_usage: boolean
}

export interface EnterpriseCreditBudget {
  amountUsd: number
  /** Budget expressed in AI credits */
  credits: number
  /** Additional (paid) credits already consumed against this budget */
  consumedCredits: number
  /** false = alert only, usage continues past the budget */
  preventFurtherUsage: boolean
}

export interface EnterpriseCreditPool {
  /** Paid credits consumed after the included allowance ran out */
  additionalUsed: number
  /**
   * Enterprise-wide AI credits budget for paid usage. null = no budget set
   * (paid usage is not capped), undefined = budgets could not be read.
   */
  budget?: EnterpriseCreditBudget | null
  /** Included credits for this month, estimated from assigned seats */
  entitlement: number
  name: string
  percentUsed: number
  remaining: number
  resetDate: string
  seatCount: number
  slug: string
  /** Included credits consumed this month (enterprise-wide) */
  used: number
}

/**
 * `stale` marks a previous good result served while GitHub is temporarily
 * failing; `unavailable` means GitHub failed and nothing was cached yet.
 */
export type EnterpriseCreditUsage =
  | { status: "ok"; pools: Array<EnterpriseCreditPool>; stale?: boolean }
  | { status: "permission_required" }
  | { status: "unavailable" }

const getIncludedCreditsPerSeat = (
  planType: string,
  promotionActive: boolean,
): number => {
  if (planType === "enterprise") return promotionActive ? 7_000 : 3_900
  if (planType === "business") return promotionActive ? 3_000 : 1_900
  return 0
}

const isPromotionActive = (
  seats: Array<Pick<EnterpriseSeat, "created_at">>,
  now: Date,
): boolean => {
  const timestamp = now.getTime()
  if (timestamp < PROMOTION_START || timestamp >= PROMOTION_END) return false

  return seats.some(
    (seat) =>
      typeof seat.created_at === "string"
      && Date.parse(seat.created_at) < PROMOTION_START,
  )
}

const DEFAULT_CREDIT_PRICE_USD = 0.01

export function summarizeEnterpriseCreditPool({
  budgets,
  enterprise,
  now = new Date(),
  seats,
  usageItems,
}: {
  budgets?: Array<BillingBudget>
  enterprise: EnterpriseSummary
  now?: Date
  seats: Array<
    Pick<EnterpriseSeat, "created_at" | "plan_type"> & {
      assignee: { id: number }
    }
  >
  usageItems: Array<AiCreditUsageItem>
}): EnterpriseCreditPool {
  const promotionActive = isPromotionActive(seats, now)
  const creditsByUser = new Map<number, number>()
  for (const seat of seats) {
    const credits = getIncludedCreditsPerSeat(seat.plan_type, promotionActive)
    creditsByUser.set(
      seat.assignee.id,
      Math.max(creditsByUser.get(seat.assignee.id) ?? 0, credits),
    )
  }

  let used = 0
  let additionalUsed = 0
  let additionalUsd = 0
  let creditPrice = DEFAULT_CREDIT_PRICE_USD
  for (const item of usageItems) {
    used += item.discountQuantity
    additionalUsed += item.netQuantity
    additionalUsd += item.netAmount
    if (item.pricePerUnit > 0) creditPrice = item.pricePerUnit
  }

  const entitlement = [...creditsByUser.values()].reduce(
    (sum, credits) => sum + credits,
    0,
  )
  const resetDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  )
    .toISOString()
    .slice(0, 10)

  return {
    additionalUsed,
    budget:
      budgets ?
        resolveEnterpriseBudget(budgets, creditPrice, additionalUsd)
      : undefined,
    entitlement,
    name: enterprise.name,
    percentUsed: entitlement > 0 ? (used / entitlement) * 100 : 0,
    remaining: Math.max(0, entitlement - used),
    resetDate,
    seatCount: creditsByUser.size,
    slug: enterprise.slug,
    used,
  }
}

function resolveEnterpriseBudget(
  budgets: Array<BillingBudget>,
  creditPrice: number,
  additionalUsd: number,
): EnterpriseCreditBudget | null {
  const candidates = budgets.filter(
    (budget) =>
      budget.budget_scope === "enterprise"
      && /ai[_-]?credits?|copilot/i.test(budget.budget_product_sku ?? ""),
  )
  if (candidates.length === 0) return null

  // The most restrictive enterprise budget is the one that stops usage first.
  const budget = candidates.reduce((current, candidate) => {
    if (candidate.prevent_further_usage !== current.prevent_further_usage) {
      return candidate.prevent_further_usage ? candidate : current
    }
    return candidate.budget_amount < current.budget_amount ? candidate : current
  })
  const consumedUsd =
    typeof budget.consumed_amount === "number" ?
      budget.consumed_amount
    : additionalUsd

  return {
    amountUsd: budget.budget_amount,
    credits: budget.budget_amount / creditPrice,
    consumedCredits: Math.max(0, consumedUsd / creditPrice),
    preventFurtherUsage: budget.prevent_further_usage,
  }
}

const getEnterprisePool = async (
  enterprise: EnterpriseSummary,
  githubToken: string,
  now: Date,
): Promise<EnterpriseCreditPool> => {
  const basePath = enterprisePath(enterprise.slug)
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() + 1
  const [usage, budgets, seats] = await Promise.all([
    getEnterpriseJson<{ usageItems: Array<AiCreditUsageItem> }>(
      `${basePath}/settings/billing/ai_credit/usage?year=${year}&month=${month}`,
      githubToken,
    ),
    getEnterpriseJson<{ budgets: Array<BillingBudget> }>(
      `${basePath}/settings/billing/budgets`,
      githubToken,
    )
      .then(({ data }) => data.budgets)
      .catch(() => undefined),
    listEnterpriseSeats(enterprise.slug, githubToken),
  ])

  return summarizeEnterpriseCreditPool({
    budgets,
    enterprise,
    usageItems: usage.data.usageItems,
    seats,
    now,
  })
}

const CACHE_TTL_MS = 60_000
const FAILURE_CACHE_TTL_MS = 10_000
const usageCache = new Map<
  string,
  { expiresAt: number; promise: Promise<EnterpriseCreditUsage> }
>()
const lastGoodUsage = new Map<
  string,
  Extract<EnterpriseCreditUsage, { status: "ok" }>
>()

export function clearEnterpriseCreditUsageCache(): void {
  usageCache.clear()
  lastGoodUsage.clear()
}

/**
 * Billing data only changes every few minutes, while seat listing is
 * paginated and slow, so results are cached briefly per token. Transient
 * GitHub failures fall back to the last good result instead of being
 * reported as a missing permission.
 */
export async function getEnterpriseCreditUsage(
  githubToken: string,
): Promise<EnterpriseCreditUsage> {
  const cached = usageCache.get(githubToken)
  if (cached && cached.expiresAt > Date.now()) return await cached.promise

  const promise = fetchEnterpriseCreditUsage(githubToken).then((result) => {
    if (result.status === "ok") {
      lastGoodUsage.set(githubToken, result)
      return result
    }
    const lastGood =
      result.status === "unavailable" ? lastGoodUsage.get(githubToken) : null
    const fallback: EnterpriseCreditUsage =
      lastGood ? { ...lastGood, stale: true } : result
    usageCache.set(githubToken, {
      expiresAt: Date.now() + FAILURE_CACHE_TTL_MS,
      promise: Promise.resolve(fallback),
    })
    return fallback
  })
  usageCache.set(githubToken, {
    expiresAt: Date.now() + CACHE_TTL_MS,
    promise,
  })
  return await promise
}

const toFailure = (error: unknown): EnterpriseCreditUsage => {
  if (isPermissionError(error)) return { status: "permission_required" }
  consola.warn(
    `Enterprise credit usage unavailable: ${error instanceof Error ? error.message : String(error)}`,
  )
  return { status: "unavailable" }
}

async function fetchEnterpriseCreditUsage(
  githubToken: string,
): Promise<EnterpriseCreditUsage> {
  try {
    const enterprises = await getEnterprises(githubToken)
    const now = new Date()
    const results = await Promise.allSettled(
      enterprises.map((enterprise) =>
        getEnterprisePool(enterprise, githubToken, now),
      ),
    )
    const pools = new Array<EnterpriseCreditPool>()
    let permissionFailures = 0
    for (const result of results) {
      if (result.status === "fulfilled") {
        pools.push(result.value)
      } else if (isPermissionError(result.reason)) {
        permissionFailures += 1
      } else {
        // A pool that failed transiently would make the totals look
        // larger than they are, so the whole result is treated as unavailable.
        return toFailure(result.reason)
      }
    }
    if (enterprises.length > 0 && permissionFailures === enterprises.length) {
      return { status: "permission_required" }
    }
    return {
      status: "ok",
      pools: pools.filter(
        (pool) =>
          pool.entitlement > 0 || pool.used > 0 || pool.additionalUsed > 0,
      ),
    }
  } catch (error) {
    return toFailure(error)
  }
}
