import type { DB } from "./db.js";
import { queueWorker } from "./queue-worker.js";

// Acknowledge only after durable storage. Provider calls never run in the POST handler.
export function metaWebhookInbox(
  db: DB,
  receive: (entry: any) => number,
  ready: (payload?: any) => boolean,
  transaction: (write: () => void) => void = (write) => {
    db.transaction(write)();
  },
) {
  const worker = queueWorker(
    async () => {
      if (!ready()) return;
      const row = db
        .prepare(
          "SELECT digest,payload,attempts FROM meta_webhook_inbox WHERE processed_at IS NULL AND failed_at IS NULL AND available_at<=? ORDER BY received_at LIMIT 1",
        )
        .get(Date.now()) as
        { digest: string; payload: string; attempts: number } | undefined;
      if (!row) return;
      let parsed: any;
      try {
        parsed = JSON.parse(row.payload);
      } catch {
        parsed = null;
      }
      if (parsed && !ready(parsed)) {
        db.prepare(
          "UPDATE meta_webhook_inbox SET available_at=? WHERE digest=?",
        ).run(Date.now() + 2000, row.digest);
        return;
      }
      try {
        let handled = 0;
        transaction(() => {
          for (const entry of (parsed ?? JSON.parse(row.payload)).entry)
            handled += receive(entry);
          db.prepare(
            "UPDATE meta_webhook_inbox SET processed_at=?,payload='',error=NULL WHERE digest=?",
          ).run(Date.now(), row.digest);
        });
        console.info("Meta webhook processed messages", handled);
      } catch (error) {
        const exhausted = row.attempts + 1 >= 10;
        const code = error instanceof Error ? error.name : "UnknownError";
        const entryIds = Array.isArray(parsed?.entry)
          ? parsed.entry.map((e: any) => e?.id).filter(Boolean)
          : [];
        db.prepare(
          "UPDATE meta_webhook_inbox SET attempts=attempts+1,available_at=?,failed_at=?,error=? WHERE digest=?",
        ).run(
          Date.now() + Math.min(60000, 1000 * 2 ** Math.min(row.attempts, 6)),
          exhausted ? Date.now() : null,
          "Не удалось обработать событие Meta (" + code + ")",
          row.digest,
        );
        console.error("Meta webhook processing failed", {
          attempt: row.attempts + 1,
          exhausted,
          code,
          entryIds,
        });
      }
    },
    () => {
      const next = db
        .prepare(
          "SELECT MIN(available_at) due FROM meta_webhook_inbox WHERE processed_at IS NULL AND failed_at IS NULL",
        )
        .get() as { due: number | null };
      return next.due === null
        ? null
        : Math.max(next.due, Date.now() + (ready() ? 0 : 1000));
    },
  );
  return {
    enqueue(payload: unknown, digest: string) {
      db.prepare(
        "INSERT OR IGNORE INTO meta_webhook_inbox(digest,payload,received_at) VALUES(?,?,?)",
      ).run(digest, JSON.stringify(payload), Date.now());
      worker.kick();
    },
    close: worker.close,
  };
}
