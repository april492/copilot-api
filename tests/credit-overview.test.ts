import { describe, expect, test } from "bun:test"

import type { QuotaDetail } from "~/services/github/get-copilot-usage"
import type { EnterpriseCreditPool } from "~/services/github/get-enterprise-credit-usage"

import {
  buildCreditOverview,
  type CreditOverviewAccountInput,
} from "~/lib/credit-overview"

function quota(overrides: Partial<QuotaDetail> = {}) {
  return {
    detail: {
      credits_used: 0,
      entitlement: 0,
      overage_count: 0,
      overage_permitted: true,
      percent_remaining: 0,
      quota_id: "premium_interactions",
      quota_remaining: 0,
      remaining: 0,
      unlimited: true,
      ...overrides,
    },
    plan: "business",
    resetDate: "2026-12-01",
  }
}

function pool(overrides: Partial<EnterpriseCreditPool> = {}) {
  return {
    additionalUsed: 0,
    budget: null,
    entitlement: 19_000,
    name: "Division",
    percentUsed: 0,
    remaining: 0,
    resetDate: "2026-12-01",
    seatCount: 10,
    slug: "division",
    used: 2_400,
    ...overrides,
  } satisfies EnterpriseCreditPool
}

function account(
  id: string,
  overrides: Partial<CreditOverviewAccountInput> = {},
): CreditOverviewAccountInput {
  return {
    id,
    login: id,
    accountType: "enterprise",
    isActive: false,
    quota: quota(),
    enterprise: { status: "ok", pools: [pool()] },
    ...overrides,
  }
}

const preventingBudget = {
  amountUsd: 500,
  credits: 50_000,
  consumedCredits: 0,
  preventFurtherUsage: true,
}

describe("credit overview", () => {
  test("an unlimited account is capped by the enterprise pool and budget", () => {
    const overview = buildCreditOverview([
      account("a", {
        quota: quota({ credits_used: 987 }),
        enterprise: {
          status: "ok",
          pools: [pool({ budget: preventingBudget })],
        },
      }),
    ])

    expect(overview.accounts[0]).toMatchObject({
      used: 987,
      accountLimit: null,
      available: 66_600,
      limitedBy: "enterprise",
    })
    expect(overview.total).toMatchObject({
      used: 987,
      available: 66_600,
      includedAvailable: 16_600,
      limitedBy: "enterprise",
    })
    expect(overview.pools[0]).toMatchObject({
      includedRemaining: 16_600,
      additionalRemaining: 50_000,
      accountIds: ["a"],
    })
  })

  test("a smaller account budget wins over the enterprise pool", () => {
    const overview = buildCreditOverview([
      account("a", {
        quota: quota({
          unlimited: false,
          entitlement: 3_000,
          quota_remaining: 500,
          credits_used: 2_500,
        }),
      }),
    ])

    expect(overview.accounts[0]).toMatchObject({
      accountLimit: { entitlement: 3_000, remaining: 500 },
      available: 500,
      limitedBy: "account",
    })
  })

  test("accounts sharing a pool cannot exceed it together", () => {
    const limited = quota({
      unlimited: false,
      entitlement: 60_000,
      quota_remaining: 40_000,
    })
    const shared = {
      status: "ok" as const,
      pools: [pool({ budget: preventingBudget })],
    }
    const overview = buildCreditOverview([
      account("a", { quota: limited, enterprise: shared }),
      account("b", { quota: limited, enterprise: shared }),
    ])

    expect(overview.accounts.map((item) => item.available)).toEqual([
      40_000, 40_000,
    ])
    expect(overview.total.available).toBe(66_600)
    expect(overview.total.includedAvailable).toBe(16_600)
    expect(overview.pools[0]?.accountIds).toEqual(["a", "b"])
  })

  test("standalone accounts are added together", () => {
    const overview = buildCreditOverview([
      account("a", {
        accountType: "individual",
        enterprise: { status: "not_applicable" },
        quota: quota({
          unlimited: false,
          entitlement: 300,
          quota_remaining: 100,
          credits_used: 200,
        }),
      }),
      account("b", {
        quota: quota({ credits_used: 50 }),
        enterprise: { status: "ok", pools: [pool({ used: 18_000 })] },
      }),
    ])

    expect(overview.total.available).toBeNull()
    expect(overview.total.includedAvailable).toBe(1_100)
    expect(overview.total.used).toBe(250)
  })

  test("an overage-disabled account only gets included credits", () => {
    const overview = buildCreditOverview([
      account("a", {
        quota: quota({ overage_permitted: false }),
        enterprise: {
          status: "ok",
          pools: [pool({ budget: preventingBudget })],
        },
      }),
    ])

    expect(overview.accounts[0]?.available).toBe(16_600)
  })

  test("an alert-only budget does not cap paid usage", () => {
    const overview = buildCreditOverview([
      account("a", {
        enterprise: {
          status: "ok",
          pools: [
            pool({
              budget: { ...preventingBudget, preventFurtherUsage: false },
            }),
          ],
        },
      }),
    ])

    expect(overview.pools[0]?.additionalRemaining).toBeNull()
    expect(overview.accounts[0]).toMatchObject({
      available: null,
      limitedBy: "none",
    })
  })

  test("missing billing permission makes unlimited accounts unknown", () => {
    const overview = buildCreditOverview([
      account("a", { enterprise: { status: "permission_required" } }),
      account("b", { quota: null }),
    ])

    expect(overview.accounts.map((item) => item.limitedBy)).toEqual([
      "unknown",
      "unknown",
    ])
    expect(overview.accounts[1]?.status).toBe("error")
    expect(overview.total).toMatchObject({
      available: null,
      limitedBy: "unknown",
      hasErrors: true,
    })
  })
})
