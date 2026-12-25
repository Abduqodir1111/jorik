import { api, readJson } from "./api";
import { videoIntent, confirmVideoIntent } from "./video-intents";
import { useEffect, useRef, useState } from "react";
import {
  Search,
  X,
  Folder,
  Video,
  Send,
  RefreshCw,
  Download,
  Loader,
  ChevronRight,
} from "lucide-react";
import type { ArchiveEntry, ArchiveJob, ArchiveBook } from "../shared/archive";
import "./archive-search.css";
import ArchiveBrowser from "./ArchiveBrowser";
import {
  archiveContainsTitle,
  normalizeArchiveQuery,
} from "../shared/archive-query";
function request<T>(url: string, body?: unknown, signal?: AbortSignal) {
  return api<T>(
    "/archive" + url,
    body === undefined ? "GET" : "POST",
    body,
    signal,
  );
}
export default function ArchiveSearch({
  open,
  mode = "all",
  onClose,
  conversationId,
  chatName,
  onVideoJob,
  sendingEntries = [],
}: {
  open: boolean;
  mode?: "all" | "videos";
  onClose: () => void;
  conversationId?: string;
  chatName?: string;
  onVideoJob: (job: ArchiveJob) => void;
  sendingEntries?: string[];
}) {
  const videosOnly = mode === "videos";
  const [q, setQ] = useState(""),
    [entries, setEntries] = useState<ArchiveEntry[]>([]),
    [books, setBooks] = useState<ArchiveBook[]>([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [status, setStatus] = useState<{
    indexing: boolean;
    updatedAt: string | null;
    error: string | null;
    count: number;
    enabled: boolean;
    sharingConfigured: boolean;
  } | null>(null);
  const [entryType, setEntryType] = useState("all");
  const effectiveType = videosOnly ? "video" : entryType;
  const [entrySource, setEntrySource] = useState("ALL");
  const [limit, setLimit] = useState(15);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const catalogRequest = useRef<AbortController | null>(null);
  const currentQuery = useRef(q);
  currentQuery.current = q;
  const [bookQuery, setBookQuery] = useState(""),
    [formats, setFormats] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const [downloadingBook, setDownloadingBook] = useState<string | null>(null);
  const downloadLock = useRef(false);
  const [reindexing, setReindexing] = useState(false);
  const reindexLock = useRef(false);
  const active = open;
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [closing, setClosing] = useState(false);
  const [preview, setPreview] = useState<ArchiveEntry | null>(null);
  useEffect(() => {
    const element = dialog.current;
    if (open) {
      setClosing(false);
      if (!element?.open) element?.showModal();
      input.current?.focus({ preventScroll: true });
      const raf = requestAnimationFrame(() => {
        input.current?.focus({ preventScroll: true });
      });
      return () => {
        cancelAnimationFrame(raf);
      };
    } else {
      element?.close();
      setPreview(null);
      setClosing(false);
    }
    return () => {
      element?.close();
    };
  }, [open, mode]);
  useEffect(() => {
    setLimit(15);
    setEntries([]);
    setBooks([]);
    setBookQuery("");
    setCatalogError("");
  }, [mode]);
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(onClose, 180);
    return () => clearTimeout(timer);
  }, [closing, onClose]);
  function close() {
    if (open && !closing) setClosing(true);
  }

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const load = () =>
      request<typeof status>("/status", undefined, controller.signal)
        .then(setStatus)
        .catch(() => {});
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [active]);
  useEffect(() => {
    catalogRequest.current?.abort();
    catalogRequest.current = null;
    setCatalogLoading(false);
    setCatalogError("");
    setBookQuery("");
    if (!active) return;
    const controller = new AbortController();
    setError("");
    setBooks([]);
    setEntries([]);
    if (q.trim().length < 2) {
      setLoading(false);
      return () => controller.abort();
    }
    setLoading(true);
    const timer = setTimeout(() => {
      void request<ArchiveEntry[]>(
        "/search?" +
          new URLSearchParams({
            q: q.trim(),
            type: effectiveType,
            source: entrySource,
            limit: String(limit),
          }),
        undefined,
        controller.signal,
      )
        .then(async (matches) => {
          if (controller.signal.aborted) return;
          const visible = videosOnly
            ? matches.filter((m) => m.type === "video")
            : matches;
          setEntries(visible);
          if (
            !videosOnly &&
            effectiveType !== "video" &&
            entrySource === "ALL" &&
            status?.updatedAt &&
            !archiveContainsTitle(visible, q)
          ) {
            await new Promise((resolve) => setTimeout(resolve, 400));
            if (!controller.signal.aborted) void findBooks(q);
          }
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, active, status?.updatedAt, effectiveType, videosOnly, entrySource, limit]);
  async function send(entry: ArchiveEntry) {
    if (!conversationId || lock.current) return;
    lock.current = true;
    setSending(true);
    setError("");
    const intent = videoIntent(entry.id, conversationId);
    const optimistic: ArchiveJob = {
      id: intent.key,
      clientKey: intent.key,
      conversationId: intent.conversation,
      entryId: entry.id,
      name: entry.name,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      state: "preparing",
      phase: "waiting",
      percent: null,
      error: null,
      messageId: null,
      local: true,
    };
    onVideoJob(optimistic);
    try {
      const accepted = await request<ArchiveJob>(
        "/send-video",
        {
          id: intent.entry,
          conversationId: intent.conversation,
          idempotencyKey: intent.key,
        },
        AbortSignal.timeout(20000),
      );
      onVideoJob(accepted);
      confirmVideoIntent(intent.key);
      onClose();
    } catch (e) {
      const uncertain = !(
        e instanceof Error &&
        "status" in e &&
        e.status !== 0
      );
      setError(e instanceof Error ? e.message : "Не удалось отправить видео");
      onVideoJob({
        ...optimistic,
        state: uncertain ? "unknown" : "error",
        phase: uncertain ? "unknown" : "error",
        updatedAt: Date.now(),
        error:
          (e instanceof Error ? e.message : "Ошибка отправки") +
          " При повторе используйте то же видео: повторный запрос не создаёт новую отправку.",
      });
    } finally {
      lock.current = false;
      setSending(false);
    }
  }
  async function findBooks(query = q) {
    const clean = normalizeArchiveQuery(query);
    if (clean.length < 2 || catalogRequest.current) return;
    const controller = new AbortController();
    catalogRequest.current = controller;
    setBookQuery("");
    setBooks([]);
    setCatalogLoading(true);
    setCatalogError("");
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 30000);
    const current = () =>
      catalogRequest.current === controller &&
      normalizeArchiveQuery(currentQuery.current) === clean;
    try {
      const result = await request<ArchiveBook[]>(
        "/flibusta/search?q=" + encodeURIComponent(clean),
        undefined,
        controller.signal,
      );
      if (current() && !controller.signal.aborted) {
        setBooks(result);
        setBookQuery(clean);
      }
    } catch (e) {
      if (current() && (!controller.signal.aborted || timedOut))
        setCatalogError(
          timedOut
            ? "Каталог не ответил вовремя. Повторите поиск."
            : e instanceof Error
              ? e.message
              : "Каталог недоступен. Повторите поиск.",
        );
    } finally {
      clearTimeout(timer);
      if (current()) {
        catalogRequest.current = null;
        setCatalogLoading(false);
      }
    }
  }
  useEffect(() => () => catalogRequest.current?.abort(), []);
  const busy = sending;
  return (
    <>
      <dialog
        ref={dialog}
        id="archive-search-drawer"
        className={"archive-drawer" + (closing ? " is-closing" : "")}
        aria-label={videosOnly ? "Поиск видеообзоров" : "Поиск по архиву"}
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            close();
        }}
      >
        <section
          className="archive-search archive-drawer-content"
          aria-label={videosOnly ? "Поиск видеообзоров" : "Поиск по архиву"}
        >
          <header>
            <div>
              <b>{videosOnly ? "Поиск видеообзоров" : "Поиск по архиву"}</b>
              <small>
                {videosOnly
                  ? "Только видеофайлы из архива"
                  : "Книги, манга и видеообзоры"}
              </small>
            </div>
            <button aria-label="Закрыть поиск" onClick={close}>
              <X size={18} />
            </button>
          </header>
          <label className="archive-input">
            <Search size={18} />
            <input
              ref={input}
              aria-label={
                videosOnly ? "Название видеообзора" : "Название в архиве"
              }
              placeholder={
                videosOnly
                  ? "Название видеообзора…"
                  : "Название книги или обзора…"
              }
              value={q}
              onChange={(e) => {
                catalogRequest.current?.abort();
                catalogRequest.current = null;
                setCatalogLoading(false);
                setCatalogError("");
                setLimit(15);
                setQ(e.target.value);
                setBookQuery("");
              }}
            />
            {q && (
              <button
                type="button"
                aria-label="Очистить поиск"
                onClick={() => {
                  catalogRequest.current?.abort();
                  catalogRequest.current = null;
                  setCatalogLoading(false);
                  setCatalogError("");
                  setQ("");
                  setBooks([]);
                  setBookQuery("");
                  input.current?.focus();
                }}
              >
                <X size={16} />
              </button>
            )}
          </label>
          <div className="archive-status">
            {status?.indexing
              ? "Обновляем индекс…"
              : status?.error ||
                (!status?.enabled
                  ? "Архив не подключён"
                  : status.updatedAt
                    ? `В архиве: ${status.count.toLocaleString("ru-RU")}`
                    : "Подготавливаем индекс…")}
            <button
              title="Обновить индекс"
              aria-label="Обновить индекс"
              disabled={!status?.enabled || status.indexing || reindexing}
              onClick={() => {
                if (reindexLock.current) return;
                reindexLock.current = true;
                setReindexing(true);
                void request("/reindex", {})
                  .then(() =>
                    setStatus((s) => (s ? { ...s, indexing: true } : s)),
                  )
                  .catch((e) => setError(e.message))
                  .finally(() => {
                    reindexLock.current = false;
                    setReindexing(false);
                  });
              }}
            >
              <RefreshCw size={14} />
            </button>
          </div>
          <div className="archive-filters">
            {!videosOnly && (
              <label>
                Тип
                <select
                  value={entryType}
                  onChange={(event) => {
                    setEntryType(event.target.value);
                    setLimit(15);
                  }}
                >
                  <option value="all">Все</option>
                  <option value="folder">Папки</option>
                  <option value="video">Видео</option>
                </select>
              </label>
            )}
            <label>
              Магазин
              <select
                value={entrySource}
                onChange={(event) => {
                  setEntrySource(event.target.value);
                  setLimit(15);
                }}
              >
                <option value="ALL">Все</option>
                <option value="Storebooks">STOREBOOKS</option>
                <option value="Mangastore">MANGASTORE</option>
              </select>
            </label>
          </div>
          {conversationId && (
            <small className="archive-target">Отправка в: {chatName}</small>
          )}
          {error && (
            <p className="archive-error" role="alert">
              {error}
            </p>
          )}
          <div
            className="archive-results"
            aria-busy={loading || catalogLoading}
          >
            {q.trim().length < 2 && !loading && !error && (
              <p className="archive-hint">
                Введите минимум 2 символа для поиска.
              </p>
            )}
            {(loading || catalogLoading) && (
              <p className="archive-hint">
                <Loader size={16} /> Ищем…
              </p>
            )}
            {entries.length > 0 && (
              <div className="archive-entry-list" role="list">
                {entries.map((e) => {
                  const sourceKey = e.source.toLowerCase();
                  const label =
                    e.type === "video"
                      ? e.name.replace(/\.(mp4|mov)$/i, "")
                      : e.name;
                  return (
                    <div
                      key={e.id}
                      role="listitem"
                      className={"archive-entry-row " + sourceKey}
                    >
                      <button
                        type="button"
                        className="archive-entry-open"
                        onClick={() => setPreview(e)}
                      >
                        <span
                          className={"archive-source-dot " + sourceKey}
                          aria-label={e.source}
                          title={e.source.toUpperCase()}
                        />
                        {e.type === "folder" ? (
                          <Folder size={17} className="archive-entry-icon" />
                        ) : (
                          <Video size={17} className="archive-entry-icon" />
                        )}
                        <span className="archive-entry-text">
                          <span className="archive-entry-name">{label}</span>
                          {e.type === "video" && e.folder && (
                            <span className="archive-entry-path">
                              {e.folder}
                            </span>
                          )}
                        </span>
                        <ChevronRight
                          size={16}
                          className="archive-entry-chevron"
                          aria-hidden="true"
                        />
                      </button>
                      {e.type === "video" && conversationId && (
                        <button
                          type="button"
                          className="archive-entry-send"
                          title="Отправить видео в чат"
                          aria-label={`Отправить ${label} в чат`}
                          disabled={busy || sendingEntries.includes(e.id)}
                          onClick={() => void send(e)}
                        >
                          <Send size={15} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {!loading && entries.length >= 15 && (
              <p className="archive-hint" role="status">
                Показаны первые {entries.length} результатов. Уточните название,
                чтобы найти остальные.
              </p>
            )}
            {!loading && entries.length === limit && limit < 1000 && (
              <button
                onClick={() => setLimit((value) => Math.min(1000, value + 15))}
              >
                Показать ещё
              </button>
            )}
            {!loading && q.trim().length >= 2 && !entries.length && (
              <p className="archive-hint">
                {videosOnly
                  ? "Видеообзоры по этому запросу не найдены."
                  : "В локальном архиве совпадений нет."}
              </p>
            )}
            {!videosOnly && q.trim().length >= 2 && (
              <button
                className="archive-catalog"
                disabled={catalogLoading}
                onClick={() => void findBooks()}
              >
                {catalogError
                  ? "Повторить поиск во Флибусте"
                  : "Найти во Флибусте"}
              </button>
            )}
            {!videosOnly && catalogError && (
              <p className="archive-error" role="alert">
                {catalogError}
              </p>
            )}
            {!videosOnly &&
              bookQuery === normalizeArchiveQuery(q) &&
              books.map((b, i) => {
                const bookKey = b.id + ":" + i;
                const isDownloading = downloadingBook === bookKey;
                const format =
                  b.formats.find((f) => f.downloadPath === formats[b.id]) ||
                  b.formats[0];
                return (
                  <article key={bookKey}>
                    <b>{b.title}</b>
                    <small>{b.author}</small>
                    <div className="archive-actions">
                      <select
                        aria-label={"Формат: " + b.title}
                        value={format.downloadPath}
                        onChange={(e) =>
                          setFormats((s) => ({
                            ...s,
                            [b.id]: e.target.value,
                          }))
                        }
                      >
                        {b.formats.map((f) => (
                          <option key={f.downloadPath} value={f.downloadPath}>
                            {f.ext.toUpperCase()}
                          </option>
                        ))}
                      </select>
                      <a
                        href={
                          "/api/archive/flibusta/download?path=" +
                          encodeURIComponent(format.downloadPath) +
                          "&title=" +
                          encodeURIComponent(
                            [b.author, b.title].filter(Boolean).join(" - "),
                          )
                        }
                        download
                        aria-disabled={downloadingBook !== null}
                        onClick={async (event) => {
                          event.preventDefault();
                          if (downloadLock.current) return;
                          downloadLock.current = true;
                          setDownloadingBook(bookKey);
                          setCatalogError("");
                          const link = event.currentTarget;
                          try {
                            const response = await fetch(link.href, {
                              signal: AbortSignal.timeout(60000),
                            });
                            if (!response.ok) await readJson(response);
                            const content = await response.blob();
                            const objectUrl = URL.createObjectURL(content);
                            const download = document.createElement("a");
                            download.href = objectUrl;
                            download.download =
                              [b.author, b.title].filter(Boolean).join(" - ") +
                              "." +
                              format.ext.toLowerCase();
                            download.click();
                            setTimeout(
                              () => URL.revokeObjectURL(objectUrl),
                              1000,
                            );
                          } catch (error) {
                            setCatalogError(
                              error instanceof Error
                                ? error.message
                                : "Не удалось скачать книгу",
                            );
                          } finally {
                            downloadLock.current = false;
                            setDownloadingBook(null);
                          }
                        }}
                      >
                        {isDownloading ? (
                          <>
                            <Loader size={14} /> Скачиваем…
                          </>
                        ) : (
                          <>
                            <Download size={14} /> Скачать
                          </>
                        )}
                      </a>
                    </div>
                  </article>
                );
              })}
            {!loading &&
              bookQuery === normalizeArchiveQuery(q) &&
              !books.length &&
              bookQuery && (
                <p className="archive-hint">
                  Каталог не вернул книг с доступными форматами.
                </p>
              )}
          </div>
        </section>
      </dialog>
      {preview && (
        <ArchiveBrowser
          key={preview.id}
          entry={preview}
          chatName={chatName}
          canSend={!!conversationId}
          busy={busy || (!!preview && sendingEntries.includes(preview.id))}
          sendStatus=""
          onSend={() => void send(preview)}
          sharingConfigured={!!status?.sharingConfigured}
          onClose={() => setPreview(null)}
        />
      )}
    </>
  );
}
