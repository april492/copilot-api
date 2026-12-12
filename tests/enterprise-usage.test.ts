import { afterEach, describe, expect, spyOn, test } from "bun:test"

import {
  clearEnterpriseCreditUsageCache,
  getEnterpriseCreditUsage,
} from "~/services/github/get-enterprise-credit-usage"
import {
  clearEnterpriseUsageCache,
  getEnterpriseUsage,
  parseUsageRecordBody,
  summarizeEnterpriseDaily,
  summarizeUserMetrics,
} from "~/services/github/get-enterprise-member-usage"

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  clearEnterpriseCreditUsageCache()
  clearEnterpriseUsageCache()
})

type Route = (url: string) => Response | undefined

const toUrl = (input: Parameters<typeof fetch>[0]): string => {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.href
  return input.url
}

function mockFetch(route: Route): Array<string> {
  const calls: Array<string> = []
  globalThis.fetch = ((input: Parameters<typeof fetch>[0]) => {
    const url = toUrl(input)
    calls.push(url)
    return Promise.resolve(
      route(url) ?? Response.json({ message: "Not Found" }, { status: 404 }),
    )
  }) as typeof fetch
  return calls
}

const enterprises = () =>
  Response.json({
    data: {
      viewer: { enterprises: { nodes: [{ name: "Acme", slug: "acme" }] } },
    },
  })

const now = new Date()
const thisMonth = new Date(
  Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 12),
).toISOString()

const seatsResponse = () =>
  Response.json({
    seats: [
      {
        assignee: { id: 1, login: "alice", avatar_url: "https://a" },
        assigning_team: { name: "Copilot" },
        created_at: "2026-05-01T00:00:00Z",
        last_activity_at: thisMonth,
        last_activity_editor: "vscode/1.0",
        plan_type: "business",
      },
      {
        assignee: { id: 2, login: "bob" },
        created_at: "2026-05-01T00:00:00Z",
        last_activity_at: null,
        plan_type: "business",
      },
    ],
  })

const creditRoutes: Route = (url) => {
  if (url.endsWith("/graphql")) return enterprises()
  if (
    url.includes("/ai_credit/usage")
    || url.includes("/billing/usage/summary")
  ) {
    return Response.json({
      usageItems: [
        {
          product: "Copilot",
          unitType: "ai-units",
          discountQuantity: 10,
          grossQuantity: 10,
          model: "Claude Opus",
          netAmount: 0,
          netQuantity: 0,
          pricePerUnit: 0.01,
        },
      ],
    })
  }
  if (url.includes("/budgets")) return Response.json({ budgets: [] })
  if (url.includes("/copilot/billing/seats")) return seatsResponse()
  return undefined
}

describe("enterprise credit usage resilience", () => {
  test("reports transient GitHub failures as unavailable, not missing permission", async () => {
    mockFetch((url) =>
      url.endsWith("/graphql") ?
        Response.json({ message: "boom" }, { status: 502 })
      : undefined,
    )
    expect(await getEnterpriseCreditUsage("token")).toEqual({
      status: "unavailable",
    })
  })

  test("reports 403 as missing permission without retrying", async () => {
    const calls = mockFetch(() =>
      Response.json({ message: "Forbidden" }, { status: 403 }),
    )
    expect(await getEnterpriseCreditUsage("token")).toEqual({
      status: "permission_required",
    })
    expect(calls).toHaveLength(1)
  })

  test("retries a transient failure once", async () => {
    let failed = false
    mockFetch((url) => {
      if (
        (url.includes("/ai_credit/usage")
          || url.includes("/billing/usage/summary"))
        && !failed
      ) {
        failed = true
        return Response.json({ message: "busy" }, { status: 503 })
      }
      return creditRoutes(url)
    })
    const result = await getEnterpriseCreditUsage("token")
    expect(result.status).toBe("ok")
    expect(failed).toBe(true)
  })

  test("serves the last good result as stale while GitHub is failing", async () => {
    mockFetch(creditRoutes)
    expect((await getEnterpriseCreditUsage("token")).status).toBe("ok")

    // Expire only the fresh cache entry, keeping the last good result.
    const realNow = Date.now()
    const clock = spyOn(Date, "now").mockImplementation(() => realNow + 120_000)
    try {
      mockFetch(() => Response.json({ message: "down" }, { status: 500 }))
      expect(await getEnterpriseCreditUsage("token")).toMatchObject({
        status: "ok",
        stale: true,
        pools: [{ slug: "acme", used: 10 }],
      })
    } finally {
      clock.mockRestore()
    }
  })
})

describe("enterprise member usage", () => {
  test("reads only the billing block from usage record bodies", () => {
    const body = [
      'data: {"choices":[{"delta":{"content":"secret"}}],"model":"gpt-x"}',
      "",
      'data: {"copilot_usage":{"token_details":[{"model":"claude-opus","token_count":100,"token_type":"input"},{"model":"claude-opus","token_count":20,"token_type":"output"},{"model":"claude-opus","token_count":300,"token_type":"cache_read"}],"total_nano_aiu":4444100000}}',
      "",
      "data: [DONE]",
    ].join("\n")
    const parsed = parseUsageRecordBody(body)
    expect(parsed).toEqual({
      model: "claude-opus",
      credits: 4.4441,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 300,
      cacheWriteTokens: 0,
    })
    expect(JSON.stringify(parsed)).not.toContain("secret")
  })

  test("sums per-user metrics records by login", () => {
    const metrics = summarizeUserMetrics([
      {
        user_login: "Alice",
        ai_credits_used: 1.5,
        user_initiated_interaction_count: 3,
        code_acceptance_activity_count: 1,
        used_chat: true,
      },
      {
        user_login: "alice",
        ai_credits_used: 2,
        user_initiated_interaction_count: 4,
        used_agent: true,
        used_chat: true,
      },
    ])
    expect(metrics.get("alice")).toMatchObject({
      aiCreditsUsed: 3.5,
      interactions: 7,
      codeAcceptances: 1,
      features: ["chat", "agent"],
    })
  })

  test("flattens 28-day enterprise day totals", () => {
    expect(
      summarizeEnterpriseDaily([
        {
          day_totals: [
            { day: "2026-11-02", daily_active_users: 3 },
            { day: "2026-11-01", daily_active_users: 2 },
          ],
        },
      ]).map((day) => [day.day, day.activeUsers]),
    ).toEqual([
      ["2026-11-01", 2],
      ["2026-11-02", 3],
    ])
  })

  test("joins seats, per-user credits, metrics and recent requests", async () => {
    const calls = mockFetch((url) => {
      if (url.includes("users-28-day")) {
        return Response.json({
          download_links: ["https://reports.example/users.ndjson"],
          report_start_day: "2026-10-06",
          report_end_day: "2026-11-02",
        })
      }
      if (url === "https://reports.example/users.ndjson") {
        return new Response(
          '{"user_login":"alice","ai_credits_used":7,"user_initiated_interaction_count":5,"used_chat":true}\n',
        )
      }
      if (url.includes("/copilot/usage-records")) {
        return Response.json([
          {
            "@timestamp": 1_700_000_000_000,
            body: '{"copilot_usage":{"token_details":[{"model":"gpt-5","token_count":5,"token_type":"output"}],"total_nano_aiu":1000000000}}',
            endpoint: "/chat/completions",
            type: "response",
            user_id: 1,
          },
        ])
      }
      if (url.includes("user=alice")) {
        return Response.json({
          usageItems: [
            { grossQuantity: 9, model: "Claude Opus", netQuantity: 0 },
            { grossQuantity: 6, model: "GPT-5", netQuantity: 0 },
          ],
        })
      }
      return creditRoutes(url)
    })

    const result = await getEnterpriseUsage(["token"])
    expect(result.status).toBe("ok")
    if (result.status !== "ok") return
    const [enterprise] = result.enterprises
    expect(enterprise).toMatchObject({
      slug: "acme",
      seatCount: 2,
      activeThisMonth: 1,
      // The enterprise aggregate (10) lags behind the per-user data (15).
      creditsUsed: 15,
      models: [
        { model: "Claude Opus", credits: 9 },
        { model: "GPT-5", credits: 6 },
      ],
      metrics: { status: "ok", startDay: "2026-10-06" },
      recentRequests: {
        status: "ok",
        items: [
          { login: "alice", model: "gpt-5", credits: 1, outputTokens: 5 },
        ],
      },
    })
    expect(enterprise.members.map((member) => member.login)).toEqual([
      "alice",
      "bob",
    ])
    expect(enterprise.members[0]).toMatchObject({
      creditsUsed: 15,
      topModels: [
        { model: "Claude Opus", credits: 9 },
        { model: "GPT-5", credits: 6 },
      ],
      metrics: { aiCreditsUsed: 7, interactions: 5, features: ["chat"] },
    })
    expect(enterprise.members[1]).toMatchObject({
      creditsUsed: null,
      metrics: null,
    })
    // Inactive members do not trigger a per-user billing call.
    expect(calls.some((url) => url.includes("user=bob"))).toBe(false)
  })

  test("marks the metrics report as not ready when GitHub has none yet", async () => {
    mockFetch(creditRoutes)
    const result = await getEnterpriseUsage(["token"])
    expect(result.status).toBe("ok")
    if (result.status !== "ok") return
    expect(result.enterprises[0]?.metrics.status).toBe("not_ready")
    expect(result.enterprises[0]?.recentRequests.status).toBe("not_ready")
  })

  test("returns not_configured without enterprise accounts", async () => {
    expect(await getEnterpriseUsage([])).toEqual({ status: "not_configured" })
  })
})
