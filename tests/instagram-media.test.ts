import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../server/db.js";
import { Store } from "../server/store.js";
import { InstagramIntegration } from "../server/instagram.js";
import {
  instagramGraphMessageId,
  instagramMessageKey,
} from "../server/instagram-message-key.js";
import {
  instagramAttachments,
  trustedInstagramMediaUrl,
} from "../server/instagram-media.js";
test("Instagram media: trusted CDN, photo/video types and local URLs", () => {
  for (const url of [
    "http://lookaside.fbsbx.com/x",
    "https://fbcdn.net.evil.test/x",
    "https://127.0.0.1/x",
    "file:///tmp/x",
  ])
    assert.equal(trustedInstagramMediaUrl(url), null);
  const media = instagramAttachments(
    [
      { image_data: { url: "https://lookaside.fbsbx.com/photo" } },
      { video_data: { url: "https://video.cdninstagram.com/video" } },
    ],
    "local-message",
  );
  assert.deepEqual(
    media.map((m) => m.kind),
    ["image", "video"],
  );
  assert.equal(media[1].url, "/api/instagram/media/local-message/1");
});
test("Instagram webhook photo uses the Graph envelope, including already saved webhook IDs", async () => {
  const encode = (prefix: string) =>
    Buffer.from(`${prefix}:1:IGMessageID:123:456:789`)
      .toString("base64")
      .replace(
        /[Z+/=]/g,
        (c) => ({ Z: "ZA", "+": "ZB", "/": "ZC", "=": "ZD" })[c]!,
      );
  const webhookId = encode("new_ig_dm_item"),
    graphId = encode("ig_dm_item");
  assert.equal(instagramGraphMessageId(webhookId), graphId);
  assert.equal(instagramMessageKey(webhookId), instagramMessageKey(graphId));
  assert.equal(instagramGraphMessageId(graphId), graphId);
  assert.equal(
    instagramGraphMessageId("opaque-message-id"),
    "opaque-message-id",
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-webhook-photo-"));
  const db = openDb(dir, "real"),
    store = new Store(db);
  let graphReads = 0;
  const integration = new InstagramIntegration(store, {
    token: "private-token",
    receiveMode: "webhook",
    fetcher: (async (url: string, options: RequestInit) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/me"))
        return Response.json({
          id: "page",
          instagram_business_account: { id: "shop", username: "shop" },
        });
      if (u.hostname === "lookaside.fbsbx.com") {
        assert.equal(new Headers(options.headers).has("authorization"), false);
        return new Response(new Uint8Array([255, 216, 255, 217]), {
          headers: { "Content-Type": "image/jpeg", "Content-Length": "4" },
        });
      }
      if (u.pathname.endsWith("/" + webhookId))
        return Response.json(
          {
            error: {
              code: 100,
              message: "Unsupported request - method type: get",
            },
          },
          { status: 400 },
        );
      assert.ok(u.pathname.endsWith("/" + graphId));
      graphReads++;
      return Response.json({
        id: graphId,
        attachments: {
          data: [
            { image_data: { url: "https://lookaside.fbsbx.com/fresh-photo" } },
          ],
        },
      });
    }) as typeof fetch,
  });
  try {
    await integration.sync();
    integration.receiveWebhook({
      id: "shop",
      messaging: [
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now(),
          message: {
            mid: webhookId,
            attachments: [
              {
                type: "image",
                payload: { url: "https://lookaside.fbsbx.com/expired-photo" },
              },
            ],
          },
        },
      ],
    });
    const c = store.conversations()[0],
      m = store.messages(c.id)[0];
    assert.equal(m.externalId, webhookId); // Same shape as the legacy production row.
    const media = await integration.media(m.id, 0);
    const chunks = [];
    for await (const chunk of media.stream) chunks.push(chunk);
    assert.equal(media.mime, "image/jpeg");
    assert.equal(Buffer.concat(chunks).length, 4);
    assert.equal(graphReads, 1);
    assert.equal(store.conversation(c.id).unread, 1);
    assert.equal(store.messages(c.id).length, 1);
  } finally {
    await integration.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("Instagram media: refresh metadata, preserve unread, range proxy and account isolation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-media-"));
  const db = openDb(dir, "real"),
    store = new Store(db);
  let receivedRange = "",
    mediaCalls = 0;
  const attachments = {
    data: [{ video_data: { url: "https://lookaside.fbsbx.com/video" } }],
  };
  const thread = () => ({
    id: "thread",
    updated_time: new Date().toISOString(),
    participants: { data: [{ id: "ig" }, { id: "person" }] },
    messages: {
      data: [
        {
          id: "msg",
          created_time: new Date().toISOString(),
          from: { id: "person" },
        },
      ],
    },
  });
  const fetcher = (async (url: string, opts: RequestInit) => {
    const u = new URL(url);
    if (u.hostname === "lookaside.fbsbx.com") {
      mediaCalls++;
      assert.equal(new Headers(opts.headers).has("authorization"), false);
      receivedRange = new Headers(opts.headers).get("range") ?? "";
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": "4",
          "Content-Range": "bytes 0-3/100",
        },
      });
    }
    if (u.pathname.endsWith("/me"))
      return Response.json({
        id: "page",
        instagram_business_account: { id: "ig", username: "test" },
      });
    if (u.pathname.endsWith("/msg"))
      return Response.json({ id: "msg", attachments });
    if (u.pathname.endsWith("/thread")) return Response.json(thread());
    return Response.json({ data: [thread()] });
  }) as typeof fetch;
  const ig = new InstagramIntegration(store, { token: "secret", fetcher });
  try {
    await ig.sync();
    const c = store.conversations()[0],
      id = store.messages(c.id)[0].id;
    await ig.history(c.id);
    assert.equal(store.messages(c.id).length, 1);
    assert.equal(store.conversation(c.id).unread, 0);
    assert.equal(store.messages(c.id)[0].attachments[0].kind, "video");
    const media = await ig.media(id, 0, "bytes=0-3");
    const chunks = [];
    for await (const chunk of media.stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).length, 4);
    assert.equal(media.status, 206);
    assert.equal(receivedRange, "bytes=0-3");
    await assert.rejects(ig.media(id, 1));
    db.prepare(
      "UPDATE conversations SET account_id='telegram-1' WHERE id=?",
    ).run(c.id);
    await assert.rejects(ig.media(id, 0));
    assert.equal(mediaCalls, 1);
  } finally {
    await ig.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("shared post keeps server-side media after Graph omits attachments and refreshes the post URL", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-share-"));
  const db = openDb(dir, "real"),
    store = new Store(db);
  let postReads = 0,
    cdnReads = 0;
  let authError = false;
  const integration = new InstagramIntegration(store, {
    token: "private-token",
    receiveMode: "webhook",
    fetcher: (async (url: string, options: RequestInit) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/me"))
        return Response.json({
          id: "page",
          instagram_business_account: { id: "shop", username: "shop" },
        });
      if (u.hostname === "lookaside.fbsbx.com") {
        assert.equal(u.pathname, "/fresh-post");
        assert.equal(new Headers(options.headers).has("authorization"), false);
        cdnReads++;
        return new Response(new Uint8Array([255, 216, 255, 217]), {
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      if (u.pathname.endsWith("/123456789")) {
        postReads++;
        return Response.json({
          media_type: "IMAGE",
          media_url: "https://lookaside.fbsbx.com/fresh-post",
        });
      }
      if (authError)
        return Response.json({ error: { code: 190 } }, { status: 400 });
      return Response.json({ id: "post-share" }); // Real Graph response: no attachments.
    }) as typeof fetch,
  });
  try {
    await integration.sync();
    integration.receiveWebhook({
      id: "shop",
      messaging: [
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now(),
          message: {
            mid: "post-share",
            attachments: [
              {
                type: "ig_post",
                payload: {
                  url: "https://lookaside.fbsbx.com/expired",
                  ig_post_media_id: "123456789",
                  title: "Book",
                },
              },
            ],
          },
        },
      ],
    });
    const c = store.conversations()[0],
      m = store.messages(c.id)[0];
    assert.equal(m.attachments.length, 1);
    assert.equal(m.attachments[0].kind, "image");
    assert.ok(!JSON.stringify(m).includes("expired"));
    const source = db
      .prepare(
        "SELECT url,media_id FROM instagram_media_sources WHERE message_id=?",
      )
      .get(m.id) as any;
    assert.equal(source.media_id, "123456789");
    const media = await integration.media(m.id, 0);
    const chunks = [];
    for await (const chunk of media.stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).length, 4);
    assert.equal(postReads, 1);
    assert.equal(cdnReads, 1);
    assert.equal(store.conversation(c.id).unread, 1);
    assert.equal(store.messages(c.id).length, 1);
    await assert.rejects(integration.media(m.id, 1));
    // An incomplete repeat/history event must not erase an existing preview.
    integration.receiveWebhook({
      id: "shop",
      messaging: [
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now(),
          message: { mid: "post-share", attachments: [] },
        },
      ],
    });
    assert.equal(store.messages(c.id)[0].attachments.length, 1);
    assert.equal(store.conversation(c.id).unread, 1);
    authError = true;
    await assert.rejects(integration.media(m.id, 0));
    assert.equal(cdnReads, 1);
  } finally {
    await integration.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Instagram preview URLs are validated and shared media IDs cannot become arbitrary Graph routes", () => {
  const valid = instagramAttachments(
    [{ image_data: { preview_url: "https://lookaside.fbsbx.com/preview" } }],
    "message",
  );
  assert.equal(valid.length, 1);
  assert.equal(
    instagramAttachments(
      [{ media_id: "../me", image_data: { url: "https://evil.test/x" } }],
      "message",
    ).length,
    0,
  );
  assert.equal(
    instagramAttachments([{ media_id: "123456789" }], "message").length,
    1,
  );
});

test("Instagram forwarded posts, Reels, and story mentions parse as share cards instead of broken videos", async () => {
  // Graph API history response with an instagram.com web URL in video_data
  const fromGraph = instagramAttachments(
    [{ video_data: { url: "https://www.instagram.com/p/DhPy_TvMMOT/" } }],
    "msg-1",
  );
  assert.equal(fromGraph.length, 1);
  assert.equal(fromGraph[0].kind, "share");
  assert.equal(fromGraph[0].shareType, "post");
  assert.equal(fromGraph[0].name, "Пост Instagram");
  assert.equal(
    fromGraph[0].externalUrl,
    "https://www.instagram.com/p/DhPy_TvMMOT/",
  );

  // Webhook events: ig_reel with post URL, ig_reel with reel URL + title, share with CDN preview, story_mention
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-reels-"));
  const db = openDb(dir, "real"),
    store = new Store(db);
  let networkFetches = 0;
  const ig = new InstagramIntegration(store, {
    token: "tok",
    receiveMode: "webhook",
    fetcher: (async (url: string) => {
      if (url.includes("/me"))
        return Response.json({
          id: "page",
          instagram_business_account: { id: "shop", username: "shop" },
        });
      networkFetches++;
      return Response.json({ id: "none" });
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
          timestamp: Date.now(),
          message: {
            mid: "m-post-link",
            attachments: [
              {
                type: "ig_reel",
                payload: {
                  url: "https://www.instagram.com/p/DhPy_TvMMOT/",
                  title: "Акция 1+1=3",
                },
              },
            ],
          },
        },
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now() + 1000,
          message: {
            mid: "m-reel-link",
            attachments: [
              {
                type: "ig_reel",
                payload: {
                  url: "https://www.instagram.com/reel/AbCdEf123/",
                  title: "Обзор книги",
                },
              },
            ],
          },
        },
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now() + 2000,
          message: {
            mid: "m-story-mention",
            attachments: [
              {
                type: "story_mention",
                payload: {
                  url: "https://lookaside.fbsbx.com/ig_messaging_cdn/story-preview",
                },
              },
            ],
          },
        },
      ],
    });
    const c = store.conversations()[0];
    const msgs = store.messages(c.id);
    assert.equal(msgs.length, 3);

    assert.equal(msgs[0].attachments[0].kind, "share");
    assert.equal(msgs[0].attachments[0].shareType, "post");
    assert.equal(msgs[0].attachments[0].title, "Акция 1+1=3");
    assert.equal(
      msgs[0].attachments[0].externalUrl,
      "https://www.instagram.com/p/DhPy_TvMMOT/",
    );
    // HTML page URL must not be saved as a proxyable media source
    const savedHtmlSource = db
      .prepare("SELECT * FROM instagram_media_sources WHERE message_id=?")
      .get(msgs[0].id);
    assert.equal(savedHtmlSource, undefined);

    assert.equal(msgs[1].attachments[0].kind, "share");
    assert.equal(msgs[1].attachments[0].shareType, "reel");
    assert.equal(msgs[1].attachments[0].name, "Reels Instagram");
    assert.equal(msgs[1].attachments[0].title, "Обзор книги");

    assert.equal(msgs[2].attachments[0].kind, "share");
    assert.equal(msgs[2].attachments[0].shareType, "story");
    assert.equal(msgs[2].attachments[0].name, "Сторис Instagram");
    assert.equal(
      msgs[2].attachments[0].previewUrl,
      `/api/instagram/media/${msgs[2].id}/0`,
    );
    assert.equal(msgs[2].attachments[0].mediaUrl, `/api/instagram/media/${msgs[2].id}/0`);
    assert.equal(msgs[2].attachments[0].mediaKind, "image");
  } finally {
    await ig.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Instagram forwarded own post/Reel enriches via Graph API and streams video + poster; CDN reel streams directly", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-enrich-"));
  const db = openDb(dir, "real"),
    store = new Store(db);
  const ig = new InstagramIntegration(store, {
    token: "tok",
    receiveMode: "webhook",
    fetcher: (async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/me")) {
        return Response.json({
          id: "page",
          instagram_business_account: { id: "shop", username: "storebooks" },
        });
      }
      if (u.pathname.endsWith("/shop/media")) {
        return Response.json({
          data: [
            {
              id: "9988776655",
              media_type: "VIDEO",
              thumbnail_url: "https://lookaside.fbsbx.com/poster-thumb.jpg",
              caption: "Акция 1+1=3 на все книги!",
              permalink: "https://www.instagram.com/p/DhPy_TvMMOT/",
            },
          ],
        });
      }
      if (u.pathname.endsWith("/9988776655")) {
        return Response.json({
          id: "9988776655",
          media_type: "VIDEO",
          media_url: "https://video.cdninstagram.com/own-reel.mp4",
          thumbnail_url: "https://lookaside.fbsbx.com/poster-thumb.jpg",
        });
      }
      if (u.hostname === "lookaside.fbsbx.com") {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
          headers: { "Content-Type": "image/jpeg", "Content-Length": "4" },
        });
      }
      if (u.hostname === "video.cdninstagram.com") {
        return new Response(new Uint8Array([0, 0, 0, 12, 102, 116, 121, 112]), {
          headers: { "Content-Type": "video/mp4", "Content-Length": "8" },
        });
      }
      return Response.json({ id: "empty" });
    }) as typeof fetch,
  });
  try {
    await ig.sync();
    // Variant B: Own post forwarded by permalink only
    ig.receiveWebhook({
      id: "shop",
      messaging: [
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now(),
          message: {
            mid: "m-own-post",
            attachments: [
              {
                type: "ig_reel",
                payload: {
                  url: "https://www.instagram.com/p/DhPy_TvMMOT/",
                },
              },
            ],
          },
        },
        // Variant A: Direct CDN URL in ig_reel
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now() + 1000,
          message: {
            mid: "m-cdn-reel",
            attachments: [
              {
                type: "ig_reel",
                payload: {
                  url: "https://video.cdninstagram.com/direct-reel.mp4",
                  permalink: "https://www.instagram.com/reel/Direct123/",
                  title: "Прямой Reels",
                },
              },
            ],
          },
        },
        // Variant C: Foreign private post (not in our /media)
        {
          sender: { id: "customer" },
          recipient: { id: "shop" },
          timestamp: Date.now() + 2000,
          message: {
            mid: "m-foreign-post",
            attachments: [
              {
                type: "share",
                payload: {
                  url: "https://www.instagram.com/p/ForeignXYZ/",
                },
              },
            ],
          },
        },
      ],
    });
    const c = store.conversations()[0];
    const [ownMsg, cdnMsg, foreignMsg] = store.messages(c.id);
    // Wait for background enrichSharedMessage to finish
    await ig.enrichSharedMessage(
      c.id,
      ownMsg.id,
      "https://www.instagram.com/p/DhPy_TvMMOT/",
    );
    const enriched = store.message(c.id, ownMsg.id)!;
    assert.equal(enriched.attachments[0].kind, "share");
    assert.equal(enriched.attachments[0].mediaKind, "video");
    assert.equal(
      enriched.attachments[0].mediaUrl,
      `/api/instagram/media/${ownMsg.id}/0`,
    );
    assert.equal(
      enriched.attachments[0].previewUrl,
      `/api/instagram/media/${ownMsg.id}/0?poster=1`,
    );
    assert.equal(enriched.attachments[0].title, "Акция 1+1=3 на все книги!");
    assert.equal(
      enriched.attachments[0].externalUrl,
      "https://www.instagram.com/p/DhPy_TvMMOT/",
    );

    const posterStream = await ig.media(ownMsg.id, 0, undefined, true);
    assert.equal(posterStream.mime, "image/jpeg");
    const videoStream = await ig.media(ownMsg.id, 0);
    assert.equal(videoStream.mime, "video/mp4");

    // Variant A check
    assert.equal(cdnMsg.attachments[0].kind, "share");
    assert.equal(cdnMsg.attachments[0].mediaKind, "video");
    assert.equal(
      cdnMsg.attachments[0].externalUrl,
      "https://www.instagram.com/reel/Direct123/",
    );
    const cdnStream = await ig.media(cdnMsg.id, 0);
    assert.equal(cdnStream.mime, "video/mp4");

    // Variant C check: clean link-only card
    await ig.enrichSharedMessage(
      c.id,
      foreignMsg.id,
      "https://www.instagram.com/p/ForeignXYZ/",
    );
    const stillFallback = store.message(c.id, foreignMsg.id)!;
    assert.equal(stillFallback.attachments[0].kind, "share");
    assert.equal(stillFallback.attachments[0].mediaUrl, undefined);
    assert.equal(
      stillFallback.attachments[0].externalUrl,
      "https://www.instagram.com/p/ForeignXYZ/",
    );
  } finally {
    await ig.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("Instagram auto-generated phone card after phone message is ignored while other messages are preserved", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-ig-phone-card-"));
  const db = openDb(dir, "real");
  const store = new Store(db);
  const ig = new InstagramIntegration(store, {
    accountId: "instagram-1",
    token: "test-token",
    receiveMode: "webhook",
    fetcher: (async (url: string) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/me")) {
        return Response.json({
          id: "page-1",
          instagram_business_account: { id: "shop-1", username: "storebooks.uz" },
        });
      }
      return Response.json({ data: [] });
    }) as typeof fetch,
  });

  try {
    await ig.sync();
    const t0 = Date.now() - 60_000;

    // 1. Customer sends address + phone number
    ig.receiveWebhook({
      id: "shop-1",
      messaging: [
        {
          sender: { id: "cust-1" },
          recipient: { id: "shop-1" },
          timestamp: t0,
          message: {
            mid: "m-phone-text",
            text: "Для доставки: Кибрайская 36, тел +998 94 645 57 07",
          },
        },
        // 2. 670ms later: Meta auto-generates empty phone card -> MUST be ignored
        {
          sender: { id: "cust-1" },
          recipient: { id: "shop-1" },
          timestamp: t0 + 670,
          message: {
            mid: "m-auto-phone-card",
            attachments: [],
          },
        },
        // 3. 900ms later: Customer sends a real photo -> MUST be saved
        {
          sender: { id: "cust-1" },
          recipient: { id: "shop-1" },
          timestamp: t0 + 900,
          message: {
            mid: "m-real-photo",
            attachments: [
              {
                type: "image",
                payload: { url: "https://lookaside.fbsbx.com/photo.jpg" },
              },
            ],
          },
        },
        // 4. 10s later: Real unsupported attachment (e.g. Live Location) -> MUST be saved
        {
          sender: { id: "cust-1" },
          recipient: { id: "shop-1" },
          timestamp: t0 + 10_000,
          message: {
            mid: "m-real-unsupported",
            attachments: [],
          },
        },
        // 5. Text without phone number + empty attachment 500ms later -> MUST be saved
        {
          sender: { id: "cust-1" },
          recipient: { id: "shop-1" },
          timestamp: t0 + 20_000,
          message: {
            mid: "m-plain-text",
            text: "Ок, сейчас скину",
          },
        },
        {
          sender: { id: "cust-1" },
          recipient: { id: "shop-1" },
          timestamp: t0 + 20_500,
          message: {
            mid: "m-unsupported-after-plain",
            attachments: [],
          },
        },
      ],
    });

    const conv = store.conversations()[0];
    const msgs = store.messages(conv.id);
    const mids = msgs.map((m) => m.externalId);
    assert.deepEqual(mids, [
      "m-phone-text",
      "m-real-photo",
      "m-real-unsupported",
      "m-plain-text",
      "m-unsupported-after-plain",
    ]);
  } finally {
    await ig.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
