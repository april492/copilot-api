import type {
  AnthropicCacheControl,
  AnthropicMessagesPayload,
  AnthropicTextBlock,
  AnthropicUserMessage,
  AnthropicSystemMessage,
} from "./anthropic-types"

// Anthropic rejects requests with more than 4 cache_control breakpoints.
const MAX_CACHE_BREAKPOINTS = 4

export function usesPerTurnControl(header: string | undefined): boolean {
  return (
    header
      ?.split(",")
      .some((feature) => feature.trim() === "per-turn-control-2026-07-01")
    ?? false
  )
}

interface AnthropicToolLike {
  [key: string]: unknown
  name?: unknown
  description?: unknown
  input_schema?: unknown
  type?: unknown
  cache_control?: unknown
  defer_loading?: unknown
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
  if (typeof tool.defer_loading === "boolean") {
    sanitized.defer_loading = tool.defer_loading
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

function preserveInitialCacheCoverage(
  payload: AnthropicMessagesPayload,
  environment: AnthropicTextBlock,
  first: AnthropicUserMessage,
): void {
  const messageHolders = collectMessageCacheHolders(payload)
  const tools = [
    ...(payload.tools ?? []),
    ...payload.messages.flatMap((message) =>
      message.role === "system" ? (message.tools ?? []) : [],
    ),
  ]
  const prefix = [
    ...tools,
    ...(Array.isArray(payload.system) ? payload.system : []),
  ]
  const points =
    prefix.filter((holder) => holder.cache_control).length
    + messageHolders.length
  const control =
    environment.cache_control
    ?? readCacheControl(messageHolders.at(-1)?.cache_control)
  if (!control) return
  if (!environment.cache_control) {
    if (points < MAX_CACHE_BREAKPOINTS) environment.cache_control = control
    return
  }
  const last = (first.content as Array<CacheControlHolder>).at(-1)
  if (!last || last.cache_control) return
  if (points >= MAX_CACHE_BREAKPOINTS) delete environment.cache_control
  last.cache_control = control
}

function canPromoteInitialFrame(frame: AnthropicSystemMessage): boolean {
  return (
    Object.keys(frame).every((key) =>
      ["content", "output_config", "role"].includes(key),
    ) && Object.keys(frame.output_config ?? {}).every((key) => key === "effort")
  )
}

export function optimizeClaudeCodePrefix(
  payload: AnthropicMessagesPayload,
): void {
  const first = payload.messages.at(0)
  const frame = payload.messages.at(1)
  if (
    payload.cache_control
    || first?.role !== "user"
    || frame?.role !== "system"
    || !Array.isArray(first.content)
  )
    return
  const blocks: Array<AnthropicTextBlock> =
    typeof frame.content === "string" ?
      [{ type: "text", text: frame.content }]
    : frame.content
  if (blocks.length !== 1 || !blocks[0].text.startsWith("# Environment\n"))
    return
  if (!canPromoteInitialFrame(frame)) return
  if (
    blocks[0].cache_control?.ttl !== "1h"
    && first.content.some(
      (block) =>
        readCacheControl((block as CacheControlHolder).cache_control)?.ttl
        === "1h",
    )
  )
    return
  const prefix: Array<AnthropicTextBlock> =
    typeof payload.system === "string" ?
      [{ type: "text", text: payload.system }]
    : (payload.system ?? [])
  // No assistant has run yet; the initial environment can join the static prefix.
  payload.system = [...prefix, ...blocks]
  payload.output_config = { ...payload.output_config, ...frame.output_config }
  payload.messages.splice(1, 1)
  preserveInitialCacheCoverage(payload, blocks[0], first)
}

export function sanitizeAnthropicPayload(
  payload: AnthropicMessagesPayload,
  anthropicBetaHeader?: string,
): void {
  // Remove unsupported fields that Copilot API rejects.
  // biome-ignore lint/performance/noDelete: cleaning up unsupported fields
  delete (payload as unknown as Record<string, unknown>).context_management

  // Native Claude Code owns frame order and cache breakpoints.
  if (usesPerTurnControl(anthropicBetaHeader)) return
  normalizeSystemPrompt(payload)

  if (Array.isArray(payload.tools)) {
    payload.tools = payload.tools.map((tool) =>
      sanitizeAnthropicTool(tool as AnthropicToolLike),
    ) as unknown as AnthropicMessagesPayload["tools"]
  }

  limitCacheBreakpoints(payload)
}
