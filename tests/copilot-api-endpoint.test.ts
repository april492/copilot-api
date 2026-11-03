import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"

import type { Account } from "../src/lib/accounts"

import { normalizeCopilotApiEndpoint } from "../src/lib/api-config"
import { mergeConfigWithDefaults, saveConfig } from "../src/lib/config"
import { copilotTokenManager } from "../src/lib/copilot-token-manager"
import { ensurePaths } from "../src/lib/paths"
import { runtimeManager } from "../src/lib/runtime-manager"
import { state } from "../src/lib/state"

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
        supported_endpoints: ["/chat/completions"],
        capabilities: {
          family: "test",
          limits: { max_output_tokens: 1024, max_prompt_tokens: 4096 },
          object: "capabilities",
          supports: { streaming: true },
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

describe("Copilot API endpoint resolution", () => {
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
