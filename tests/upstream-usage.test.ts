import { describe, expect, test } from "bun:test"

import { readResponseUsage, readUpstreamUsage } from "~/lib/upstream-usage"
import { parseUsageRecordBody } from "~/services/github/get-enterprise-member-usage"

describe("upstream billing and cache usage", () => {
  test("includes the separate one-hour cache write category", () => {
    expect(
      readUpstreamUsage({
        copilot_usage: {
          total_nano_aiu: 3638800000,
          token_details: [
            { token_type: "input", token_count: 15 },
            { token_type: "output", token_count: 4 },
            { token_type: "cache_write", token_count: 0 },
            { token_type: "cache_write_1h", token_count: 4531 },
          ],
        },
      }),
    ).toMatchObject({
      nanoAiu: 3638800000,
      inputTokens: 15,
      outputTokens: 4,
      cacheWriteTokens: 4531,
    })
  })
  test("ignores a billing-like string inside generated content", async () => {
    const response = Response.json({
      choices: [{ message: { content: '{"total_nano_aiu":999000000000}' } }],
    })
    expect((await readResponseUsage(response)).nanoAiu).toBeNull()
  })

  test("reads billing tokens and zero credits without treating them as missing", () => {
    const payload = {
      copilot_usage: {
        total_nano_aiu: 0,
        token_details: [
          { token_type: "input", token_count: 12 },
          { token_type: "output", token_count: 8 },
          { token_type: "cache_read", token_count: 2000 },
          { token_type: "cache_write", token_count: 300 },
        ],
      },
    }
    expect(readUpstreamUsage(payload)).toEqual({
      nanoAiu: 0,
      inputTokens: 12,
      outputTokens: 8,
      cacheReadTokens: 2000,
      cacheWriteTokens: 300,
    })
  })

  test("uses cumulative final SSE values instead of adding repeated billing events", async () => {
    const response = new Response(
      [
        'data: {"message":{"usage":{"input_tokens":10,"cache_read_input_tokens":100,"cache_creation_input_tokens":20}}}',
        'data: {"usage":{"output_tokens":4}}',
        'data: {"copilot_usage":{"total_nano_aiu":123456789}}',
        'data: {"copilot_usage":{"total_nano_aiu":123456789}}',
        "data: [DONE]",
        "",
      ].join("\n\n"),
      { headers: { "content-type": "text/event-stream" } },
    )
    expect(await readResponseUsage(response)).toEqual({
      nanoAiu: 123456789,
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 100,
      cacheWriteTokens: 20,
    })
  })

  test("OpenAI prompt tokens include cache reads, Anthropic input tokens exclude them", () => {
    expect(
      readUpstreamUsage({
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 10,
          prompt_tokens_details: { cached_tokens: 800 },
        },
      }),
    ).toMatchObject({
      inputTokens: 200,
      cacheReadTokens: 800,
      cacheWriteTokens: null,
    })
    expect(
      readUpstreamUsage({
        usage: {
          input_tokens: 200,
          output_tokens: 10,
          cache_read_input_tokens: 800,
          cache_creation_input_tokens: 0,
        },
      }),
    ).toMatchObject({
      inputTokens: 200,
      cacheReadTokens: 800,
      cacheWriteTokens: 0,
    })
  })

  test("enterprise records leave absent token usage unknown", () => {
    expect(parseUsageRecordBody('{"model":"opus","content":[]}')).toMatchObject(
      {
        credits: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
      },
    )
  })
})
