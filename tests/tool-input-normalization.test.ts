import { describe, expect, test } from "bun:test"

import type { AnthropicResponse } from "~/routes/messages/anthropic-types"

import {
  createToolInputStreamState,
  normalizeAnthropicToolInputs,
  normalizeAnthropicToolStreamEvent,
} from "~/routes/messages/tool-input-normalization"

describe("Anthropic tool input normalization", () => {
  test("renames WebSearch command to query without changing other tools", () => {
    const response: AnthropicResponse = {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-opus-4-8",
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [
        {
          type: "tool_use",
          id: "toolu_search",
          name: "WebSearch",
          input: { command: "official Microsoft support" },
        },
        {
          type: "tool_use",
          id: "toolu_bash",
          name: "Bash",
          input: { command: "pwd" },
        },
      ],
    }

    normalizeAnthropicToolInputs(response)

    expect(response.content[0]).toMatchObject({
      name: "WebSearch",
      input: { query: "official Microsoft support" },
    })
    expect(response.content[1]).toMatchObject({
      name: "Bash",
      input: { command: "pwd" },
    })
  })

  test("keeps a valid WebSearch query and removes an extra command", () => {
    const response: AnthropicResponse = {
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-opus-4-8",
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [
        {
          type: "tool_use",
          id: "toolu_search",
          name: "WebSearch",
          input: { query: "correct query", command: "wrong query" },
        },
      ],
    }

    normalizeAnthropicToolInputs(response)

    expect(response.content[0]).toMatchObject({
      input: { query: "correct query" },
    })
    expect(
      (response.content[0] as { input: Record<string, unknown> }).input,
    ).not.toHaveProperty("command")
  })

  test("normalizes a split streaming WebSearch input before block stop", () => {
    const state = createToolInputStreamState()
    const start = JSON.stringify({
      type: "content_block_start",
      index: 1,
      content_block: {
        type: "tool_use",
        id: "toolu_search",
        name: "WebSearch",
        input: {},
      },
    })
    const firstDelta = JSON.stringify({
      type: "content_block_delta",
      index: 1,
      delta: { type: "input_json_delta", partial_json: '{"com' },
    })
    const secondDelta = JSON.stringify({
      type: "content_block_delta",
      index: 1,
      delta: {
        type: "input_json_delta",
        partial_json: 'mand":"official Microsoft support"}',
      },
    })
    const stop = JSON.stringify({ type: "content_block_stop", index: 1 })

    expect(
      normalizeAnthropicToolStreamEvent("content_block_start", start, state),
    ).toEqual([{ event: "content_block_start", data: start }])
    expect(
      normalizeAnthropicToolStreamEvent(
        "content_block_delta",
        firstDelta,
        state,
      ),
    ).toEqual([])
    expect(
      normalizeAnthropicToolStreamEvent(
        "content_block_delta",
        secondDelta,
        state,
      ),
    ).toEqual([])

    const normalized = normalizeAnthropicToolStreamEvent(
      "content_block_stop",
      stop,
      state,
    )

    expect(normalized).toHaveLength(2)
    expect(JSON.parse(normalized[0]?.data ?? "")).toEqual({
      type: "content_block_delta",
      index: 1,
      delta: {
        type: "input_json_delta",
        partial_json: '{"query":"official Microsoft support"}',
      },
    })
    expect(normalized[1]).toEqual({ event: "content_block_stop", data: stop })
  })

  test("completes a stream when the final message delta has no message stop", () => {
    const state = createToolInputStreamState()
    const delta = JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 4 },
    })

    expect(
      normalizeAnthropicToolStreamEvent("message_delta", delta, state),
    ).toEqual([
      { event: "message_delta", data: delta },
      {
        event: "message_stop",
        data: JSON.stringify({ type: "message_stop" }),
      },
    ])
    expect(state.messageCompleted).toBe(true)

    const stop = JSON.stringify({ type: "message_stop" })
    expect(
      normalizeAnthropicToolStreamEvent("message_stop", stop, state),
    ).toEqual([])
  })
})
