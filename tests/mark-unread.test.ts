import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { shouldAutoMarkRead } from "../src/auto-read.js";
import { createApp } from "../server/app.js";
import { hashToken } from "../server/auth.js";
import { openDb } from "../server/db.js";
import { Store } from "../server/store.js";
import { InstagramIntegration } from "../server/instagram.js";

test("shouldAutoMarkRead suppresses auto-read while the open chat was manually marked unread", () => {
  assert.deepEqual(
    shouldAutoMarkRead({
      selected: "chat-1",
      page: "inbox",
      historyLoading: false,
      selectedUnread: 1,
      manualUnreadId: "chat-1",
      visibleIncomingId: "msg-in-1",
      lastIncomingAt: "2026-01-01T00:00:00.000Z",
    }),
    { shouldMark: false },
  );

  // Reopening or replying clears manualUnreadId, allowing auto-read with throughId.
  assert.deepEqual(
    shouldAutoMarkRead({
      selected: "chat-1",
      page: "inbox",
      historyLoading: false,
      selectedUnread: 1,
      manualUnreadId: null,
      visibleIncomingId: "msg-in-1",
      lastIncomingAt: "2026-01-01T00:00:00.000Z",
    }),
    { shouldMark: true, throughId: "msg-in-1" },
  );

  // Outgoing-only conversations (no incoming messages) can still be cleared on reopen.
  assert.deepEqual(
    shouldAutoMarkRead({
      selected: "chat-2",
      page: "inbox",
      historyLoading: false,
      selectedUnread: 1,
      manualUnreadId: null,
      visibleIncomingId: undefined,
      lastIncomingAt: null,
    }),
    { shouldMark: true },
  );

  // Do not mark read without throughId when incoming messages exist on server but have not loaded yet.
  assert.deepEqual(
    shouldAutoMarkRead({
      selected: "chat-3",
      page: "inbox",
      historyLoading: false,
      selectedUnread: 1,
      manualUnreadId: null,
      visibleIncomingId: undefined,
      lastIncomingAt: "2026-01-01T00:00:00.000Z",
    }),
    { shouldMark: false },
  );
});

test("Manual mark-as-unread persists in DB across reloads and clears on reopen", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-mark-unread-"));
  const ctx = await createApp({
    dataDir: dir,
    mode: "demo",
    worker: false,
    disableRateLimit: true,
  });
  try {
    const { app, db, store } = ctx;
    const token = randomUUID();
    db.prepare("INSERT INTO sessions VALUES(?,?)").run(
      hashToken(token),
      Date.now() + 60_000,
    );
    const cookies = { session: token };
    const id = store.incoming("telegram-1", {
      externalConversationId: "peer-1",
      externalMessageId: "100",
      name: "Client",
      username: "client",
      text: "Привет",
    });
    const incomingMsg = store.messages(id)[0];

    // First read clears unread.
    let res = await app.inject({
      method: "POST",
      url: `/api/conversations/${id}/read`,
      cookies,
      payload: { unread: false, throughId: incomingMsg.id },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(store.conversation(id).unread, 0);

    // Mark as unread sets unread to 1 and persists.
    res = await app.inject({
      method: "POST",
      url: `/api/conversations/${id}/read`,
      cookies,
      payload: { unread: true },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(store.conversation(id).unread, 1);

    // Simulating F5 reload via sync/state endpoint still returns unread = 1.
    const stateRes = await app.inject({
      method: "GET",
      url: "/api/state",
      cookies,
    });
    assert.equal(stateRes.statusCode, 200);
    const state = stateRes.json() as {
      conversations: Array<{ id: string; unread: number }>;
    };
    assert.equal(
      state.conversations.find((c) => c.id === id)?.unread,
      1,
    );

    // Reopening sends unread: false and resets unread to 0.
    res = await app.inject({
      method: "POST",
      url: `/api/conversations/${id}/read`,
      cookies,
      payload: { unread: false, throughId: incomingMsg.id },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(store.conversation(id).unread, 0);
  } finally {
    await ctx.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Instagram polling with unchanged unread_count=0 does not overwrite manual unread", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-manual-unread-"));
  const db = openDb(dir, "real");
  const store = new Store(db);
  const t = Date.now() - 20_000;
  const updatedTime = new Date(t).toISOString();
  const ig = new InstagramIntegration(store, {
    token: "test",
    receiveMode: "webhook",
    fetcher: (async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/me")) {
        return Response.json({
          id: "page",
          instagram_business_account: { id: "shop", username: "shop" },
        });
      }
      const thread = {
        id: "thread",
        unread_count: 0,
        updated_time: updatedTime,
        participants: { data: [{ id: "shop" }, { id: "customer" }] },
        messages: { data: [] },
      };
      if (pathname.endsWith("/conversations")) {
        return Response.json({ data: [thread] });
      }
      return Response.json(thread);
    }) as typeof fetch,
  });
  try {
    await ig.sync();
    ig.receiveWebhook({
      id: "shop",
      messaging: [
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: t,
          message: { mid: "m-1", text: "hi", is_echo: false },
        },
      ],
    });
    const conv = store.conversations()[0];
    assert.equal(conv.unread, 1);

    // First provider sync sees unread_count: 0 and advances read_through to updatedTime.
    await ig.history(conv.id);
    assert.equal(store.conversation(conv.id).unread, 0);

    // Seller manually marks the chat as unread in Jorik.
    db.prepare("UPDATE conversations SET unread=1 WHERE id=?").run(conv.id);
    assert.equal(store.conversation(conv.id).unread, 1);

    // Subsequent poll with the same updated_time and unread_count: 0 must NOT reset unread.
    await ig.history(conv.id);
    assert.equal(store.conversation(conv.id).unread, 1);
  } finally {
    await ig.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
