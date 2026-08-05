import { describe, expect, test } from "bun:test"

import { resolveModelTokenLimits } from "../src/services/copilot/get-models"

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
