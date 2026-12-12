import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import { Hono } from "hono"

import type { Account } from "../src/lib/accounts"

import { normalizeCopilotApiEndpoint } from "../src/lib/api-config"
import { mergeConfigWithDefaults, saveConfig } from "../src/lib/config"
import { copilotTokenManager } from "../src/lib/copilot-token-manager"
import { ensurePaths } from "../src/lib/paths"
import { runtimeContext } from "../src/lib/runtime-context"
import { runtimeManager } from "../src/lib/runtime-manager"
import { state } from "../src/lib/state"
import { traceIdMiddleware } from "../src/lib/trace"
import { listUsageLogs } from "../src/lib/usage-log-store"
import { messageRoutes } from "../src/routes/messages/route"

const originalFetch = globalThis.fetch

const enterpriseAccount: Account = {
  id: "enterprise-endpoint-account",
  login: "enterprise-endpoint-account",
  avatarUrl: "https://example.com/e.png",
  token: "gh-token-enterprise",
  accountType: "enterprise",
  createdAt: "2026-01-01T00:00:00.000Z",
}

function createModelsResponse(): Response {
  return Response.json({
    object: "list",
    data: [
      {
        id: "model-e",
        name: "model-e",
        object: "model",
        preview: false,
        vendor: "test",
        version: "1",
        model_picker_enabled: true,
        supported_endpoints: ["/v1/messages", "/chat/completions"],
        capabilities: {
          family: "test",
          limits: { max_output_tokens: 1024, max_prompt_tokens: 4096 },
          object: "capabilities",
          supports: {
            streaming: true,
            reasoning_effort: ["low", "medium", "high"],
          },
          tokenizer: "o200k_base",
          type: "chat",
        },
      },
    ],
  })
}

function installFetchMock(
  advertisedApi: string | undefined,
  requestedUrls: Array<string>,
): void {
  globalThis.fetch = ((input: Parameters<typeof fetch>[0]) => {
    let url: string
    if (typeof input === "string") {
      url = input
    } else if (input instanceof URL) {
      url = input.toString()
    } else {
      url = input.url
    }
    requestedUrls.push(url)
    const parsed = new URL(url)

    if (parsed.pathname === "/copilot_internal/v2/token") {
      return Promise.resolve(
        Response.json({
          token: "cp-token-enterprise",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_in: 3600,
          ...(advertisedApi && { endpoints: { api: advertisedApi } }),
        }),
      )
    }

    if (
      parsed.pathname === "/models"
      && parsed.origin === "https://api.business.githubcopilot.com"
    ) {
      return Promise.resolve(createModelsResponse())
    }

    return Promise.resolve(
      Response.json({ message: "unauthorized" }, { status: 401 }),
    )
  }) as typeof fetch
}

beforeEach(async () => {
  await ensurePaths()
  runtimeManager.clearAccount(enterpriseAccount.id)
  runtimeManager.clearActiveContext()
  copilotTokenManager.clear()
  state.copilotToken = undefined
  state.githubToken = undefined
  state.models = undefined
  state.vsCodeVersion = "1.117.0"

  const config = mergeConfigWithDefaults()
  await saveConfig({
    ...config,
    accounts: [],
    activeAccountId: undefined,
    usageLogCountMode: "request",
  })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  runtimeManager.clearAccount(enterpriseAccount.id)
  runtimeManager.clearActiveContext()
  copilotTokenManager.clear()
  state.copilotToken = undefined
  state.githubToken = undefined
  state.models = undefined
})

afterAll(() => {
  globalThis.fetch = originalFetch
})

describe("Native Messages streaming", () => {
  test("native CLI receives thinking events before generation finishes", async () => {
    installFetchMock("https://api.business.githubcopilot.com", [])
    const context =
      await runtimeManager.prepareAccountContext(enterpriseAccount)
    runtimeManager.commitActiveContext(context)
    const modelFetch = globalThis.fetch
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const encoder = new TextEncoder()
    const source = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value
      },
    })
    const send = (type: string, payload: unknown) =>
      controller.enqueue(
        encoder.encode(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`),
      )
    globalThis.fetch = ((
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      if (typeof input === "string" && input.endsWith("/v1/messages")) {
        send("message_start", {
          type: "message_start",
          message: {
            id: "stream-test",
            model: "model-e",
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        })
        send("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "" },
        })
        send("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "progress" },
        })
        return Promise.resolve(
          new Response(source, {
            headers: { "content-type": "text/event-stream" },
          }),
        )
      }
      return modelFetch(input, init)
    }) as typeof fetch
    const app = new Hono()
      .use(traceIdMiddleware)
      .route("/v1/messages", messageRoutes)
    const response = await runtimeContext.run(context, () =>
      app.request("http://localhost/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-beta": "per-turn-control-2026-07-01",
        },
        body: JSON.stringify({
          model: "model-e",
          max_tokens: 1024,
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
    )
    const body = response.body
    if (!body) throw new Error("Expected streaming response body")
    const reader = (body as ReadableStream<Uint8Array>).getReader()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      let received = ""
      const reading = (async () => {
        while (!received.includes("progress")) {
          const next = await reader.read()
          if (next.done) return false
          received += new TextDecoder().decode(next.value)
        }
        return true
      })()
      const delivered = await Promise.race([
        reading,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 1000)
        }),
      ])
      expect(delivered).toBe(true)
      expect(received).toContain("message_start")
      expect(received).toContain("thinking_delta")
      send("message_delta", {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 1 },
      })
      send("message_stop", { type: "message_stop" })
    } finally {
      if (timer) clearTimeout(timer)
      controller.close()
      await reader.cancel()
    }
  })
})

describe("Copilot API endpoint resolution", () => {
  test("Claude requests preserve effort, thinking history and cache boundaries on the wire", async () => {
    installFetchMock("https://api.business.githubcopilot.com", [])
    const context =
      await runtimeManager.prepareAccountContext(enterpriseAccount)
    runtimeManager.commitActiveContext(context)
    const modelFetch = globalThis.fetch
    const wireBodies: Array<unknown> = []
    const wireBetas: Array<string | null> = []
    globalThis.fetch = ((
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      if (typeof input === "string" && input.endsWith("/v1/messages")) {
        wireBodies.push(JSON.parse(init?.body as string))
        wireBetas.push(new Headers(init?.headers).get("anthropic-beta"))
        return Promise.resolve(
          Response.json({
            id: "msg-test",
            type: "message",
            role: "assistant",
            model: "model-e",
            content: [{ type: "text", text: "ok" }],
            stop_reason: "end_turn",
            usage: {
              input_tokens: 10,
              output_tokens: 2,
              cache_read_input_tokens: 100,
              cache_creation_input_tokens: 0,
            },
            copilot_usage: { total_nano_aiu: 123456789 },
          }),
        )
      }
      return modelFetch(input, init)
    }) as typeof fetch
    const payload = {
      model: "model-e",
      max_tokens: 1024,
      output_config: { effort: "high" },
      thinking: { type: "adaptive" },
      messages: [
        { role: "user", content: "hello" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "plan", signature: "signed" },
            { type: "tool_use", id: "t1", name: "tool", input: {} },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", content: "result" },
            {
              type: "text",
              text: "continue",
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ],
    }
    const app = new Hono()
      .use(traceIdMiddleware)
      .route("/v1/messages", messageRoutes)
    const response = await runtimeContext.run(context, () =>
      app.request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }),
    )
    expect(response.status).toBe(200)
    expect(wireBodies[0]).toMatchObject(payload)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      listUsageLogs({ accountId: enterpriseAccount.id }).logs[0],
    ).toMatchObject({
      requestedEffort: "high",
      reasoningEffort: "high",
      thinkingType: "adaptive",
      creditDelta: 0.123456789,
      cacheReadTokens: 100,
    })
    const invalid = await runtimeContext.run(context, () =>
      app.request("http://localhost/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...payload, output_config: { effort: "hig" } }),
      }),
    )
    expect(invalid.status).toBe(400)
    expect(wireBodies).toHaveLength(1)
    const native = {
      ...payload,
      output_config: { effort: "low" },
      thinking: { type: "adaptive", display: "updates" },
      messages: [
        { role: "user", content: "question" },
        {
          role: "system",
          content: [
            {
              type: "text",
              text: "turn controls",
              cache_control: { type: "ephemeral" },
            },
          ],
          output_config: { effort: "high" },
        },
      ],
      tools: [
        { name: "Read", input_schema: { type: "object" }, defer_loading: true },
      ],
    }
    const nativeResponse = await runtimeContext.run(context, () =>
      app.request("http://localhost/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "anthropic-beta":
            "per-turn-control-2026-07-01,thinking-display-updates-2026-08-18,advanced-tool-use-2025-11-20",
        },
        body: JSON.stringify(native),
      }),
    )
    expect(nativeResponse.status).toBe(200)
    expect(wireBodies[1]).toMatchObject(native)
    expect(wireBetas[1]).toContain("per-turn-control-2026-07-01")
    expect(wireBetas[1]).toContain("thinking-display-updates-2026-08-18")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(
      listUsageLogs({ accountId: enterpriseAccount.id }).logs[0],
    ).toMatchObject({
      requestedEffort: "high",
      reasoningEffort: "high",
    })
  })
  test("normalizes advertised endpoints and rejects unsafe values", () => {
    expect(
      normalizeCopilotApiEndpoint("https://api.business.githubcopilot.com/"),
    ).toBe("https://api.business.githubcopilot.com")
    expect(
      normalizeCopilotApiEndpoint("https://copilot-api.example.ghe.com"),
    ).toBe("https://copilot-api.example.ghe.com")
    expect(
      normalizeCopilotApiEndpoint("http://api.githubcopilot.com"),
    ).toBeUndefined()
    expect(normalizeCopilotApiEndpoint("not a url")).toBeUndefined()
    expect(normalizeCopilotApiEndpoint(undefined)).toBeUndefined()
  })

  test("uses the API endpoint advertised by the Copilot token", async () => {
    const requestedUrls = new Array<string>()
    installFetchMock("https://api.business.githubcopilot.com", requestedUrls)

    const context =
      await runtimeManager.prepareAccountContext(enterpriseAccount)
    runtimeManager.commitActiveContext(context)

    expect(runtimeManager.getActiveModels()?.data[0]?.id).toBe("model-e")
    expect(requestedUrls).toContain(
      "https://api.business.githubcopilot.com/models",
    )
    expect(
      requestedUrls.some((url) =>
        url.startsWith("https://api.enterprise.githubcopilot.com"),
      ),
    ).toBe(false)
  })

  test("falls back to the account type host without an advertised endpoint", async () => {
    const requestedUrls = new Array<string>()
    installFetchMock(undefined, requestedUrls)

    let thrown: unknown
    try {
      await runtimeManager.prepareAccountContext(enterpriseAccount)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Error)
    expect(requestedUrls).toContain(
      "https://api.enterprise.githubcopilot.com/models",
    )
  })
})
