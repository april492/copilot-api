import { describe, expect, test } from "bun:test"

import type { AnthropicMessagesPayload } from "~/routes/messages/anthropic-types"

import { sanitizeAnthropicPayload } from "~/routes/messages/sanitize"

const hasCc = (value: unknown) =>
  (value as { cache_control?: unknown }).cache_control !== undefined

describe("sanitizeAnthropicPayload", () => {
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
