import { events } from "fetch-event-stream"

export interface UpstreamUsage {
  nanoAiu: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ?
    (value as Record<string, unknown>)
  : null

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ?
    value
  : null

function readTokenUsage(
  usage: Record<string, unknown>,
): Partial<UpstreamUsage> {
  const cached =
    count(usage.cache_read_input_tokens)
    ?? count(record(usage.input_tokens_details)?.cached_tokens)
    ?? count(record(usage.prompt_tokens_details)?.cached_tokens)
  let inputTokens = count(usage.prompt_tokens) ?? count(usage.input_tokens)
  if (
    inputTokens !== null
    && ("prompt_tokens" in usage || "input_tokens_details" in usage)
  ) {
    inputTokens = Math.max(0, inputTokens - (cached ?? 0))
  }
  return {
    inputTokens,
    outputTokens: count(usage.output_tokens) ?? count(usage.completion_tokens),
    cacheReadTokens: cached,
    cacheWriteTokens: count(usage.cache_creation_input_tokens),
  }
}

function readBillingTokens(details: Array<unknown>): Partial<UpstreamUsage> {
  const totals = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  for (const item of details) {
    const detail = record(item)
    const type =
      detail?.token_type === "cache_write_1h" ?
        "cache_write"
      : detail?.token_type
    const tokens = count(detail?.token_count)
    if (typeof type === "string" && type in totals && tokens !== null) {
      totals[type as keyof typeof totals] += tokens
    }
  }
  return {
    inputTokens: totals.input,
    outputTokens: totals.output,
    cacheReadTokens: totals.cache_read,
    cacheWriteTokens: totals.cache_write,
  }
}

export function readUpstreamUsage(payload: unknown): Partial<UpstreamUsage> {
  const root = record(payload)
  if (!root) return {}
  const response = record(root.response) ?? record(root.message) ?? root
  const usage = record(response.usage)
  const billing =
    record(root.copilot_usage)
    ?? record(response.copilot_usage)
    ?? record(usage?.copilot_usage)
  const result: Partial<UpstreamUsage> = usage ? readTokenUsage(usage) : {}
  const nanoAiu = count(billing?.total_nano_aiu)
  if (nanoAiu !== null) result.nanoAiu = nanoAiu
  if (Array.isArray(billing?.token_details)) {
    Object.assign(result, readBillingTokens(billing.token_details))
  }
  return result
}

export async function readResponseUsage(
  response: Parameters<typeof events>[0],
): Promise<UpstreamUsage> {
  const usage: UpstreamUsage = {
    nanoAiu: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
  }
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    for await (const event of events(response)) {
      if (!event.data || event.data === "[DONE]") continue
      const next = readUpstreamUsage(JSON.parse(event.data))
      for (const key of Object.keys(next) as Array<keyof UpstreamUsage>) {
        if (next[key] !== null) usage[key] = next[key] ?? usage[key]
      }
    }
  } else {
    Object.assign(usage, readUpstreamUsage(await response.json()))
  }
  return usage
}
