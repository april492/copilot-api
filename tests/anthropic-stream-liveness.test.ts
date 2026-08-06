import { expect, test } from "bun:test"

import { monitorAnthropicStream } from "~/routes/messages/stream-liveness"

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
