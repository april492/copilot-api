import type { Context } from "hono"

import consola from "consola"
import { streamSSE, type SSEStreamingApi } from "hono/streaming"

import { getSmallModel, isHiddenModelDisabled } from "~/lib/config"
import { HTTPError } from "~/lib/error"
import { createHandlerLogger } from "~/lib/logger"
import {
  type AnthropicUpstreamEndpoint,
  buildUnknownModelMessage,
  resolveModelRequest,
  selectAnthropicUpstreamEndpoint,
} from "~/lib/model-routing"
import { checkRateLimit } from "~/lib/rate-limit"
import { runtimeManager } from "~/lib/runtime-manager"
import { resolveConversationIdFromAnthropicPayload } from "~/lib/session"
import { state } from "~/lib/state"
import {
  buildErrorEvent,
  createResponsesStreamState,
  translateResponsesStreamEvent,
} from "~/routes/messages/responses-stream-translation"
import {
  translateAnthropicMessagesToResponsesPayload,
  translateResponsesResultToAnthropic,
} from "~/routes/messages/responses-translation"
import { getResponsesRequestOptions } from "~/routes/responses/utils"
import {
  createChatCompletions,
  type ChatCompletionChunk,
  type ChatCompletionResponse,
} from "~/services/copilot/create-chat-completions"
import { createMessages } from "~/services/copilot/create-messages"
import {
  createResponses,
  type ResponsesResult,
  type ResponseStreamEvent,
} from "~/services/copilot/create-responses"

import {
  type AnthropicMessagesPayload,
  type AnthropicStreamState,
  type AnthropicTextBlock,
  type AnthropicToolResultBlock,
} from "./anthropic-types"
import {
  translateToAnthropic,
  translateToOpenAI,
} from "./non-stream-translation"
import { sanitizeAnthropicPayload } from "./sanitize"
import { bridgeAnthropicWebSearch } from "./server-tool-bridge"
import {
  anthropicPingEvent,
  isAnthropicStreamCommitEvent,
  isRetryableStreamFailure,
  monitorAnthropicStream,
} from "./stream-liveness"
import { translateChunkToAnthropicEvents } from "./stream-translation"
import {
  parseSubagentMarkerFromFirstUser,
  type SubagentMarker,
} from "./subagent-marker"
import {
  createToolInputStreamState,
  normalizeAnthropicToolInputs,
  normalizeAnthropicToolStreamEvent,
} from "./tool-input-normalization"

const logger = createHandlerLogger("messages-handler")

const selectWarmupModel = (
  requestedModel: string,
  anthropicBeta: string | undefined,
  tools: AnthropicMessagesPayload["tools"],
): string => {
  if (!anthropicBeta || (tools?.length ?? 0) > 0) return requestedModel

  const smallModel = getSmallModel()
  const available =
    runtimeManager
      .getCurrentModels()
      ?.data.some(
        (model) => model.id === smallModel && !isHiddenModelDisabled(model.id),
      ) === true
  return available ? smallModel : requestedModel
}

const writeStreamError = async (
  stream: SSEStreamingApi,
  message: string,
): Promise<void> => {
  logger.warn(message)
  const event = buildErrorEvent(message)
  await stream.writeSSE({ event: event.type, data: JSON.stringify(event) })
}

export async function handleCompletion(c: Context) {
  await checkRateLimit(state)

  const anthropicPayload = await c.req.json<AnthropicMessagesPayload>()
  consola.info(`[Request] model: ${anthropicPayload.model}`)
  logger.debug("Anthropic request payload:", JSON.stringify(anthropicPayload))

  sanitizeAnthropicPayload(anthropicPayload)

  const subagentMarker = parseSubagentMarkerFromFirstUser(anthropicPayload)
  if (subagentMarker) {
    logger.debug("Detected Subagent marker:", JSON.stringify(subagentMarker))
  }

  const conversationResolution = resolveConversationIdFromAnthropicPayload(
    anthropicPayload,
    c,
  )
  const sessionId = conversationResolution.conversationId
  if (state.isDevelopment) {
    logger.info("Resolved conversation context for Messages request:", {
      source: conversationResolution.source,
      rawValue: conversationResolution.rawValue ?? null,
      conversationId: sessionId ?? null,
      metadataUserId: anthropicPayload.metadata?.user_id ?? null,
      xInteractionId: c.req.header("x-interaction-id") ?? null,
      xSessionId: c.req.header("x-session-id") ?? null,
    })
  }

  // fix claude code 2.0.28+ warmup request consume premium request, forcing small model if no tools are used
  // set "CLAUDE_CODE_SUBAGENT_MODEL": "you small model" also can avoid this
  const anthropicBeta = c.req.header("anthropic-beta")
  logger.debug("Anthropic Beta header:", anthropicBeta)
  anthropicPayload.model = selectWarmupModel(
    anthropicPayload.model,
    anthropicBeta,
    anthropicPayload.tools,
  )

  const modelResolution = await resolveModelRequest(anthropicPayload.model)
  anthropicPayload.model = modelResolution.routedModel

  if (!modelResolution.selectedModel) {
    return c.json(
      {
        error: {
          message: buildUnknownModelMessage(modelResolution),
          type: "invalid_request_error",
          code: "model_not_supported",
        },
      },
      400,
    )
  }

  const initiator = inferAnthropicInitiatorFromLastMessage(anthropicPayload)

  // Merge tool_result and text blocks into tool_result to avoid consuming premium requests
  // (caused by skill invocations, edit hooks, plan or to do reminders)
  // e.g. {"role":"user","content":[{"type":"tool_result","content":"Launching skill: xxx"},{"type":"text","text":"xxx"}]}
  // not only for claude, but also for opencode
  mergeToolResultForClaude(anthropicPayload)
  sanitizeOrphanToolResults(anthropicPayload)

  await bridgeAnthropicWebSearch(anthropicPayload, { sessionId })

  const upstreamEndpoint = selectAnthropicUpstreamEndpoint(modelResolution)
  logger.info("Selected Anthropic upstream endpoint", {
    endpoint: upstreamEndpoint,
    messageCount: anthropicPayload.messages.length,
    model: modelResolution.routedModel,
    requestedModel: modelResolution.requestedModel,
    sessionId: sessionId ?? null,
    toolCount: anthropicPayload.tools?.length ?? 0,
  })

  return await handleWithSelectedEndpoint(c, upstreamEndpoint, {
    anthropicPayload,
    initiator,
    anthropicBetaHeader: anthropicBeta,
    subagentMarker,
    sessionId,
  })
}

export const inferAnthropicInitiatorFromLastMessage = (
  anthropicPayload: AnthropicMessagesPayload,
): "agent" | "user" => {
  const lastMessage = anthropicPayload.messages.at(-1)
  if (!lastMessage || lastMessage.role !== "user") {
    return "user"
  }

  if (!Array.isArray(lastMessage.content)) {
    return "user"
  }

  const hasToolResult = lastMessage.content.some(
    (block) => block.type === "tool_result",
  )
  if (!hasToolResult) {
    return "user"
  }

  const hasUnsupportedBlock = lastMessage.content.some(
    (block) => block.type !== "tool_result" && block.type !== "text",
  )
  return hasUnsupportedBlock ? "user" : "agent"
}

interface SubagentOptions {
  subagentMarker: SubagentMarker | null
  sessionId: string | undefined
}

interface ChatStreamEvent {
  data?: string
}

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const isRetryableMessagesError = (error: unknown): boolean => {
  if (error instanceof HTTPError) {
    return [500, 502, 503, 504].includes(error.response.status)
  }
  return isRetryableStreamFailure(getErrorMessage(error))
}

const writeChatCompletionsStream = async (
  stream: SSEStreamingApi,
  response: AsyncIterable<ChatStreamEvent>,
): Promise<void> => {
  const startedAt = Date.now()
  let firstUpstreamEventAt: number | undefined
  let lastUpstreamEventAt: number | undefined
  let upstreamEventCount = 0
  let upstreamModel: string | undefined
  let messageCompleted = false
  const streamState: AnthropicStreamState = {
    messageStartSent: false,
    contentBlockIndex: 0,
    contentBlockOpen: false,
    toolCalls: {},
    thinkingBlockOpen: false,
  }

  for await (const activity of monitorAnthropicStream(response)) {
    if (activity.type === "heartbeat") {
      await stream.writeSSE(anthropicPingEvent)
      continue
    }
    if (activity.type === "error") {
      await writeStreamError(
        stream,
        `Upstream stream failed: ${activity.message}`,
      )
      return
    }

    const rawEvent = activity.value
    const now = Date.now()
    firstUpstreamEventAt ??= now
    lastUpstreamEventAt = now
    upstreamEventCount++
    logger.debug("Copilot raw stream event:", JSON.stringify(rawEvent))
    if (rawEvent.data === "[DONE]") break
    if (!rawEvent.data) continue

    const chunk = JSON.parse(rawEvent.data) as ChatCompletionChunk
    upstreamModel ??= chunk.model
    const events = translateChunkToAnthropicEvents(chunk, streamState)
    for (const event of events) {
      logger.debug("Translated Anthropic event:", JSON.stringify(event))
      await stream.writeSSE({
        event: event.type,
        data: JSON.stringify(event),
      })
      if (event.type === "message_stop") messageCompleted = true
    }
  }

  if (!messageCompleted) {
    await writeStreamError(
      stream,
      "Chat completions stream ended without completion",
    )
    return
  }

  logger.info("Chat completions stream completed", {
    durationMs: Date.now() - startedAt,
    firstEventMs:
      firstUpstreamEventAt === undefined ? null : (
        firstUpstreamEventAt - startedAt
      ),
    lastEventMs:
      lastUpstreamEventAt === undefined ? null : (
        lastUpstreamEventAt - startedAt
      ),
    model: upstreamModel ?? null,
    upstreamEventCount,
  })
}

const writeChatFallback = async (options: {
  stream: SSEStreamingApi
  anthropicPayload: AnthropicMessagesPayload
  initiator: "agent" | "user"
  subagentOptions: SubagentOptions
  reason: string
}): Promise<void> => {
  const { stream, anthropicPayload, initiator, subagentOptions, reason } =
    options
  logger.warn("Falling back from Messages to Chat Completions", {
    model: anthropicPayload.model,
    reason,
    sessionId: subagentOptions.sessionId ?? null,
  })
  try {
    const openAIPayload = {
      ...translateToOpenAI(anthropicPayload),
      stream: true,
    }
    const response = await createChatCompletions(openAIPayload, {
      initiator,
      subagentMarker: subagentOptions.subagentMarker,
      sessionId: subagentOptions.sessionId,
    })
    if (isNonStreaming(response)) {
      await writeStreamError(
        stream,
        "Chat completions fallback unexpectedly returned a non-stream response",
      )
      return
    }
    await writeChatCompletionsStream(stream, response)
  } catch (error) {
    await writeStreamError(
      stream,
      `Chat completions fallback failed: ${getErrorMessage(error)}`,
    )
  }
}

const handleWithSelectedEndpoint = async (
  c: Context,
  endpoint: AnthropicUpstreamEndpoint,
  options: {
    anthropicPayload: AnthropicMessagesPayload
    initiator: "agent" | "user"
    anthropicBetaHeader: string | undefined
    subagentMarker: SubagentMarker | null
    sessionId: string | undefined
  },
) => {
  const {
    anthropicPayload,
    initiator,
    anthropicBetaHeader,
    subagentMarker,
    sessionId,
  } = options
  if (endpoint === "messages") {
    return await handleWithMessagesApi(c, anthropicPayload, {
      anthropicBetaHeader,
      initiatorOverride: initiator,
      subagentMarker,
      sessionId,
    })
  }
  if (endpoint === "responses") {
    return await handleWithResponsesApi(c, {
      anthropicPayload,
      initiatorOverride: initiator,
      subagentOptions: { subagentMarker, sessionId },
    })
  }
  return await handleWithChatCompletions(c, {
    anthropicPayload,
    initiator,
    subagentOptions: { subagentMarker, sessionId },
  })
}

const handleWithChatCompletions = async (
  c: Context,
  {
    anthropicPayload,
    initiator,
    subagentOptions,
  }: {
    anthropicPayload: AnthropicMessagesPayload
    initiator: "agent" | "user"
    subagentOptions: SubagentOptions
  },
) => {
  const openAIPayload = translateToOpenAI(anthropicPayload)
  logger.debug(
    "Translated OpenAI request payload:",
    JSON.stringify(openAIPayload),
  )

  const response = await createChatCompletions(openAIPayload, {
    initiator,
    subagentMarker: subagentOptions.subagentMarker,
    sessionId: subagentOptions.sessionId,
  })

  if (isNonStreaming(response)) {
    logger.debug(
      "Non-streaming response from Copilot:",
      JSON.stringify(response),
    )
    const anthropicResponse = translateToAnthropic(response)
    logger.debug(
      "Translated Anthropic response:",
      JSON.stringify(anthropicResponse),
    )
    return c.json(anthropicResponse)
  }

  logger.debug("Streaming response from Copilot")
  return streamSSE(c, async (stream) =>
    writeChatCompletionsStream(stream, response),
  )
}

const handleWithResponsesApi = async (
  c: Context,
  {
    anthropicPayload,
    initiatorOverride,
    subagentOptions,
  }: {
    anthropicPayload: AnthropicMessagesPayload
    initiatorOverride: "agent" | "user"
    subagentOptions: SubagentOptions
  },
) => {
  const responsesPayload =
    translateAnthropicMessagesToResponsesPayload(anthropicPayload)
  logger.debug(
    "Translated Responses payload:",
    JSON.stringify(responsesPayload),
  )

  const { vision } = getResponsesRequestOptions(responsesPayload)
  const response = await createResponses(responsesPayload, {
    vision,
    initiator: initiatorOverride,
    subagentMarker: subagentOptions.subagentMarker,
    sessionId: subagentOptions.sessionId,
  })

  if (responsesPayload.stream && isAsyncIterable(response)) {
    logger.debug("Streaming response from Copilot (Responses API)")
    return streamSSE(c, async (stream) => {
      const streamState = createResponsesStreamState()

      for await (const activity of monitorAnthropicStream(response)) {
        if (activity.type === "heartbeat") {
          await stream.writeSSE(anthropicPingEvent)
          continue
        }
        if (activity.type === "error") {
          await writeStreamError(
            stream,
            `Upstream stream failed: ${activity.message}`,
          )
          return
        }

        const chunk = activity.value
        const eventName = chunk.event
        if (eventName === "ping") {
          await stream.writeSSE(anthropicPingEvent)
          continue
        }

        const data = chunk.data
        if (!data) {
          continue
        }

        logger.debug("Responses raw stream event:", data)

        const events = translateResponsesStreamEvent(
          JSON.parse(data) as ResponseStreamEvent,
          streamState,
        )
        for (const event of events) {
          const eventData = JSON.stringify(event)
          logger.debug("Translated Anthropic event:", eventData)
          await stream.writeSSE({
            event: event.type,
            data: eventData,
          })
        }

        if (streamState.messageCompleted) {
          logger.debug("Message completed, ending stream")
          break
        }
      }

      if (!streamState.messageCompleted) {
        logger.warn(
          "Responses stream ended without completion; sending error event",
        )
        await writeStreamError(
          stream,
          "Responses stream ended without completion",
        )
      }
    })
  }

  logger.debug(
    "Non-streaming Responses result:",
    JSON.stringify(response).slice(-400),
  )
  const anthropicResponse = translateResponsesResultToAnthropic(
    response as ResponsesResult,
  )
  logger.debug(
    "Translated Anthropic response:",
    JSON.stringify(anthropicResponse),
  )
  return c.json(anthropicResponse)
}

const stripThinkingBlocks = (payload: AnthropicMessagesPayload): void => {
  for (const msg of payload.messages) {
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue
    msg.content = msg.content.filter((block) => block.type !== "thinking")
  }
}

interface MessagesPipeState {
  bufferedEvents: Array<{ data: string; event?: string }>
  firstUpstreamEventAt?: number
  lastUpstreamEventAt?: number
  startedAt: number
  streamCommitted: boolean
  toolInputState: ReturnType<typeof createToolInputStreamState>
  upstreamEventCount: number
}

const createMessagesPipeState = (): MessagesPipeState => ({
  bufferedEvents: [],
  startedAt: Date.now(),
  streamCommitted: false,
  toolInputState: createToolInputStreamState(),
  upstreamEventCount: 0,
})

const flushMessagesBuffer = async (
  stream: SSEStreamingApi,
  state: MessagesPipeState,
): Promise<void> => {
  for (const event of state.bufferedEvents) await stream.writeSSE(event)
  state.bufferedEvents.length = 0
}

const writeMessagesEvent = async (
  stream: SSEStreamingApi,
  event: { data?: string; event?: string },
  state: MessagesPipeState,
): Promise<void> => {
  const eventName = event.event
  const data = event.data ?? ""
  const now = Date.now()
  state.firstUpstreamEventAt ??= now
  state.lastUpstreamEventAt = now
  state.upstreamEventCount++
  logger.debug("Messages raw stream event:", data)
  if (eventName === "ping") {
    await stream.writeSSE(anthropicPingEvent)
    return
  }

  const normalizedEvents = normalizeAnthropicToolStreamEvent(
    eventName,
    data,
    state.toolInputState,
  )
  if (state.streamCommitted) {
    for (const normalizedEvent of normalizedEvents) {
      await stream.writeSSE(normalizedEvent)
    }
    return
  }

  state.bufferedEvents.push(...normalizedEvents)
  if (
    isAnthropicStreamCommitEvent(eventName, data)
    || state.toolInputState.messageCompleted
  ) {
    state.streamCommitted = true
    await flushMessagesBuffer(stream, state)
  }
}

const writeMessagesStream = async (
  stream: SSEStreamingApi,
  response: AsyncIterable<{ data?: string; event?: string }>,
  options: {
    anthropicPayload: AnthropicMessagesPayload
    initiator: "agent" | "user"
    subagentOptions: SubagentOptions
  },
): Promise<void> => {
  const state = createMessagesPipeState()
  for await (const activity of monitorAnthropicStream(response)) {
    if (activity.type === "heartbeat") {
      await stream.writeSSE(anthropicPingEvent)
      continue
    }
    if (activity.type === "error") {
      if (
        !state.streamCommitted
        && isRetryableStreamFailure(activity.message)
      ) {
        await writeChatFallback({
          ...options,
          stream,
          reason: activity.message,
        })
        return
      }
      await writeStreamError(
        stream,
        `Upstream stream failed: ${activity.message}`,
      )
      return
    }

    await writeMessagesEvent(stream, activity.value, state)
    if (state.toolInputState.messageCompleted) break
  }

  if (!state.toolInputState.messageCompleted) {
    if (!state.streamCommitted) {
      await writeChatFallback({
        ...options,
        stream,
        reason: "Messages stream ended before the first semantic event",
      })
      return
    }
    await writeStreamError(stream, "Messages stream ended without completion")
    return
  }

  logger.info("Messages stream completed", {
    durationMs: Date.now() - state.startedAt,
    firstEventMs:
      state.firstUpstreamEventAt === undefined ?
        null
      : state.firstUpstreamEventAt - state.startedAt,
    lastEventMs:
      state.lastUpstreamEventAt === undefined ?
        null
      : state.lastUpstreamEventAt - state.startedAt,
    model: options.anthropicPayload.model,
    sessionId: options.subagentOptions.sessionId ?? null,
    upstreamEventCount: state.upstreamEventCount,
  })
}

const handleWithMessagesApi = async (
  c: Context,
  anthropicPayload: AnthropicMessagesPayload,
  {
    anthropicBetaHeader,
    initiatorOverride,
    subagentMarker,
    sessionId,
  }: {
    anthropicBetaHeader: string | undefined
    initiatorOverride: "agent" | "user"
    subagentMarker: SubagentMarker | null
    sessionId: string | undefined
  },
) => {
  stripThinkingBlocks(anthropicPayload)
  let response: Awaited<ReturnType<typeof createMessages>>
  try {
    response = await createMessages(anthropicPayload, {
      anthropicBetaHeader,
      initiatorOverride,
      subagentMarker,
      sessionId,
    })
  } catch (error) {
    if (!isRetryableMessagesError(error)) throw error
    logger.warn(
      "Messages request failed before streaming; using chat fallback",
      {
        error: getErrorMessage(error),
        model: anthropicPayload.model,
        sessionId: sessionId ?? null,
      },
    )
    return await handleWithChatCompletions(c, {
      anthropicPayload,
      initiator: initiatorOverride,
      subagentOptions: { subagentMarker, sessionId },
    })
  }

  if (isAsyncIterable(response)) {
    logger.debug("Streaming response from Copilot (Messages API)")
    return streamSSE(c, async (stream) =>
      writeMessagesStream(stream, response, {
        anthropicPayload,
        initiator: initiatorOverride,
        subagentOptions: { subagentMarker, sessionId },
      }),
    )
  }

  logger.debug(
    "Non-streaming Messages result:",
    JSON.stringify(response).slice(-400),
  )
  normalizeAnthropicToolInputs(response)
  return c.json(response)
}

const isNonStreaming = (
  response: Awaited<ReturnType<typeof createChatCompletions>>,
): response is ChatCompletionResponse => Object.hasOwn(response, "choices")

const isAsyncIterable = <T>(value: unknown): value is AsyncIterable<T> =>
  Boolean(value)
  && typeof (value as AsyncIterable<T>)[Symbol.asyncIterator] === "function"

const mergeContentWithText = (
  tr: AnthropicToolResultBlock,
  textBlock: AnthropicTextBlock,
): AnthropicToolResultBlock => {
  if (typeof tr.content === "string") {
    return { ...tr, content: `${tr.content}\n\n${textBlock.text}` }
  }
  return {
    ...tr,
    content: [...tr.content, textBlock],
  }
}

const mergeContentWithTexts = (
  tr: AnthropicToolResultBlock,
  textBlocks: Array<AnthropicTextBlock>,
): AnthropicToolResultBlock => {
  if (typeof tr.content === "string") {
    const appendedTexts = textBlocks.map((tb) => tb.text).join("\n\n")
    return { ...tr, content: `${tr.content}\n\n${appendedTexts}` }
  }
  return { ...tr, content: [...tr.content, ...textBlocks] }
}

const formatToolResultContent = (block: AnthropicToolResultBlock): string => {
  if (typeof block.content === "string") {
    return block.content
  }

  return block.content
    .map((item) =>
      item.type === "text" ? item.text : `[image:${item.source.media_type}]`,
    )
    .join("\n")
}

export const sanitizeOrphanToolResults = (
  anthropicPayload: AnthropicMessagesPayload,
): void => {
  for (const [index, msg] of anthropicPayload.messages.entries()) {
    if (msg.role !== "user" || !Array.isArray(msg.content)) continue

    const previousMessage =
      index > 0 ? anthropicPayload.messages[index - 1] : undefined
    const toolUseIds = new Set<string>()

    if (
      previousMessage
      && previousMessage.role === "assistant"
      && Array.isArray(previousMessage.content)
    ) {
      for (const block of previousMessage.content) {
        if (block.type === "tool_use") {
          toolUseIds.add(block.id)
        }
      }
    }

    msg.content = msg.content.map((block) => {
      if (block.type !== "tool_result") {
        return block
      }

      if (toolUseIds.has(block.tool_use_id)) {
        return block
      }

      logger.warn(
        `Orphan tool_result converted to text at message index ${index}, tool_use_id=${block.tool_use_id}`,
      )

      const contentText = formatToolResultContent(block)
      return {
        type: "text",
        text:
          contentText
          || "[tool_result without corresponding tool_use was removed]",
      }
    })
  }
}

const mergeToolResultForClaude = (
  anthropicPayload: AnthropicMessagesPayload,
): void => {
  for (const msg of anthropicPayload.messages) {
    if (msg.role !== "user" || !Array.isArray(msg.content)) continue

    const toolResults: Array<AnthropicToolResultBlock> = []
    const textBlocks: Array<AnthropicTextBlock> = []
    let valid = true

    for (const block of msg.content) {
      if (block.type === "tool_result") {
        toolResults.push(block)
      } else if (block.type === "text") {
        textBlocks.push(block)
      } else {
        valid = false
        break
      }
    }

    if (!valid || toolResults.length === 0 || textBlocks.length === 0) continue

    msg.content = mergeToolResult(toolResults, textBlocks)
  }
}

const mergeToolResult = (
  toolResults: Array<AnthropicToolResultBlock>,
  textBlocks: Array<AnthropicTextBlock>,
): Array<AnthropicToolResultBlock> => {
  // equal lengths -> pairwise merge
  if (toolResults.length === textBlocks.length) {
    return toolResults.map((tr, i) => mergeContentWithText(tr, textBlocks[i]))
  }

  // lengths differ -> append all textBlocks to the last tool_result
  const lastIndex = toolResults.length - 1
  return toolResults.map((tr, i) =>
    i === lastIndex ? mergeContentWithTexts(tr, textBlocks) : tr,
  )
}
