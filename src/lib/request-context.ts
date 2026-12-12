import { AsyncLocalStorage } from "node:async_hooks"

export interface RequestContext {
  traceId: string
  startTime: number
  userAgent: string
  requestedEffort?: string
}

export function getRequestEffort(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined
  const payload = body as {
    reasoning_effort?: unknown
    reasoning?: { effort?: unknown }
    output_config?: { effort?: unknown }
    thinking?: { effort?: unknown }
    messages?: Array<{ role: string; output_config?: { effort?: unknown } }>
  }
  const perTurn =
    Array.isArray(payload.messages) ?
      payload.messages.findLast(
        (message) =>
          message.role === "system"
          && typeof message.output_config?.effort === "string",
      )?.output_config?.effort
    : undefined
  const effort =
    perTurn
    ?? payload.reasoning_effort
    ?? payload.reasoning?.effort
    ?? payload.output_config?.effort
    ?? payload.thinking?.effort
  return typeof effort === "string" ? effort : undefined
}

const TRACE_ID_MAX_LENGTH = 64
const TRACE_ID_PATTERN = /^\w[\w.-]*$/

const asyncLocalStorage = new AsyncLocalStorage<RequestContext>()

export const requestContext = {
  getStore: () => asyncLocalStorage.getStore(),
  run: <T>(context: RequestContext, callback: () => T) =>
    asyncLocalStorage.run(context, callback),
}

const generateTraceId = (): string => {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).slice(2, 8)
  return `${timestamp}-${random}`
}

export function resolveTraceId(traceId: string | null | undefined): string {
  const candidate = traceId?.trim()

  if (
    !candidate
    || candidate.length > TRACE_ID_MAX_LENGTH
    || !TRACE_ID_PATTERN.test(candidate)
  ) {
    return generateTraceId()
  }

  return candidate
}
