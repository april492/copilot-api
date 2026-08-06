import { expect, test } from "bun:test"

import {
  isAnthropicStreamCommitEvent,
  isRetryableStreamFailure,
  monitorAnthropicStream,
} from "~/routes/messages/stream-liveness"

test("emits semantic heartbeats while the upstream stream is idle", async () => {
  let release: ((value: IteratorResult<string>) => void) | undefined
  const source: AsyncIterable<string> = {
    [Symbol.asyncIterator]() {
      return {
        next: () =>
          new Promise((resolve) => {
            release = resolve
          }),
      }
    },
  }

  const stream = monitorAnthropicStream(source, {
    heartbeatMs: 10,
  })[Symbol.asyncIterator]()

  expect(await stream.next()).toEqual({
    done: false,
    value: { type: "heartbeat" },
  })

  release?.({ done: false, value: "chunk" })
  expect(await stream.next()).toEqual({
    done: false,
    value: { type: "event", value: "chunk" },
  })
})

test("surfaces an upstream stream error", async () => {
  const source: AsyncIterable<string> = {
    [Symbol.asyncIterator]() {
      return { next: () => Promise.reject(new Error("ECONNRESET")) }
    },
  }

  const stream = monitorAnthropicStream(source)
  expect(await stream.next()).toEqual({
    done: false,
    value: { type: "error", message: "ECONNRESET" },
  })
  expect(await stream.next()).toEqual({ done: true, value: undefined })
})

test("commits only after visible content or a tool starts", () => {
  expect(
    isAnthropicStreamCommitEvent(
      "message_start",
      JSON.stringify({ type: "message_start" }),
    ),
  ).toBe(false)
  expect(
    isAnthropicStreamCommitEvent(
      "content_block_delta",
      JSON.stringify({
        type: "content_block_delta",
        delta: { type: "thinking_delta", thinking: "hidden" },
      }),
    ),
  ).toBe(false)
  expect(
    isAnthropicStreamCommitEvent(
      "content_block_delta",
      JSON.stringify({
        type: "content_block_delta",
        delta: { type: "text_delta", text: "visible" },
      }),
    ),
  ).toBe(true)
  expect(
    isAnthropicStreamCommitEvent(
      "content_block_start",
      JSON.stringify({
        type: "content_block_start",
        content_block: { type: "tool_use", id: "tool_1", name: "Bash" },
      }),
    ),
  ).toBe(true)
})

test("recognizes transient upstream stream failures", () => {
  expect(isRetryableStreamFailure("ECONNRESET")).toBe(true)
  expect(
    isRetryableStreamFailure("The socket connection was closed unexpectedly"),
  ).toBe(true)
  expect(isRetryableStreamFailure("status 504")).toBe(true)
  expect(isRetryableStreamFailure("invalid tool schema")).toBe(false)
})
