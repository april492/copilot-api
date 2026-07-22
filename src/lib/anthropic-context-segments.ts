import type { AnthropicMessage } from "~/routes/messages/anthropic-types"

import type { ContextTrimSegment } from "./context-compression"

export function buildAnthropicTrimSegments(
  messages: Array<AnthropicMessage>,
): Array<ContextTrimSegment<AnthropicMessage>> {
  const turns = new Array<Array<AnthropicMessage>>()
  let current = new Array<AnthropicMessage>()

  const flushCurrent = () => {
    if (current.length === 0) return
    turns.push(current)
    current = []
  }

  for (const message of messages) {
    if (message.role === "user" && !hasToolResult(message)) {
      flushCurrent()
      current = [message]
      continue
    }
    current.push(message)
  }

  flushCurrent()
  const latestTurn = turns.pop()
  if (!latestTurn) return []

  const segments = turns.map((items) => ({ items, removable: true }))
  const latestSegments = splitLatestTurn(latestTurn)
  protectNewestRemovableSegment(latestSegments)
  segments.push(...latestSegments)
  return segments
}

function splitLatestTurn(
  messages: Array<AnthropicMessage>,
): Array<ContextTrimSegment<AnthropicMessage>> {
  const firstMessage = messages[0]
  if (firstMessage.role !== "user" || hasToolResult(firstMessage)) {
    return [{ items: messages, removable: false }]
  }

  const segments: Array<ContextTrimSegment<AnthropicMessage>> = [
    { items: [firstMessage], removable: false },
  ]
  let index = 1

  while (index < messages.length) {
    const assistantMessage = messages[index]
    if (
      assistantMessage.role === "assistant"
      && index + 1 < messages.length
      && hasToolResult(messages[index + 1])
    ) {
      segments.push({
        items: [assistantMessage, messages[index + 1]],
        removable: true,
      })
      index += 2
      continue
    }

    segments.push({ items: messages.slice(index), removable: false })
    break
  }

  return segments
}

function hasToolResult(message: AnthropicMessage): boolean {
  return (
    message.role === "user"
    && Array.isArray(message.content)
    && message.content.some((block) => block.type === "tool_result")
  )
}

function protectNewestRemovableSegment<T>(
  segments: Array<ContextTrimSegment<T>>,
): void {
  for (let index = segments.length - 1; index >= 0; index--) {
    if (segments[index].removable) {
      segments[index].removable = false
      return
    }
  }
}
