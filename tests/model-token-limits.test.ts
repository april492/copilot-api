import { describe, expect, test } from "bun:test"

import {
  expandContextTierModels,
  resolveUpstreamModelId,
} from "../src/lib/model-context-tiers"
import {
  type Model,
  resolveModelTokenLimits,
} from "../src/services/copilot/get-models"

describe("resolveModelTokenLimits", () => {
  test("keeps input, output and total context limits separate", () => {
    expect(
      resolveModelTokenLimits({
        capabilities: {
          limits: {
            max_context_window_tokens: 264_000,
            max_output_tokens: 64_000,
            max_prompt_tokens: 200_000,
          },
        },
      }),
    ).toEqual({
      contextWindowTokens: 264_000,
      maxOutputTokens: 64_000,
      maxPromptTokens: 200_000,
    })
  })
})

describe("long-context model aliases", () => {
  test("keeps upstream entries that do not publish capabilities", () => {
    const model = {
      id: "metadata-only-model",
      name: "Metadata only",
      object: "model",
      preview: false,
      vendor: "GitHub",
      version: "1",
      model_picker_enabled: false,
    } as unknown as Model

    const models = expandContextTierModels({
      object: "list",
      data: [model],
    })

    expect(models.data).toEqual([model])
  })

  test("keeps Claude Opus 5 on 200K by default and exposes a 1M alias", () => {
    const models = expandContextTierModels({
      object: "list",
      data: [
        {
          id: "claude-opus-5",
          name: "Claude Opus 5",
          object: "model",
          preview: false,
          vendor: "Anthropic",
          version: "claude-opus-5",
          model_picker_enabled: true,
          capabilities: {
            family: "claude-opus-5",
            object: "model_capabilities",
            tokenizer: "o200k_base",
            type: "chat",
            limits: {
              max_context_window_tokens: 1_000_000,
              max_output_tokens: 64_000,
              max_prompt_tokens: 936_000,
            },
            supports: {
              streaming: true,
            },
          },
          supported_endpoints: ["/v1/messages", "/chat/completions"],
        },
      ],
    })

    expect(
      models.data.find((model) => model.id === "claude-opus-5")?.capabilities
        .limits,
    ).toMatchObject({
      max_context_window_tokens: 264_000,
      max_output_tokens: 64_000,
      max_prompt_tokens: 200_000,
    })
    expect(
      models.data.find((model) => model.id === "claude-opus-5-1m")?.capabilities
        .limits,
    ).toMatchObject({
      max_context_window_tokens: 1_000_000,
      max_output_tokens: 64_000,
      max_prompt_tokens: 936_000,
    })
    expect(resolveUpstreamModelId("claude-opus-5-1m")).toBe("claude-opus-5")
    expect(resolveUpstreamModelId("customer-model-1m")).toBe(
      "customer-model-1m",
    )
  })
})
