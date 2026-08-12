import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"

import type { Model, ModelsResponse } from "../src/services/copilot/get-models"

import { copilotTokenManager } from "../src/lib/copilot-token-manager"
import { normalizeConversationId } from "../src/lib/session"
import { state } from "../src/lib/state"
import { completionRoutes } from "../src/routes/chat-completions/route"
import { geminiRoutes } from "../src/routes/gemini/route"
import { messageRoutes } from "../src/routes/messages/route"
import { responsesRoutes } from "../src/routes/responses/route"

interface UpstreamRequestRecord {
  body?: unknown
  headers: Record<string, string>
  pathname: string
}

const originalFetch = globalThis.fetch
const originalSetTimeout = globalThis.setTimeout
const upstreamRequests: Array<UpstreamRequestRecord> = []
type TimeoutHandler = Parameters<typeof setTimeout>[0]

const tokenManager = copilotTokenManager as unknown as {
  tokenExpiresAt: number
}

function getGenerationRequests(): Array<UpstreamRequestRecord> {
  return upstreamRequests.filter(
    (request) => request.pathname !== "/copilot_internal/user",
  )
}

function getRequestUrl(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input
  }

  if (input instanceof URL) {
    return input.toString()
  }

  return input.url
}

function createModel(id: string, supportedEndpoints: Array<string>): Model {
  return {
    id,
    name: id,
    object: "model",
    preview: false,
    vendor: "test",
    version: "1",
    model_picker_enabled: true,
    supported_endpoints: supportedEndpoints,
    capabilities: {
      family: "test",
      object: "capabilities",
      tokenizer: "test",
      type: "chat",
      limits: {
        max_output_tokens: 1024,
      },
      supports: {
        streaming: true,
      },
    },
  }
}

function setModels(models: Array<Model>): void {
  const payload: ModelsResponse = {
    object: "list",
    data: models,
  }
  state.models = payload
}

function createTestApp(): Hono {
  const app = new Hono()
  app.route("/v1/chat/completions", completionRoutes)
  app.route("/v1/messages", messageRoutes)
  app.route("/v1/responses", responsesRoutes)
  app.route("/v1beta/models", geminiRoutes)
  return app
}

function createSSEErrorResponse(
  events: Array<string>,
  errorMessage: string,
): Response {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(event))
        originalSetTimeout(() => controller.error(new Error(errorMessage)), 10)
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  )
}

function createChatStreamResponse(): Response {
  const chunks = [
    {
      id: "chat_stream_1",
      object: "chat.completion.chunk",
      created: 1,
      model: "native-fallback-model",
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: "fallback ok" },
          finish_reason: null,
          logprobs: null,
        },
      ],
    },
    {
      id: "chat_stream_1",
      object: "chat.completion.chunk",
      created: 1,
      model: "native-fallback-model",
      choices: [
        {
          index: 0,
          delta: {},
          finish_reason: "stop",
          logprobs: null,
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
    },
  ]
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
  body.push("data: [DONE]\n\n")
  return new Response(body.join(""), {
    headers: { "content-type": "text/event-stream" },
  })
}

function createFetchResponse(pathname: string, body: unknown): Response {
  const payload =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {}
  if (pathname === "/v1/messages") {
    if (payload.model === "native-fallback-model" && payload.stream === true) {
      return createSSEErrorResponse(
        ['event: message_start\ndata: {"type":"message_start"}\n\n'],
        "The socket connection was closed unexpectedly",
      )
    }
    if (payload.model === "native-committed-model" && payload.stream === true) {
      return createSSEErrorResponse(
        [
          'event: message_start\ndata: {"type":"message_start"}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"visible"}}\n\n',
        ],
        "The socket connection was closed unexpectedly",
      )
    }
    return Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      content: [{ type: "text", text: "ok" }],
      model: "fallback-messages-model",
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
      },
    })
  }

  if (pathname === "/responses") {
    return Response.json({
      id: "resp_1",
      object: "response",
      created_at: 1,
      model: "responses-model",
      output: [],
      output_text: "ok",
      status: "completed",
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        total_tokens: 2,
      },
      error: null,
      incomplete_details: null,
      instructions: null,
      metadata: null,
      parallel_tool_calls: true,
      temperature: null,
      tool_choice: "auto",
      tools: [],
      top_p: null,
    })
  }

  if (payload.stream === true) return createChatStreamResponse()

  return Response.json({
    id: "chat_1",
    object: "chat.completion",
    created: 1,
    model: "chat-model",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: "ok",
        },
        logprobs: null,
        finish_reason: "stop",
      },
    ],
  })
}

beforeEach(() => {
  upstreamRequests.length = 0
  state.accountType = "individual"
  state.copilotToken = "test-copilot-token"
  state.githubToken = "test-github-token"
  state.vsCodeVersion = "1.0.0"
  state.rateLimitSeconds = undefined
  state.lastRequestTimestamp = undefined
  state.rateLimitWait = false
  setModels([])
  tokenManager.tokenExpiresAt = Math.floor(Date.now() / 1000) + 3600

  globalThis.setTimeout = ((_handler: TimeoutHandler) =>
    0) as unknown as typeof setTimeout
  globalThis.fetch = ((input, init) => {
    const url = getRequestUrl(input)
    const pathname = new URL(url).pathname
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    const rawBody = init?.body
    let body: unknown
    if (typeof rawBody === "string") {
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = rawBody
      }
    } else {
      body = rawBody
    }

    upstreamRequests.push({
      body,
      pathname,
      headers,
    })

    return Promise.resolve(createFetchResponse(pathname, body))
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = originalFetch
  globalThis.setTimeout = originalSetTimeout
})

describe("session propagation", () => {
  test("falls back to chat when Messages fails before semantic output", async () => {
    setModels([
      createModel("native-fallback-model", [
        "/v1/messages",
        "/chat/completions",
      ]),
    ])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "native-fallback-model",
        max_tokens: 32,
        messages: [{ role: "user", content: "hello" }],
        stream: true,
      }),
    })
    const text = await response.text()

    expect(text).toContain("fallback ok")
    expect(text).toContain("event: message_stop")
    expect(getGenerationRequests().map((request) => request.pathname)).toEqual([
      "/v1/messages",
      "/chat/completions",
    ])
  })

  test("does not retry Messages after visible output", async () => {
    setModels([
      createModel("native-committed-model", [
        "/v1/messages",
        "/chat/completions",
      ]),
    ])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "native-committed-model",
        max_tokens: 32,
        messages: [{ role: "user", content: "hello" }],
        stream: true,
      }),
    })
    const text = await response.text()

    expect(text).toContain("visible")
    expect(text).toContain("event: error")
    expect(getGenerationRequests().map((request) => request.pathname)).toEqual([
      "/v1/messages",
    ])
  })

  test("routes 1M Claude Messages requests through chat completions", async () => {
    setModels([
      createModel("claude-opus-5-1m", [
        "/v1/messages",
        "/responses",
        "/chat/completions",
      ]),
    ])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-opus-5-1m",
        max_tokens: 32,
        output_config: { effort: "xhigh" },
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/chat/completions")
    expect(getGenerationRequests()[0]?.body).toMatchObject({
      reasoning_effort: "xhigh",
    })
  })

  test("passes x-session-id to native chat completions requests", async () => {
    setModels([createModel("chat-model", ["/chat/completions"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-session-id": "chat-thread-1",
      },
      body: JSON.stringify({
        model: "chat-model",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/chat/completions")
    expect(getGenerationRequests()[0]?.headers["x-interaction-id"]).toBe(
      normalizeConversationId("chat-thread-1"),
    )
  })

  test("passes x-session-id through messages fallback", async () => {
    setModels([createModel("fallback-messages-model", ["/v1/messages"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-session-id": "fallback-messages-thread",
      },
      body: JSON.stringify({
        model: "fallback-messages-model",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/v1/messages")
    expect(getGenerationRequests()[0]?.headers["x-interaction-id"]).toBe(
      normalizeConversationId("fallback-messages-thread"),
    )
  })

  test("passes x-session-id through responses fallback", async () => {
    setModels([createModel("fallback-responses-model", ["/responses"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-session-id": "fallback-responses-thread",
      },
      body: JSON.stringify({
        model: "fallback-responses-model",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/responses")
    expect(getGenerationRequests()[0]?.headers["x-interaction-id"]).toBe(
      normalizeConversationId("fallback-responses-thread"),
    )
  })

  test("prefers prompt_cache_key for direct responses requests", async () => {
    setModels([createModel("responses-model", ["/responses"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-session-id": "header-thread",
      },
      body: JSON.stringify({
        model: "responses-model",
        input: "hello",
        prompt_cache_key: "responses-thread-1",
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/responses")
    expect(getGenerationRequests()[0]?.headers["x-interaction-id"]).toBe(
      normalizeConversationId("responses-thread-1"),
    )
  })

  test("passes x-session-id through gemini requests", async () => {
    setModels([createModel("gemini-chat-model", ["/chat/completions"])])
    const app = createTestApp()

    const response = await app.request(
      "http://localhost/v1beta/models/gemini-chat-model:generateContent",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-session-id": "gemini-thread-1",
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: "hello" }],
            },
          ],
        }),
      },
    )

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/chat/completions")
    expect(getGenerationRequests()[0]?.headers["x-interaction-id"]).toBe(
      normalizeConversationId("gemini-thread-1"),
    )
  })
})

describe("routing guardrails", () => {
  test("resolves builtin model aliases before calling upstream chat", async () => {
    setModels([createModel("gemini-3.1-pro-preview", ["/chat/completions"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "gemini-3-pro-preview",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/chat/completions")
    expect(
      (getGenerationRequests()[0]?.body as { model?: string } | undefined)
        ?.model,
    ).toBe("gemini-3.1-pro-preview")
  })

  test("clamps direct responses max_output_tokens to the supported minimum", async () => {
    setModels([createModel("responses-model", ["/responses"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "responses-model",
        input: "hello",
        max_output_tokens: 1,
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/responses")
    expect(
      (
        getGenerationRequests()[0]?.body as
          | { max_output_tokens?: number }
          | undefined
      )?.max_output_tokens,
    ).toBe(16)
  })

  test("preserves built-in web search tools in direct responses requests", async () => {
    setModels([createModel("responses-model", ["/responses"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/responses", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "responses-model",
        input: "search the web",
        tools: [{ type: "web_search" }],
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/responses")
    expect(
      (
        getGenerationRequests()[0]?.body as
          | { tools?: Array<unknown> }
          | undefined
      )?.tools,
    ).toEqual([{ type: "web_search" }])
  })

  test("clamps responses fallback max_output_tokens converted from chat max_tokens", async () => {
    setModels([createModel("fallback-responses-model", ["/responses"])])
    const app = createTestApp()

    const response = await app.request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "fallback-responses-model",
        messages: [{ role: "user", content: "hello" }],
        max_tokens: 1,
        stream: false,
      }),
    })

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/responses")
    expect(
      (
        getGenerationRequests()[0]?.body as
          | { max_output_tokens?: number }
          | undefined
      )?.max_output_tokens,
    ).toBe(16)
  })

  test("routes gemini requests through responses fallback when chat is unsupported", async () => {
    setModels([createModel("gemini-responses-model", ["/responses"])])
    const app = createTestApp()

    const response = await app.request(
      "http://localhost/v1beta/models/gemini-responses-model:generateContent",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [{ text: "hello" }],
            },
          ],
        }),
      },
    )

    expect(response.status).toBe(200)
    expect(getGenerationRequests()[0]?.pathname).toBe("/responses")
  })
})
