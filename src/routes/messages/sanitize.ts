import type { AnthropicMessagesPayload } from "./anthropic-types"

interface AnthropicToolLike {
  [key: string]: unknown
  name?: unknown
  description?: unknown
  input_schema?: unknown
  type?: unknown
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

  return sanitized
}

export function sanitizeAnthropicPayload(
  payload: AnthropicMessagesPayload,
): void {
  // Remove unsupported fields that Copilot API rejects.
  // biome-ignore lint/performance/noDelete: cleaning up unsupported fields
  delete (payload as unknown as Record<string, unknown>).context_management

  const systemTexts = new Array<string>()
  if (typeof payload.system === "string") systemTexts.push(payload.system)
  else if (Array.isArray(payload.system)) {
    systemTexts.push(...payload.system.map((block) => block.text))
  }
  payload.messages = payload.messages.filter((message) => {
    if ((message as { role: string }).role !== "system") return true

    const content = (message as unknown as { content?: unknown }).content
    if (typeof content === "string") systemTexts.push(content)
    else if (Array.isArray(content)) {
      for (const block of content) {
        if (
          block
          && typeof block === "object"
          && (block as { type?: unknown }).type === "text"
          && typeof (block as { text?: unknown }).text === "string"
        ) {
          systemTexts.push((block as { text: string }).text)
        }
      }
    }
    return false
  })
  if (systemTexts.length > 0) payload.system = systemTexts.join("\n\n")

  if (!Array.isArray(payload.tools)) {
    return
  }

  payload.tools = payload.tools.map((tool) =>
    sanitizeAnthropicTool(tool as AnthropicToolLike),
  ) as unknown as AnthropicMessagesPayload["tools"]
}
