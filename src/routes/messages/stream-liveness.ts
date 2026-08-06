const DEFAULT_HEARTBEAT_MS = 15_000
const DEFAULT_IDLE_TIMEOUT_MS = 120_000

export type StreamActivity<T> =
  | { type: "event"; value: T }
  | { type: "heartbeat" }
  | { type: "idle_timeout" }
  | { type: "error"; message: string }

export async function* monitorAnthropicStream<T>(
  source: AsyncIterable<T>,
  options: {
    heartbeatMs?: number
    idleTimeoutMs?: number
  } = {},
): AsyncGenerator<StreamActivity<T>> {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  const iterator = source[Symbol.asyncIterator]()
  let lastUpstreamEventAt = Date.now()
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
        lastUpstreamEventAt = Date.now()
        nextEvent = iterator.next()
        yield { type: "event", value: activity.result.value }
        continue
      }

      if (Date.now() - lastUpstreamEventAt >= idleTimeoutMs) {
        yield { type: "idle_timeout" }
        return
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
