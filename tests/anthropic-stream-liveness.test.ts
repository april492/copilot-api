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
    idleTimeoutMs: 200,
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

test("ends a stream whose upstream stays idle", async () => {
  const source: AsyncIterable<string> = {
    [Symbol.asyncIterator]() {
      return { next: () => new Promise(() => {}) }
    },
  }

  const stream = monitorAnthropicStream(source, {
    heartbeatMs: 10,
    idleTimeoutMs: 80,
  })[Symbol.asyncIterator]()

  const activities: Array<{ type: string }> = []
  while (true) {
    const result = await stream.next()
    if (result.done) throw new Error("stream ended before idle timeout")
    const activity = result.value
    activities.push(activity)
    if (activity.type === "idle_timeout") break
  }

  expect(activities).toContainEqual({ type: "heartbeat" })
  expect(activities.at(-1)).toEqual({ type: "idle_timeout" })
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
