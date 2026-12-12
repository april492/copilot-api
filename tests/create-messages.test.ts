import { describe, expect, test } from "bun:test"

import type { AnthropicMessagesPayload } from "~/routes/messages/anthropic-types"

import {
  optimizeClaudeCodePrefix,
  sanitizeAnthropicPayload,
} from "~/routes/messages/sanitize"

const hasCc = (value: unknown) =>
  (value as { cache_control?: unknown }).cache_control !== undefined

const initial = (): AnthropicMessagesPayload => ({
  model: "claude-opus-5.5",
  max_tokens: 1024,
  output_config: { effort: "low" },
  system: [
    {
      type: "text",
      text: "static instructions",
      cache_control: { type: "ephemeral" },
    },
  ],
  messages: [
    { role: "user", content: [{ type: "text", text: "question" }] },
    {
      role: "system",
      content: [
        {
          type: "text",
          text: "# Environment\nunchanged context",
          cache_control: { type: "ephemeral" },
        },
      ],
      output_config: { effort: "high" },
    },
  ],
})

describe("Claude Code initial cache prefix", () => {
  test("keeps the initial environment and question cacheable, preserving effective effort", () => {
    const payload = initial()
    optimizeClaudeCodePrefix(payload)
    expect(payload.system).toMatchObject([
      { text: "static instructions" },
      { text: "# Environment\nunchanged context" },
    ])
    expect(payload.output_config?.effort).toBe("high")
    expect(payload.messages).toEqual([
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "question",
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    ])
    const once = structuredClone(payload)
    optimizeClaudeCodePrefix(payload)
    expect(payload).toEqual(once)
  })
  test("uses the same environment prefix on later CLI requests sent as a string", () => {
    const payload = initial()
    payload.messages[1] = {
      role: "system",
      content: "# Environment\nunchanged context",
      output_config: { effort: "high" },
    }
    payload.messages.push(
      { role: "assistant", content: "previous answer" },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "next question",
            cache_control: { type: "ephemeral" },
          },
        ],
      },
    )
    optimizeClaudeCodePrefix(payload)
    expect(payload.system).toMatchObject([
      { text: "static instructions" },
      {
        text: "# Environment\nunchanged context",
        cache_control: { type: "ephemeral" },
      },
    ])
    expect(payload.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
    ])
  })
  test("preserves explicit one-hour cache controls", () => {
    const payload = initial()
    const frame = payload.messages[1]
    if (frame.role !== "system" || !Array.isArray(frame.content))
      throw new Error("Expected initial system frame")
    frame.content[0].cache_control = { type: "ephemeral", ttl: "1h" }
    ;(payload.system as Array<{ cache_control?: unknown }>)[0].cache_control = {
      type: "ephemeral",
      ttl: "1h",
    }
    optimizeClaudeCodePrefix(payload)
    expect(
      (payload.messages[0].content as Array<{ cache_control?: unknown }>)[0]
        .cache_control,
    ).toEqual({ type: "ephemeral", ttl: "1h" })
  })
  test("relocates the original breakpoint when all four slots are occupied", () => {
    const payload = initial()
    payload.system = Array.from({ length: 3 }, (_, i) => ({
      type: "text" as const,
      text: `prefix ${i}`,
      cache_control: { type: "ephemeral" as const },
    }))
    optimizeClaudeCodePrefix(payload)
    const global = payload.system as Array<{ cache_control?: unknown }>
    const first = payload.messages[0].content as Array<{
      cache_control?: unknown
    }>
    expect(
      global.filter((block) => hasCc(block)).length
        + first.filter((block) => hasCc(block)).length,
    ).toBe(4)
    expect(first[0].cache_control).toEqual({ type: "ephemeral" })
  })
  test("leaves later system controls and automatic caching unchanged", () => {
    const later = initial()
    later.messages.splice(1, 0, {
      role: "assistant",
      content: "existing response",
    })
    const original = structuredClone(later)
    optimizeClaudeCodePrefix(later)
    expect(later).toEqual(original)
    const automatic = initial()
    automatic.cache_control = { type: "ephemeral" }
    const originalAutomatic = structuredClone(automatic)
    optimizeClaudeCodePrefix(automatic)
    expect(automatic).toEqual(originalAutomatic)
  })
})

describe("sanitizeAnthropicPayload", () => {
  test("preserves native per-turn system frames and deferred tools", () => {
    const payload: AnthropicMessagesPayload = {
      model: "claude-opus-5.5",
      max_tokens: 1024,
      system: [
        {
          type: "text",
          text: "static prefix",
          cache_control: { type: "ephemeral" },
        },
      ],
      messages: [
        { role: "user", content: "first question" },
        {
          role: "system",
          content: [
            {
              type: "text",
              text: "turn controls",
              cache_control: { type: "ephemeral" },
            },
          ],
          output_config: { effort: "high" },
        },
      ],
      tools: [
        { name: "Read", input_schema: { type: "object" }, defer_loading: true },
      ],
    }
    const original = structuredClone(payload)
    sanitizeAnthropicPayload(
      payload,
      "per-turn-control-2026-07-01,advanced-tool-use-2025-11-20",
    )
    expect(payload).toEqual(original)
  })
  test("should remove unsupported private tool fields and keep standard tool shape with cache_control", () => {
    const payload = {
      model: "claude-3-5-sonnet",
      messages: [{ role: "user", content: "hello" }],
      max_tokens: 1024,
      context_management: { mode: "auto" },
      tools: [
        {
          name: "write_file",
          description: "write a file",
          input_schema: {
            type: "object",
            properties: {
              file_path: { type: "string" },
            },
          },
          type: "custom",
          custom: {
            eager_input_streaming: true,
          },
          cache_control: {
            type: "ephemeral",
          },
        },
      ],
    } as unknown as AnthropicMessagesPayload & {
      context_management: Record<string, unknown>
    }

    sanitizeAnthropicPayload(payload)

    expect("context_management" in payload).toBe(false)
    expect(payload.tools).toEqual([
      {
        name: "write_file",
        description: "write a file",
        input_schema: {
          type: "object",
          properties: {
            file_path: { type: "string" },
          },
        },
        cache_control: { type: "ephemeral" },
      },
    ])
  })

  test("keeps system blocks and cache_control when a breakpoint exists", () => {
    const payload = {
      model: "claude-haiku-5.5",
      max_tokens: 1024,
      system: [
        { type: "text", text: "billing header" },
        {
          type: "text",
          text: "base instructions",
          cache_control: { type: "ephemeral", ttl: "1h", extra: true },
        },
      ],
      messages: [
        { role: "user", content: "hello" },
        {
          role: "system",
          content: [
            {
              type: "text",
              text: "runtime reminder",
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ],
    } as unknown as AnthropicMessagesPayload

    sanitizeAnthropicPayload(payload)

    expect(payload.system).toEqual([
      { type: "text", text: "billing header" },
      {
        type: "text",
        text: "base instructions",
        cache_control: { type: "ephemeral", ttl: "1h" },
      },
      {
        type: "text",
        text: "runtime reminder",
        cache_control: { type: "ephemeral" },
      },
    ])
    expect(payload.messages).toEqual([{ role: "user", content: "hello" }])
  })

  test("flattens system to a string when no breakpoint exists", () => {
    const payload = {
      model: "claude-haiku-5.5",
      max_tokens: 1024,
      system: [
        { type: "text", text: "a" },
        { type: "text", text: "b" },
      ],
      messages: [
        { role: "user", content: "hello" },
        { role: "system", content: "c" },
      ],
    } as unknown as AnthropicMessagesPayload

    sanitizeAnthropicPayload(payload)

    expect(payload.system).toBe("a\n\nb\n\nc")
  })

  test("limits cache breakpoints to 4, keeping the last prefix and latest message ones", () => {
    const cc = { type: "ephemeral" }
    const payload = {
      model: "claude-haiku-5.5",
      max_tokens: 1024,
      tools: [
        { name: "t", input_schema: { type: "object" }, cache_control: cc },
      ],
      system: [
        { type: "text", text: "s1", cache_control: cc },
        { type: "text", text: "s2", cache_control: cc },
      ],
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "m1", cache_control: cc }],
        },
        { role: "assistant", content: "ok" },
        {
          role: "user",
          content: [{ type: "text", text: "m2", cache_control: cc }],
        },
        {
          role: "system",
          content: [{ type: "text", text: "s3", cache_control: cc }],
        },
      ],
    } as unknown as AnthropicMessagesPayload

    sanitizeAnthropicPayload(payload)

    const system = payload.system as Array<unknown>
    const userBlocks = payload.messages
      .filter((message) => message.role === "user")
      .map((message) => (message.content as Array<unknown>)[0])

    expect(hasCc(payload.tools?.[0])).toBe(false)
    expect(system.map((block) => hasCc(block))).toEqual([false, true, true])
    expect(userBlocks.map((block) => hasCc(block))).toEqual([true, true])
  })
})
