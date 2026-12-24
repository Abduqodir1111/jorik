import { test } from "node:test";
import assert from "node:assert/strict";
import { InstagramIntegration } from "../server/instagram.js";
import { instagramGraphMessageId } from "../server/instagram-message-key.js";
import type { Account, Message } from "../shared/types.js";
import type { Adapter } from "../server/adapters.js";
import type { Store } from "../server/store.js";

function mockStore(replyExternalId: string) {
  let registeredAdapter: Adapter | undefined;
  const nowIso = new Date().toISOString();
  const clearedReplyIds: string[] = [];
  const db = {
    prepare(sql: string) {
      return {
        run: (...args: unknown[]) => {
          if (sql.includes("reply_to_id=NULL")) {
            clearedReplyIds.push(String(args[0]));
          }
          return { changes: 1 };
        },
        all: () => [],
        get: () => {
          if (sql.includes("FROM instagram_threads"))
            return { recipient_id: "ig-user-1" };
          if (sql.includes("MAX(created_at)")) return { date: nowIso };
          if (sql.includes("FROM archive_jobs")) return undefined;
          return undefined;
        },
      };
    },
    transaction<T>(fn: () => T) {
      return fn;
    },
  };
  const store = {
    db,
    changed: () => {},
    registerAdapter: (_id: string, adapter: Adapter) => {
      registeredAdapter = adapter;
    },
    unregisterAdapter: () => {},
    conversation: (id: string) => ({ id, accountId: "instagram-1" }),
    message: (_conversationId: string, id: string) =>
      id === "internal-uuid-1"
        ? ({ id, externalId: replyExternalId } as Message)
        : undefined,
  } as unknown as Store;
  return { store, getAdapter: () => registeredAdapter!, clearedReplyIds };
}

const account: Account = {
  id: "instagram-1",
  name: "Storebooks",
  platform: "instagram",
  adapter: "instagram-graph",
  mode: "real",
  state: "connected",
  color: "#934866",
  lastSync: null,
  error: null,
  capabilities: {
    text: true,
    images: true,
    files: false,
    voice: false,
    history: true,
    readReceipts: true,
    replyWindowSeconds: 86400,
    idempotency: false,
  },
};

const baseMessage: Message = {
  id: "msg-out-1",
  conversationId: "conv-1",
  direction: "out",
  text: "Здравствуйте!",
  status: "queued",
  createdAt: new Date().toISOString(),
  attachments: [],
  replyToId: "internal-uuid-1",
};

test("Instagram reply_to uses externalId, logs code/subcode/message, and falls back without reply_to on code 100", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const warnings: string[] = [];
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };

  const { store, getAdapter, clearedReplyIds } = mockStore("m_original_ig_mid_123");
  const ig = new InstagramIntegration(store, {
    accountId: "instagram-1",
    token: "test-token",
    receiveMode: "webhook",
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      if (href.includes("me?fields=")) {
        return Response.json({
          id: "page-1",
          instagram_business_account: { id: "ig-shop-1", username: "shop" },
        });
      }
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(parsed);
      if (parsed.reply_to) {
        return Response.json(
          {
            error: {
              message: "(#100) Invalid parameter",
              type: "OAuthException",
              code: 100,
              error_subcode: 2534014,
            },
          },
          { status: 400 },
        );
      }
      return Response.json({ message_id: "m_sent_fallback_999" });
    }) as typeof fetch,
  });

  try {
    await ig.sync();
    const res = await getAdapter().send(account, baseMessage, "idem-1");
    assert.equal(res.externalId, "m_sent_fallback_999");
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[0].reply_to, { mid: "m_original_ig_mid_123" });
    assert.equal(bodies[1].reply_to, undefined);
    assert.deepEqual(bodies[1].message, { text: "Здравствуйте!" });
    assert.deepEqual(clearedReplyIds, ["msg-out-1"]);
    assert.ok(
      warnings.some(
        (w) =>
          w.includes('"code":100') &&
          w.includes('"error_subcode":2534014') &&
          w.includes("(#100) Invalid parameter"),
      ),
      "Meta error log must include code, error_subcode, and message",
    );
  } finally {
    console.warn = origWarn;
    await ig.close();
  }
});

test("Instagram reply_to converts webhook new_ig_dm_item externalId to Graph ig_dm_item mid", async () => {
  const webhookMid =
    "bmV3X2lnX2RtX2l0ZAW06MTpJR01lc3NhZA2VJRDoxNzg0MTQzODExOTA2NjUwMzozNDAyODIzNjY4NDE3MTAzMDEyNDQyNTk3NDgxMDkwNzE5Mjc4OTE6MzMxNjg5NTg1OTcwMTYxNTA5MDQ1MDAzNDQzNTM0NTYxMjgZD";
  const expectedGraphMid = instagramGraphMessageId(webhookMid);
  assert.notEqual(expectedGraphMid, webhookMid);
  assert.ok(expectedGraphMid.startsWith("aWdfZAG1faXRlb"));

  const bodies: Array<Record<string, unknown>> = [];
  const { store, getAdapter, clearedReplyIds } = mockStore(webhookMid);
  const ig = new InstagramIntegration(store, {
    accountId: "instagram-1",
    token: "test-token",
    receiveMode: "webhook",
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("me?fields=")) {
        return Response.json({
          id: "page-1",
          instagram_business_account: { id: "ig-shop-1", username: "shop" },
        });
      }
      const parsed = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(parsed);
      return Response.json({ message_id: "m_sent_quoted_ok" });
    }) as typeof fetch,
  });

  try {
    await ig.sync();
    const res = await getAdapter().send(account, baseMessage, "idem-3");
    assert.equal(res.externalId, "m_sent_quoted_ok");
    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0].reply_to, { mid: expectedGraphMid });
    assert.deepEqual(clearedReplyIds, []);
  } finally {
    await ig.close();
  }
});

test("Instagram reply_to does not retry on non-100 errors and preserves subcode/message", async () => {
  let calls = 0;
  const origWarn = console.warn;
  console.warn = () => {};

  const { store, getAdapter, clearedReplyIds } = mockStore("m_original_ig_mid_123");
  const ig = new InstagramIntegration(store, {
    accountId: "instagram-1",
    token: "test-token",
    receiveMode: "webhook",
    fetcher: (async (url: string | URL | Request) => {
      if (String(url).includes("me?fields=")) {
        return Response.json({
          id: "page-1",
          instagram_business_account: { id: "ig-shop-1", username: "shop" },
        });
      }
      calls++;
      return Response.json(
        {
          error: {
            message: "Token expired",
            code: 190,
            error_subcode: 463,
          },
        },
        { status: 401 },
      );
    }) as typeof fetch,
  });

  try {
    await ig.sync();
    await assert.rejects(
      () => getAdapter().send(account, baseMessage, "idem-2"),
      (err: any) =>
        err.graphCode === 190 &&
        err.graphSubcode === 463 &&
        err.graphMessage === "Token expired",
    );
    assert.equal(calls, 1);
  } finally {
    console.warn = origWarn;
    await ig.close();
  }
});
