import type { DB } from "./db.js";
import { mediaBusy } from "./media-gate.js";
export function cleanupDraftUploads(db: DB, now = Date.now()) {
  return db
    .prepare(
      "DELETE FROM uploads WHERE created_at < ? AND NOT EXISTS(SELECT 1 FROM upload_usage WHERE upload_id=uploads.id)",
    )
    .run(new Date(now - 86400000).toISOString()).changes;
}
export function maintainDatabase(db: DB) {
  if (mediaBusy()) return;
  db.pragma("wal_checkpoint(PASSIVE)");
  db.pragma("optimize");
}
