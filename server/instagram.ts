import { HttpError } from "./http-error.js";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { MAX_INSTAGRAM_VIDEO_BYTES } from "../shared/video.js";
import { recoveryDelay, logRecovery } from "./integration-recovery.js";
import { reconcileInstagramMessage } from "./instagram-message-key.js";
import { Readable } from "node:stream";
import { RECENT_CHAT_LIMIT } from "../shared/inbox.js";
import {
  instagramGraphMessageId,
  instagramMessageKey,
} from "./instagram-message-key.js";
import {
  extractInstagramShortcode,
  instagramAttachments,
  instagramMedia,
  isInstagramPageUrl,
  trustedInstagramCdnUrl,
  trustedInstagramMediaUrl,
  type InstagramMedia,
} from "./instagram-media.js";
import { randomUUID } from "node:crypto";
import type { Account, Message } from "../shared/types.js";
import { DemoAdapter, SendFailure, type Adapter } from "./adapters.js";
import type { Store } from "./store.js";
export type OwnInstagramMedia = {
  id: string;
  mediaType: string;
  caption?: string;
  permalink?: string;
  hasThumbnail: boolean;
  ownerAccountId: string;
};
export type InstagramOptions = {
  accountId?: "instagram-1" | "instagram-2" | "instagram-3";
  token: string;
  receiveMode?: "polling" | "webhook";
  fetcher?: typeof fetch;
  lookupSiblingMedia?: (shortcode: string) => Promise<OwnInstagramMedia | undefined>;
};
type Person = { id: string; username?: string; name?: string };
type IGMessage = {
  id: string;
  created_time: string;
  from: Person;
  message?: string;
  attachments?: { data: InstagramMedia[] };
  reply_to?: { mid: string };
};
type Thread = {
  id: string;
  updated_time: string;
  participants: { data: Person[] };
  messages?: { data: IGMessage[] };
  unread_count?: number;
};
const fields =
  "id,unread_count,updated_time,participants,messages.limit(30){id,created_time,from,message,attachments}";
export class InstagramIntegration {
  private get accountId() {
    return this.opts.accountId ?? "instagram-1";
  }
  private pageId = "";
  private igId = "";
  private username = "";
  private closed = false;
  private controller = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private started = false;
  private authBlocked = false;
  private recoveryFailures = 0;
  private recoverySince?: string;
  private catchupSince?: string;
  private catchupAttempts = 0;
  private nextRecoveryAt: number | null = null;
  private running?: Promise<void>;
  private archiveRunning?: Promise<{ imported: number }>;
  private archiveStatus: {
    state: "idle" | "running" | "complete" | "error";
    imported: number;
    error?: string;
  } = { state: "idle", imported: 0 };
  recoveryStatus() {
    return {
      attempt: this.recoveryFailures,
      nextAttemptAt: this.nextRecoveryAt,
      requiresLogin: this.authBlocked,
    };
  }
  recentImportStatus() {
    return { ...this.archiveStatus };
  }
  private cooldown = 0;
  private compactListing = false;
  private ownMediaCache?: {
    fetchedAt: number;
    byShortcode: Map<string, OwnInstagramMedia>;
  };
  private ownMediaFetch?: Promise<void>;
  private readonly enrichedShareIds = new Set<string>();
  private readonly enrichInFlight = new Map<string, Promise<void>>();
  private async refreshOwnMediaCache() {
    if (!this.igId || this.closed || Date.now() < this.cooldown) return;
    if (
      this.ownMediaCache &&
      Date.now() - this.ownMediaCache.fetchedAt < 30 * 60 * 1000
    )
      return;
    if (this.ownMediaFetch) return this.ownMediaFetch;
    this.ownMediaFetch = (async () => {
      try {
        const byShortcode = new Map<string, OwnInstagramMedia>();
        let after = "";
        for (let page = 0; page < 2 && !this.closed; page++) {
          const res = await this.request(
            `${encodeURIComponent(this.igId)}/media?fields=id,media_type,thumbnail_url,caption,permalink&limit=100${after ? "&after=" + encodeURIComponent(after) : ""}`,
            undefined,
            { timeoutMs: 15000, ambiguousOnError: false },
          );
          const items = Array.isArray(res?.data) ? res.data : [];
          for (const item of items) {
            if (typeof item?.id !== "string" || !/^\d{1,32}$/.test(item.id))
              continue;
            const sc = extractInstagramShortcode(item.permalink);
            if (!sc) continue;
            byShortcode.set(sc, {
              id: item.id,
              mediaType: String(item.media_type || "IMAGE").toUpperCase(),
              caption:
                typeof item.caption === "string" && item.caption.trim()
                  ? item.caption.trim().slice(0, 300)
                  : undefined,
              permalink: isInstagramPageUrl(item.permalink) ?? undefined,
              hasThumbnail: !!trustedInstagramCdnUrl(item.thumbnail_url),
              ownerAccountId: this.accountId,
            });
          }
          after = res?.paging?.next ? (res?.paging?.cursors?.after ?? "") : "";
          if (!after || !items.length) break;
        }
        this.ownMediaCache = { fetchedAt: Date.now(), byShortcode };
      } catch (error) {
        console.warn(
          "instagram_own_media_cache_failed",
          JSON.stringify({
            account: this.accountId,
            error: error instanceof Error ? error.message.slice(0, 160) : "unknown",
          }),
        );
      } finally {
        this.ownMediaFetch = undefined;
      }
    })();
    return this.ownMediaFetch;
  }
  async lookupOwnMediaByShortcode(
    shortcode: string,
  ): Promise<OwnInstagramMedia | undefined> {
    if (!shortcode || this.closed || !this.igId) return undefined;
    await this.refreshOwnMediaCache();
    return this.ownMediaCache?.byShortcode.get(shortcode);
  }
  async enrichSharedMessage(
    conversationId: string,
    messageId: string,
    externalUrl?: string,
    mediaId?: string,
  ) {
    if (this.closed || !this.igId) return;
    const inflight = this.enrichInFlight.get(messageId);
    if (inflight) return inflight;
    if (this.enrichedShareIds.has(messageId)) return;
    if (this.enrichedShareIds.size >= 500) this.enrichedShareIds.clear();
    this.enrichedShareIds.add(messageId);
    const task = (async () => {
      try {
        let resolved: OwnInstagramMedia | undefined;
        if (mediaId && /^\d{1,32}$/.test(mediaId)) {
          const post = await this.request(
            `${mediaId}?fields=id,media_type,media_url,thumbnail_url,caption,permalink`,
            undefined,
            { timeoutMs: 15000, ambiguousOnError: false },
          );
          if (post?.media_url || post?.thumbnail_url) {
            resolved = {
              id: mediaId,
              mediaType: String(post.media_type || "IMAGE").toUpperCase(),
              caption:
                typeof post.caption === "string" && post.caption.trim()
                  ? post.caption.trim().slice(0, 300)
                  : undefined,
              permalink: isInstagramPageUrl(post.permalink) ?? undefined,
              hasThumbnail: !!trustedInstagramCdnUrl(post.thumbnail_url),
              ownerAccountId: this.accountId,
            };
          }
        } else if (externalUrl) {
          const sc = extractInstagramShortcode(externalUrl);
          if (sc) {
            resolved =
              (await this.lookupOwnMediaByShortcode(sc)) ??
              (await this.opts.lookupSiblingMedia?.(sc));
          }
        }
        if (!resolved || this.closed) return;
        const row = this.store.db
          .prepare("SELECT attachments FROM messages WHERE id=? AND conversation_id=?")
          .get(messageId, conversationId) as { attachments: string } | undefined;
        if (!row) return;
        const list = JSON.parse(row.attachments) as any[];
        const share = list[0];
        if (!share || share.kind !== "share" || share.mediaUrl) return;
        const mediaKind: "image" | "video" =
          resolved.mediaType === "VIDEO" ? "video" : "image";
        const proxyBase = `/api/instagram/media/${messageId}/0`;
        const updated = {
          ...share,
          mediaKind,
          mediaUrl: proxyBase,
          ...(mediaKind === "video" && resolved.hasThumbnail
            ? { previewUrl: `${proxyBase}?poster=1` }
            : mediaKind === "image"
              ? { previewUrl: proxyBase }
              : {}),
          ...(!share.title && resolved.caption ? { title: resolved.caption } : {}),
          ...(resolved.permalink && !share.externalUrl
            ? { externalUrl: resolved.permalink }
            : {}),
        };
        this.store.db.transaction(() => {
          this.store.db
            .prepare(
              `INSERT INTO instagram_media_sources(message_id,media_index,kind,url,media_id)
               VALUES(?,0,?,NULL,?) ON CONFLICT(message_id,media_index) DO UPDATE SET
               kind=excluded.kind,media_id=excluded.media_id`,
            )
            .run(messageId, mediaKind, resolved!.id);
          this.store.db
            .prepare("UPDATE messages SET attachments=? WHERE id=?")
            .run(JSON.stringify([updated, ...list.slice(1)]), messageId);
        })();
        this.store.publishMessage(messageId, conversationId);
      } catch (error) {
        console.warn(
          "instagram_share_enrich_failed",
          JSON.stringify({
            account: this.accountId,
            messageId,
            error: error instanceof Error ? error.message.slice(0, 160) : "unknown",
          }),
        );
      }
    })().finally(() => {
      if (this.enrichInFlight.get(messageId) === task)
        this.enrichInFlight.delete(messageId);
    });
    this.enrichInFlight.set(messageId, task);
    return task;
  }
  constructor(
    private store: Store,
    private opts: InstagramOptions,
  ) {
    store.db
      .prepare(
        "INSERT OR IGNORE INTO accounts(id,name,platform,adapter,mode,state,color) VALUES(?,?,'instagram','instagram-graph','real','offline','#934866')",
      )
      .run(this.accountId, `Instagram ${this.accountId.split("-")[1]}`);
    store.db.transaction(() => {
      const rows = store.db
        .prepare(
          "SELECT m.id,m.external_id,m.conversation_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.account_id=? AND m.external_id IS NOT NULL AND m.instagram_key IS NULL",
        )
        .all(this.accountId) as {
        id: string;
        external_id: string;
        conversation_id: string;
      }[];
      const update = store.db.prepare(
        "UPDATE OR IGNORE messages SET instagram_key=? WHERE id=?",
      );
      for (const row of rows) {
        if (
          store.db
            .prepare("SELECT 1 FROM outbox WHERE message_id=?")
            .get(row.id)
        )
          reconcileInstagramMessage(
            store.db,
            row.id,
            row.conversation_id,
            row.external_id,
          );
        else update.run(instagramMessageKey(row.external_id), row.id);
      }
    })();
    store.registerAdapter(this.accountId, this.adapter);
    store.db
      .prepare(
        "UPDATE accounts SET adapter='instagram-graph',state='offline',error='Подключаем Instagram…' WHERE id=?",
      )
      .run(this.accountId);
  }
  private state(state: Account["state"], error: string | null) {
    if (this.closed) return;
    this.store.db
      .prepare("UPDATE accounts SET state=?,error=? WHERE id=?")
      .run(state, error, this.accountId);
    this.store.changed();
  }
  private async request(
    route: string,
    body?: unknown,
    options?: { timeoutMs?: number; ambiguousOnError?: boolean },
  ): Promise<any> {
    const cleanRoute = route.split("?")[0];
    const ambiguousOnError = options?.ambiguousOnError ?? !!body;
    const timeoutMs = options?.timeoutMs ?? (body ? 20000 : 45000);
    let response: Response;
    try {
      response = await (this.opts.fetcher ?? fetch)(
        "https://graph.facebook.com/v25.0/" + route,
        {
          method: body ? "POST" : "GET",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + this.opts.token,
            ...(body instanceof FormData
              ? {}
              : { "Content-Type": "application/json" }),
          },
          body:
            body instanceof FormData
              ? body
              : body
                ? JSON.stringify(body)
                : undefined,
          signal: AbortSignal.any([
            this.controller.signal,
            AbortSignal.timeout(timeoutMs),
          ]),
        },
      );
    } catch (error) {
      const err = error as {
        name?: string;
        message?: string;
        code?: string;
        cause?: { code?: string };
      };
      console.warn(
        "Instagram Graph API network error",
        JSON.stringify({
          account: this.accountId,
          route: cleanRoute,
          name: err?.name || "Error",
          code: err?.code || err?.cause?.code,
          message:
            typeof err?.message === "string"
              ? err.message.slice(0, 240)
              : undefined,
        }),
      );
      throw new SendFailure(
        err?.name === "TimeoutError"
          ? "Превышено время ожидания ответа от Instagram. Проверьте соединение."
          : "Нет подтверждения от Instagram. Проверьте соединение.",
        ambiguousOnError,
      );
    }
    let data: any;
    try {
      data = await response.json();
    } catch (error) {
      console.warn(
        "Instagram Graph API invalid JSON",
        JSON.stringify({
          account: this.accountId,
          route: cleanRoute,
          status: response.status,
          message:
            error instanceof Error ? error.message.slice(0, 200) : undefined,
        }),
      );
      throw new SendFailure("Meta вернула неполный ответ.", ambiguousOnError);
    }
    if (!response.ok || data.error) {
      const code = data.error?.code;
      const subcode = data.error?.error_subcode;
      const graphMessage =
        typeof data.error?.message === "string"
          ? data.error.message.slice(0, 300)
          : undefined;
      console.warn(
        "Instagram Graph API error",
        JSON.stringify({
          account: this.accountId,
          route: cleanRoute,
          status: response.status,
          code,
          error_subcode: subcode,
          message: graphMessage,
        }),
      );
      if (code === 190) {
        this.authBlocked = true;
        this.state(
          "offline",
          "Токен Instagram истёк или отозван. Обновите токен.",
        );
      }
      const isRateLimited =
        response.status === 429 || [4, 17, 32, 613].includes(code);
      if (isRateLimited) this.cooldown = Date.now() + 60000;
      throw Object.assign(
        new SendFailure(
          subcode === 2534084
            ? "Meta ограничила загрузку чатов: приложению нужен расширенный доступ instagram_manage_messages для переписок с пользователями без роли в приложении (2534084). Уже загруженные диалоги доступны."
            : subcode === 2534022
              ? "Meta не открыла окно ответа для этого диалога (2534022). Попросите собеседника отправить новое сообщение в Instagram; если оно уже есть, проверьте режим приложения и подключение к сообщениям."
              : subcode === 2534041
                ? "В Instagram этого аккаунта выключен доступ к Direct. Включите «Разрешить доступ к сообщениям» в разделе «Связанные инструменты»."
                : code === 190
                  ? "Токен Instagram недействителен."
                  : [10, 200].includes(code)
                    ? "Meta не разрешила запрос: проверьте доступ к сообщениям и срок ответа клиенту."
                    : `Instagram отклонил запрос (код ${Number(code) || response.status}${subcode ? `, подкод ${subcode}` : ""}).`,
          ambiguousOnError && response.status >= 500,
          isRateLimited ? 60000 : undefined,
        ),
        {
          graphCode: code,
          graphSubcode: subcode,
          graphMessage,
        },
      );
    }
    return data;
  }
  private async identify() {
    const me = await this.request(
      "me?fields=id,name,instagram_business_account{id,username}",
    );
    if (!me.id || !me.instagram_business_account?.id)
      throw new HttpError(
        "У страницы нет связанного профессионального Instagram-аккаунта.",
      );
    const identity = this.store.db
      .prepare("SELECT * FROM instagram_identity WHERE account_id=?")
      .get(this.accountId) as { page_id: string; ig_id: string } | undefined;
    if (
      identity &&
      (identity.page_id !== me.id ||
        identity.ig_id !== me.instagram_business_account.id)
    )
      throw new HttpError(
        "Токен принадлежит другому аккаунту. Подключение к сохранённым диалогам остановлено.",
      );
    if (this.closed) return;
    this.pageId = me.id;
    this.igId = me.instagram_business_account.id;
    this.username = me.instagram_business_account.username ?? me.name;
    this.store.db
      .prepare(
        "INSERT INTO instagram_identity VALUES(?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET username=excluded.username",
      )
      .run(this.accountId, this.pageId, this.igId, this.username);
    this.store.db
      .prepare("UPDATE accounts SET name=? WHERE id=? AND name=?")
      .run(
        this.username,
        this.accountId,
        `Instagram ${this.accountId.split("-")[1]}`,
      );
  }
  private async completeMedia(thread: Thread) {
    // Meta sometimes omits camera attachments in a conversation expansion,
    // while the individual message endpoint still returns them.
    const missing = (thread.messages?.data ?? [])
      .slice(0, 20)
      .filter((m) => !m.message && !m.attachments?.data?.length);
    for (let i = 0; i < missing.length; i += 3) {
      await Promise.all(
        missing.slice(i, i + 3).map(async (m) => {
          try {
            const detail = await this.request(
              `${encodeURIComponent(instagramGraphMessageId(m.id))}?fields=id,attachments`,
            );
            if (detail.attachments?.data?.length)
              m.attachments = detail.attachments;
          } catch {
            /* Keep the message visible if Meta cannot provide its media. */
          }
        }),
      );
    }
    return thread;
  }
  private importThread(thread: Thread, notify: boolean, notifySince?: string) {
    if (this.closed || !thread.participants?.data) return;
    const peers = thread.participants.data.filter(
      (p) => p.id !== this.igId && p.id !== this.pageId,
    );
    if (peers.length !== 1) return;
    const peer = peers[0];
    const db = this.store.db;
    let incoming: { conversationId: string; messageId: string } | undefined;
    const pendingShareEnrich: {
      conversationId: string;
      messageId: string;
      externalUrl?: string;
      mediaId?: string;
    }[] = [];
    db.transaction(() => {
      const existing = db
        .prepare(
          "SELECT id FROM conversations WHERE account_id=? AND external_id=?",
        )
        .get(this.accountId, thread.id) as { id: string } | undefined;
      const byPeer = db
        .prepare(
          "SELECT c.id FROM conversations c JOIN instagram_threads t ON t.conversation_id=c.id WHERE c.account_id=? AND t.recipient_id=?",
        )
        .get(this.accountId, peer.id) as { id: string } | undefined;
      if (!existing && byPeer) {
        db.prepare("UPDATE conversations SET external_id=? WHERE id=?").run(
          thread.id,
          byPeer.id,
        );
      }
      const id = existing?.id ?? byPeer?.id ?? randomUUID();
      const date = new Date(thread.updated_time);
      if (!Number.isFinite(date.getTime())) return;
      db.prepare(
        "INSERT INTO conversations(id,account_id,external_id,name,username,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,external_id) DO UPDATE SET name=excluded.name,username=excluded.username,updated_at=MAX(conversations.updated_at,excluded.updated_at)",
      ).run(
        id,
        this.accountId,
        thread.id,
        peer.username ?? peer.name ?? "Клиент Instagram",
        peer.username ?? "",
        date.toISOString(),
      );
      const savedPeer = this.threadRecipient(id);
      if (savedPeer && savedPeer.recipient_id !== peer.id)
        throw new HttpError("Изменился получатель Instagram-диалога.");
      db.prepare("INSERT OR IGNORE INTO instagram_threads VALUES(?,?)").run(
        id,
        peer.id,
      );
      for (const m of [...(thread.messages?.data ?? [])].reverse()) {
        const created = new Date(m.created_time);
        if (!m.id || !m.from?.id || !Number.isFinite(created.getTime()))
          continue;
        const out = m.from.id === this.igId || m.from.id === this.pageId;
        if (!out && m.from.id !== peer.id) continue;
        const notifyMessage =
          notify &&
          (!notifySince || created.getTime() >= Date.parse(notifySince));
        const key = instagramMessageKey(m.id);
        const previous = db
          .prepare(
            "SELECT id FROM messages WHERE conversation_id=? AND (external_id=? OR instagram_key=?) LIMIT 1",
          )
          .get(id, m.id, key) as { id: string } | undefined;
        if (
          !out &&
          !previous &&
          !(m.message && m.message.trim()) &&
          instagramAttachments(m.attachments?.data, "probe").length === 0
        ) {
          const prev = db
            .prepare(
              "SELECT text,created_at FROM messages WHERE conversation_id=? AND direction='in' AND deleted_at IS NULL AND created_at<=? ORDER BY created_at DESC,rowid DESC LIMIT 1",
            )
            .get(id, new Date(created.getTime() + 1000).toISOString()) as
            | { text: string; created_at: string }
            | undefined;
          if (prev) {
            const deltaMs = created.getTime() - Date.parse(prev.created_at);
            if (
              deltaMs >= -1000 &&
              deltaMs <= 3000 &&
              /\d{9,}/.test(prev.text.replace(/[\s\-()+]/g, ""))
            ) {
              continue;
            }
          }
        }
        const inserted = previous
          ? { changes: 0 }
          : db
              .prepare(
                "INSERT OR IGNORE INTO messages(id,conversation_id,external_id,direction,text,status,created_at,instagram_key) VALUES(?,?,?,?,?,'sent',?,?)",
              )
              .run(
                randomUUID(),
                id,
                m.id,
                out ? "out" : "in",
                m.message || "[Вложение Instagram — откройте в Instagram]",
                created.toISOString(),
                key,
              );
        if (inserted.changes && !out)
          this.store.revealForIncoming(
            id,
            created.toISOString(),
            notifyMessage,
          );
        const saved =
          previous ??
          (db
            .prepare(
              "SELECT id FROM messages WHERE conversation_id=? AND external_id=?",
            )
            .get(id, m.id) as { id: string });
        db.prepare(
          "UPDATE OR IGNORE messages SET instagram_key=? WHERE id=?",
        ).run(key, saved.id);
        if (
          typeof m.reply_to?.mid === "string" &&
          m.reply_to.mid &&
          m.reply_to.mid !== m.id
        ) {
          db.prepare(
            "UPDATE messages SET reply_to_external_id=? WHERE id=?",
          ).run(m.reply_to.mid, saved.id);
        }
        this.saveMediaSources(saved.id, m.attachments?.data);
        const media = instagramAttachments(m.attachments?.data, saved.id);
        if (m.attachments) {
          // An empty history response does not revoke a webhook attachment.
          db.prepare(
            "UPDATE messages SET attachments=?,text=? WHERE id=? AND (? > 0 OR attachments='[]')",
          ).run(
            JSON.stringify(media),
            m.message ||
              (media.length
                ? media.some((a) => a.kind === "location")
                  ? "Геолокация"
                  : media.some((a) => a.kind === "share")
                    ? media.find((a) => a.kind === "share")?.name ||
                      "Публикация Instagram"
                    : media.some((a) => a.kind === "voice")
                      ? "Голосовое сообщение"
                      : media.some((a) => a.kind === "video")
                        ? "Видео"
                        : "Фотография"
                : "[Вложение Instagram недоступно — откройте в Instagram]"),
            saved.id,
            media.length,
          );
          const shareItem = (m.attachments.data || []).find(
            (item) => item?.share_data,
          );
          const shareAtt = media.find((a) => a.kind === "share");
          if (
            shareAtt &&
            !shareAtt.mediaUrl &&
            (shareAtt.externalUrl || shareItem?.share_data?.media_id)
          ) {
            pendingShareEnrich.push({
              conversationId: id,
              messageId: saved.id,
              externalUrl: shareAtt.externalUrl,
              mediaId: shareItem?.share_data?.media_id,
            });
          }
        }
        const read = db
          .prepare(
            "SELECT read_through FROM instagram_inbox_reads WHERE conversation_id=?",
          )
          .get(id) as { read_through: string } | undefined;
        if (
          inserted.changes &&
          notifyMessage &&
          !out &&
          (!read || created.toISOString() > read.read_through) &&
          Math.abs(Date.now() - created.getTime()) < 60_000
        )
          incoming = { conversationId: id, messageId: saved.id };
        if (
          inserted.changes &&
          notifyMessage &&
          !out &&
          (!read || created.toISOString() > read.read_through)
        )
          db.prepare("UPDATE conversations SET unread=unread+1 WHERE id=?").run(
            id,
          );
        if (out) {
          const confirmed = db
            .prepare("SELECT created_at FROM messages WHERE id=?")
            .get(saved.id) as { created_at: string };
          this.markInboxRead(id, confirmed.created_at);
        }
      }
      // Only an explicit provider zero is read evidence. Do not use a missing field.
      // Limit the boundary to this provider snapshot so newer webhooks survive.
      if (thread.unread_count === 0) this.markInboxRead(id, date.toISOString());
    })();
    if (incoming) this.store.notifyIncoming(incoming);
    for (const item of pendingShareEnrich) {
      void this.enrichSharedMessage(
        item.conversationId,
        item.messageId,
        item.externalUrl,
        item.mediaId,
      );
    }
  }
  importRecent(recoverySince?: string) {
    if (this.archiveRunning) return this.archiveRunning;
    this.archiveStatus = { state: "running", imported: 0 };
    this.store.changed();
    this.archiveRunning = this.performRecentImport(recoverySince)
      .then((result) => {
        this.archiveStatus = { state: "complete", imported: result.imported };
        return result;
      })
      .catch((error) => {
        this.archiveStatus = {
          ...this.archiveStatus,
          state: "error",
          error:
            error instanceof Error
              ? error.message
              : "Не удалось загрузить историю Instagram.",
        };
        throw error;
      })
      .finally(() => {
        this.archiveRunning = undefined;
        if (!this.closed) this.store.changed();
      });
    return this.archiveRunning;
  }
  private async performRecentImport(recoverySince?: string) {
    if (this.closed) throw new HttpError("Подключение Instagram закрыто.");
    if (Date.now() < this.cooldown)
      throw new HttpError("Meta ограничила запросы. Подождите минуту.");
    if (!this.igId) await this.identify();
    const imported = new Set<string>();
    const cursors = new Set<string>();
    let scanned = 0;
    let after = "";
    for (let page = 0; page < 100 && !this.closed; page++) {
      if (recoverySince && scanned >= RECENT_CHAT_LIMIT) break;
      const result = await this.request(
        `${this.pageId}/conversations?platform=instagram&fields=id,updated_time&limit=${Math.min(10, RECENT_CHAT_LIMIT - (recoverySince ? scanned : imported.size))}${after ? "&after=" + encodeURIComponent(after) : ""}`,
      );
      if (!Array.isArray(result.data))
        throw new HttpError("Meta не вернула список диалогов.");
      scanned += result.data.length;
      const items = (result.data as Thread[]).filter(
        (item) =>
          !recoverySince ||
          Date.parse(item.updated_time) >= Date.parse(recoverySince),
      );
      if (recoverySince && !items.length) break;
      for (let offset = 0; offset < items.length && !this.closed; offset += 3) {
        const outcomes = await Promise.allSettled(
          items.slice(offset, offset + 3).map(async (item) => {
            const detail = await this.request(
              `${encodeURIComponent(item.id)}?fields=${encodeURIComponent(recoverySince ? fields : fields.replace("messages.limit(30)", "messages.limit(1)"))}`,
            );
            this.importThread(detail, !!recoverySince, recoverySince);
            const saved = this.store.db
              .prepare(
                "SELECT id FROM conversations WHERE account_id=? AND external_id=?",
              )
              .get(this.accountId, item.id) as { id: string } | undefined;
            if (saved) imported.add(saved.id);
            this.archiveStatus.imported = imported.size;
          }),
        );
        const failed = outcomes.find((result) => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
        if (imported.size >= RECENT_CHAT_LIMIT) break;
      }
      this.store.changed();
      if (imported.size >= RECENT_CHAT_LIMIT || !result.data.length) break;
      after = result.paging?.next ? (result.paging?.cursors?.after ?? "") : "";
      if (!after || cursors.has(after)) break;
      cursors.add(after);
    }
    this.state("connected", null);
    return { imported: imported.size };
  }
  sync() {
    if (this.closed) return Promise.resolve();
    if (this.running) return this.running;
    this.running = this.performSync()
      .then(
        () => {
          if (this.closed) return;
          this.authBlocked = false;
          if (this.started && this.opts.receiveMode === "webhook") {
            if (this.recoveryFailures)
              logRecovery(this.accountId, "connected", this.recoveryFailures);
            this.recoveryFailures = 0;
            this.scheduleCheck(60000);
            const since = this.catchupSince || this.recoverySince;
            this.recoverySince = undefined;
            if (since && this.archiveRunning) this.catchupSince = since;
            if (since && !this.archiveRunning) {
              this.catchupSince = undefined;
              this.catchupAttempts++;
              void this.importRecent(since).catch((error) => {
                if (this.closed) return;
                logRecovery(
                  this.accountId,
                  "catchup_failed",
                  this.catchupAttempts,
                  error,
                );
                const code = (error as { graphCode?: number }).graphCode;
                if (
                  this.catchupAttempts < 3 &&
                  (code === undefined || [1, -2, 4, 17, 32, 613].includes(code))
                )
                  this.catchupSince = since;
              });
            }
          }
        },
        (error) => {
          if (
            !this.closed &&
            this.started &&
            this.opts.receiveMode === "webhook"
          ) {
            this.recoveryFailures++;
            this.recoverySince ??= this.recoveryBoundary();
            this.catchupAttempts = 0;
            const code = (error as { graphCode?: number }).graphCode;
            if ([190, 10, 200].includes(code ?? 0)) {
              this.authBlocked = true;
              this.nextRecoveryAt = null;
              clearTimeout(this.timer);
              this.state(
                "unconfigured",
                "Токен или разрешения Instagram недействительны. Обновите подключение в настройках.",
              );
              logRecovery(
                this.accountId,
                "requires_login",
                this.recoveryFailures,
                error,
              );
            } else {
              const delay = recoveryDelay(
                this.recoveryFailures,
                this.cooldown - Date.now(),
              );
              this.scheduleCheck(delay);
              logRecovery(
                this.accountId,
                "retry",
                this.recoveryFailures,
                error,
                delay,
              );
            }
          }
          throw error;
        },
      )
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }
  private async performSync() {
    if (Date.now() < this.cooldown)
      throw new HttpError("Meta ограничила запросы. Подождите минуту.");
    let importedThreads = 0;
    try {
      if (this.opts.receiveMode === "webhook") {
        await this.identify();
        this.state("connected", null);
        return;
      }
      if (!this.igId) await this.identify();
      const syncStarted = new Date().toISOString();
      const lastSync = this.store.account(this.accountId).lastSync;
      const cutoff = lastSync ? Date.parse(lastSync) - 2000 : 0;
      const listFields = lastSync
        ? "id,updated_time"
        : fields.replace("messages.limit(30)", "messages.limit(1)");
      let after = "",
        count = 0;
      do {
        const list = () =>
          this.request(
            `${this.pageId}/conversations?platform=instagram&fields=${encodeURIComponent(this.compactListing ? "id,updated_time" : listFields)}&limit=${this.compactListing ? 1 : 10}${after ? "&after=" + encodeURIComponent(after) : ""}`,
          );
        let result;
        try {
          result = await list();
        } catch (error) {
          // Some Pages reject even small batches. Retain pagination and load
          // individual conversations without expanding messages in the list.
          if (
            this.compactListing ||
            ![1, -2].includes((error as { graphCode?: number }).graphCode ?? 0)
          )
            throw error;
          this.compactListing = true;
          result = await list();
        }
        if (this.closed) return;
        if (!Array.isArray(result.data))
          throw new HttpError("Meta не вернула список диалогов.");
        for (const thread of result.data as Thread[]) {
          if (lastSync && Date.parse(thread.updated_time) < cutoff) continue;
          const detail = thread.messages
            ? thread
            : await this.request(
                `${encodeURIComponent(thread.id)}?fields=${encodeURIComponent(fields)}`,
              );
          this.importThread(
            lastSync ? await this.completeMedia(detail) : detail,
            !!lastSync ||
              !!this.store.db
                .prepare(
                  "SELECT 1 FROM conversations WHERE account_id=? AND external_id=?",
                )
                .get(this.accountId, thread.id),
          );
          importedThreads++;
        }
        count += result.data.length;
        after = result.paging?.next
          ? (result.paging?.cursors?.after ?? "")
          : "";
        this.state("connected", null);
        if (
          lastSync &&
          result.data.length &&
          result.data.every((t: Thread) => Date.parse(t.updated_time) < cutoff)
        )
          break;
      } while (after && count < RECENT_CHAT_LIMIT);
      if (this.closed) return;
      this.store.db
        .prepare("UPDATE accounts SET last_sync=? WHERE id=?")
        .run(syncStarted, this.accountId);
      this.state("connected", null);
    } catch (e) {
      const accessLimited =
        (e as { graphSubcode?: number }).graphSubcode === 2534084;
      const partial =
        importedThreads > 0 &&
        [1, -2].includes((e as { graphCode?: number }).graphCode ?? 0);
      this.state(
        partial ? "connected" : "offline",
        partial && !accessLimited
          ? "Последние диалоги загружены. Meta временно не отдаёт часть истории; повторим загрузку автоматически."
          : e instanceof Error
            ? e.message
            : "Ошибка Instagram",
      );
      throw e;
    }
  }
  private markInboxRead(id: string, through: string) {
    const db = this.store.db;
    const prev = db
      .prepare(
        "SELECT read_through FROM instagram_inbox_reads WHERE conversation_id=?",
      )
      .get(id) as { read_through: string } | undefined;
    if (prev && prev.read_through >= through) return;
    db.prepare(
      "INSERT INTO instagram_inbox_reads(conversation_id,read_through) VALUES(?,?) ON CONFLICT(conversation_id) DO UPDATE SET read_through=MAX(read_through,excluded.read_through)",
    ).run(id, through);
    db.prepare(
      `UPDATE conversations SET unread=MIN(unread, (SELECT COUNT(*) FROM messages
      WHERE conversation_id=? AND direction='in' AND created_at>(SELECT read_through FROM instagram_inbox_reads WHERE conversation_id=?))) WHERE id=?`,
    ).run(id, id, id);
  }
  private receiveRead(
    event: any,
    identity: { ig_id: string; page_id: string },
  ) {
    const sender = event?.sender?.id,
      recipient = event?.recipient?.id;
    if (typeof sender !== "string" || typeof recipient !== "string")
      return false;
    const own = (id: string) =>
      id === identity.ig_id || id === identity.page_id;
    if (own(sender) === own(recipient)) return false;
    const inbox = own(sender),
      peer = inbox ? recipient : sender;
    const row = this.store.db
      .prepare(
        "SELECT c.id FROM conversations c JOIN instagram_threads t ON t.conversation_id=c.id WHERE c.account_id=? AND t.recipient_id=?",
      )
      .get(this.accountId, peer) as { id: string } | undefined;
    if (!row) return false;
    const read = event.read;
    let through: string | undefined;
    if (typeof read?.mid === "string") {
      const m = this.store.db
        .prepare(
          "SELECT created_at FROM messages WHERE conversation_id=? AND direction=? AND (external_id=? OR instagram_key=?) AND status='sent'",
        )
        .get(
          row.id,
          inbox ? "in" : "out",
          read.mid,
          instagramMessageKey(read.mid),
        ) as { created_at: string } | undefined;
      through = m?.created_at;
    } else if (
      Number.isFinite(read?.watermark) &&
      read.watermark > 0 &&
      read.watermark <= Date.now() + 60_000
    ) {
      through = new Date(read.watermark).toISOString();
    }
    if (!through) return false;
    if (inbox) this.markInboxRead(row.id, through);
    else {
      // A customer reading our reply does not acknowledge their incoming messages.
      const seen = new Date().toISOString();
      this.store.db
        .prepare(
          "UPDATE messages SET read_at=? WHERE conversation_id=? AND direction='out' AND status='sent' AND created_at<=? AND read_at IS NULL",
        )
        .run(seen, row.id, through);
    }
    return true;
  }
  receiveWebhook(entry: any) {
    if (this.closed) return 0;
    const identity = this.store.db
      .prepare(
        "SELECT ig_id,page_id FROM instagram_identity WHERE account_id=?",
      )
      .get(this.accountId) as { ig_id: string; page_id: string } | undefined;
    if (!identity || ![identity.ig_id, identity.page_id].includes(entry?.id))
      return 0;
    if (!this.igId) {
      this.igId = identity.ig_id;
      this.pageId = identity.page_id;
    }
    let handled = 0;
    const events = [
      ...(Array.isArray(entry.messaging)
        ? entry.messaging.map((event: any) => ({ event, standby: false }))
        : []),
      ...(Array.isArray(entry.standby)
        ? entry.standby.map((event: any) => ({ event, standby: true }))
        : []),
      ...(Array.isArray(entry.changes)
        ? entry.changes
            .filter((change: any) =>
              [
                "messages",
                "standby",
                "messaging_seen",
                "message_reads",
                "message_echoes",
              ].includes(change?.field),
            )
            .map((change: any) => ({
              event: change.value,
              standby: change.field === "standby",
            }))
        : []),
    ];
    for (const { event, standby } of events) {
      if (event?.read) {
        if (this.receiveRead(event, identity)) handled++;
        continue;
      }
      const message = event?.message;
      const sender = event?.sender?.id,
        recipient = event?.recipient?.id;
      const timestamp = Number(event?.timestamp);
      const date = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
      if (
        typeof message?.mid !== "string" ||
        typeof sender !== "string" ||
        typeof recipient !== "string" ||
        !Number.isFinite(date.getTime())
      )
        continue;
      const out = sender === identity.ig_id || sender === identity.page_id;
      if (
        !out &&
        recipient !== identity.ig_id &&
        recipient !== identity.page_id
      )
        continue;
      if (message.is_echo && !out) continue;
      const peer = out ? recipient : sender;
      const saved = this.store.db
        .prepare(
          "SELECT c.external_id,c.name,c.username FROM conversations c JOIN instagram_threads t ON t.conversation_id=c.id WHERE c.account_id=? AND t.recipient_id=?",
        )
        .get(this.accountId, peer) as
        { external_id: string; name: string; username: string } | undefined;
      // Reuse the same importer and message IDs as polling to deduplicate retries.
      this.importThread(
        {
          id: saved?.external_id ?? `webhook:${peer}`,
          updated_time: date.toISOString(),
          participants: {
            data: [
              { id: identity.ig_id },
              {
                id: peer,
                name: saved?.name ?? "Клиент Instagram",
                username: saved?.username || undefined,
              },
            ],
          },
          messages: {
            data: [
              {
                id: message.mid,
                created_time: date.toISOString(),
                from: { id: out ? identity.ig_id : peer },
                message:
                  typeof message.text === "string" ? message.text : undefined,
                reply_to:
                  typeof message.reply_to?.mid === "string"
                    ? { mid: message.reply_to.mid }
                    : undefined,
                attachments: Array.isArray(message.attachments)
                  ? {
                      data: message.attachments.map((a: any): InstagramMedia => {
                        const type = String(a?.type || "").toLowerCase();
                        const payloadUrl = a?.payload?.url;
                        const mediaId =
                          typeof a?.payload?.reel_video_id === "string"
                            ? a.payload.reel_video_id
                            : typeof a?.payload?.ig_post_media_id === "string"
                              ? a.payload.ig_post_media_id
                              : undefined;
                        const permalink =
                          isInstagramPageUrl(a?.payload?.permalink) ??
                          isInstagramPageUrl(payloadUrl) ??
                          undefined;
                        const cdnUrl = trustedInstagramCdnUrl(payloadUrl);
                        const title =
                          typeof a?.payload?.title === "string"
                            ? a.payload.title
                            : typeof a?.title === "string"
                              ? a.title
                              : undefined;
                        if (type === "location") {
                          return {
                            location_data: {
                              latitude: a.payload?.coordinates?.lat,
                              longitude: a.payload?.coordinates?.long,
                              name: a.title,
                              address:
                                typeof a.address === "string"
                                  ? a.address
                                  : a.payload?.address,
                            },
                          };
                        }
                        if (type === "audio" || type === "voice_media") {
                          return { audio_data: { url: payloadUrl } };
                        }
                        if (
                          type === "share" ||
                          type === "story_mention" ||
                          type === "fallback"
                        ) {
                          return {
                            share_data: {
                              url: permalink,
                              title,
                              media_url: cdnUrl ?? undefined,
                              media_kind: cdnUrl ? "image" : undefined,
                              media_id: mediaId,
                              share_type:
                                type === "story_mention" ? "story" : "share",
                            },
                          };
                        }
                        if (type === "ig_reel" || type === "reel") {
                          return {
                            share_data: {
                              url: permalink,
                              title,
                              media_url: cdnUrl ?? undefined,
                              media_kind: cdnUrl || mediaId ? "video" : undefined,
                              media_id: mediaId,
                              share_type: "reel",
                            },
                          };
                        }
                        if (type === "video") {
                          if (isInstagramPageUrl(payloadUrl)) {
                            return {
                              share_data: {
                                url: payloadUrl,
                                title,
                                media_id: mediaId,
                                share_type: "reel",
                              },
                            };
                          }
                          return { video_data: { url: payloadUrl } };
                        }
                        if (type === "ig_post" || type === "post") {
                          const hasMediaId =
                            typeof a.payload?.ig_post_media_id === "string";
                          if (isInstagramPageUrl(payloadUrl) && !hasMediaId) {
                            return {
                              share_data: {
                                url: payloadUrl,
                                title,
                                share_type: "post",
                              },
                            };
                          }
                          return {
                            image_data: { url: payloadUrl },
                            ...(hasMediaId
                              ? { media_id: a.payload.ig_post_media_id }
                              : {}),
                          };
                        }
                        if (isInstagramPageUrl(payloadUrl)) {
                          return {
                            share_data: {
                              url: payloadUrl,
                              title,
                              media_id: mediaId,
                              share_type: "share",
                            },
                          };
                        }
                        return {
                          image_data: { url: payloadUrl },
                        };
                      }),
                    }
                  : undefined,
              },
            ],
          },
        },
        true,
      );
      if (!out) {
        const conversation = this.store.db
          .prepare(
            "SELECT c.id FROM conversations c JOIN instagram_threads t ON t.conversation_id=c.id WHERE c.account_id=? AND t.recipient_id=?",
          )
          .get(this.accountId, peer) as { id: string } | undefined;
        if (conversation)
          this.store.db
            .prepare(
              "INSERT INTO instagram_thread_control(conversation_id,standby,event_timestamp) VALUES(?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET standby=excluded.standby,event_timestamp=excluded.event_timestamp WHERE excluded.event_timestamp>=instagram_thread_control.event_timestamp",
            )
            .run(conversation.id, standby ? 1 : 0, date.getTime());
      }
      console.info(
        "Meta webhook stream",
        this.accountId,
        standby ? "standby" : "messages",
      );
      handled++;
    }
    if (handled) {
      if (this.opts.receiveMode === "webhook")
        this.store.db
          .prepare(
            "UPDATE accounts SET state=CASE WHEN ? THEN state ELSE 'connected' END,error=CASE WHEN ? THEN error ELSE NULL END,last_sync=? WHERE id=?",
          )
          .run(
            this.authBlocked ? 1 : 0,
            this.authBlocked ? 1 : 0,
            new Date().toISOString(),
            this.accountId,
          );
      this.store.changed();
    }
    return handled;
  }
  private recoveryBoundary() {
    const last = this.store.account(this.accountId).lastSync;
    return last && Number.isFinite(Date.parse(last))
      ? new Date(Date.parse(last) - 2000).toISOString()
      : undefined;
  }
  private scheduleCheck(delay: number) {
    clearTimeout(this.timer);
    if (this.closed || this.authBlocked) return;
    this.nextRecoveryAt = Date.now() + delay;
    this.timer = setTimeout(() => {
      this.nextRecoveryAt = null;
      void this.sync().catch(() => {});
    }, delay);
    this.timer.unref?.();
  }
  start() {
    if (this.started || this.closed) return;
    this.started = true;
    if (this.opts.receiveMode === "webhook") {
      const last = this.store.account(this.accountId).lastSync;
      if (last && Date.now() - Date.parse(last) > 60000)
        this.recoverySince = this.recoveryBoundary();
      void this.sync().catch(() => {});
      return;
    }
    const run = async () => {
      let delay = 5000;
      try {
        await this.sync();
      } catch {
        delay = Math.max(30000, this.cooldown - Date.now());
      }
      if (!this.closed) this.timer = setTimeout(run, delay);
    };
    void run();
  }
  async history(id: string) {
    const conv = this.store.conversation(id);
    if (conv.accountId !== this.accountId)
      throw new HttpError("Неверный аккаунт Instagram.");
    if (!this.igId) await this.identify();
    const historyFields =
      this.opts.receiveMode === "webhook"
        ? fields.replace("messages.limit(30)", "messages.limit(10)")
        : fields;
    let thread: Thread;
    if (conv.externalId.startsWith("webhook:")) {
      const peer = this.threadRecipient(id);
      if (!peer) throw new HttpError("Получатель Instagram не найден.");
      const result = await this.request(
        `${this.pageId}/conversations?platform=instagram&user_id=${encodeURIComponent(peer.recipient_id)}&fields=${encodeURIComponent(historyFields)}&limit=1`,
      );
      thread = result.data?.[0];
      if (!thread) return { ok: true };
    } else {
      thread = await this.request(
        `${encodeURIComponent(conv.externalId)}?fields=${encodeURIComponent(historyFields)}`,
      );
    }
    this.importThread(await this.completeMedia(thread), false);
    if (!this.closed) this.store.changed();
    return { ok: true };
  }
  private saveMediaSources(messageId: string, items?: InstagramMedia[]) {
    const save = this.store.db.prepare(
      `INSERT INTO instagram_media_sources(message_id,media_index,kind,url,media_id)
       VALUES(?,?,?,?,?) ON CONFLICT(message_id,media_index) DO UPDATE SET
       kind=excluded.kind,url=COALESCE(excluded.url,url),media_id=COALESCE(excluded.media_id,media_id)`,
    );
    for (const item of instagramMedia(items)) {
      if (item.index <= 99)
        save.run(
          messageId,
          item.index,
          item.kind,
          item.url || null,
          item.mediaId ?? null,
        );
    }
  }
  async media(
    messageId: string,
    index: number,
    range?: string,
    poster = false,
  ) {
    const row = this.store.db
      .prepare(
        "SELECT m.external_id,m.attachments FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=? AND c.account_id=?",
      )
      .get(messageId, this.accountId) as
      { external_id: string; attachments: string } | undefined;
    if (!row || !Number.isInteger(index) || index < 0 || index > 99)
      throw new HttpError("Вложение не найдено.");
    const isShareMessage = row.attachments.includes('"kind":"share"');
    if (range && !/^bytes=\d*-\d*$/.test(range))
      throw new HttpError("Некорректный диапазон видео.");
    // Refresh expiring CDN URLs without exposing the page token to the browser.
    let fresh: ReturnType<typeof instagramMedia>[number] | undefined;
    try {
      const data = await this.request(
        `${encodeURIComponent(instagramGraphMessageId(row.external_id))}?fields=id,attachments`,
      );
      this.saveMediaSources(messageId, data.attachments?.data);
      fresh = instagramMedia(data.attachments?.data).find(
        (a) => a.index === index,
      );
    } catch (error) {
      // History can omit shares or report an old message as deleted (code 100).
      // Authentication/permission/rate-limit failures must retain their meaning.
      if ((error as { graphCode?: number }).graphCode !== 100) throw error;
    }
    const saved = this.store.db
      .prepare(
        "SELECT kind,url,media_id AS mediaId FROM instagram_media_sources WHERE message_id=? AND media_index=?",
      )
      .get(messageId, index) as
      | {
          kind: "image" | "video" | "voice";
          url: string | null;
          mediaId: string | null;
        }
      | undefined;
    const item = fresh ?? saved;
    if (!item)
      throw new HttpError("Meta больше не предоставляет это вложение.");
    let candidateUrl = trustedInstagramMediaUrl(item.url);
    const mediaId = saved?.mediaId;
    if (mediaId && /^\d{1,32}$/.test(mediaId)) {
      try {
        const post = await this.request(
          `${mediaId}?fields=media_type,media_url,thumbnail_url`,
        );
        const refreshed = trustedInstagramCdnUrl(
          poster || (item.kind === "image" && post.media_type === "VIDEO")
            ? post.thumbnail_url ?? post.media_url
            : post.media_url,
        );
        if (refreshed) candidateUrl = refreshed;
      } catch (error) {
        if (
          !candidateUrl ||
          (error as { graphCode?: number }).graphCode === 190
        )
          throw error;
      }
    }
    if (!candidateUrl || isInstagramPageUrl(candidateUrl))
      throw new HttpError("Meta больше не предоставляет это вложение.");
    let url: string = candidateUrl;
    let response: Response | undefined;
    for (let redirect = 0; redirect < 5; redirect++) {
      response = await (this.opts.fetcher ?? fetch)(url, {
        redirect: "manual",
        headers: range ? { Range: range } : {},
        signal: AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(60000),
        ]),
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      await response.body?.cancel();
      const next =
        location && trustedInstagramMediaUrl(new URL(location, url).href);
      if (!next) throw new HttpError("Недоступный адрес вложения Instagram.");
      url = next;
    }
    if (!response || ![200, 206].includes(response.status) || !response.body) {
      await response?.body?.cancel();
      throw new HttpError("Не удалось загрузить вложение Instagram.");
    }
    const mime = response.headers.get("content-type")?.split(";")[0] ?? "";
    const isImageMime = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
    ].includes(mime);
    const isVideoMime = [
      "video/mp4",
      "video/webm",
      "video/quicktime",
    ].includes(mime);
    const allowedMime = poster
      ? isImageMime
      : item.kind === "voice"
        ? [
            "audio/mp4",
            "audio/m4a",
            "audio/x-m4a",
            "audio/aac",
            "audio/mpeg",
            "audio/ogg",
            "audio/webm",
            "audio/wav",
            "video/mp4",
          ].includes(mime)
        : isShareMessage
          ? isImageMime || isVideoMime
          : item.kind === "image"
            ? isImageMime
            : isVideoMime;
    if (!allowedMime) {
      await response.body.cancel();
      throw new HttpError("Формат вложения не поддерживается.");
    }
    const maximum =
      isImageMime ? 25 * 1024 * 1024 : 150 * 1024 * 1024;
    if (Number(response.headers.get("content-length")) > maximum) {
      await response.body.cancel();
      throw new HttpError("Вложение слишком большое для просмотра.");
    }
    const body = response.body;
    async function* bounded() {
      let total = 0;
      for await (const chunk of body as any) {
        total += chunk.length;
        if (total > maximum) throw new HttpError("Превышен размер вложения");
        yield chunk;
      }
    }
    return {
      stream: Readable.from(bounded()),
      mime: item.kind === "voice" && mime === "video/mp4" ? "audio/mp4" : mime,
      status: response.status,
      range: response.headers.get("content-range"),
      length: response.headers.get("content-length"),
    };
  }
  async profilePhoto(conversationId: string): Promise<Buffer | null> {
    const c = this.store.conversation(conversationId);
    if (c.accountId !== this.accountId)
      throw new HttpError("Неверный аккаунт Instagram");
    const peer = this.threadRecipient(conversationId);
    if (!peer || this.closed) return null;
    const profile = await this.request(
      `${encodeURIComponent(peer.recipient_id)}?fields=profile_pic`,
    );
    const url = trustedInstagramMediaUrl(profile.profile_pic);
    if (!url) return null;
    const response = await (this.opts.fetcher ?? fetch)(url, {
      redirect: "error",
      signal: AbortSignal.any([
        this.controller.signal,
        AbortSignal.timeout(15000),
      ]),
    });
    if (!response.ok || !response.body) return null;
    if (Number(response.headers.get("content-length")) > 2 * 1024 * 1024) {
      await response.body.cancel();
      return null;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response.body as any) {
      size += chunk.length;
      if (size > 2 * 1024 * 1024)
        throw new HttpError("Фото профиля слишком большое");
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }

  private seenRequests = new Map<string, Promise<void>>();

  async markSeen(conversationId: string): Promise<void> {
    const conv = this.store.conversation(conversationId);
    if (conv.accountId !== this.accountId)
      throw new HttpError("Неверный аккаунт Instagram.");
    const existing = this.seenRequests.get(conversationId);
    if (existing) return existing;
    const task = (async () => {
      if (
        this.closed ||
        !this.pageId ||
        this.store.account(this.accountId).state !== "connected"
      )
        throw new HttpError("Instagram не подключён для отметки прочтения.");
      const peer = this.threadRecipient(conversationId);
      if (!peer) throw new HttpError("Получатель Instagram не найден.");
      await this.request(`${encodeURIComponent(this.pageId)}/messages`, {
        recipient: { id: peer.recipient_id },
        sender_action: "mark_seen",
      });
    })();
    this.seenRequests.set(conversationId, task);
    try {
      await task;
    } finally {
      if (this.seenRequests.get(conversationId) === task)
        this.seenRequests.delete(conversationId);
    }
  }

  private threadRecipient(conversationId: string) {
    return this.store.db
      .prepare(
        "SELECT recipient_id FROM instagram_threads WHERE conversation_id=?",
      )
      .get(conversationId) as { recipient_id: string } | undefined;
  }
  private recipient(m: Message) {
    if (this.store.conversation(m.conversationId).accountId !== this.accountId)
      throw new SendFailure("Неверный аккаунт отправки.");
    const peer = this.threadRecipient(m.conversationId);
    if (!peer) throw new SendFailure("Получатель Instagram не найден.");
    return peer.recipient_id;
  }
  private async uploadVideoAttachment(opts: {
    filePath: string;
    size: number;
    fileName: string;
    mime: string;
    messageId?: string;
    reportProgress?: boolean;
  }): Promise<string> {
    const startedAt = Date.now();
    if (opts.size <= 0 || opts.size > MAX_INSTAGRAM_VIDEO_BYTES) {
      throw new SendFailure("Видео превышает лимит Instagram (25 МБ).");
    }
    const boundary = "jorik-" + randomUUID();
    const safeName = opts.fileName.replace(/["\r\n]/g, "_") || "video.mp4";
    const fields = {
      platform: "instagram",
      message: JSON.stringify({
        attachment: { type: "video", payload: { is_reusable: true } },
      }),
    };
    const prefix =
      Object.entries(fields)
        .map(
          ([key, value]) =>
            `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
        )
        .join("") +
      `--${boundary}\r\nContent-Disposition: form-data; name="filedata"; filename="${safeName}"\r\nContent-Type: ${opts.mime}\r\n\r\n`;
    const suffix = `\r\n--${boundary}--\r\n`;
    const file = createReadStream(opts.filePath);
    if (opts.reportProgress && opts.messageId) {
      this.store.reportArchiveProgress(opts.messageId, {
        phase: "uploading",
        percent: 0,
        bytesSent: 0,
        totalBytes: opts.size,
      });
    }
    const reportProgress = this.store.reportArchiveProgress;
    async function* body() {
      yield prefix;
      let bytes = 0;
      for await (const chunk of file) {
        yield chunk;
        bytes += chunk.length;
        if (opts.reportProgress && opts.messageId) {
          reportProgress(opts.messageId, {
            phase: "uploading",
            percent: Math.floor((bytes / opts.size) * 100),
            bytesSent: bytes,
            totalBytes: opts.size,
          });
        }
      }
      yield suffix;
      if (opts.reportProgress && opts.messageId) {
        reportProgress(opts.messageId, { phase: "confirming", percent: null });
      }
    }
    try {
      const response = await (this.opts.fetcher ?? fetch)(
        `https://graph.facebook.com/v25.0/${this.pageId}/message_attachments`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + this.opts.token,
            "Content-Type": "multipart/form-data; boundary=" + boundary,
            "Content-Length": String(
              Buffer.byteLength(prefix) + opts.size + Buffer.byteLength(suffix),
            ),
          },
          body: body(),
          duplex: "half",
          signal: AbortSignal.any([
            this.controller.signal,
            AbortSignal.timeout(180000),
          ]),
        } as unknown as RequestInit,
      );
      let data: any = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok || !data?.attachment_id) {
        const code = data?.error?.code;
        const subcode = data?.error?.error_subcode;
        const graphMessage =
          typeof data?.error?.message === "string"
            ? data.error.message.slice(0, 300)
            : undefined;
        console.warn(
          "instagram_video_upload_rejected",
          JSON.stringify({
            account: this.accountId,
            messageId: opts.messageId,
            size: opts.size,
            mime: opts.mime,
            status: response.status,
            code,
            error_subcode: subcode,
            message: graphMessage,
            elapsedMs: Date.now() - startedAt,
          }),
        );
        throw new SendFailure(
          code || subcode
            ? `Instagram отклонил видео (код ${Number(code) || response.status}${subcode ? `, подкод ${subcode}` : ""}). Сообщение не отправлено.`
            : "Не удалось загрузить видео в Instagram. Сообщение не отправлено.",
        );
      }
      console.info(
        "instagram_video_upload_ok",
        JSON.stringify({
          account: this.accountId,
          messageId: opts.messageId,
          size: opts.size,
          mime: opts.mime,
          elapsedMs: Date.now() - startedAt,
        }),
      );
      return String(data.attachment_id);
    } catch (error) {
      if (error instanceof SendFailure) throw error;
      const errName = error instanceof Error ? error.name : "unknown";
      const errMsg = error instanceof Error ? error.message : String(error);
      console.warn(
        "instagram_video_upload_failed",
        JSON.stringify({
          account: this.accountId,
          messageId: opts.messageId,
          size: opts.size,
          mime: opts.mime,
          elapsedMs: Date.now() - startedAt,
          errorName: errName,
          error: errMsg.slice(0, 240),
        }),
      );
      throw new SendFailure(
        errName === "TimeoutError"
          ? "Превышено время ожидания загрузки видео в Instagram. Сообщение не отправлено."
          : "Не удалось загрузить видео в Instagram. Сообщение не отправлено.",
      );
    } finally {
      file.destroy();
    }
  }
  adapter: Adapter = {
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
    normalizeIncoming: new DemoAdapter().normalizeIncoming,
    validateReply: (a, m) => {
      if (a.id !== this.accountId || a.state !== "connected" || !this.pageId)
        throw new SendFailure("Instagram не подключён.");
      this.recipient(m);
      const control = this.store.db
        .prepare(
          "SELECT standby FROM instagram_thread_control WHERE conversation_id=?",
        )
        .get(m.conversationId) as { standby: number } | undefined;
      if (control?.standby)
        throw new SendFailure(
          "Этой перепиской управляет другое приложение Meta. Сообщение доступно для просмотра; для ответа нужно передать управление перепиской в Jorik.",
        );
      if (Buffer.byteLength(m.text, "utf8") > 1000)
        throw new SendFailure("Сократите ответ Instagram до 1000 байт.");
      const last = this.store.db
        .prepare(
          "SELECT MAX(created_at) AS date FROM messages WHERE conversation_id=? AND direction='in'",
        )
        .get(m.conversationId) as { date: string | null };
      if (!last.date || Date.now() - Date.parse(last.date) >= 86400000)
        throw new SendFailure(
          "Прошло больше 24 часов с сообщения клиента. Ответьте в Instagram или дождитесь нового сообщения.",
        );
      if (Date.now() < this.cooldown)
        throw new SendFailure(
          "Meta ограничила запросы. Подождите минуту.",
          false,
          Math.max(1000, this.cooldown - Date.now()),
        );
    },
    send: async (a, m) => {
      this.adapter.validateReply(a, m);
      const rawReplyMid = m.replyToId
        ? this.store.message(m.conversationId, m.replyToId)?.externalId
        : undefined;
      if (m.replyToId && !rawReplyMid)
        throw new SendFailure(
          "Сообщение для ответа больше недоступно в Jorik.",
        );
      const replyMid = rawReplyMid
        ? instagramGraphMessageId(rawReplyMid)
        : undefined;
      let message: unknown = { text: m.text };
      const archive = this.store.db
        .prepare(
          "SELECT entry_id,file,size,source_key FROM archive_jobs WHERE message_id=? AND conversation_id=?",
        )
        .get(m.id, m.conversationId) as
        | {
            entry_id: string;
            file: string;
            size: number;
            source_key: string | null;
          }
        | undefined;
      let usedCachedAttachmentId = false;
      const uploadAndCacheArchiveVideo = async () => {
        if (!archive) throw new SendFailure("Видеофайл архива не найден.");
        let filePath = archive.file;
        let fileSize = archive.size;
        let hasFile = false;
        if (filePath && fileSize > 0) {
          try {
            const st = await fs.stat(filePath);
            if (st.isFile() && st.size > 0) {
              fileSize = st.size;
              hasFile = true;
            }
          } catch {}
        }
        if (!hasFile) {
          if (!this.store.prepareArchiveVideo)
            throw new SendFailure("Подготовка видео архива недоступна.");
          const prepared = await this.store.prepareArchiveVideo(
            archive.entry_id,
            archive.source_key ?? undefined,
          );
          filePath = prepared.file;
          fileSize = prepared.size;
          this.store.db
            .prepare(
              "UPDATE archive_jobs SET file=?,size=?,duration=?,width=?,height=? WHERE message_id=? AND conversation_id=?",
            )
            .run(
              prepared.file,
              prepared.size,
              prepared.duration,
              prepared.width,
              prepared.height,
              m.id,
              m.conversationId,
            );
        }
        const attachmentId = await this.uploadVideoAttachment({
          filePath,
          size: fileSize,
          fileName: "review.mp4",
          mime: "video/mp4",
          messageId: m.id,
          reportProgress: true,
        });
        if (archive.source_key && this.pageId) {
          this.store.db
            .prepare(
              "INSERT INTO instagram_video_attachments(sha256,page_id,attachment_id,created_at) VALUES(?,?,?,?) ON CONFLICT(sha256,page_id) DO UPDATE SET attachment_id=excluded.attachment_id,created_at=excluded.created_at",
            )
            .run(archive.source_key, this.pageId, attachmentId, Date.now());
        }
        return attachmentId;
      };
      if (archive) {
        let attachmentId: string | undefined;
        if (archive.source_key && this.pageId) {
          const cached = this.store.db
            .prepare(
              "SELECT attachment_id FROM instagram_video_attachments WHERE sha256=? AND page_id=?",
            )
            .get(archive.source_key, this.pageId) as
            | { attachment_id: string }
            | undefined;
          if (cached?.attachment_id) {
            attachmentId = cached.attachment_id;
            usedCachedAttachmentId = true;
            console.info(
              "cache_hit_attachment_id",
              JSON.stringify({
                stage: "send",
                account: this.accountId,
                pageId: this.pageId,
                sha256: archive.source_key,
                messageId: m.id,
              }),
            );
          }
        }
        if (!attachmentId) {
          attachmentId = await uploadAndCacheArchiveVideo();
        }
        message = {
          attachment: {
            type: "video",
            payload: { attachment_id: attachmentId },
          },
        };
      }
      if (m.attachments.length && !archive) {
        const att = m.attachments[0];
        const id = att.url.split("/").at(-1);
        if (att.kind === "video" && att.url.startsWith("/api/video-uploads/")) {
          if (m.text)
            throw new SendFailure(
              "В Instagram отправьте видео и текст отдельными сообщениями.",
            );
          const videoRow = this.store.db
            .prepare(
              "SELECT name,mime,file_path,size FROM video_uploads WHERE id=? AND conversation_id=?",
            )
            .get(id, m.conversationId) as
            | { name: string; mime: string; file_path: string; size: number }
            | undefined;
          if (!videoRow) throw new SendFailure("Видеофайл не найден.");
          const attachmentId = await this.uploadVideoAttachment({
            filePath: videoRow.file_path,
            size: videoRow.size,
            fileName: videoRow.name,
            mime: videoRow.mime,
            messageId: m.id,
            reportProgress: false,
          });
          message = {
            attachment: {
              type: "video",
              payload: { attachment_id: attachmentId },
            },
          };
        } else {
          if (m.text)
            throw new SendFailure(
              "В Instagram отправьте фото и текст отдельными сообщениями.",
            );
          const upload = this.store.db
            .prepare(
              "SELECT name,mime,bytes FROM uploads WHERE id=? AND conversation_id=?",
            )
            .get(id, m.conversationId) as
            { name: string; mime: string; bytes: Buffer } | undefined;
          if (!upload) throw new SendFailure("Файл не найден.");
          const form = new FormData();
          form.set("platform", "instagram");
          form.set(
            "message",
            JSON.stringify({
              attachment: { type: "image", payload: { is_reusable: true } },
            }),
          );
          form.set(
            "filedata",
            new Blob([new Uint8Array(upload.bytes)], { type: upload.mime }),
            upload.name,
          );
          const uploaded = await this.request(
            `${this.pageId}/message_attachments`,
            form,
            { timeoutMs: 60000, ambiguousOnError: false },
          );
          if (!uploaded.attachment_id)
            throw new SendFailure("Instagram не подтвердил загрузку файла.");
          message = {
            attachment: {
              type: "image",
              payload: { attachment_id: uploaded.attachment_id },
            },
          };
        }
      }
      const sendMessagePayload = async (msgPayload: unknown) => {
        const body = {
          recipient: { id: this.recipient(m) },
          messaging_type: "RESPONSE",
          message: msgPayload,
        };
        if (replyMid) {
          try {
            return await this.request(`${this.pageId}/messages`, {
              ...body,
              reply_to: { mid: replyMid },
            });
          } catch (error) {
            const graphErr = error as {
              graphCode?: number;
              graphSubcode?: number;
              graphMessage?: string;
            };
            if (graphErr.graphCode !== 100) throw error;
            console.warn(
              "Instagram reply_to rejected with code 100; retrying without reply_to",
              JSON.stringify({
                account: this.accountId,
                messageId: m.id,
                code: graphErr.graphCode,
                error_subcode: graphErr.graphSubcode,
                message: graphErr.graphMessage,
              }),
            );
            const retried = await this.request(`${this.pageId}/messages`, body);
            // Do not keep a fake quote in Jorik when Meta delivered the message without reply_to.
            this.store.db
              .prepare(
                "UPDATE messages SET reply_to_id=NULL,reply_to_external_id=NULL,reply_snapshot=NULL WHERE id=?",
              )
              .run(m.id);
            return retried;
          }
        }
        return await this.request(`${this.pageId}/messages`, body);
      };

      let result: any;
      try {
        result = await sendMessagePayload(message);
      } catch (error) {
        const graphErr = error as {
          graphCode?: number;
          graphSubcode?: number;
          graphMessage?: string;
        };
        const isAuthOrWindowError =
          graphErr.graphCode === 190 ||
          graphErr.graphCode === 10 ||
          graphErr.graphSubcode === 2534022;
        const isStaleAttachment =
          usedCachedAttachmentId &&
          Boolean(archive?.source_key && this.pageId) &&
          !isAuthOrWindowError &&
          (graphErr.graphCode === 100 ||
            /attachment|media|expired|invalid/i.test(
              graphErr.graphMessage || "",
            ));
        if (!isStaleAttachment) throw error;
        console.warn(
          "instagram_attachment_id_stale_retry",
          JSON.stringify({
            account: this.accountId,
            pageId: this.pageId,
            sha256: archive!.source_key,
            code: graphErr.graphCode,
            error_subcode: graphErr.graphSubcode,
          }),
        );
        this.store.db
          .prepare(
            "DELETE FROM instagram_video_attachments WHERE sha256=? AND page_id=?",
          )
          .run(archive!.source_key, this.pageId);
        const freshAttachmentId = await uploadAndCacheArchiveVideo();
        result = await sendMessagePayload({
          attachment: {
            type: "video",
            payload: { attachment_id: freshAttachmentId },
          },
        });
      }
      if (!result.message_id)
        throw new SendFailure(
          "Meta не подтвердила отправку. Проверьте сообщение в Instagram.",
          true,
        );
      return { externalId: result.message_id };
    },
  };
  async close() {
    this.closed = true;
    this.store.unregisterAdapter(this.accountId, this.adapter);
    clearTimeout(this.timer);
    this.controller.abort();
    await this.running?.catch(() => {});
    await this.archiveRunning?.catch(() => {});
  }
}
