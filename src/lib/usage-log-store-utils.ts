import { Database } from "bun:sqlite"

export function getSafeStatusCode(
  statusCode: number | undefined,
): number | null {
  if (typeof statusCode === "number" && Number.isInteger(statusCode)) {
    return statusCode
  }

  return null
}

export function getSafeUsageLogEndpoint(
  endpoint: string | null | undefined,
): string | null {
  if (typeof endpoint !== "string") {
    return null
  }

  const trimmed = endpoint.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function getSafeUsageLogModel(model: string | undefined): string | null {
  if (typeof model !== "string") {
    return null
  }

  const trimmed = model.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function buildConversationVariantKey(payload: {
  endpoint: string
  model: string | null
  reasoningEffort: string | null
  thinkingBudget: number | null
}): string {
  return JSON.stringify({
    endpoint: payload.endpoint,
    model: payload.model,
    reasoningEffort: payload.reasoningEffort,
    thinkingBudget: payload.thinkingBudget,
  })
}

export function ensureUsageLogColumn({
  db,
  columnNames,
  name,
  definition,
}: {
  db: Database
  columnNames: Set<string>
  name: string
  definition: string
}): void {
  if (!columnNames.has(name)) {
    db.run(`ALTER TABLE usage_logs ADD COLUMN ${definition};`)
  }
}

export function ensureUsageLogColumns(db: Database): void {
  const columns = db.query("PRAGMA table_info(usage_logs)").all() as Array<{
    name: string
  }>
  const columnNames = new Set(columns.map((column) => column.name))
  const definitions = [
    "endpoint TEXT",
    "account_id TEXT",
    "response_type TEXT",
    "status_code INTEGER",
    "model TEXT",
    "reasoning_effort TEXT",
    "thinking_budget INTEGER",
    "multiplier REAL",
    "delta REAL",
    "first_premium_used INTEGER",
    "last_premium_used INTEGER",
    "quota_delta REAL NOT NULL DEFAULT 0",
    "conversation_id TEXT",
    "conversation_variant_key TEXT",
    "request_count INTEGER NOT NULL DEFAULT 1",
    "last_seen_at TEXT",
    "upstream_usage TEXT",
    "upstream_usage_count INTEGER NOT NULL DEFAULT 0",
    "requested_effort TEXT",
    "thinking_type TEXT",
  ]

  for (const definition of definitions) {
    ensureUsageLogColumn({
      db,
      columnNames,
      name: definition.split(" ", 1)[0] ?? definition,
      definition,
    })
  }

  backfillUsageLogDefaults(db)
  backfillConversationVariantKeys(db)
}

export function backfillUsageLogDefaults(db: Database): void {
  db.run(
    "UPDATE usage_logs SET request_count = 1 WHERE request_count IS NULL OR request_count < 1;",
  )
  db.run(
    "UPDATE usage_logs SET last_seen_at = created_at WHERE last_seen_at IS NULL;",
  )
  db.run(
    "UPDATE usage_logs SET first_premium_used = premium_used WHERE first_premium_used IS NULL;",
  )
  db.run(
    "UPDATE usage_logs SET last_premium_used = premium_used WHERE last_premium_used IS NULL;",
  )
}

export function backfillConversationVariantKeys(db: Database): void {
  const rowsNeedingVariantKey = db
    .query(
      `
      SELECT
        id,
        endpoint,
        model,
        reasoning_effort,
        thinking_budget
      FROM usage_logs
      WHERE conversation_id IS NOT NULL
        AND (conversation_variant_key IS NULL OR conversation_variant_key = '')
    `,
    )
    .all() as Array<{
    id: string
    endpoint: string | null
    model: string | null
    reasoning_effort: string | null
    thinking_budget: number | null
  }>

  const updateVariantKeyStatement = db.query(
    `
      UPDATE usage_logs
      SET conversation_variant_key = ?
      WHERE id = ?
    `,
  )

  for (const row of rowsNeedingVariantKey) {
    const endpoint = getSafeUsageLogEndpoint(row.endpoint) ?? ""
    if (!endpoint) {
      continue
    }

    updateVariantKeyStatement.run(
      buildConversationVariantKey({
        endpoint,
        model: getSafeUsageLogModel(row.model ?? undefined),
        reasoningEffort: getSafeUsageLogModel(
          row.reasoning_effort ?? undefined,
        ),
        thinkingBudget:
          typeof row.thinking_budget === "number" && row.thinking_budget > 0 ?
            Math.floor(row.thinking_budget)
          : null,
      }),
      row.id,
    )
  }
}
