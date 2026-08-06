const DEFAULT_HEARTBEAT_MS = 15_000

export type StreamActivity<T> =
  | { type: "event"; value: T }
  | { type: "heartbeat" }
  | { type: "error"; message: string }

export async function* monitorAnthropicStream<T>(
  source: AsyncIterable<T>,
  options: {
    heartbeatMs?: number
  } = {},
): AsyncGenerator<StreamActivity<T>> {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const iterator = source[Symbol.asyncIterator]()
  let nextEvent = iterator.next()

  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const activity = await Promise.race([
        nextEvent.then(
          (result) => ({ type: "event" as const, result }),
          (error: unknown) => ({
            type: "error" as const,
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
        new Promise<{ type: "tick" }>((resolve) => {
          timer = setTimeout(() => resolve({ type: "tick" }), heartbeatMs)
        }),
      ])
      if (timer) clearTimeout(timer)

      if (activity.type === "error") {
        yield activity
        return
      }

      if (activity.type === "event") {
        if (activity.result.done) return
        nextEvent = iterator.next()
        yield { type: "event", value: activity.result.value }
        continue
      }

      yield { type: "heartbeat" }
    }
  } finally {
    void iterator.return?.().catch(() => {})
  }
}

export const anthropicPingEvent = {
  event: "ping",
  data: JSON.stringify({ type: "ping" }),
}
