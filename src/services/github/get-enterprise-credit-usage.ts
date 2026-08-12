import { GITHUB_API_BASE_URL, githubRestHeaders } from "~/lib/api-config"

const REST_API_VERSION = "2026-03-10"
const PROMOTION_START = Date.parse("2026-06-01T00:00:00Z")
const PROMOTION_END = Date.parse("2026-09-01T00:00:00Z")

interface EnterpriseSummary {
  name: string
  slug: string
}

interface EnterpriseSeat {
  assignee: { id: number }
  created_at?: string
  plan_type: string
}

interface BillingUsageItem {
  discountAmount: number
  netAmount: number
  pricePerUnit: number
  quantity: number
  sku: string
}

export interface EnterpriseCreditPool {
  additionalUsed: number
  entitlement: number
  name: string
  percentUsed: number
  remaining: number
  resetDate: string
  slug: string
  used: number
}

export type EnterpriseCreditUsage =
  | { status: "ok"; pools: Array<EnterpriseCreditPool> }
  | { status: "permission_required" }

const getHeaders = (githubToken: string): Record<string, string> => ({
  ...githubRestHeaders(githubToken),
  accept: "application/vnd.github+json",
  "x-github-api-version": REST_API_VERSION,
})

const getIncludedCreditsPerSeat = (
  planType: string,
  promotionActive: boolean,
): number => {
  if (planType === "enterprise") return promotionActive ? 7_000 : 3_900
  if (planType === "business") return promotionActive ? 3_000 : 1_900
  return 0
}

const isPromotionActive = (
  seats: Array<EnterpriseSeat>,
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

export function summarizeEnterpriseCreditPool({
  enterprise,
  now = new Date(),
  seats,
  usageItems,
}: {
  enterprise: EnterpriseSummary
  now?: Date
  seats: Array<EnterpriseSeat>
  usageItems: Array<BillingUsageItem>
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
  for (const item of usageItems) {
    if (item.sku !== "Copilot AI Credits") continue
    if (item.pricePerUnit > 0) {
      used += item.discountAmount / item.pricePerUnit
      additionalUsed += item.netAmount / item.pricePerUnit
    } else if (item.netAmount <= 0) {
      used += item.quantity
    }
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
    entitlement,
    name: enterprise.name,
    percentUsed: entitlement > 0 ? (used / entitlement) * 100 : 0,
    remaining: Math.max(0, entitlement - used),
    resetDate,
    slug: enterprise.slug,
    used,
  }
}

const getEnterprises = async (
  githubToken: string,
): Promise<Array<EnterpriseSummary>> => {
  const response = await fetch(`${GITHUB_API_BASE_URL}/graphql`, {
    method: "POST",
    headers: getHeaders(githubToken),
    body: JSON.stringify({
      query:
        "query { viewer { enterprises(first: 20) { nodes { name slug } } } }",
    }),
  })
  if (!response.ok) throw new Error("GitHub enterprise access denied")

  const result = (await response.json()) as {
    data?: {
      viewer?: { enterprises?: { nodes?: Array<EnterpriseSummary> } }
    }
    errors?: Array<unknown>
  }
  if (result.errors?.length) throw new Error("GitHub enterprise access denied")
  return result.data?.viewer?.enterprises?.nodes ?? []
}

const getJson = async (
  url: string,
  githubToken: string,
): Promise<{ data: unknown; next: string | null }> => {
  const response = await fetch(url, { headers: getHeaders(githubToken) })
  if (!response.ok) throw new Error("GitHub enterprise billing access denied")
  const next =
    response.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null
  return { data: await response.json(), next }
}

const getEnterprisePool = async (
  enterprise: EnterpriseSummary,
  githubToken: string,
  now: Date,
): Promise<EnterpriseCreditPool> => {
  const encodedSlug = encodeURIComponent(enterprise.slug)
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth() + 1
  const usageUrl = `${GITHUB_API_BASE_URL}/enterprises/${encodedSlug}/settings/billing/usage?year=${year}&month=${month}`
  const usage = await getJson(usageUrl, githubToken)
  const usageItems = (usage.data as { usageItems: Array<BillingUsageItem> })
    .usageItems

  const seats = new Array<EnterpriseSeat>()
  let seatsUrl: string | null =
    `${GITHUB_API_BASE_URL}/enterprises/${encodedSlug}/copilot/billing/seats?per_page=100`
  while (seatsUrl) {
    const page = await getJson(seatsUrl, githubToken)
    seats.push(...(page.data as { seats: Array<EnterpriseSeat> }).seats)
    seatsUrl = page.next
  }

  return summarizeEnterpriseCreditPool({
    enterprise,
    usageItems,
    seats,
    now,
  })
}

export async function getEnterpriseCreditUsage(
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
    const pools = results.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    )
    if (enterprises.length > 0 && pools.length === 0) {
      return { status: "permission_required" }
    }
    return {
      status: "ok",
      pools: pools.filter(
        (pool) =>
          pool.entitlement > 0 || pool.used > 0 || pool.additionalUsed > 0,
      ),
    }
  } catch {
    return { status: "permission_required" }
  }
}
