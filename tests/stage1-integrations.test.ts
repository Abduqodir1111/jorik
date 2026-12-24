import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Api, type TelegramClient } from "teleproto";
import { openDb } from "../server/db.js";
import { Store } from "../server/store.js";
import { InstagramIntegration } from "../server/instagram.js";
import {
  TelegramIntegration,
  safeTelegramError,
  telegramRandomId,
} from "../server/telegram.js";
import { metaWebhookInbox } from "../server/meta-webhook-inbox.js";
import { SendFailure } from "../server/adapters.js";

test("safeTelegramError returns clear Russian messages for caption, edit, and reaction errors", () => {
  assert.match(
    safeTelegramError({ errorMessage: "MEDIA_CAPTION_TOO_LONG" }),
    /1024/,
  );
  assert.match(
    safeTelegramError({ errorMessage: "MESSAGE_EDIT_TIME_EXPIRED" }),
    /Время редактирования/,
  );
  assert.match(
    safeTelegramError({ errorMessage: "MESSAGE_NOT_MODIFIED" }),
    /не изменился/,
  );
  assert.match(
    safeTelegramError({ errorMessage: "REACTION_INVALID" }),
    /реакция недоступна/,
  );
});

test("Instagram photo upload failure is non-ambiguous and 429 sets retryAfterMs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-stage1-"));
  const db = openDb(dir, "real");
  const store = new Store(db);
  let mode: "upload_fail" | "rate_limit" = "upload_fail";
  const ig = new InstagramIntegration(store, {
    accountId: "instagram-1",
    token: "tok",
    receiveMode: "webhook",
    fetcher: (async (url: string | URL | Request) => {
      const href = String(url);
      if (href.includes("me?fields=")) {
        return Response.json({
          id: "page-1",
          instagram_business_account: { id: "ig-1", username: "shop" },
        });
      }
      if (mode === "upload_fail" && href.includes("/message_attachments")) {
        throw Object.assign(new Error("socket hang up"), {
          code: "ECONNRESET",
        });
      }
      return Response.json(
        { error: { code: 4, message: "Application request limit reached" } },
        { status: 429 },
      );
    }) as typeof fetch,
  });
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    await ig.sync();
    const cid = randomUUID();
    db.prepare(
      "INSERT INTO conversations(id,account_id,external_id,name,updated_at) VALUES(?,?,?,?,?)",
    ).run(cid, "instagram-1", "thread-1", "Client", new Date().toISOString());
    db.prepare("INSERT INTO instagram_threads VALUES(?,?)").run(cid, "peer-1");
    db.prepare(
      "INSERT INTO messages(id,conversation_id,external_id,direction,text,status,created_at) VALUES(?,?,?,'in','Hi','sent',?)",
    ).run(randomUUID(), cid, "m_in_1", new Date().toISOString());

    const uploadId = randomUUID();
    db.prepare("INSERT INTO uploads VALUES(?,?,?,?,?,?)").run(
      uploadId,
      cid,
      "photo.jpg",
      "image/jpeg",
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      new Date().toISOString(),
    );

    const account = store.account("instagram-1");
    await assert.rejects(
      () =>
        ig.adapter.send(
          account,
          {
            id: randomUUID(),
            conversationId: cid,
            externalId: null,
            direction: "out",
            text: "",
            status: "sending",
            createdAt: new Date().toISOString(),
            error: null,
            attachments: [
              {
                kind: "image",
                url: `/api/uploads/${uploadId}`,
                name: "photo.jpg",
                mime: "image/jpeg",
                size: 4,
              },
            ],
          },
          randomUUID(),
        ),
      (err: unknown) => err instanceof SendFailure && err.ambiguous === false,
    );

    mode = "rate_limit";
    await assert.rejects(
      () =>
        ig.adapter.send(
          account,
          {
            id: randomUUID(),
            conversationId: cid,
            externalId: null,
            direction: "out",
            text: "Hello",
            status: "sending",
            createdAt: new Date().toISOString(),
            error: null,
            attachments: [],
          },
          randomUUID(),
        ),
      (err: unknown) =>
        err instanceof SendFailure &&
        err.ambiguous === false &&
        typeof err.retryAfterMs === "number" &&
        err.retryAfterMs > 0,
    );
  } finally {
    console.warn = origWarn;
    await ig.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Telegram photo send uses deterministic randomId, validates 1024 caption limit, and react tolerates refresh failure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-tg-stage1-"));
  const db = openDb(dir, "real");
  const store = new Store(db);
  const tg = new TelegramIntegration(store, {
    apiId: 123,
    apiHash: "a".repeat(32),
    encryptionKey: "b".repeat(64),
  });
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    db.prepare("INSERT INTO telegram_peers VALUES(?,?,?,?,?)").run(
      "telegram-1",
      "123",
      "456",
      "Client",
      "client",
    );
    const cid = randomUUID();
    db.prepare(
      "INSERT INTO conversations(id,account_id,external_id,name,updated_at) VALUES(?,?,?,?,?)",
    ).run(cid, "telegram-1", "123", "Client", new Date().toISOString());
    db.prepare("UPDATE accounts SET state='connected' WHERE id='telegram-1'").run();

    const uploadId = randomUUID();
    db.prepare("INSERT INTO uploads VALUES(?,?,?,?,?,?)").run(
      uploadId,
      cid,
      "pic.jpg",
      "image/jpeg",
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      new Date().toISOString(),
    );

    let capturedRandomId = "";
    let reactionSent = false;
    tg.client = {
      connected: true,
      uploadFile: async () =>
        new Api.InputFile({
          id: 1 as any,
          parts: 1,
          name: "pic.jpg",
          md5Checksum: "",
        }),
      invoke: async (req: unknown) => {
        if (req instanceof Api.messages.SendMedia) {
          capturedRandomId = req.randomId.toString();
          return new Api.UpdateShortSentMessage({
            id: 777,
            pts: 1,
            ptsCount: 1,
            date: 1,
            out: true,
          });
        }
        if (req instanceof Api.messages.SendReaction) {
          reactionSent = true;
          return new Api.Updates({ updates: [], users: [], chats: [], date: 1, seq: 1 });
        }
        throw new Error("unexpected invoke");
      },
      getMessages: async () => {
        throw new Error("temporary network blip");
      },
      destroy: async () => {},
    } as unknown as TelegramClient;
    Object.defineProperty(tg, "authenticated", { value: true });

    const account = store.account("telegram-1");
    assert.throws(
      () =>
        tg.adapter.validateReply(account, {
          id: randomUUID(),
          conversationId: cid,
          externalId: null,
          direction: "out",
          text: "x".repeat(1025),
          status: "queued",
          createdAt: new Date().toISOString(),
          error: null,
          attachments: [
            {
              kind: "image",
              url: `/api/uploads/${uploadId}`,
              name: "pic.jpg",
              mime: "image/jpeg",
              size: 4,
            },
          ],
        }),
      /1024/,
    );

    const idemKey = randomUUID();
    const mid = store.enqueue(cid, "Caption", idemKey, { uploadId });
    const res = await tg.adapter.send(account, store.message(cid, mid)!, idemKey);
    assert.equal(res.externalId, "777");
    assert.equal(capturedRandomId, telegramRandomId(idemKey));

    db.prepare("UPDATE messages SET status='sent',external_id='777' WHERE id=?").run(mid);
    const afterReact = await tg.react(mid, "👍");
    assert.equal(reactionSent, true);
    assert.equal(afterReact.id, mid);
  } finally {
    console.warn = origWarn;
    await tg.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("metaWebhookInbox defers events for an unidentified account without failing them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-meta-ready-"));
  const db = openDb(dir, "real");
  let account2Ready = false;
  let received = 0;
  const inbox = metaWebhookInbox(
    db,
    (entry) => {
      assert.equal(entry.id, "ig-2");
      received++;
      return 1;
    },
    (payload) => {
      if (!payload) return true;
      return account2Ready;
    },
  );
  try {
    inbox.enqueue({ object: "instagram", entry: [{ id: "ig-2" }] }, "digest-1");
    await new Promise((r) => setTimeout(r, 120));
    const pending = db
      .prepare("SELECT attempts, failed_at, processed_at FROM meta_webhook_inbox WHERE digest='digest-1'")
      .get() as { attempts: number; failed_at: number | null; processed_at: number | null };
    assert.equal(pending.attempts, 0);
    assert.equal(pending.failed_at, null);
    assert.equal(pending.processed_at, null);
    assert.equal(received, 0);
  } finally {
    inbox.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
