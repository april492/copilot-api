import { afterAll, beforeEach, describe, expect, test } from "bun:test"
import { Hono } from "hono"

import type { Model, ModelsResponse } from "../src/services/copilot/get-models"

import { copilotTokenManager } from "../src/lib/copilot-token-manager"
import { state } from "../src/lib/state"
import { messageRoutes } from "../src/routes/messages/route"

interface UpstreamRequest {
  body: Record<string, unknown>
  pathname: string
}

const originalFetch = globalThis.fetch
const originalSetTimeout = globalThis.setTimeout
const upstreamRequests: Array<UpstreamRequest> = []
type TimeoutHandler = Parameters<typeof setTimeout>[0]

const tokenManager = copilotTokenManager as unknown as {
  tokenExpiresAt: number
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
        max_output_tokens: 16_384,
      },
      supports: {
        streaming: true,
        ...(supportedEndpoints.includes("/responses") && {
          reasoning_effort: ["low"],
        }),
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

function createUpstreamResponse(pathname: string): Response {
  if (pathname === "/models") {
    return Response.json(state.models)
  }

  if (pathname === "/responses") {
    return Response.json({
      id: "resp_search",
      object: "response",
      created_at: 1,
      model: "gpt-5-mini",
      output: [
        {
          id: "search_1",
          type: "web_search_call",
          status: "completed",
          action: { type: "search", query: "OpenAI official website" },
        },
        {
          id: "message_1",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: "Official OpenAI website: https://openai.com/",
              annotations: [
                {
                  type: "url_citation",
                  url: "https://openai.com/",
                  title: "OpenAI",
                },
              ],
            },
          ],
        },
      ],
      output_text: null,
      status: "completed",
      usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
      error: null,
      incomplete_details: null,
      instructions: null,
      metadata: null,
      parallel_tool_calls: true,
      temperature: null,
      tool_choice: "auto",
      tools: [{ type: "web_search" }],
      top_p: null,
    })
  }

  return Response.json({
    id: "msg_fable",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "The official site is openai.com." }],
    model: "claude-fable-5",
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 30, output_tokens: 10 },
  })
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

beforeEach(() => {
  upstreamRequests.length = 0
  state.accountType = "individual"
  state.githubToken = "test-github-token"
  state.copilotToken = "test-copilot-token"
  state.rateLimitSeconds = undefined
  state.lastRequestTimestamp = undefined
  state.rateLimitWait = false
  tokenManager.tokenExpiresAt = Math.floor(Date.now() / 1000) + 3600
  setModels([
    createModel("claude-fable-5", ["/v1/messages"]),
    createModel("gpt-5-mini", ["/responses"]),
  ])

  globalThis.setTimeout = ((_handler: TimeoutHandler) =>
    0) as unknown as typeof setTimeout
  globalThis.fetch = ((input, init) => {
    const url = getRequestUrl(input)
    const pathname = new URL(url).pathname
    const rawBody = init?.body
    const body =
      typeof rawBody === "string" ?
        (JSON.parse(rawBody) as Record<string, unknown>)
      : {}
    upstreamRequests.push({ pathname, body })
    return Promise.resolve(createUpstreamResponse(pathname))
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = originalFetch
  globalThis.setTimeout = originalSetTimeout
})

describe("Anthropic server-side web search bridge", () => {
  test("keeps the requested model when the configured small model is unavailable", async () => {
    setModels([createModel("claude-haiku-4.5", ["/v1/messages"])])
    const app = new Hono()
    app.route("/v1/messages", messageRoutes)

    const response = await app.request("http://localhost/v1/messages", {
      method: "POST",
      headers: {
        "anthropic-beta": "test-beta",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-haiku-4.5",
        max_tokens: 16,
        stream: false,
        messages: [{ role: "user", content: "Summarize this page." }],
      }),
    })

    expect(response.status).toBe(200)
    expect(
      upstreamRequests.find((request) => request.pathname === "/v1/messages")
        ?.body.model,
    ).toBe("claude-haiku-4.5")
  })

  test("searches through Responses and injects results into the requested Messages model", async () => {
    const app = new Hono()
    app.route("/v1/messages", messageRoutes)

    const response = await app.request("http://localhost/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude-fable-5",
        max_tokens: 1024,
        output_config: { effort: "high" },
        stream: false,
        messages: [
          {
            role: "user",
            content: "Search the web for the official OpenAI website.",
          },
        ],
        tools: [
          {
            name: "Bash",
            description: "Run a shell command",
            input_schema: {
              type: "object",
              properties: { command: { type: "string" } },
              required: ["command"],
            },
          },
          {
            type: "web_search_20250305",
            name: "web_search",
            max_uses: 1,
          },
        ],
      }),
    })

    expect(response.status).toBe(200)
    const generationRequests = upstreamRequests.filter(
      (request) => request.pathname !== "/copilot_internal/user",
    )
    expect(generationRequests.map((request) => request.pathname)).toEqual([
      "/responses",
      "/v1/messages",
    ])

    expect(generationRequests[0]?.body.tools).toEqual([{ type: "web_search" }])
    expect(generationRequests[0]?.body.model).toBe("gpt-5-mini")
    expect(generationRequests[0]?.body.max_output_tokens).toBe(1024)
    expect(generationRequests[0]?.body.reasoning).toEqual({ effort: "low" })

    const finalRequest = generationRequests[1].body
    expect(finalRequest.model).toBe("claude-fable-5")
    expect(finalRequest.output_config).toBeUndefined()
    expect(finalRequest.tools).toEqual([
      {
        name: "Bash",
        description: "Run a shell command",
        input_schema: {
          type: "object",
          properties: { command: { type: "string" } },
          required: ["command"],
        },
      },
    ])
    expect(JSON.stringify(finalRequest.messages)).toContain(
      "Official OpenAI website: https://openai.com/",
    )
    expect(JSON.stringify(finalRequest.messages)).toContain(
      "Web search completed successfully.",
    )
  })
})
