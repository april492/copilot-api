import { Database } from "bun:sqlite"
import fs from "node:fs"
import path from "node:path"

import { PATHS } from "~/lib/paths"

export function openUsageLogDatabase(
  snapshotPath = PATHS.USAGE_LOG_DB_SNAPSHOT_PATH,
  legacyPath?: string,
): Database {
  const fallbackPath =
    legacyPath
    ?? (snapshotPath === PATHS.USAGE_LOG_DB_SNAPSHOT_PATH ?
      PATHS.USAGE_LOG_DB_PATH
    : undefined)
  let sourcePath: string | null = null

  if (fs.existsSync(snapshotPath)) {
    sourcePath = snapshotPath
  } else if (fallbackPath && fs.existsSync(fallbackPath)) {
    sourcePath = fallbackPath
  }

  if (!sourcePath) {
    return new Database(":memory:")
  }

  const snapshot = fs.readFileSync(sourcePath)
  return snapshot.byteLength > 0 ?
      Database.deserialize(snapshot)
    : new Database(":memory:")
}

export function persistUsageLogDatabase(
  db: Database,
  snapshotPath = PATHS.USAGE_LOG_DB_SNAPSHOT_PATH,
): void {
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true })
  const tempPath = `${snapshotPath}.${process.pid}.${Date.now()}.tmp`

  fs.writeFileSync(tempPath, db.serialize(), { mode: 0o600 })
  try {
    fs.renameSync(tempPath, snapshotPath)
  } finally {
    fs.rmSync(tempPath, { force: true })
  }
}
