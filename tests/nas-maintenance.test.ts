import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openDb } from "../server/db.js";
import { Store } from "../server/store.js";
import { DemoAdapter } from "../server/adapters.js";
import {
  cleanupDraftUploads,
  maintainDatabase,
} from "../server/maintenance.js";
import { pruneArchiveCache } from "../server/archive-cache.js";

test("Maintenance retains referenced uploads and durable SQLite settings", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-maintenance-"));
  const db = openDb(dir, "demo"),
    store = new Store(db);
  try {
    assert.equal(db.pragma("synchronous", { simple: true }), 2);
    assert.equal(db.pragma("cache_size", { simple: true }), -8000);
    assert.equal(db.pragma("temp_store", { simple: true }), 1);
    assert.equal(db.pragma("journal_size_limit", { simple: true }), 16777216);
    const id = store.incoming("telegram-1", {
      externalConversationId: "test",
      externalMessageId: "1",
      name: "Test",
      username: "test",
      text: "hi",
    });
    const upload = db.prepare("INSERT INTO uploads VALUES(?,?,?,?,?,?)");
    for (const key of ["used", "abandoned"])
      upload.run(
        key,
        id,
        key,
        "image/png",
        Buffer.from("png"),
        "2020-01-01T00:00:00.000Z",
      );
    store.enqueue(id, "photo", "upload-test", { uploadId: "used" });
    assert.equal(cleanupDraftUploads(db), 1);
    assert.ok(db.prepare("SELECT 1 FROM uploads WHERE id='used'").get());
    maintainDatabase(db);
    assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    db.prepare("UPDATE accounts SET mode='real' WHERE id='telegram-1'").run();
    const first = new DemoAdapter(),
      second = new DemoAdapter();
    store.registerAdapter("telegram-1", first);
    assert.equal(store.resolveAdapter(store.account("telegram-1")), first);
    store.registerAdapter("telegram-1", second);
    store.unregisterAdapter("telegram-1", first);
    assert.equal(store.resolveAdapter(store.account("telegram-1")), second);
    store.unregisterAdapter("telegram-1", second);
    assert.notEqual(store.resolveAdapter(store.account("telegram-1")), second);
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("Archive LRU removes only old unleased generated files", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jorik-lru-"));
  try {
    const names = ["a", "b", "c"].map((letter) =>
      path.join(dir, letter.repeat(64) + ".chat.mp4"),
    );
    for (const [i, file] of names.entries()) {
      await fs.writeFile(file, Buffer.alloc(10));
      await fs.utimes(file, new Date(i * 1000), new Date(i * 1000));
    }
    const original = path.join(dir, "original.MOV");
    await fs.writeFile(original, "original");
    const protectedFiles = new Set([names[0]]);
    assert.equal(
      await pruneArchiveCache(dir, () => protectedFiles, 25, 20),
      20,
    );
    await fs.access(names[0]);
    await fs.access(names[2]);
    await fs.access(original);
    await assert.rejects(fs.access(names[1]));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
