import { registerAuthRoutes } from "./routes/auth.js";
import { registerEventRoutes } from "./routes/events.js";
import { HttpError } from "./http-error.js";
import { queueWorker } from "./queue-worker.js";
import {
  backupDatabase,
  cleanupAttachments,
  cleanupDraftUploads,
  maintainDatabase,
} from "./maintenance.js";
import {
  cleanupVideoUploads,
  registerVideoUploadRoutes,
} from "./video-uploads.js";
import { InboxSnapshots } from "./inbox-sync.js";
import type { InboxState } from "../shared/inbox-sync.js";
import compress from "@fastify/compress";
import { registerArchive, type ArchiveOptions } from "./archive-routes.js";
import { MAX_QUICK_REPLIES } from "../shared/quick-replies.js";
import { registerProfilePhotos } from "./profile-photos.js";
import { PushService, loadVapid, type PushOptions } from "./push.js";
import { registerConversationTrash } from "./conversation-trash.js";
import { registerOrders } from "./orders.js";
import { CourierSyncService } from "./courier-sync.js";
import { imageMime } from "./telegram-photos.js";
import { registerMetaWebhook } from "./meta-webhook.js";
import { metaWebhookInbox } from "./meta-webhook-inbox.js";
import { InstagramIntegration, type InstagramOptions } from "./instagram.js";
import { TelegramIntegration, type TelegramOptions } from "./telegram.js";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import staticFiles from "@fastify/static";
import { randomBytes, randomUUID } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ServerResponse } from "node:http";
import { sendEvent } from "./event-stream.js";
import { openDb } from "./db.js";
import { Store } from "./store.js";
import { hashToken } from "./auth.js";
import type { Mode } from "../shared/types.js";
export async function createApp(opts: {
  dataDir: string;
  mode: Mode;
  worker?: boolean;
  localAccess?: boolean;
  publicBaseUrl?: string;
  disableRateLimit?: boolean;
  archive?: ArchiveOptions;
  push?: PushOptions;
  telegram?: TelegramOptions;
  instagram?: InstagramOptions;
  instagram2?: InstagramOptions;
  instagram3?: InstagramOptions;
  metaWebhook?: { verifyToken: string; appSecret: string };
}) {
  const app = Fastify({
    logger: false,
    bodyLimit: 65536,
    trustProxy: ["127.0.0.1", "::1"],
  });
  app.get("/sw.js", async (_req, reply) =>
    reply
      .header("Cache-Control", "no-store")
      .header("Service-Worker-Allowed", "/")
      .type("application/javascript")
      .send(readFileSync(path.resolve("public/sw.js"), "utf8")),
  );
  app.get("/privacy", async (_request, reply) =>
    reply
      .type("text/html; charset=utf-8")
      .send(readFileSync(path.resolve("public/privacy.html"), "utf8")),
  );
  app.get("/data-deletion", async (_request, reply) =>
    reply
      .type("text/html; charset=utf-8")
      .send(readFileSync(path.resolve("public/data-deletion.html"), "utf8")),
  );
  await app.register(compress, {
    encodings: ["gzip"],
    threshold: 1024,
    globalCompression: true,
    globalDecompression: false,
  });
  await app.register(cookie);
  const rememberedSessionSeconds = 365 * 86400;
  const sessionCookie = {
    httpOnly: true,
    sameSite: "strict" as const,
    path: "/",
    secure:
      !!opts.publicBaseUrl && new URL(opts.publicBaseUrl).protocol === "https:",
  };
  if (!opts.disableRateLimit)
    await app.register(rateLimit, { max: 2400, timeWindow: "1 minute" });
  const db = openDb(opts.dataDir, opts.mode),
    clients = new Set<ServerResponse>();
  const push = new PushService(
    db,
    loadVapid(opts.dataDir, opts.push),
    opts.push?.subject ||
      (opts.publicBaseUrl?.startsWith("https:")
        ? opts.publicBaseUrl
        : "https://inbox.storebooks.uz"),
  );
  // A process crash after provider submission is ambiguous: never blindly resend.
  db.transaction(() => {
    db.prepare(
      "UPDATE messages SET status='unknown',error='Сервер перезапустился во время отправки. Проверьте результат у провайдера.' WHERE id IN (SELECT message_id FROM outbox WHERE state='sending')",
    ).run();
    db.prepare("UPDATE outbox SET state='unknown' WHERE state='sending'").run();
  })();

  let stateEpoch = 0;
  app.addHook("onResponse", async (req, reply) => {
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      reply.statusCode < 400
    )
      stateEpoch++;
  });
  let publishTimer: ReturnType<typeof setTimeout> | undefined;
  const publish = () => {
    stateEpoch++;
    if (publishTimer || !clients.size) return;
    publishTimer = setTimeout(() => {
      publishTimer = undefined;
      for (const c of clients) sendEvent(clients, c, "data: changed\n\n");
    }, 40);
  };
  const store = new Store(db, publish, (event) => {
    for (const c of clients)
      sendEvent(clients, c, "event: incoming\ndata: new\n\n");
    if (event) {
      try {
        push.enqueue(event);
      } catch {
        console.warn("Web Push enqueue failed");
      }
    }
  });
  store.archiveJobChanged = (job) => {
    const payload = `event: archive-job\ndata: ${JSON.stringify(job)}\n\n`;
    for (const c of clients) sendEvent(clients, c, payload);
  };
  store.ordersChanged = () => {
    for (const client of clients)
      sendEvent(clients, client, "event: orders-changed\ndata: changed\n\n");
  };
  store.messageDeleted = (id, conversationId) => {
    for (const client of clients)
      sendEvent(
        clients,
        client,
        `event: message-deleted\ndata: ${JSON.stringify({ id, conversationId, preview: store.conversation(conversationId).preview })}\n\n`,
      );
  };
  store.messageUpdated = (message) => {
    const payload = `event: message-update\ndata: ${JSON.stringify(message)}\n\n`;
    for (const client of clients) sendEvent(clients, client, payload);
  };
  const telegrams = new Map<string, TelegramIntegration>();
  if (opts.mode === "real" && opts.telegram) {
    for (const accountId of ["telegram-1", "telegram-2"] as const) {
      const integration = new TelegramIntegration(store, {
        ...opts.telegram,
        accountId,
        attachmentDir: path.join(opts.dataDir, "attachments"),
      });
      telegrams.set(accountId, integration);
      integration.restore();
    }
  }
  const instagrams = new Map<string, InstagramIntegration>();
  const instagramOptions = new Map<string, InstagramOptions | undefined>([
    ["instagram-1", opts.instagram],
    ["instagram-2", opts.instagram2],
    ["instagram-3", opts.instagram3],
  ]);
  if (opts.mode === "real") {
    for (const [accountId, options] of [
      ["instagram-1", opts.instagram],
      ["instagram-2", opts.instagram2],
      ["instagram-3", opts.instagram3],
    ] as const) {
      if (!options?.token) {
        db.prepare(
          "UPDATE accounts SET state='unconfigured',error=NULL WHERE id=?",
        ).run(accountId);
        continue;
      }
      const integration = new InstagramIntegration(store, {
        ...options,
        accountId,
        lookupSiblingMedia: async (shortcode) => {
          for (const [otherId, other] of instagrams) {
            if (otherId === accountId) continue;
            const found = await other.lookupOwnMediaByShortcode(shortcode);
            if (found) return found;
          }
          return undefined;
        },
      });
      instagrams.set(accountId, integration);
      integration.start();
    }
  }
  const instagramFor = (accountId: string) => {
    const integration = instagrams.get(accountId);
    if (!integration)
      throw new HttpError("Instagram этого аккаунта не настроен.");
    return integration;
  };
  const receiveMeta = (entry: any) => {
    let total = 0;
    for (const [accountId, integration] of instagrams) {
      const handled = integration.receiveWebhook(entry);
      if (handled)
        console.info("Meta webhook account", accountId, "handled", handled);
      total += handled;
    }
    const events = [
      ...(entry?.messaging || []),
      ...(entry?.standby || []),
      ...(entry?.changes || []).map((change: any) => change.value),
    ];
    if (!total && events.some((event) => event?.message?.mid || event?.read))
      throw new HttpError("Не найден получатель или формат сообщения Meta");
    return total;
  };
  const inbox = metaWebhookInbox(
    db,
    receiveMeta,
    (payload?: any) => {
      const webhookAccounts = [...instagrams.keys()].filter(
        (id) => instagramOptions.get(id)?.receiveMode === "webhook",
      );
      if (!webhookAccounts.length) return false;
      const identified = (id: string) =>
        !!db
          .prepare("SELECT 1 FROM instagram_identity WHERE account_id=?")
          .get(id);
      if (!payload) return webhookAccounts.some(identified);
      const entries = Array.isArray(payload.entry) ? payload.entry : [];
      const knownEntry = (entryId: unknown) =>
        typeof entryId === "string" &&
        !!db
          .prepare(
            "SELECT 1 FROM instagram_identity WHERE ig_id=? OR page_id=?",
          )
          .get(entryId, entryId);
      if (entries.length && entries.every((e: any) => knownEntry(e?.id)))
        return true;
      return webhookAccounts.every(
        (id) =>
          identified(id) ||
          !!instagrams.get(id)?.recoveryStatus().requiresLogin,
      );
    },
    (write) => store.transaction(write),
  );
  await registerMetaWebhook(app, {
    verifyToken: opts.metaWebhook?.verifyToken ?? "",
    appSecret: opts.metaWebhook?.appSecret ?? "",
    receive: receiveMeta,
    enqueue: inbox.enqueue,
  });
  app.setErrorHandler((err, _req, reply) => {
    const e = err as Error & { statusCode?: number };
    const status = e instanceof z.ZodError ? 400 : e.statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({
        error:
          e instanceof z.ZodError ? "Проверьте введённые данные" : e.message,
      });
    }
    // Log only a diagnostic code/name, never SQL, request bodies or credentials.
    const code = (e as Error & { code?: string }).code;
    console.error("HTTP request failed", {
      code: typeof code === "string" ? code.slice(0, 80) : e.name,
    });
    return reply.code(500).send({ error: "Внутренняя ошибка сервера" });
  });
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "same-origin")
      .header("X-Frame-Options", "DENY")
      .header(
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      )
      .header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; font-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      );
    if (sessionCookie.secure)
      reply.header("Strict-Transport-Security", "max-age=31536000");
    if (!req.url.startsWith("/api/")) return;
    reply.header("Cache-Control", "no-store");
    const origin = req.headers.origin;
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && origin) {
      let u: URL;
      try {
        u = new URL(origin);
      } catch {
        return reply.code(403).send({ error: "Недопустимый источник запроса" });
      }
      const localOrigin =
        ["127.0.0.1", "localhost"].includes(u.hostname) &&
        ["5173", String(process.env.PORT ?? 3001)].includes(u.port);
      const publicOrigin = opts.publicBaseUrl
        ? new URL(opts.publicBaseUrl).origin
        : null;
      if (!localOrigin && u.origin !== publicOrigin)
        return reply.code(403).send({ error: "Недопустимый источник запроса" });
    }
    if (opts.localAccess) {
      if (
        !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip) ||
        !["127.0.0.1", "localhost", "[::1]"].includes(req.hostname)
      )
        return reply
          .code(403)
          .send({ error: "Тестовый доступ разрешён только локально." });
      // Keep a browser-specific identity for the multi-step Telegram login.
      if (!req.cookies.session) {
        const token = randomBytes(32).toString("hex");
        req.cookies.session = token;
        reply.setCookie("session", token, {
          httpOnly: true,
          sameSite: "strict",
          path: "/",
        });
      }
      return;
    }
    if (req.url === "/api/login" || req.url === "/api/auth-status") return;
    const session = db
      .prepare(
        "SELECT expires_at,EXISTS(SELECT 1 FROM remembered_sessions r WHERE r.token_hash=sessions.token_hash) AS remembered FROM sessions WHERE token_hash=? AND expires_at>?",
      )
      .get(hashToken(req.cookies.session ?? ""), Date.now()) as
      { expires_at: number; remembered: number } | undefined;
    if (!session)
      return reply.code(401).send({ error: "Войдите в приложение" });
    // Renew remembered devices during use; browsers still control cookie retention.
    if (
      session.remembered &&
      session.expires_at <
        Date.now() + (rememberedSessionSeconds - 86400) * 1000
    ) {
      db.prepare("UPDATE sessions SET expires_at=? WHERE token_hash=?").run(
        Date.now() + rememberedSessionSeconds * 1000,
        hashToken(req.cookies.session ?? ""),
      );
      reply.setCookie("session", req.cookies.session!, {
        ...sessionCookie,
        maxAge: rememberedSessionSeconds,
      });
    }
  });
  registerAuthRoutes(app, {
    db,
    mode: opts.mode,
    localAccess: opts.localAccess,
    sessionCookie,
    rememberedSessionSeconds,
  });
  push.register(app);
  const accountQuery = (query: unknown) =>
    z
      .object({
        account: z.enum(["telegram-1", "telegram-2"]).default("telegram-1"),
      })
      .parse(query).account;
  const tg = (accountId: string) => {
    const integration = telegrams.get(accountId);
    if (!integration)
      throw new HttpError("Вход в Telegram доступен только в реальном режиме.");
    return integration;
  };
  app.get(
    "/api/telegram/status",
    async (req) =>
      telegrams.get(accountQuery(req.query))?.status() ?? {
        ready: false,
        stage: "phone",
        disabled: true,
      },
  );
  app.post(
    "/api/telegram/start",
    { config: { rateLimit: { max: 3, timeWindow: "5 minutes" } } },
    async (req) => {
      const { phone } = z
        .object({ phone: z.string().regex(/^\+[1-9]\d{6,14}$/) })
        .strict()
        .parse(req.body);
      return tg(accountQuery(req.query)).start(
        phone,
        hashToken(req.cookies.session ?? ""),
      );
    },
  );
  app.post(
    "/api/telegram/code",
    { config: { rateLimit: { max: 10, timeWindow: "5 minutes" } } },
    async (req) => {
      const { code } = z
        .object({ code: z.string().regex(/^\d{4,8}$/) })
        .strict()
        .parse(req.body);
      return tg(accountQuery(req.query)).verify(
        code,
        hashToken(req.cookies.session ?? ""),
      );
    },
  );
  app.post(
    "/api/telegram/password",
    { config: { rateLimit: { max: 5, timeWindow: "5 minutes" } } },
    async (req) => {
      const { password } = z
        .object({ password: z.string().min(1).max(256) })
        .strict()
        .parse(req.body);
      return tg(accountQuery(req.query)).verify(
        password,
        hashToken(req.cookies.session ?? ""),
        true,
      );
    },
  );
  app.post(
    "/api/telegram/sync",
    { config: { rateLimit: { max: 4, timeWindow: "1 minute" } } },
    async (req) => {
      try {
        await tg(accountQuery(req.query)).sync();
        return { ok: true };
      } catch {
        throw new HttpError(
          "Синхронизация не выполнена. Причина указана в карточке аккаунта.",
        );
      }
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/telegram/history/:id",
    async (req) =>
      tg(store.conversation(req.params.id).accountId).history(req.params.id),
  );
  app.patch<{ Params: { id: string } }>(
    "/api/messages/:id/text",
    async (req) => {
      const body = z
        .object({
          text: z.string().trim().min(1).max(4096),
          expectedText: z.string().max(16384),
        })
        .strict()
        .parse(req.body);
      const row = db
        .prepare(
          "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as { account_id: string } | undefined;
      if (!row || !row.account_id.startsWith("telegram-"))
        throw new HttpError("Редактирование доступно только в Telegram.");
      return tg(row.account_id).edit(
        req.params.id,
        body.text,
        body.expectedText,
      );
    },
  );
  app.delete<{ Params: { id: string } }>("/api/messages/:id", async (req) => {
    const row = db
      .prepare(
        "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=? AND m.deleted_at IS NULL",
      )
      .get(req.params.id) as { account_id: string } | undefined;
    if (!row || !row.account_id.startsWith("telegram-"))
      throw new HttpError(
        "Удаление доступно только для отправленных сообщений Telegram.",
      );
    return tg(row.account_id).deleteMessage(req.params.id);
  });
  app.put<{ Params: { id: string } }>(
    "/api/messages/:id/reaction",
    async (req) => {
      const body = z
        .object({ emoji: z.enum(["👍", "❤️", "🔥", "😂", "👏"]).nullable() })
        .strict()
        .parse(req.body);
      const row = db
        .prepare(
          "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as { account_id: string } | undefined;
      if (!row || !row.account_id.startsWith("telegram-"))
        throw new HttpError(
          "Отправка реакций здесь доступна только в Telegram.",
        );
      return tg(row.account_id).react(req.params.id, body.emoji);
    },
  );
  app.get<{ Params: { id: string }; Querystring: { compatible?: string } }>(
    "/api/telegram/media/:id",
    async (req, reply) => {
      const row = db
        .prepare(
          "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as { account_id: string } | undefined;
      if (!row) return reply.code(404).send({ error: "Вложение не найдено" });
      const { bytes, mime } = await tg(row.account_id).specialMedia(
        req.params.id,
        req.query.compatible === "1",
      );
      reply
        .type(mime)
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", "private, max-age=3600")
        .header("X-Content-Type-Options", "nosniff");
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [rawStart, rawEnd] = rangeHeader.slice(6).split("-");
        const total = bytes.length;
        const start = rawStart ? Number(rawStart) : Math.max(0, total - Number(rawEnd || 0));
        const end = rawEnd ? Math.min(total - 1, Number(rawEnd)) : total - 1;
        if (
          Number.isFinite(start) &&
          Number.isFinite(end) &&
          start >= 0 &&
          start <= end &&
          start < total
        ) {
          const chunk = bytes.subarray(start, end + 1);
          return reply
            .code(206)
            .header("Content-Range", `bytes ${start}-${end}/${total}`)
            .header("Content-Length", String(chunk.length))
            .send(chunk);
        }
        return reply
          .code(416)
          .header("Content-Range", `bytes */${total}`)
          .send();
      }
      return reply.header("Content-Length", String(bytes.length)).send(bytes);
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/telegram/photos/:id",
    { compress: false },
    async (req, reply) => {
      const row = db
        .prepare(
          "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as { account_id: string } | undefined;
      if (!row) return reply.code(404).send({ error: "Фотография не найдена" });
      const { file, mime, size } = await tg(row.account_id).mediaFile(
        req.params.id,
        false,
      );
      reply
        .type(mime)
        .header("Content-Disposition", "inline")
        .header("Cache-Control", "private, max-age=3600");
      if (typeof reply.sendFile === "function") {
        return reply.sendFile(path.basename(file), path.dirname(file), {
          cacheControl: false,
          acceptRanges: true,
          contentType: false,
        });
      }
      return reply
        .header("Content-Length", String(size))
        .send(createReadStream(file));
    },
  );

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    "/api/telegram/documents/:id",
    { compress: false },
    async (req, reply) => {
      const row = db
        .prepare(
          "SELECT c.account_id,m.attachments FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as
        { account_id: string; attachments: string } | undefined;
      const attachment =
        row &&
        JSON.parse(row.attachments).find(
          (a: { kind: string }) => a.kind === "file",
        );
      if (!row || !attachment)
        return reply.code(404).send({ error: "Документ не найден" });
      const { file, mime } = await tg(row.account_id).mediaFile(
        req.params.id,
        "document",
      );
      const filename = encodeURIComponent(attachment.name).replace(
        /['()*]/g,
        (c) => "%" + c.charCodeAt(0).toString(16),
      );
      return reply
        .type(mime)
        .header("X-Content-Type-Options", "nosniff")
        .header(
          "Content-Disposition",
          `${mime === "application/pdf" && req.query.download !== "1" ? "inline" : "attachment"}; filename*=UTF-8''${filename}`,
        )
        .header("Cache-Control", "private, max-age=3600")
        .sendFile(path.basename(file), path.dirname(file), {
          cacheControl: false,
          acceptRanges: true,
          contentType: false,
        });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/telegram/videos/:id",
    { compress: false },
    async (req, reply) => {
      const row = db
        .prepare(
          "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as { account_id: string } | undefined;
      if (!row) return reply.code(404).send({ error: "Видео не найдено" });
      const { file, mime } = await tg(row.account_id).mediaFile(
        req.params.id,
        true,
      );
      return reply
        .type(mime)
        .header("Content-Disposition", "inline")
        .sendFile(path.basename(file), path.dirname(file), {
          cacheControl: false,
          acceptRanges: true,
          contentType: false,
        });
    },
  );
  app.get<{
    Params: { id: string; index: string };
    Querystring: { poster?: string };
  }>(
    "/api/instagram/media/:id/:index",
    async (req, reply) => {
      const row = db
        .prepare(
          "SELECT c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?",
        )
        .get(req.params.id) as { account_id: string } | undefined;
      if (!row) throw new HttpError("Вложение не найдено.");
      const media = await instagramFor(row.account_id).media(
        req.params.id,
        Number(req.params.index),
        req.headers.range,
        req.query.poster === "1",
      );
      reply
        .code(media.status)
        .type(media.mime)
        .header("Accept-Ranges", "bytes")
        .header("Content-Disposition", "inline");
      if (media.range) reply.header("Content-Range", media.range);
      if (media.length) reply.header("Content-Length", media.length);
      return reply.send(media.stream);
    },
  );
  app.post("/api/instagram/import-recent", async (req, reply) => {
    const { accountId } = z
      .object({
        accountId: z.enum(["instagram-1", "instagram-2", "instagram-3"]),
      })
      .strict()
      .parse(req.body);
    const integration = instagramFor(accountId);
    void integration.importRecent().catch(() => {});
    return reply.code(202).send(integration.recentImportStatus());
  });
  app.post("/api/instagram/sync", async (req) => {
    const { accountId } = z
      .object({
        accountId: z
          .enum(["instagram-1", "instagram-2", "instagram-3"])
          .optional(),
      })
      .strict()
      .parse(req.body ?? {});
    if (accountId) {
      await instagramFor(accountId).sync();
      return { ok: true };
    }
    if (!instagrams.size)
      throw new HttpError("Добавьте токен Instagram на сервере.");
    await Promise.all([...instagrams.values()].map((i) => i.sync()));
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>(
    "/api/instagram/history/:id",
    async (req) => {
      return instagramFor(store.conversation(req.params.id).accountId).history(
        req.params.id,
      );
    },
  );
  const getState = (): InboxState => ({
    quickRepliesVersion: hashToken(
      (
        db
          .prepare("SELECT value FROM settings WHERE key='quickReplies'")
          .get() as { value: string } | undefined
      )?.value ?? "[]",
    ),
    mode: opts.mode,
    localAccess: !!opts.localAccess,
    accounts: store.accounts().map((a) =>
      a.platform === "instagram"
        ? {
            ...a,
            recentImport: instagrams.get(a.id)?.recentImportStatus(),
            recovery: instagrams.get(a.id)?.recoveryStatus(),
            receiveMode: instagramOptions.get(a.id)?.receiveMode ?? "polling",
            webhookConfigured:
              !!opts.metaWebhook?.appSecret && !!opts.metaWebhook?.verifyToken,
          }
        : a,
    ),
    conversations: store.conversations(),
    settings: Object.fromEntries(
      (
        db.prepare("SELECT * FROM settings").all() as {
          key: string;
          value: string;
        }[]
      ).map((s) => [s.key, s.value]),
    ),
  });
  const inboxSnapshots = new InboxSnapshots(getState);
  app.get("/api/state", async () => getState());
  app.get("/api/inbox-sync", async (req, reply) => {
    const { since } = z
      .object({
        since: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .parse(req.query);
    reply.header("Cache-Control", "no-store");
    return inboxSnapshots.read(since, stateEpoch);
  });
  app.get("/api/search", async (req) => {
    const { q } = z.object({ q: z.string().trim().max(200) }).parse(req.query);
    if (!q) return { ids: [] };
    const folded = q.toLocaleLowerCase("ru");
    // Trigram FTS5 requires >= 3 characters; avoid full-table JS UDF scans for 1-2 char queries.
    if (Array.from(folded).length < 3) return { ids: [] };
    const rows = db
      .prepare(
        "SELECT DISTINCT m.conversation_id AS id FROM messages_fts JOIN messages m ON m.rowid=messages_fts.rowid WHERE messages_fts MATCH ? AND m.deleted_at IS NULL",
      )
      .all('"' + folded.replace(/"/g, '""') + '"') as { id: string }[];
    return { ids: rows.map((row) => row.id) };
  });
  app.get<{ Params: { id: string } }>(
    "/api/conversations/:id/messages",
    async (req) => {
      const conv = store.conversation(req.params.id);
      const query = z
        .object({
          limit: z.coerce.number().int().min(1).max(300).default(100),
          before: z.string().uuid().optional(),
        })
        .parse(req.query);
      const messages = store.messages(req.params.id, {
        limit: query.limit,
        before: query.before,
      });
      const ig = instagrams.get(conv.accountId);
      if (ig) {
        for (const msg of messages) {
          const share = msg.attachments.find(
            (a) => a.kind === "share" && !a.mediaUrl && a.externalUrl,
          );
          if (share) {
            void ig.enrichSharedMessage(conv.id, msg.id, share.externalUrl);
          }
        }
      }
      return messages;
    },
  );
  app.put<{ Params: { id: string } }>(
    "/api/conversations/:id/draft",
    async (req, reply) => {
      if (store.conversation(req.params.id).deletedAt)
        return reply.code(409).send({
          error: "Сначала восстановите удалённый диалог в настройках.",
        });
      const body = z
        .object({
          text: z.string().max(10000),
          version: z
            .number()
            .int()
            .nonnegative()
            .max(Number.MAX_SAFE_INTEGER)
            .optional(),
          key: z.string().uuid().optional(),
        })
        .parse(req.body);
      if (body.version === undefined || !body.key)
        return reply.code(428).send({
          error: "Обновите страницу для безопасного сохранения черновиков.",
        });
      const result = db.transaction(() => {
        const current = db
          .prepare(
            "SELECT draft AS text,draft_version AS version,draft_key AS key FROM conversations WHERE id=?",
          )
          .get(req.params.id) as { text: string; version: number; key: string };
        if (current.key === body.key && current.text === body.text)
          return { status: 200, body: { ok: true, version: current.version } };
        if (current.version !== body.version)
          return {
            status: 409,
            body: {
              error:
                "Черновик изменён на другом устройстве. Ваш текст сохранён в поле — выберите нужный вариант.",
              currentDraft: { text: current.text, version: current.version },
            },
          };
        db.prepare(
          "UPDATE conversations SET draft=?,draft_version=draft_version+1,draft_key=? WHERE id=?",
        ).run(body.text, body.key, req.params.id);
        return {
          status: 200,
          body: { ok: true, version: current.version + 1 },
        };
      })();
      return reply.code(result.status).send(result.body);
    },
  );
  const archive = registerArchive(app, store, opts.dataDir, opts.archive);
  registerOrders(app, store);
  const courierSync = new CourierSyncService(db, store);
  courierSync.register(app);
  registerConversationTrash(app, store);
  registerProfilePhotos(app, store, async (id) => {
    const c = store.conversation(id),
      a = store.account(c.accountId);
    if (a.mode !== "real") return null;
    return a.platform === "instagram"
      ? instagramFor(a.id).profilePhoto(id)
      : (telegrams.get(a.id)?.profilePhoto(id) ?? null);
  });
  app.post<{ Params: { id: string } }>(
    "/api/conversations/:id/read",
    async (req) => {
      const conv = store.conversation(req.params.id);
      const { unread, throughId } = z
        .object({
          unread: z.boolean(),
          throughId: z.string().uuid().optional(),
        })
        .parse(req.body);
      // Freeze the rendered boundary before awaiting a provider. A later arrival
      // must not be marked read just because its request completed afterwards.
      const boundary = unread
        ? undefined
        : (db
            .prepare(
              "SELECT id,created_at,rowid FROM messages WHERE conversation_id=? AND direction='in' AND deleted_at IS NULL" +
                (throughId
                  ? " AND id=?"
                  : " ORDER BY created_at DESC,rowid DESC LIMIT 1"),
            )
            .get(...(throughId ? [conv.id, throughId] : [conv.id])) as
            { id: string; created_at: string; rowid: number } | undefined);
      if (!unread && throughId && !boundary)
        throw new HttpError("Сообщение для прочтения не найдено");
      if (!unread && conv.unread === 0) return { ok: true };
      const remainingUnread = () => {
        const current = store.conversation(conv.id).unread;
        if (!boundary) return 0;
        const after = db
          .prepare(
            "SELECT count(*) AS count FROM messages WHERE conversation_id=? AND direction='in' AND deleted_at IS NULL AND (created_at>? OR (created_at=? AND rowid>?))",
          )
          .get(
            conv.id,
            boundary.created_at,
            boundary.created_at,
            boundary.rowid,
          ) as { count: number };
        return Math.min(current, after.count);
      };
      const account = store.account(conv.accountId);
      if (!unread && boundary && account.mode === "real") {
        if (account.adapter === "instagram-graph" && remainingUnread() === 0)
          await instagramFor(account.id).markSeen(conv.id);
        else if (account.platform === "telegram") {
          const telegram = telegrams.get(account.id);
          if (!telegram)
            throw new HttpError("Telegram не подключён для отметки прочтения.");
          await telegram.markSeen(conv.id, boundary.id);
        }
      }
      // Do not report local success if the remote acknowledgement failed.
      db.prepare("UPDATE conversations SET unread=? WHERE id=?").run(
        unread ? Math.max(1, conv.unread) : remainingUnread(),
        conv.id,
      );
      publish();
      return { ok: true };
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/conversations/:id/pin",
    async (req) => {
      const { pinned } = z.object({ pinned: z.boolean() }).strict().parse(req.body);
      const conversation = store.pinConversation(req.params.id, pinned);
      publish();
      return {
        ok: true,
        pinned: Boolean(conversation.pinnedAt),
        pinnedAt: conversation.pinnedAt ?? null,
      };
    },
  );
  app.post<{ Params: { id: string } }>(
    "/api/conversations/:id/messages",
    async (req) => {
      const b = z
        .object({
          text: z.string().trim().max(10000),
          replyToId: z.string().uuid().optional(),
          preserveDraft: z.boolean().optional(),
          uploadId: z.string().uuid().optional(),
          videoUploadId: z.string().uuid().optional(),
          key: z.string().uuid(),
        })
        .strict()
        .parse(req.body);
      if (b.uploadId && b.videoUploadId)
        throw new HttpError("Нельзя отправить фото и видео в одном сообщении.");
      if (!b.text && !b.uploadId && !b.videoUploadId)
        throw new HttpError("Добавьте текст, фото или видео.");
      const id = store.enqueue(req.params.id, b.text, b.key, b);
      publish();
      return {
        id,
        message: store.message(req.params.id, id),
        draftVersion: store.conversation(req.params.id).draftVersion ?? 0,
      };
    },
  );

  app.patch<{ Params: { id: string } }>(
    "/api/conversations/:id/stage",
    async (req) => {
      store.conversation(req.params.id);
      const { stage } = z
        .object({ stage: z.enum(["", "new", "paid", "waiting"]) })
        .parse(req.body);
      db.prepare("UPDATE conversations SET stage=? WHERE id=?").run(
        stage,
        req.params.id,
      );
      publish();
      return { ok: true };
    },
  );
  app.put("/api/quick-replies", { bodyLimit: 3 * 1024 * 1024 }, async (req) => {
    const current =
      (
        db
          .prepare("SELECT value FROM settings WHERE key='quickReplies'")
          .get() as { value: string } | undefined
      )?.value ?? "[]";
    if (
      req.headers["if-match"] !== undefined &&
      req.headers["if-match"] !== JSON.stringify(hashToken(current))
    )
      throw Object.assign(
        new HttpError(
          "Шаблоны изменены другим продавцом. Скопируйте свои правки и обновите страницу.",
        ),
        { statusCode: 409 },
      );
    const slots = z
      .array(
        z
          .object({
            id: z.string().min(1).max(80).optional(),
            title: z.string().max(40),
            text: z.string().max(4000),
          })
          .strict(),
      )
      .max(MAX_QUICK_REPLIES)
      .refine((slots) => {
        const ids = slots.flatMap((s) => (s.id ? [s.id] : []));
        return new Set(ids).size === ids.length;
      }, "Повторяющиеся идентификаторы шаблонов")
      .parse(req.body);
    db.prepare(
      "INSERT INTO settings VALUES('quickReplies',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run(JSON.stringify(slots));
    publish();
    return { ok: true, version: hashToken(JSON.stringify(slots)) };
  });
  app.post<{ Params: { id: string } }>(
    "/api/conversations/:id/uploads",
    { bodyLimit: 12 * 1024 * 1024 },
    async (req) => {
      store.conversation(req.params.id);
      const body = z
        .object({
          name: z.string().min(1).max(200),
          data: z
            .string()
            .regex(/^[A-Za-z0-9+/]*={0,2}$/)
            .max(12 * 1024 * 1024),
        })
        .parse(req.body);
      const bytes = Buffer.from(body.data, "base64");
      if (!bytes.length || bytes.length > 8 * 1024 * 1024)
        throw new HttpError("Максимальный размер изображения — 8 МБ.");
      const mime = imageMime(bytes),
        id = randomUUID();
      if (!["image/jpeg", "image/png"].includes(mime))
        throw new HttpError("Выберите JPG или PNG.");
      db.prepare("INSERT INTO uploads VALUES(?,?,?,?,?,?)").run(
        id,
        req.params.id,
        body.name,
        mime,
        bytes,
        new Date().toISOString(),
      );
      return { id, name: body.name };
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/uploads/:id",
    async (req, reply) => {
      const row = db
        .prepare("SELECT mime,bytes FROM uploads WHERE id=?")
        .get(req.params.id) as { mime: string; bytes: Buffer } | undefined;
      if (!row)
        return reply.code(404).send({ error: "Изображение не найдено" });
      return reply
        .type(row.mime)
        .header("Cache-Control", "private, max-age=86400")
        .header("X-Content-Type-Options", "nosniff")
        .send(row.bytes);
    },
  );
  registerVideoUploadRoutes(app, db, store, opts.dataDir);
  app.put("/api/settings", async (req) => {
    const { ownerName } = z
      .object({ ownerName: z.string().trim().min(1).max(80) })
      .parse(req.body);
    db.prepare(
      "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run("ownerName", ownerName);
    publish();
    return { ok: true };
  });
  app.patch<{ Params: { id: string } }>("/api/accounts/:id", async (req) => {
    store.account(req.params.id);
    const { name, color } = z
      .object({
        name: z.string().trim().min(1).max(80),
        color: z
          .string()
          .regex(/^#[0-9a-fA-F]{6}$/)
          .optional(),
      })
      .parse(req.body);
    db.prepare(
      "UPDATE accounts SET name=?,color=COALESCE(?,color) WHERE id=?",
    ).run(name, color?.toLowerCase() ?? null, req.params.id);
    publish();
    return { ok: true };
  });
  app.post("/api/demo/incoming", async (req, reply) => {
    if (opts.mode !== "demo")
      return reply.code(403).send({ error: "Демонстрация отключена" });
    const { conversationId } = z
      .object({ conversationId: z.string() })
      .parse(req.body);
    const c = store.conversation(conversationId);
    if (store.account(c.accountId).state !== "connected")
      return reply
        .code(409)
        .send({ error: "Сначала восстановите подключение" });
    store.incoming(c.accountId, {
      externalConversationId: c.externalId,
      externalMessageId: randomUUID(),
      name: c.name,
      username: c.username,
      text: "Спасибо за ответ! Подскажите, как оформить доставку?",
    });
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>(
    "/api/demo/accounts/:id/toggle",
    async (req, reply) => {
      if (opts.mode !== "demo")
        return reply.code(403).send({ error: "Демонстрация отключена" });
      const a = store.account(req.params.id),
        connected = a.state !== "connected";
      db.prepare(
        "UPDATE accounts SET state=?,error=?,last_sync=CASE WHEN ? THEN ? ELSE last_sync END WHERE id=?",
      ).run(
        connected ? "connected" : "offline",
        connected ? null : "Демо: соединение потеряно",
        connected ? 1 : 0,
        new Date().toISOString(),
        a.id,
      );
      publish();
      return { ok: true };
    },
  );
  registerEventRoutes(app, { db, clients, localAccess: opts.localAccess });
  if (opts.mode === "demo") {
    await app.register(staticFiles, {
      root: path.join(opts.dataDir, "attachments"),
      prefix: "/api/files/",
      decorateReply: false,
      index: false,
    });
  }
  if (existsSync(path.resolve("dist"))) {
    await app.register(staticFiles, {
      root: path.resolve("dist"),
      setHeaders(res, file) {
        if (res.request.url.startsWith("/api/")) {
          res.header("Cache-Control", "no-store");
          return;
        }
        res.header(
          "Cache-Control",
          /[/\\]assets[/\\].+-[a-zA-Z0-9_-]+\.(js|css|woff2|svg|png|webp)$/.test(
            file,
          )
            ? "public, max-age=604800, immutable"
            : /\.(png|ico|svg|wav)$/.test(file)
              ? "public, max-age=86400"
              : "no-cache",
        );
      },
    });
    app.setNotFoundHandler((req, reply) => {
      const cleanPath = (req.url || "").split("?")[0];
      if (cleanPath.startsWith("/api/")) {
        return reply.code(404).send({ error: "Маршрут не найден" });
      }
      if (
        cleanPath.startsWith("/assets/") ||
        cleanPath === "/sw.js" ||
        cleanPath === "/manifest.webmanifest" ||
        /\.(?:js|mjs|css|map|png|jpe?g|webp|svg|ico|woff2?|json|wav|mp4|webm)$/i.test(
          cleanPath,
        )
      ) {
        return reply
          .code(404)
          .header("Cache-Control", "no-store")
          .type("text/plain; charset=utf-8")
          .send("Not Found");
      }
      return reply.sendFile("index.html");
    });
  }
  const messageWorker =
    opts.worker === false
      ? undefined
      : queueWorker(
          () => store.tick(),
          () => {
            if (store.busy) return null;
            const next = db
              .prepare(
                "SELECT MIN(available_at) due FROM outbox WHERE state='queued'",
              )
              .get() as { due: number | null };
            return next.due;
          },
        );
  store.queueChanged = () => messageWorker?.kick();
  if (opts.worker !== false) {
    void cleanupVideoUploads(db, opts.dataDir).catch(() => {
      console.warn("Initial video upload cleanup failed");
    });
  }
  const draftCleanup =
    opts.worker === false
      ? undefined
      : setInterval(() => {
          try {
            cleanupDraftUploads(db);
          } catch {
            console.warn("Draft upload cleanup failed");
          }
          void cleanupVideoUploads(db, opts.dataDir).catch(() => {
            console.warn("Video upload cleanup failed");
          });
        }, 3600000);
  const maintenance =
    opts.worker === false
      ? undefined
      : setInterval(() => {
          try {
            maintainDatabase(db);
          } catch {
            console.warn("Database maintenance failed");
          }
          void cleanupAttachments(path.join(opts.dataDir, "attachments")).catch(
            () => {
              console.warn("Attachments cleanup failed");
            },
          );
          if (opts.mode === "real") {
            void backupDatabase(db, opts.dataDir).catch(() => {
              console.warn("Scheduled database backup failed");
            });
          }
        }, 21600000);
  draftCleanup?.unref();
  maintenance?.unref();
  const pushTimer =
    opts.worker === false
      ? undefined
      : setInterval(() => {
          void push
            .flush()
            .catch(() => console.warn("Web Push queue unavailable"));
        }, 5000);
  pushTimer?.unref();
  const courierTimer =
    opts.worker === false
      ? undefined
      : setInterval(
          () => {
            if (!courierSync.getConfig().spreadsheetId) return;
            void courierSync
              .syncNow()
              .catch(() => console.warn("Courier sheet sync failed"));
          },
          6 * 60 * 60 * 1000,
        );
  courierTimer?.unref();
  app.addHook("preClose", async () => {
    clearInterval(draftCleanup);
    clearInterval(maintenance);
    clearInterval(pushTimer);
    clearInterval(courierTimer);
    await push.close();
    clearTimeout(publishTimer);
    inbox.close();
    messageWorker?.close();
    for (const c of clients) c.end();
    await Promise.allSettled([...telegrams.values()].map((t) => t.close()));
    await Promise.allSettled([...instagrams.values()].map((i) => i.close()));
  });
  app.addHook("onClose", async () => {
    messageWorker?.close();
    for (const c of clients) c.end();
    while (store.busy) await new Promise((r) => setTimeout(r, 10));
    try {
      db.pragma("wal_checkpoint(TRUNCATE)");
      db.pragma("optimize");
    } catch {
      console.warn("Final database maintenance deferred");
    }
    db.close();
  });
  return { app, store, db, archive };
}
