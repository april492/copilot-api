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

export function isRetryableStreamFailure(message: string): boolean {
  return /ECONNRESET|socket connection was closed|fetch failed|\b50[234]\b|timed? out/i.test(
    message,
  )
}

export function isAnthropicStreamCommitEvent(
  eventName: string | undefined,
  data: string,
): boolean {
  const payload = parseEventData(data)
  const type = eventName ?? payload?.type
  if (type === "message_delta" || type === "message_stop") return true

  if (type === "content_block_start") {
    const block = getRecord(payload?.content_block)
    return block?.type === "tool_use" || block?.type === "server_tool_use"
  }

  if (type !== "content_block_delta") return false
  const delta = getRecord(payload?.delta)
  if (delta?.type === "input_json_delta") return true
  return delta?.type === "text_delta" && Boolean(delta.text)
}

function parseEventData(data: string): Record<string, unknown> | null {
  try {
    return getRecord(JSON.parse(data))
  } catch {
    return null
  }
}

function getRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ?
      (value as Record<string, unknown>)
    : null
}
