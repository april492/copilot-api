import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import {
  openUsageLogDatabase,
  persistUsageLogDatabase,
} from "../src/lib/usage-log-persistence"
import {
  appendUsageRequestLog,
  clearAllUsageLogs,
  clearUsageLogs,
  listUsageLogs,
  recordRequestUsage,
  updateRequestUsageLogSummary,
} from "../src/lib/usage-log-store"
import { backfillUsageLogDefaults } from "../src/lib/usage-log-store-utils"

describe("usage log database persistence", () => {
  test("startup does not overwrite an already recorded request cost", () => {
    const db = openUsageLogDatabase(":memory:")
    try {
      db.run(
        "CREATE TABLE usage_logs (request_count INTEGER, last_seen_at TEXT, created_at TEXT, first_premium_used REAL, last_premium_used REAL, premium_used REAL, quota_delta REAL)",
      )
      db.run(
        "INSERT INTO usage_logs VALUES (1, 'now', 'now', 100, 100, 100, 0.123456789)",
      )
      backfillUsageLogDefaults(db)
      expect(db.query("SELECT quota_delta FROM usage_logs").get()).toEqual({
        quota_delta: 0.123456789,
      })
    } finally {
      db.close()
    }
  })
  test("runs SQLite in memory and restores it from a file snapshot", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "usage-log-store-"))
    const snapshotPath = path.join(directory, "usage-logs.sqlite")
    const db = openUsageLogDatabase(snapshotPath)

    try {
      expect(db.filename).toBe(":memory:")
      db.run("CREATE TABLE sample (value TEXT NOT NULL)")
      db.query("INSERT INTO sample (value) VALUES (?)").run("persisted")
      persistUsageLogDatabase(db, snapshotPath)

      const restored = openUsageLogDatabase(snapshotPath)
      try {
        expect(restored.query("SELECT value FROM sample").get()).toEqual({
          value: "persisted",
        })
      } finally {
        restored.close()
      }
    } finally {
      db.close()
      fs.rmSync(directory, { force: true, recursive: true })
    }
  })

  test("loads the legacy SQLite file before the first snapshot is created", () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "usage-log-store-"))
    const legacyPath = path.join(directory, "usage-logs.sqlite")
    const snapshotPath = path.join(directory, "usage-logs.snapshot.sqlite")
    const legacyDb = openUsageLogDatabase(legacyPath)

    try {
      legacyDb.run("CREATE TABLE sample (value TEXT NOT NULL)")
      legacyDb.query("INSERT INTO sample (value) VALUES (?)").run("legacy")
      persistUsageLogDatabase(legacyDb, legacyPath)
    } finally {
      legacyDb.close()
    }

    const migrated = openUsageLogDatabase(snapshotPath, legacyPath)
    try {
      expect(migrated.query("SELECT value FROM sample").get()).toEqual({
        value: "legacy",
      })
      persistUsageLogDatabase(migrated, snapshotPath)
      expect(fs.existsSync(snapshotPath)).toBe(true)
    } finally {
      migrated.close()
      fs.rmSync(directory, { force: true, recursive: true })
    }
  })
})

describe("appendUsageRequestLog dedupe rules", () => {
  test("keeps request mode as per-request logging even with conversation id", () => {
    const accountId = `request-account-${crypto.randomUUID()}`
    const conversationId = `request-thread-${crypto.randomUUID()}`

    const first = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "non_streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "request",
      conversationId,
    })
    const second = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "non_streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "request",
      conversationId,
    })

    const result = listUsageLogs({ accountId, source: "request", limit: 10 })

    expect(first.inserted).toBe(true)
    expect(second.inserted).toBe(true)
    expect(first.logId).not.toBe(second.logId)
    expect(result.logs).toHaveLength(2)
    expect(result.logs.every((log) => log.requestCount === 1)).toBe(true)
    expect(result.logs.every((log) => log.conversationId === undefined)).toBe(
      true,
    )
  })

  test("dedupes repeated requests in conversation mode", () => {
    const accountId = `conversation-account-${crypto.randomUUID()}`
    const conversationId = `conversation-thread-${crypto.randomUUID()}`

    const first = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "conversation",
      conversationId,
    })
    const second = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "conversation",
      conversationId,
    })

    const result = listUsageLogs({ accountId, source: "request", limit: 10 })

    expect(first.inserted).toBe(true)
    expect(second.inserted).toBe(false)
    expect(second.logId).toBe(first.logId)
    expect(result.logs).toHaveLength(1)
    expect(result.logs[0]?.requestCount).toBe(2)
    expect(result.logs[0]?.conversationId).toBe(conversationId)
  })

  test("keeps responseType out of the conversation dedupe key", () => {
    const accountId = `conversation-account-${crypto.randomUUID()}`
    const conversationId = `conversation-thread-${crypto.randomUUID()}`

    const first = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "conversation",
      conversationId,
    })
    const second = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "non_streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "conversation",
      conversationId,
    })

    const result = listUsageLogs({ accountId, source: "request", limit: 10 })

    expect(first.logId).toBe(second.logId)
    expect(second.inserted).toBe(false)
    expect(result.logs).toHaveLength(1)
    expect(result.logs[0]?.requestCount).toBe(2)
  })

  test("keeps statusCode out of the conversation dedupe key", () => {
    const accountId = `conversation-account-${crypto.randomUUID()}`
    const conversationId = `conversation-thread-${crypto.randomUUID()}`

    const first = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-test",
      countMode: "conversation",
      conversationId,
    })
    const second = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      responseType: "streaming",
      statusCode: 201,
      model: "gpt-test",
      countMode: "conversation",
      conversationId,
    })

    const result = listUsageLogs({ accountId, source: "request", limit: 10 })

    expect(first.logId).toBe(second.logId)
    expect(second.inserted).toBe(false)
    expect(result.logs).toHaveLength(1)
    expect(result.logs[0]?.requestCount).toBe(2)
  })

  test("creates a new conversation log row when endpoint or model changes", () => {
    const cases = [
      {
        name: "endpoint",
        nextPayload: {
          endpoint: "/responses",
        },
      },
      {
        name: "model",
        nextPayload: {
          model: "gpt-test-2",
        },
      },
    ] as const

    for (const testCase of cases) {
      const accountId = `${testCase.name}-account-${crypto.randomUUID()}`
      const conversationId = `${testCase.name}-thread-${crypto.randomUUID()}`
      const first = appendUsageRequestLog({
        accountId,
        endpoint: "/chat/completions",
        responseType: "streaming",
        statusCode: 200,
        model: "gpt-test",
        countMode: "conversation",
        conversationId,
      })
      const second = appendUsageRequestLog({
        accountId,
        endpoint: "/chat/completions",
        responseType: "streaming",
        statusCode: 200,
        model: "gpt-test",
        countMode: "conversation",
        conversationId,
        ...testCase.nextPayload,
      })
      const result = listUsageLogs({
        accountId,
        source: "request",
        limit: 10,
      })

      expect(first.logId).not.toBe(second.logId)
      expect(second.inserted).toBe(true)
      expect(second.reason).toBe("conversation-variant-inserted")
      expect(result.logs).toHaveLength(2)
    }
  })

  test("records reasoning details and keeps changed reasoning as a conversation variant", () => {
    const accountId = `reasoning-account-${crypto.randomUUID()}`
    const conversationId = `reasoning-thread-${crypto.randomUUID()}`

    appendUsageRequestLog({
      accountId,
      endpoint: "/responses",
      model: "claude-opus-5",
      reasoningEffort: "high",
      thinkingBudget: 32_000,
      countMode: "conversation",
      conversationId,
    })
    appendUsageRequestLog({
      accountId,
      endpoint: "/responses",
      model: "claude-opus-5",
      reasoningEffort: "max",
      thinkingBudget: 64_000,
      countMode: "conversation",
      conversationId,
    })

    const result = listUsageLogs({ accountId, source: "request", limit: 10 })
    expect(result.logs).toHaveLength(2)
    expect(result.logs.map((log) => log.reasoningEffort).sort()).toEqual([
      "high",
      "max",
    ])
    expect(result.logs.map((log) => log.thinkingBudget).sort()).toEqual([
      32_000, 64_000,
    ])
  })
})

describe("updateRequestUsageLogSummary credit delta", () => {
  test("keeps an incomplete conversation's cost unknown", () => {
    const accountId = crypto.randomUUID()
    const request = {
      accountId,
      endpoint: "/v1/messages",
      countMode: "conversation" as const,
      conversationId: crypto.randomUUID(),
    }
    const log = appendUsageRequestLog(request)
    appendUsageRequestLog(request)
    recordRequestUsage(log.logId, {
      nanoAiu: 123456789,
      inputTokens: 10,
      outputTokens: 1,
      cacheReadTokens: 100,
      cacheWriteTokens: 20,
    })
    expect(listUsageLogs({ accountId }).logs[0]?.creditDelta).toBeNull()
    recordRequestUsage(log.logId, {
      nanoAiu: 0,
      inputTokens: 5,
      outputTokens: 1,
      cacheReadTokens: 100,
      cacheWriteTokens: 0,
    })
    expect(listUsageLogs({ accountId }).logs[0]).toMatchObject({
      creditDelta: 0.123456789,
      cacheReadTokens: 200,
      inputTokens: 15,
    })
  })
  test("does not attribute account quota changes to an individual request", () => {
    const accountId = `quota-delta-account-${crypto.randomUUID()}`
    const inserted = appendUsageRequestLog({
      accountId,
      endpoint: "/responses",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-5.4",
      creditUsedBefore: 100,
      countMode: "request",
    })

    updateRequestUsageLogSummary(inserted.logId, {
      creditUsed: 100.25,
      creditRemaining: 11_899.75,
      creditEntitlement: 12_000,
      chatUsed: 0,
      completionsUsed: 0,
    })

    let result = listUsageLogs({ accountId, source: "request", limit: 10 })
    expect(result.logs[0]?.creditDelta).toBeNull()

    updateRequestUsageLogSummary(inserted.logId, {
      creditUsed: 101.5,
      creditRemaining: 11_898.5,
      creditEntitlement: 12_000,
      chatUsed: 0,
      completionsUsed: 0,
    })

    result = listUsageLogs({ accountId, source: "request", limit: 10 })
    expect(result.logs[0]?.creditDelta).toBeNull()
  })

  test("uses exact nano AI Credits and accumulates conversation requests", () => {
    const accountId = `exact-credit-account-${crypto.randomUUID()}`
    const inserted = appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      model: "gpt-5-mini",
      countMode: "conversation",
      conversationId: `exact-credit-thread-${crypto.randomUUID()}`,
    })
    const summary = {
      creditUsed: 100,
      creditRemaining: 11_900,
      creditEntitlement: 12_000,
      chatUsed: 0,
      completionsUsed: 0,
    }

    updateRequestUsageLogSummary(inserted.logId, summary, 0.003425)
    appendUsageRequestLog({
      accountId,
      endpoint: "/chat/completions",
      model: "gpt-5-mini",
      countMode: "conversation",
      conversationId: listUsageLogs({ accountId }).logs[0]?.conversationId,
    })
    updateRequestUsageLogSummary(inserted.logId, summary, 0.25)

    const result = listUsageLogs({ accountId, source: "request", limit: 10 })
    expect(result.logs[0]?.creditDelta).toBe(0.253425)
  })
})

describe("clearUsageLogs", () => {
  test("clears only the selected account's local usage records", () => {
    const accountId = `clear-account-${crypto.randomUUID()}`
    const otherAccountId = `other-account-${crypto.randomUUID()}`

    appendUsageRequestLog({
      accountId,
      endpoint: "/responses",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-5.4",
      countMode: "request",
    })
    appendUsageRequestLog({
      accountId: otherAccountId,
      endpoint: "/responses",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-5.4",
      countMode: "request",
    })

    const deletedCount = clearUsageLogs(accountId)

    expect(deletedCount).toBe(1)
    expect(
      listUsageLogs({ accountId, source: "request", limit: 10 }).logs,
    ).toHaveLength(0)
    expect(
      listUsageLogs({ accountId: otherAccountId, source: "request", limit: 10 })
        .logs,
    ).toHaveLength(1)
  })

  test("clears all accounts' local usage records", () => {
    const firstAccountId = `clear-all-account-${crypto.randomUUID()}`
    const secondAccountId = `clear-all-account-${crypto.randomUUID()}`

    clearAllUsageLogs()

    appendUsageRequestLog({
      accountId: firstAccountId,
      endpoint: "/responses",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-5.4",
      countMode: "request",
    })
    appendUsageRequestLog({
      accountId: secondAccountId,
      endpoint: "/responses",
      responseType: "streaming",
      statusCode: 200,
      model: "gpt-5.4",
      countMode: "request",
    })

    const deletedCount = clearAllUsageLogs()

    expect(deletedCount).toBe(2)
    expect(
      listUsageLogs({ accountId: firstAccountId, source: "request", limit: 10 })
        .logs,
    ).toHaveLength(0)
    expect(
      listUsageLogs({
        accountId: secondAccountId,
        source: "request",
        limit: 10,
      }).logs,
    ).toHaveLength(0)
  })
})
