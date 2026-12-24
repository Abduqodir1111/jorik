import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { openDb } from "../server/db.js";
import { Store } from "../server/store.js";
import {
  backupDatabase,
  cleanupAttachments,
  cleanupDatabaseTables,
} from "../server/maintenance.js";

test("cleanupAttachments removes files older than 30 days and enforces byte cap oldest-first", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-att-clean-"));
  const now = Date.now();
  try {
    const oldFile = path.join(dir, "telegram-old.img");
    const mid1 = path.join(dir, "telegram-mid1.mp4");
    const mid2 = path.join(dir, "tg-rich-mid2");
    const fresh = path.join(dir, "telegram-fresh.img");
    const unrelated = path.join(dir, "keep-me.txt");

    await fs.writeFile(oldFile, Buffer.alloc(100));
    await fs.utimes(oldFile, new Date(now - 35 * 86400000), new Date(now - 35 * 86400000));
    await fs.writeFile(mid1, Buffer.alloc(100));
    await fs.utimes(mid1, new Date(now - 10 * 86400000), new Date(now - 10 * 86400000));
    await fs.writeFile(mid2, Buffer.alloc(100));
    await fs.utimes(mid2, new Date(now - 5 * 86400000), new Date(now - 5 * 86400000));
    await fs.writeFile(fresh, Buffer.alloc(100));
    await fs.utimes(fresh, new Date(now - 1 * 86400000), new Date(now - 1 * 86400000));
    await fs.writeFile(unrelated, "do not touch");

    const res = await cleanupAttachments(dir, {
      now,
      maxAgeMs: 30 * 86400000,
      maxBytes: 250,
      targetBytes: 200,
    });
    assert.equal(res.removed, 2);
    assert.equal(res.remainingBytes, 200);
    await assert.rejects(fs.access(oldFile));
    await assert.rejects(fs.access(mid1));
    await fs.access(mid2);
    await fs.access(fresh);
    await fs.access(unrelated);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("cleanupDatabaseTables removes old processed webhooks, expired sessions, and old errored archive_jobs", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-db-clean-"));
  const db = openDb(dir, "demo");
  const store = new Store(db);
  const now = Date.now();
  try {
    db.prepare(
      "INSERT INTO meta_webhook_inbox(digest,payload,received_at,processed_at) VALUES(?,?,?,?)",
    ).run("old-wh", "", now - 10 * 86400000, now - 10 * 86400000);
    db.prepare(
      "INSERT INTO meta_webhook_inbox(digest,payload,received_at,processed_at) VALUES(?,?,?,?)",
    ).run("recent-wh", "", now - 2 * 86400000, now - 2 * 86400000);

    db.prepare("INSERT INTO sessions(token_hash,expires_at) VALUES(?,?)").run(
      "expired-sess",
      now - 1000,
    );
    db.prepare("INSERT INTO sessions(token_hash,expires_at) VALUES(?,?)").run(
      "active-sess",
      now + 60000,
    );

    const cid = store.incoming("telegram-1", {
      externalConversationId: "c1",
      externalMessageId: "m1",
      name: "Client",
      username: "cli",
      text: "hi",
    });
    db.prepare(
      "INSERT INTO archive_jobs(id,idempotency_key,conversation_id,entry_id,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), randomUUID(), cid, "a".repeat(24), "error", now - 20 * 86400000, now - 20 * 86400000);
    db.prepare(
      "INSERT INTO archive_jobs(id,idempotency_key,conversation_id,entry_id,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), randomUUID(), cid, "b".repeat(24), "error", now - 2 * 86400000, now - 2 * 86400000);

    const cleaned = cleanupDatabaseTables(db, now);
    assert.deepEqual(cleaned, { webhooks: 1, sessions: 1, archiveJobs: 1 });
    assert.ok(
      db.prepare("SELECT 1 FROM meta_webhook_inbox WHERE digest='recent-wh'").get(),
    );
    assert.ok(
      db.prepare("SELECT 1 FROM sessions WHERE token_hash='active-sess'").get(),
    );
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("backupDatabase creates daily online backups and keeps only the latest 3", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-backup-"));
  const db = openDb(dir, "real");
  try {
    const days = [
      Date.UTC(2026, 11, 20),
      Date.UTC(2026, 11, 21),
      Date.UTC(2026, 11, 22),
      Date.UTC(2026, 11, 23),
    ];
    for (const ts of days) {
      const res = await backupDatabase(db, dir, { now: ts, keep: 3 });
      assert.equal(res.skipped, false);
    }
    const repeat = await backupDatabase(db, dir, { now: days[3], keep: 3 });
    assert.equal(repeat.skipped, true);

    const files = (await fs.readdir(path.join(dir, "backups"))).sort();
    assert.deepEqual(files, [
      "real-auto-2026-12-21.sqlite",
      "real-auto-2026-12-22.sqlite",
      "real-auto-2026-12-23.sqlite",
    ]);
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("Stage 2 migration creates performance indexes and Store.account fetches by id", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-idx-"));
  const db = openDb(dir, "demo");
  const store = new Store(db);
  try {
    const names = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='index'")
        .all() as { name: string }[]
    ).map((r) => r.name);
    assert.ok(names.includes("customer_refusals_conv_created"));
    assert.ok(names.includes("instagram_threads_recipient"));
    assert.ok(names.includes("messages_reply_to_id"));

    const acc = store.account("telegram-1");
    assert.equal(acc.id, "telegram-1");
    assert.throws(() => store.account("nonexistent"), /Аккаунт не найден/);
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
