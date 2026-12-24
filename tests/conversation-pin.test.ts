import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../server/app.js";
import { hashPassword } from "../server/auth.js";
import { recentConversations } from "../shared/inbox.js";

test("Pinning and unpinning conversations sorts pinned chats first by pinned_at DESC", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-pin-"));
  const { app, db, store } = await createApp({
    dataDir: dir,
    mode: "demo",
    worker: false,
  });
  try {
    db.prepare("INSERT INTO owner VALUES(1,?)").run(
      hashPassword("pin-test-password"),
    );
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { password: "pin-test-password" },
    });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];

    const accountId = store.accounts()[0].id;
    const c1 = store.incoming(accountId, {
      externalConversationId: "chat-1",
      externalMessageId: "m-1",
      name: "First",
      username: "first",
      text: "hello 1",
    });
    const c2 = store.incoming(accountId, {
      externalConversationId: "chat-2",
      externalMessageId: "m-2",
      name: "Second",
      username: "second",
      text: "hello 2",
    });
    const c3 = store.incoming(accountId, {
      externalConversationId: "chat-3",
      externalMessageId: "m-3",
      name: "Third",
      username: "third",
      text: "hello 3",
    });

    // Give deterministic updated_at order: c3 newest, c2 middle, c1 oldest.
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(
      "2026-12-01T10:00:00.000Z",
      c1,
    );
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(
      "2026-12-02T10:00:00.000Z",
      c2,
    );
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(
      "2026-12-03T10:00:00.000Z",
      c3,
    );

    assert.deepEqual(
      store.conversations().map((c) => c.id),
      [c3, c2, c1],
    );

    // Pin the oldest conversation (c1) via API -> moves to top.
    const pin1 = await app.inject({
      method: "POST",
      url: `/api/conversations/${c1}/pin`,
      headers: { cookie },
      payload: { pinned: true },
    });
    assert.equal(pin1.statusCode, 200);
    assert.equal(pin1.json().pinned, true);
    assert.ok(pin1.json().pinnedAt);

    // Set an earlier pinned_at on c1, then pin c2 so c2 has a strictly newer pinned_at.
    db.prepare("UPDATE conversations SET pinned_at=? WHERE id=?").run(
      "2026-12-10T10:00:00.000Z",
      c1,
    );
    const pin2 = await app.inject({
      method: "POST",
      url: `/api/conversations/${c2}/pin`,
      headers: { cookie },
      payload: { pinned: true },
    });
    assert.equal(pin2.statusCode, 200);
    assert.equal(pin2.json().pinned, true);

    // Expected order: c2 (pinned later), c1 (pinned earlier), c3 (unpinned, newest updated_at).
    const state = await app.inject({
      url: "/api/state",
      headers: { cookie },
    });
    assert.equal(state.statusCode, 200);
    assert.deepEqual(
      state.json().conversations.map((c: { id: string }) => c.id),
      [c2, c1, c3],
    );

    // Unpin c2 -> c1 remains at top, c3 comes before c2 by updated_at DESC.
    const unpin2 = await app.inject({
      method: "POST",
      url: `/api/conversations/${c2}/pin`,
      headers: { cookie },
      payload: { pinned: false },
    });
    assert.equal(unpin2.statusCode, 200);
    assert.equal(unpin2.json().pinned, false);
    assert.equal(unpin2.json().pinnedAt, null);

    assert.deepEqual(
      store.conversations().map((c) => c.id),
      [c1, c3, c2],
    );
  } finally {
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("recentConversations keeps pinned chats at the top even if older than the 50-chat limit", () => {
  const chats = Array.from({ length: 60 }, (_, i) => ({
    accountId: "telegram-1",
    id: `chat-${i}`,
    updatedAt: new Date(1700000000000 + i * 1000).toISOString(),
    pinnedAt:
      i === 2
        ? "2026-12-20T10:00:00.000Z"
        : i === 5
          ? "2026-12-21T10:00:00.000Z"
          : null,
  }));
  const visible = recentConversations(chats);
  assert.equal(visible[0].id, "chat-5");
  assert.equal(visible[1].id, "chat-2");
  assert.equal(visible[2].id, "chat-59");
});
