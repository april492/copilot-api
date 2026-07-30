import type { AnthropicResponse } from "./anthropic-types"

interface BufferedToolInput {
  partialJson: string
}

export interface ToolInputStreamState {
  messageCompleted: boolean
  webSearchInputs: Map<number, BufferedToolInput>
}

interface NormalizedStreamEvent {
  data: string
  event?: string
}

export function createToolInputStreamState(): ToolInputStreamState {
  return { messageCompleted: false, webSearchInputs: new Map() }
}

export function normalizeAnthropicToolInputs(
  response: AnthropicResponse,
): void {
  for (const block of response.content) {
    if (block.type === "tool_use") {
      block.input = normalizeToolInput(block.name, block.input)
    }
  }
}

export function normalizeAnthropicToolStreamEvent(
  event: string | undefined,
  data: string,
  state: ToolInputStreamState,
): Array<NormalizedStreamEvent> {
  const payload = parseEventData(data)

  if (event === "message_stop" || payload?.type === "message_stop") {
    if (state.messageCompleted) return []
    state.messageCompleted = true
    return [{ event, data }]
  }

  if (isTerminalMessageDelta(event, payload)) {
    state.messageCompleted = true
    return [
      { event, data },
      {
        event: "message_stop",
        data: JSON.stringify({ type: "message_stop" }),
      },
    ]
  }

  const index = getEventIndex(payload)
  if (index === undefined) {
    return [{ event, data }]
  }

  if (isWebSearchBlockStart(payload)) {
    state.webSearchInputs.set(index, { partialJson: "" })
    return [{ event, data }]
  }

  const bufferedInput = state.webSearchInputs.get(index)
  if (!bufferedInput) {
    return [{ event, data }]
  }

  if (isInputJsonDelta(payload)) {
    bufferedInput.partialJson += payload.delta.partial_json
    return []
  }

  if (!payload || payload.type !== "content_block_stop") {
    return [{ event, data }]
  }

  state.webSearchInputs.delete(index)
  return [
    createInputJsonDeltaEvent(index, bufferedInput.partialJson),
    { event, data },
  ]
}

function isTerminalMessageDelta(
  event: string | undefined,
  payload: Record<string, unknown> | null,
): boolean {
  if (event !== "message_delta" && payload?.type !== "message_delta") {
    return false
  }
  const delta = payload?.delta
  return (
    Boolean(delta)
    && typeof delta === "object"
    && !Array.isArray(delta)
    && typeof (delta as Record<string, unknown>).stop_reason === "string"
  )
}

function normalizeToolInput(
  name: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (name !== "WebSearch" || typeof input.command !== "string") {
    return input
  }

  const { command, ...normalized } = input
  if (typeof normalized.query !== "string") {
    normalized.query = command
  }
  return normalized
}

function parseEventData(data: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(data) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ?
        (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function getEventIndex(
  payload: Record<string, unknown> | null,
): number | undefined {
  return typeof payload?.index === "number" ? payload.index : undefined
}

function isWebSearchBlockStart(
  payload: Record<string, unknown> | null,
): boolean {
  if (payload?.type !== "content_block_start") {
    return false
  }

  const block = payload.content_block
  return (
    Boolean(block)
    && typeof block === "object"
    && !Array.isArray(block)
    && (block as Record<string, unknown>).type === "tool_use"
    && (block as Record<string, unknown>).name === "WebSearch"
  )
}

function isInputJsonDelta(payload: Record<string, unknown> | null): payload is {
  delta: { partial_json: string; type: "input_json_delta" }
  index: number
  type: "content_block_delta"
} {
  if (payload?.type !== "content_block_delta") {
    return false
  }

  const delta = payload.delta
  return (
    Boolean(delta)
    && typeof delta === "object"
    && !Array.isArray(delta)
    && (delta as Record<string, unknown>).type === "input_json_delta"
    && typeof (delta as Record<string, unknown>).partial_json === "string"
  )
}

function createInputJsonDeltaEvent(
  index: number,
  partialJson: string,
): NormalizedStreamEvent {
  const input = parseEventData(partialJson)
  const normalizedInput = input ? normalizeToolInput("WebSearch", input) : null
  const normalizedJson =
    normalizedInput ? JSON.stringify(normalizedInput) : partialJson
  const payload = {
    type: "content_block_delta",
    index,
    delta: {
      type: "input_json_delta",
      partial_json: normalizedJson,
    },
  }
  return {
    event: payload.type,
    data: JSON.stringify(payload),
  }
}
