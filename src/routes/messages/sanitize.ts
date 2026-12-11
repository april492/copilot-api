import type {
  AnthropicCacheControl,
  AnthropicMessagesPayload,
  AnthropicTextBlock,
} from "./anthropic-types"

// Anthropic rejects requests with more than 4 cache_control breakpoints.
const MAX_CACHE_BREAKPOINTS = 4

interface AnthropicToolLike {
  [key: string]: unknown
  name?: unknown
  description?: unknown
  input_schema?: unknown
  type?: unknown
  cache_control?: unknown
}

interface CacheControlHolder {
  cache_control?: unknown
}

const readCacheControl = (
  value: unknown,
): AnthropicCacheControl | undefined => {
  if (!value || typeof value !== "object") return undefined

  const cacheControl = value as { type?: unknown; ttl?: unknown }
  if (cacheControl.type !== "ephemeral") return undefined

  return cacheControl.ttl === "5m" || cacheControl.ttl === "1h" ?
      { type: "ephemeral", ttl: cacheControl.ttl }
    : { type: "ephemeral" }
}

const sanitizeAnthropicTool = (
  tool: AnthropicToolLike,
): Record<string, unknown> => {
  if (
    typeof tool.type === "string"
    && (tool.type.startsWith("web_search_")
      || tool.type.startsWith("web_fetch_"))
  ) {
    return { ...tool }
  }

  const sanitized: Record<string, unknown> = {}

  if (typeof tool.name === "string") {
    sanitized.name = tool.name
  }

  if (typeof tool.description === "string") {
    sanitized.description = tool.description
  }

  if (tool.input_schema && typeof tool.input_schema === "object") {
    sanitized.input_schema = tool.input_schema
  }

  const cacheControl = readCacheControl(tool.cache_control)
  if (cacheControl) {
    sanitized.cache_control = cacheControl
  }

  return sanitized
}

const toSystemTextBlock = (block: unknown): AnthropicTextBlock | undefined => {
  if (!block || typeof block !== "object") return undefined

  const candidate = block as {
    type?: unknown
    text?: unknown
    cache_control?: unknown
  }
  if (candidate.type !== "text" || typeof candidate.text !== "string") {
    return undefined
  }

  const textBlock: AnthropicTextBlock = { type: "text", text: candidate.text }
  const cacheControl = readCacheControl(candidate.cache_control)
  if (cacheControl) textBlock.cache_control = cacheControl
  return textBlock
}

const collectSystemBlocks = (content: unknown): Array<AnthropicTextBlock> => {
  if (typeof content === "string") return [{ type: "text", text: content }]
  if (!Array.isArray(content)) return []

  return content
    .map((block) => toSystemTextBlock(block))
    .filter((block): block is AnthropicTextBlock => block !== undefined)
}

/**
 * Hoists `role: "system"` messages into the top-level system prompt.
 * Block structure (and cache_control) is kept only when a breakpoint exists,
 * otherwise the system prompt is flattened to a single string as before.
 */
const normalizeSystemPrompt = (payload: AnthropicMessagesPayload): void => {
  const systemBlocks = collectSystemBlocks(payload.system)

  payload.messages = payload.messages.filter((message) => {
    if ((message as { role: string }).role !== "system") return true

    systemBlocks.push(
      ...collectSystemBlocks((message as { content?: unknown }).content),
    )
    return false
  })

  if (systemBlocks.length === 0) return

  if (systemBlocks.some((block) => block.cache_control)) {
    payload.system = systemBlocks.filter((block) => block.text.length > 0)
    return
  }

  payload.system = systemBlocks.map((block) => block.text).join("\n\n")
}

const collectMessageCacheHolders = (
  payload: AnthropicMessagesPayload,
): Array<CacheControlHolder> => {
  const holders = new Array<CacheControlHolder>()

  for (const message of payload.messages) {
    const content = (message as { content?: unknown }).content
    if (!Array.isArray(content)) continue

    for (const block of content) {
      if (
        block
        && typeof block === "object"
        && (block as CacheControlHolder).cache_control !== undefined
      ) {
        holders.push(block as CacheControlHolder)
      }
    }
  }

  return holders
}

/**
 * Keeps the total number of cache breakpoints within Anthropic's limit.
 * The last tools/system breakpoint (largest reusable static prefix) and the
 * latest message breakpoints (incremental conversation cache) are kept.
 */
const limitCacheBreakpoints = (payload: AnthropicMessagesPayload): void => {
  const prefixHolders = new Array<CacheControlHolder>()

  for (const tool of payload.tools ?? []) {
    if ((tool as CacheControlHolder).cache_control !== undefined) {
      prefixHolders.push(tool as CacheControlHolder)
    }
  }
  if (Array.isArray(payload.system)) {
    for (const block of payload.system) {
      if (block.cache_control !== undefined) prefixHolders.push(block)
    }
  }

  const messageHolders = collectMessageCacheHolders(payload)
  let excess =
    prefixHolders.length + messageHolders.length - MAX_CACHE_BREAKPOINTS
  if (excess <= 0) return

  const removable = [...prefixHolders.slice(0, -1), ...messageHolders]
  for (const holder of removable) {
    if (excess <= 0) break
    delete holder.cache_control
    excess--
  }
}

export function sanitizeAnthropicPayload(
  payload: AnthropicMessagesPayload,
): void {
  // Remove unsupported fields that Copilot API rejects.
  // biome-ignore lint/performance/noDelete: cleaning up unsupported fields
  delete (payload as unknown as Record<string, unknown>).context_management

  normalizeSystemPrompt(payload)

  if (Array.isArray(payload.tools)) {
    payload.tools = payload.tools.map((tool) =>
      sanitizeAnthropicTool(tool as AnthropicToolLike),
    ) as unknown as AnthropicMessagesPayload["tools"]
  }

  limitCacheBreakpoints(payload)
}
