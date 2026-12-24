import fs from "node:fs/promises";
import path from "node:path";
import type { DB } from "./db.js";
import { mediaBusy } from "./media-gate.js";

const DAY_MS = 86400000;

export function cleanupDraftUploads(db: DB, now = Date.now()) {
  return db
    .prepare(
      "DELETE FROM uploads WHERE created_at < ? AND NOT EXISTS(SELECT 1 FROM upload_usage WHERE upload_id=uploads.id)",
    )
    .run(new Date(now - DAY_MS).toISOString()).changes;
}

export function cleanupDatabaseTables(db: DB, now = Date.now()) {
  const webhookCutoff = now - 7 * DAY_MS;
  const failedWebhookCutoff = now - 30 * DAY_MS;
  const archiveJobCutoff = now - 14 * DAY_MS;
  const outboxSentCutoff = now - 30 * DAY_MS;

  return db.transaction(() => {
    const webhooks = db
      .prepare(
        `DELETE FROM meta_webhook_inbox
         WHERE (processed_at IS NOT NULL AND processed_at < ?)
            OR (failed_at IS NOT NULL AND failed_at < ?)`,
      )
      .run(webhookCutoff, failedWebhookCutoff).changes;

    const sessions = db
      .prepare("DELETE FROM sessions WHERE expires_at < ?")
      .run(now).changes;

    const archiveJobs = db
      .prepare(
        `DELETE FROM archive_jobs
         WHERE updated_at < ?
           AND (
             state IN ('error', 'unknown')
             OR (
               state = 'sent'
               AND (message_id IS NULL OR NOT EXISTS(SELECT 1 FROM messages m WHERE m.id = archive_jobs.message_id AND m.deleted_at IS NULL))
             )
           )`,
      )
      .run(archiveJobCutoff).changes;

    const outboxSent = db
      .prepare(
        "DELETE FROM outbox WHERE state = 'sent' AND available_at < ?",
      )
      .run(outboxSentCutoff).changes;

    const archiveLinks = db
      .prepare("DELETE FROM archive_links WHERE expires_at < ?")
      .run(now).changes;

    return { webhooks, sessions, archiveJobs, outboxSent, archiveLinks };
  })();
}

export async function cleanupAttachments(
  attachmentsDir: string,
  options: {
    now?: number;
    maxAgeMs?: number;
    maxBytes?: number;
    targetBytes?: number;
  } = {},
) {
  const now = options.now ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? 30 * DAY_MS;
  const maxBytes = options.maxBytes ?? 300 * 1024 * 1024;
  const targetBytes = options.targetBytes ?? Math.floor(maxBytes * 0.8);

  let entries: string[];
  try {
    entries = await fs.readdir(attachmentsDir);
  } catch {
    return { removed: 0, remainingBytes: 0 };
  }

  const files: { file: string; size: number; mtimeMs: number }[] = [];
  for (const name of entries) {
    if (!/^(telegram-|tg-rich-)/.test(name)) continue;
    const file = path.join(attachmentsDir, name);
    const stat = await fs.lstat(file).catch(() => undefined);
    if (!stat?.isFile() || stat.isSymbolicLink()) continue;
    files.push({ file, size: stat.size, mtimeMs: stat.mtimeMs });
  }

  let removed = 0;
  let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const kept: typeof files = [];

  for (const item of files) {
    if (now - item.mtimeMs > maxAgeMs) {
      try {
        await fs.unlink(item.file);
        totalBytes -= item.size;
        removed++;
      } catch {
        kept.push(item);
      }
    } else {
      kept.push(item);
    }
  }

  if (totalBytes > maxBytes) {
    for (const item of kept.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (totalBytes <= targetBytes) break;
      try {
        await fs.unlink(item.file);
        totalBytes -= item.size;
        removed++;
      } catch {
        /* Concurrent reader or deletion. */
      }
    }
  }

  return { removed, remainingBytes: Math.max(0, totalBytes) };
}

export async function backupDatabase(
  db: DB,
  dataDir: string,
  options: { now?: number; keep?: number } = {},
) {
  if (mediaBusy()) return { skipped: true as const };
  const now = options.now ?? Date.now();
  const keep = options.keep ?? 3;
  const backupsDir = path.join(dataDir, "backups");
  await fs.mkdir(backupsDir, { recursive: true, mode: 0o700 });

  const dateTag = new Date(now).toISOString().slice(0, 10);
  const targetName = `real-auto-${dateTag}.sqlite`;
  const targetPath = path.join(backupsDir, targetName);

  const existing = await fs.stat(targetPath).catch(() => undefined);
  if (existing && existing.size > 0) {
    return { skipped: true as const, file: targetPath };
  }

  const tempPath = `${targetPath}.tmp`;
  try {
    await db.backup(tempPath);
    await fs.chmod(tempPath, 0o600).catch(() => {});
    await fs.rename(tempPath, targetPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }

  const autoBackups = (await fs.readdir(backupsDir))
    .filter((name) => /^real-auto-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name))
    .sort();
  while (autoBackups.length > keep) {
    const oldest = autoBackups.shift()!;
    await fs.rm(path.join(backupsDir, oldest), { force: true }).catch(() => {});
  }

  console.info("database_auto_backup_done", JSON.stringify({ file: targetName }));
  return { skipped: false as const, file: targetPath };
}

export function maintainDatabase(db: DB, now = Date.now()) {
  if (mediaBusy()) return;
  cleanupDatabaseTables(db, now);
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
    db.pragma("wal_checkpoint(PASSIVE)");
  }
  db.pragma("optimize");
}
