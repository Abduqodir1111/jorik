import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/app.js";
import { checkPassword } from "../server/auth.js";

test("Malformed stored password hashes fail closed", () => {
  for (const value of [
    "",
    "missing-key",
    "salt:00",
    "salt:zz",
    ":".repeat(5),
  ]) {
    assert.equal(checkPassword("test", value), false);
  }
});

test("HTTP boundaries reject malformed Origin, identify missing chats and skip empty search", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-boundary-"));
  const ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    for (const origin of ["null", "invalid-url"]) {
      const response = await ctx.app.inject({
        method: "POST",
        url: "/api/conversations/no-such/read",
        headers: { origin },
        payload: { unread: false },
      });
      assert.equal(response.statusCode, 403);
    }
    assert.equal(
      (await ctx.app.inject("/api/conversations/no-such/messages")).statusCode,
      404,
    );
    assert.deepEqual((await ctx.app.inject("/api/search?q=%20%20")).json(), {
      ids: [],
    });
    assert.equal(
      (await ctx.app.inject("/api/auth-status")).json().authenticated,
      true,
    );
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Chat search keeps Cyrillic substring semantics after edits, deletion and literal punctuation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-search-"));
  const ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    localAccess: true,
    worker: false,
  });
  try {
    const id = ctx.store.incoming("telegram-1", {
      externalConversationId: "search",
      externalMessageId: "1",
      name: "Test",
      username: "test",
      text: 'Ведьмин час +++ "ёлка"',
    });
    const query = async (q: string) =>
      (await ctx.app.inject("/api/search?q=" + encodeURIComponent(q))).json()
        .ids;
    for (const text of [
      "ВЕДЬМИН",
      "дьмин",
      "ёлка",
      "+++",
      "час +++",
      '"ёлка"',
      "ча",
    ])
      assert.deepEqual(await query(text), [id], text);
    const message = ctx.store.messages(id)[0];
    ctx.db
      .prepare("UPDATE messages SET text='Переписано' WHERE id=?")
      .run(message.id);
    assert.deepEqual(await query("Ведьмин"), []);
    assert.deepEqual(await query("писан"), [id]);
    ctx.db
      .prepare("UPDATE messages SET deleted_at=? WHERE id=?")
      .run(new Date().toISOString(), message.id);
    assert.deepEqual(await query("писан"), []);
    ctx.db.prepare("DELETE FROM messages WHERE id=?").run(message.id);
    assert.equal(
      ctx.db.prepare("SELECT count(*) n FROM messages_fts").get()!.n,
      0,
    );
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
