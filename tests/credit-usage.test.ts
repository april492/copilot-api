import { afterEach, describe, expect, test } from "bun:test"

import { parseEnterpriseBillingTokens } from "~/lib/enterprise-billing-tokens"
import { resolveAccountCreditUsage } from "~/services/github/get-copilot-usage"
import {
  clearEnterpriseCreditUsageCache,
  getEnterpriseCreditUsage,
  summarizeEnterpriseCreditPool,
} from "~/services/github/get-enterprise-credit-usage"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  clearEnterpriseCreditUsageCache()
})

describe("account credit usage", () => {
  test("does not mix total reported usage with the assigned budget", () => {
    expect(
      resolveAccountCreditUsage({
        credits_used: 12_979,
        entitlement: 12_000,
        has_quota: true,
        overage_count: 0,
        overage_permitted: true,
        percent_remaining: 4,
        quota_id: "premium_interactions",
        quota_remaining: 485.1,
        remaining: 485,
        unlimited: false,
      }),
    ).toEqual({
      budgetEntitlement: 12_000,
      budgetPercentUsed: 95.9575,
      budgetRemaining: 485.1,
      budgetUsed: 11_514.9,
      overagePermitted: true,
      reportedTotalUsed: 12_979,
    })
  })
})

describe("enterprise included credits", () => {
  test("reads a separate billing token by normalized GitHub login", () => {
    expect(
      parseEnterpriseBillingTokens(
        JSON.stringify({ " PennZ1 ": " billing-token " }),
      ),
    ).toEqual({ pennz1: "billing-token" })
    expect(parseEnterpriseBillingTokens("invalid-json")).toEqual({})
  })

  test("keeps readable pools when another enterprise denies billing access", async () => {
    globalThis.fetch = ((input) => {
      let url: string
      if (typeof input === "string") url = input
      else if (input instanceof URL) url = input.href
      else url = input.url
      if (url.endsWith("/graphql")) {
        return Promise.resolve(
          Response.json({
            data: {
              viewer: {
                enterprises: {
                  nodes: [
                    { name: "Denied", slug: "denied" },
                    { name: "Visible", slug: "visible" },
                  ],
                },
              },
            },
          }),
        )
      }
      if (url.includes("/denied/")) {
        return Promise.resolve(
          Response.json({ message: "Not Found" }, { status: 404 }),
        )
      }
      if (url.includes("/settings/billing/usage/summary")) {
        return Promise.resolve(
          Response.json({
            usageItems: [
              {
                product: "Copilot",
                unitType: "ai-units",
                discountQuantity: 100,
                netAmount: 0,
                netQuantity: 0,
                pricePerUnit: 0.01,
              },
            ],
          }),
        )
      }
      if (url.includes("/settings/billing/budgets")) {
        return Promise.resolve(
          Response.json({
            budgets: [
              {
                budget_amount: 500,
                budget_product_sku: "ai_credits",
                budget_scope: "enterprise",
                prevent_further_usage: true,
              },
            ],
          }),
        )
      }
      return Promise.resolve(
        Response.json({
          seats: [
            {
              assignee: { id: 1 },
              created_at: "2026-05-01T00:00:00Z",
              plan_type: "business",
            },
          ],
        }),
      )
    }) as typeof fetch

    expect(await getEnterpriseCreditUsage("test-token")).toMatchObject({
      status: "ok",
      pools: [
        {
          slug: "visible",
          used: 100,
          seatCount: 1,
          budget: {
            amountUsd: 500,
            credits: 50_000,
            consumedCredits: 0,
            preventFurtherUsage: true,
          },
        },
      ],
    })
  })

  test("reads consumed credits without estimating the monthly allowance from seats", () => {
    const seats = Array.from({ length: 12 }, (_, index) => ({
      assignee: { id: index + 1 },
      created_at: "2026-05-01T00:00:00Z",
      plan_type: "business",
    }))
    seats.push({
      assignee: { id: 1 },
      created_at: "2026-05-01T00:00:00Z",
      plan_type: "business",
    })

    const pool = summarizeEnterpriseCreditPool({
      enterprise: { name: "yswlingyu", slug: "yswlingyu" },
      usageItems: [
        {
          product: "Copilot",
          unitType: "ai-units",
          discountQuantity: 32_931.9443325,
          netAmount: 0,
          netQuantity: 0,
          pricePerUnit: 0.01,
        },
      ],
      seats,
      now: new Date("2026-08-12T00:00:00Z"),
    })
    expect(pool).toMatchObject({
      additionalUsed: 0,
      entitlement: null,
      name: "yswlingyu",
      resetDate: "2026-09-01",
      seatCount: 12,
      slug: "yswlingyu",
      used: 32_931.9443325,
    })
    expect(pool.percentUsed).toBeNull()
    expect(pool.remaining).toBeNull()
  })

  test("does not invent an allowance when billing usage is empty", () => {
    const pool = summarizeEnterpriseCreditPool({
      enterprise: { name: "Example", slug: "example" },
      usageItems: [],
      seats: [
        {
          assignee: { id: 1 },
          created_at: "2026-05-01T00:00:00Z",
          plan_type: "business",
        },
        {
          assignee: { id: 2 },
          created_at: "2026-05-01T00:00:00Z",
          plan_type: "enterprise",
        },
      ],
      now: new Date("2026-09-01T00:00:00Z"),
    })

    expect(pool.entitlement).toBeNull()
  })
})
