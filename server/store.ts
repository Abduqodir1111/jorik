import { HttpError } from "./http-error.js";
import {
  instagramMessageKey,
  reconcileInstagramMessage,
} from "./instagram-message-key.js";
import type { ArchiveJob, ArchiveProgress } from "../shared/archive.js";
import { randomUUID } from "node:crypto";
import type { IncomingNotification } from "./push.js";
import type { DB } from "./db.js";
import type { Account, Conversation, Message } from "../shared/types.js";
import {
  adapterFor,
  SendFailure,
  type IncomingEvent,
  type Adapter,
} from "./adapters.js";
const conversationSelect = `SELECT c.id,c.account_id AS accountId,c.external_id AS externalId,c.name,c.username,c.stage,c.unread,(c.unread>0) AS needsReply,c.updated_at AS updatedAt,c.draft,c.draft_version AS draftVersion,c.deleted_at AS deletedAt,c.pinned_at AS pinnedAt,(SELECT cr.note FROM customer_refusals cr WHERE cr.conversation_id=c.id ORDER BY cr.created_at DESC LIMIT 1) AS refusalNote,(SELECT MAX(created_at) FROM messages WHERE conversation_id=c.id AND direction='in') AS lastIncomingAt,COALESCE((SELECT text FROM messages WHERE conversation_id=c.id AND deleted_at IS NULL ORDER BY created_at DESC,rowid DESC LIMIT 1),'') AS preview,(SELECT CASE WHEN pp.bytes IS NOT NULL THEN -1 ELSE pp.checked_at END FROM profile_photos pp WHERE pp.conversation_id=c.id) AS avatarCheckedAt FROM conversations c`;
export class Store {
  constructor(
    public db: DB,
    private readonly onChanged: () => void = () => {},
    private readonly onIncoming: (
      event?: IncomingNotification,
    ) => void = () => {},
  ) {}
  private notifications: (() => void)[] | undefined;
  private afterCommit(effect: () => void) {
    if (this.notifications) this.notifications.push(effect);
    else effect();
  }
  changed = () => this.afterCommit(this.onChanged);
  notifyIncoming = (event?: IncomingNotification) =>
    this.afterCommit(() => this.onIncoming(event));
  transaction<T>(write: () => T): T {
    const parent = this.notifications;
    const effects: (() => void)[] = [];
    this.notifications = effects;
    let result: T;
    try {
      result = this.db.transaction(write)();
    } finally {
      this.notifications = parent;
    }
    if (parent) parent.push(...effects);
    else
      for (const effect of effects) {
        try {
          effect();
        } catch {
          console.warn("Committed notification failed");
        }
      }
    return result;
  }
  queueChanged: () => void = () => {};
  prepareArchiveVideo?: (
    entryId: string,
    expectedKey?: string | null,
  ) => Promise<import("./archive-video.js").PreparedVideo>;
  archiveJobChanged: (job: ArchiveJob) => void = () => {};
  reportArchiveProgress: (
    messageId: string,
    progress: ArchiveProgress,
  ) => void = () => {};
  ordersChanged: () => void = () => this.changed();
  messageDeleted: (id: string, conversationId: string) => void = () =>
    this.changed();
  messageUpdated: (message: Message) => void = () => this.changed();
  publishMessage(id: string, conversationId: string) {
    const message = this.message(conversationId, id);
    if (message) this.messageUpdated(message);
  }
  private readonly adapters = new Map<string, Adapter>();
  registerAdapter(accountId: string, adapter: Adapter) {
    this.adapters.set(accountId, adapter);
  }
  unregisterAdapter(accountId: string, adapter: Adapter) {
    if (this.adapters.get(accountId) === adapter)
      this.adapters.delete(accountId);
  }
  resolveAdapter: (account: Account) => Adapter = (account) =>
    (account.mode === "real" && this.adapters.get(account.id)) ||
    adapterFor(account);
  accounts(): Account[] {
    return (
      this.db
        .prepare("SELECT *,last_sync AS lastSync FROM accounts")
        .all() as Account[]
    ).map((a) => ({ ...a, capabilities: this.resolveAdapter(a).capabilities }));
  }
  account(id: string) {
    const a = this.db
      .prepare("SELECT *,last_sync AS lastSync FROM accounts WHERE id=?")
      .get(id) as Account | undefined;
    if (!a)
      throw Object.assign(new HttpError("Аккаунт не найден"), {
        statusCode: 404,
      });
    return { ...a, capabilities: this.resolveAdapter(a).capabilities };
  }
  conversations(): Conversation[] {
    const now = Date.now();
    return (
      this.db
        .prepare(
          conversationSelect +
            " WHERE c.deleted_at IS NULL ORDER BY c.pinned_at DESC,c.updated_at DESC,c.id ASC",
        )
        .all() as (Conversation & { avatarCheckedAt?: number | null })[]
    ).map(({ avatarCheckedAt, ...c }) => ({
      ...c,
      needsReply: c.unread > 0,
      hasRefusal: c.refusalNote !== null && c.refusalNote !== undefined,
      hasAvatar:
        avatarCheckedAt === -1 ||
        !avatarCheckedAt ||
        now - avatarCheckedAt > 1800000,
    }));
  }
  pinConversation(id: string, pinned: boolean): Conversation {
    this.conversation(id);
    const pinnedAt = pinned ? new Date().toISOString() : null;
    this.db
      .prepare("UPDATE conversations SET pinned_at=? WHERE id=?")
      .run(pinnedAt, id);
    this.changed();
    return this.conversation(id);
  }
  conversation(id: string) {
    const row = this.db.prepare(conversationSelect + " WHERE c.id=?").get(id) as
      | (Conversation & { avatarCheckedAt?: number | null })
      | undefined;
    if (!row)
      throw Object.assign(new HttpError("Диалог не найден"), {
        statusCode: 404,
      });
    const { avatarCheckedAt, ...c } = row;
    return {
      ...c,
      needsReply: c.unread > 0,
      hasRefusal: c.refusalNote !== null && c.refusalNote !== undefined,
      hasAvatar:
        avatarCheckedAt === -1 ||
        !avatarCheckedAt ||
        Date.now() - avatarCheckedAt > 1800000,
    };
  }
  revealForIncoming(id: string, createdAt: string, live = false) {
    const timestamp = Date.parse(createdAt);
    if (!Number.isFinite(timestamp)) return;
    // Telegram event times have one-second precision. Only live events get
    // this tolerance; replaying old archive pages must not restore a chat.
    const boundary = new Date(timestamp + (live ? 999 : 0)).toISOString();
    this.db
      .prepare(
        "UPDATE conversations SET deleted_at=NULL,visibility_version=visibility_version+1 WHERE id=? AND deleted_at IS NOT NULL AND deleted_at<=?",
      )
      .run(id, boundary);
  }
  message(conversationId: string, messageId: string): Message | undefined {
    return this.readMessages(conversationId, undefined, messageId)[0];
  }
  messages(id: string, page?: { limit: number; before?: string }): Message[] {
    return this.readMessages(id, page);
  }
  private readMessages(
    id: string,
    page?: { limit: number; before?: string },
    messageId?: string,
  ): Message[] {
    const cursor = page?.before
      ? (this.db
          .prepare(
            "SELECT created_at,rowid FROM messages WHERE id=? AND conversation_id=?",
          )
          .get(page.before, id) as
          { created_at: string; rowid: number } | undefined)
      : undefined;
    if (page?.before && !cursor)
      throw new HttpError("Граница истории не найдена");
    const select =
      "SELECT id,conversation_id AS conversationId,external_id AS externalId,direction,text,status,created_at AS createdAt,error,attachments,edited_at AS editedAt,reactions,reply_to_id AS replyToId,read_at AS readAt,reply_to_external_id AS replyExternalId,reply_to_snapshot AS replySnapshot FROM messages WHERE conversation_id=? AND deleted_at IS NULL";
    const rows = (
      messageId
        ? this.db.prepare(select + " AND id=?").all(id, messageId)
        : page
          ? this.db
              .prepare(
                select +
                  (cursor
                    ? " AND (created_at<? OR (created_at=? AND rowid<?))"
                    : "") +
                  " ORDER BY created_at DESC,rowid DESC LIMIT ?",
              )
              .all(
                id,
                ...(cursor
                  ? [cursor.created_at, cursor.created_at, cursor.rowid]
                  : []),
                page.limit,
              )
              .reverse()
          : this.db.prepare(select + " ORDER BY created_at,rowid").all(id)
    ) as (Omit<Message, "attachments"> & {
      attachments: string;
      reactions: string;
      replyExternalId: string | null;
      replySnapshot: string | null;
    })[];
    const context = this.db
      .prepare(
        "SELECT c.name,c.username,a.name AS account_name,a.platform FROM conversations c JOIN accounts a ON a.id=c.account_id WHERE c.id=?",
      )
      .get(id) as
      | {
          name: string;
          username: string;
          account_name: string;
          platform: string;
        }
      | undefined;
    const canonical = (mid: string) =>
      context?.platform === "instagram" ? instagramMessageKey(mid) : mid;
    const byId = new Map(rows.map((m) => [m.id, m]));
    const byExternal = new Map(
      rows
        .filter((m) => m.externalId)
        .map((m) => [canonical(m.externalId!), m]),
    );
    return rows.map(({ replyExternalId, replySnapshot, ...m }) => {
      let target =
        (m.replyToId ? byId.get(m.replyToId) : undefined) ||
        (replyExternalId
          ? byExternal.get(canonical(replyExternalId))
          : undefined);
      if (!target && (page || messageId) && (m.replyToId || replyExternalId)) {
        target = this.db
          .prepare(
            select + " AND (id=? OR external_id=? OR instagram_key=?) LIMIT 1",
          )
          .get(
            id,
            m.replyToId || "",
            replyExternalId || "",
            replyExternalId ? canonical(replyExternalId) : "",
          ) as typeof target;
      }
      let snapshot: Message["reply_to"];
      if (replySnapshot) {
        try {
          snapshot = JSON.parse(replySnapshot);
        } catch {
          /* A damaged snapshot must not break history. */
        }
      }
      const reply = target
        ? {
            sender_name:
              target.direction === "out"
                ? context?.account_name || "Вы"
                : context?.username
                  ? `@${context.username.replace(/^@/, "")}`
                  : context?.name || "Клиент",
            text: snapshot?.text || target.text,
            message_id: target.externalId || undefined,
          }
        : snapshot ||
          (replyExternalId || m.replyToId
            ? {
                sender_name: "Сообщение недоступно",
                text: "Исходное сообщение не загружено или удалено",
                message_id: replyExternalId || undefined,
              }
            : undefined);
      return {
        ...m,
        replyToId: target?.id || m.replyToId,
        attachments: JSON.parse(m.attachments),
        reactions: JSON.parse(m.reactions),
        ...(reply ? { reply_to: reply } : {}),
      };
    });
  }

  incoming(accountId: string, event: IncomingEvent) {
    const a = this.account(accountId);
    const e = this.resolveAdapter(a).normalizeIncoming(event);
    let notification: IncomingNotification | undefined;
    const result = this.db.transaction(() => {
      let c = this.db
        .prepare(
          "SELECT id FROM conversations WHERE account_id=? AND external_id=?",
        )
        .get(accountId, e.externalConversationId) as { id: string } | undefined;
      const now = new Date().toISOString();
      if (!c) {
        c = { id: randomUUID() };
        this.db
          .prepare(
            "INSERT INTO conversations(id,account_id,external_id,name,username,updated_at) VALUES(?,?,?,?,?,?)",
          )
          .run(
            c.id,
            accountId,
            e.externalConversationId,
            e.name,
            e.username,
            now,
          );
      }
      const messageId = randomUUID();
      const r = this.db
        .prepare(
          "INSERT OR IGNORE INTO messages(id,conversation_id,external_id,direction,text,status,created_at) VALUES(?,?,?,'in',?,'sent',?)",
        )
        .run(messageId, c.id, e.externalMessageId, e.text, now);
      if (r.changes) {
        this.revealForIncoming(c.id, now);
        notification = { conversationId: c.id, messageId };
        this.db
          .prepare(
            "UPDATE conversations SET unread=unread+1,updated_at=? WHERE id=?",
          )
          .run(now, c.id);
        this.db
          .prepare("UPDATE accounts SET last_sync=? WHERE id=?")
          .run(now, accountId);
      }
      return c.id;
    })();
    if (notification) this.notifyIncoming(notification);
    this.changed();
    return result;
  }
  enqueue(
    id: string,
    text: string,
    key: string,
    options: {
      replyToId?: string;
      uploadId?: string;
      videoUploadId?: string;
      archiveJobId?: string;
      preserveDraft?: boolean;
    } = {},
  ) {
    const c = this.conversation(id);
    if (c.deletedAt)
      throw Object.assign(
        new HttpError("Сначала восстановите удалённый диалог в настройках."),
        { statusCode: 409 },
      );
    return this.db.transaction(() => {
      const existing = this.db
        .prepare(
          "SELECT message_id,conversation_id FROM outbox WHERE idempotency_key=?",
        )
        .get(key) as
        { message_id: string; conversation_id: string } | undefined;
      if (existing) {
        if (existing.conversation_id !== id)
          throw new HttpError("Ключ отправки уже используется");
        return existing.message_id;
      }
      if (
        options.replyToId &&
        !this.db
          .prepare(
            "SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND external_id IS NOT NULL AND deleted_at IS NULL",
          )
          .get(options.replyToId, id)
      )
        throw new HttpError("Сообщение для ответа не найдено в этом диалоге.");
      const upload = options.uploadId
        ? (this.db
            .prepare(
              "SELECT id,name,mime,length(bytes) AS size FROM uploads WHERE id=? AND conversation_id=?",
            )
            .get(options.uploadId, id) as
            | { id: string; name: string; mime: string; size: number }
            | undefined)
        : undefined;
      if (options.uploadId && !upload)
        throw new HttpError("Вложение не принадлежит этому диалогу.");
      const videoUpload = options.videoUploadId
        ? (this.db
            .prepare(
              "SELECT id,name,mime,size,duration FROM video_uploads WHERE id=? AND conversation_id=?",
            )
            .get(options.videoUploadId, id) as
            | {
                id: string;
                name: string;
                mime: string;
                size: number;
                duration: number;
              }
            | undefined)
        : undefined;
      if (options.videoUploadId && !videoUpload)
        throw new HttpError("Видео не принадлежит этому диалогу.");
      const archive = options.archiveJobId
        ? (this.db
            .prepare(
              "SELECT id,size,duration FROM archive_jobs WHERE id=? AND conversation_id=? AND file IS NOT NULL AND state='preparing'",
            )
            .get(options.archiveJobId, id) as
            { id: string; size: number; duration: number } | undefined)
        : undefined;
      if (options.archiveJobId && !archive)
        throw new HttpError("Видео не принадлежит этому диалогу");
      const mid = randomUUID(),
        now = new Date().toISOString();
      this.db
        .prepare(
          "INSERT INTO messages(id,conversation_id,direction,text,status,created_at) VALUES(?,?,'out',?,'queued',?)",
        )
        .run(mid, c.id, text, now);
      this.db
        .prepare("UPDATE messages SET reply_to_id=?,attachments=? WHERE id=?")
        .run(
          options.replyToId || null,
          JSON.stringify(
            archive
              ? [
                  {
                    kind: "video",
                    url: "/api/archive/video/" + archive.id,
                    name: "Видеообзор",
                    mime: "video/mp4",
                    size: archive.size,
                    duration: archive.duration,
                  },
                ]
              : videoUpload
                ? [
                    {
                      kind: "video",
                      url: "/api/video-uploads/" + videoUpload.id,
                      name: videoUpload.name,
                      mime: videoUpload.mime,
                      size: videoUpload.size,
                      ...(videoUpload.duration
                        ? { duration: videoUpload.duration }
                        : {}),
                    },
                  ]
                : upload
                  ? [
                      {
                        kind: "image",
                        url: "/api/uploads/" + upload.id,
                        name: upload.name,
                        mime: upload.mime,
                        size: upload.size,
                      },
                    ]
                  : [],
          ),
          mid,
        );
      this.db
        .prepare(
          "INSERT INTO outbox(id,message_id,conversation_id,idempotency_key,state) VALUES(?,?,?,?,'queued')",
        )
        .run(randomUUID(), mid, c.id, key);
      this.db
        .prepare(
          "UPDATE conversations SET draft=CASE WHEN ? THEN draft ELSE '' END,draft_version=draft_version+CASE WHEN ? THEN 0 ELSE 1 END,draft_key=CASE WHEN ? THEN draft_key ELSE '' END,updated_at=? WHERE id=?",
        )
        .run(
          options.preserveDraft ? 1 : 0,
          options.preserveDraft ? 1 : 0,
          options.preserveDraft ? 1 : 0,
          now,
          id,
        );
      this.changed();
      this.afterCommit(this.queueChanged);
      return mid;
    })();
  }
  busy = false;
  async tick() {
    if (this.busy) return;
    this.busy = true;
    let processed = false;
    try {
      const job = this.db
        .prepare(
          "SELECT * FROM outbox WHERE state='queued' AND available_at<=? ORDER BY rowid LIMIT 1",
        )
        .get(Date.now()) as
        | {
            id: string;
            message_id: string;
            conversation_id: string;
            idempotency_key: string;
          }
        | undefined;
      if (!job) return;
      processed = true;
      const c = this.conversation(job.conversation_id),
        a = this.account(c.accountId),
        adapter = this.resolveAdapter(a),
        m = this.message(c.id, job.message_id)!;
      this.db.transaction(() => {
        this.db
          .prepare("UPDATE outbox SET state='sending' WHERE id=?")
          .run(job.id);
        this.db
          .prepare("UPDATE messages SET status='sending' WHERE id=?")
          .run(m.id);
      })();
      this.changed();
      try {
        adapter.validateReply(a, m);
        const result = await adapter.send(a, m, job.idempotency_key);
        this.db.transaction(() => {
          if (a.platform === "instagram")
            reconcileInstagramMessage(this.db, m.id, c.id, result.externalId);
          // A live Telegram echo may arrive before the RPC response.
          this.db
            .prepare(
              "DELETE FROM messages WHERE conversation_id=? AND external_id=? AND id!=? AND id NOT IN (SELECT message_id FROM outbox)",
            )
            .run(c.id, result.externalId, m.id);
          this.db
            .prepare(
              "UPDATE messages SET status='sent',external_id=?,error=NULL WHERE id=?",
            )
            .run(result.externalId, m.id);
          this.db
            .prepare("UPDATE outbox SET state='sent' WHERE id=?")
            .run(job.id);
        })();
      } catch (e) {
        const err =
          e instanceof SendFailure
            ? e
            : new SendFailure("Не получено подтверждение провайдера", true);
        const state = err.ambiguous
          ? "unknown"
          : err.retryAfterMs
            ? "queued"
            : "error";
        this.db.transaction(() => {
          this.db
            .prepare("UPDATE messages SET status=?,error=? WHERE id=?")
            .run(state, err.message, m.id);
          this.db
            .prepare("UPDATE outbox SET state=?,available_at=? WHERE id=?")
            .run(state, Date.now() + (err.retryAfterMs ?? 0), job.id);
        })();
      }
      const completed = this.db
        .prepare("SELECT status FROM messages WHERE id=?")
        .get(m.id) as { status: string };
      this.reportArchiveProgress(m.id, {
        phase:
          completed.status === "sent"
            ? "complete"
            : completed.status === "unknown"
              ? "unknown"
              : completed.status === "queued"
                ? "queued"
                : "error",
        percent: completed.status === "sent" ? 100 : null,
      });
      this.changed();
    } finally {
      this.busy = false;
      if (processed) this.queueChanged();
    }
  }
}
export function seed(store: Store) {
  if (store.accounts().some((a) => a.mode !== "demo"))
    throw new HttpError("Демо-данные запрещены в реальном режиме");
  const names = [
    [
      "Анна Смирнова",
      "anna.s",
      "Здравствуйте! Подскажите, есть ли в наличии бежевая сумка?",
    ],
    ["Михаил Волков", "m.volkov", "Спасибо! Когда можно забрать заказ?"],
    [
      "София Каримова",
      "sofia.k",
      "Очень понравилась новая коллекция ✨ Можно посмотреть детали?",
    ],
    ["Даниил Петров", "dan.petrov", "Добрый день! Доставляете в Ташкент?"],
    ["Екатерина Ли", "kate.li", "Подскажите, пожалуйста, размеры"],
    ["Александр Ким", "alex.kim", "Можно оформить заказ на подарок?"],
    [
      "Мария Соколова",
      "maria.s",
      "Получила посылку, всё прекрасно! Спасибо 🤍",
    ],
    ["Тимур Рахимов", "timur.r", "Хотел бы уточнить статус моего заказа"],
  ];
  for (let i = 0; i < 4; i++) {
    const a = store.accounts()[i % 4];
    const [name, username, text] = names[i];
    store.incoming(a.id, {
      externalConversationId: String(i % 2),
      externalMessageId: "welcome",
      name,
      username,
      text: "Здравствуйте! Рады знакомству.",
    });
    store.incoming(a.id, {
      externalConversationId: String(i % 2),
      externalMessageId: `question-${i}`,
      name,
      username,
      text,
    });
  }
  // Additional separate dialogs; identical external IDs intentionally exist across accounts.
  for (let i = 4; i < 8; i++) {
    const [name, username, text] = names[i];
    store.incoming(store.accounts()[i % 4].id, {
      externalConversationId: "second",
      externalMessageId: "welcome",
      name,
      username,
      text,
    });
  }
}
