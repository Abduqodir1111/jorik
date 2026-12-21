import { useModalFocus } from "./use-modal-focus";
import { useArchivePdfPages, pdfPagesLabel } from "./useArchivePdfPages";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Download,
  ExternalLink,
  Eye,
  Folder,
  FileText,
  Loader,
  Send,
  Share2,
  Video,
  X,
} from "lucide-react";
import type {
  ArchiveEntry,
  ArchiveFileEntry,
  ArchiveFolderContents,
} from "../shared/archive";

const url = (route: string, id: string, file = "", download = false) =>
  "/api/archive/" +
  route +
  "?" +
  new URLSearchParams({ id, file, ...(download ? { download: "1" } : {}) });
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? (bytes / 1024 / 1024).toFixed(1) + " МБ"
    : Math.max(1, Math.ceil(bytes / 1024)) + " КБ";

export default function ArchiveBrowser({
  entry,
  chatName,
  canSend,
  busy,
  sendStatus,
  sharingConfigured,
  onSend,
  onClose,
}: {
  entry: ArchiveEntry;
  chatName?: string;
  canSend: boolean;
  busy: boolean;
  sendStatus: string;
  sharingConfigured: boolean;
  onSend: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [folder, setFolder] = useState("");
  const [contents, setContents] = useState<ArchiveFolderContents | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [media, setMedia] = useState<ArchiveFileEntry | null>(
    entry.type === "video"
      ? {
          name: entry.name,
          type: "video",
          ext: "",
          relativePath: "",
          sizeBytes: 0,
        }
      : null,
  );
  const { pages: pdfPages, retry: retryPages } = useArchivePdfPages(
    entry.id,
    contents,
    !media,
    dialog,
  );
  const [mediaError, setMediaError] = useState(false);
  const [pdfState, setPdfState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [pdfError, setPdfError] = useState("");
  const [pdfRetry, setPdfRetry] = useState(0);
  const pdfUrl =
    media?.ext === ".pdf"
      ? url("file", entry.id, media.relativePath) + "&preview=1"
      : "";
  useEffect(() => {
    if (!pdfUrl) return;
    const controller = new AbortController();
    let timedOut = false;
    setPdfState("loading");
    setPdfError("");
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 20000);
    void fetch(pdfUrl, {
      signal: controller.signal,
      headers: { Range: "bytes=0-0" },
      cache: "no-store",
    })
      .then(async (response) => {
        const ok =
          response.ok &&
          (response.headers.get("content-type") || "").startsWith(
            "application/pdf",
          );
        await response.body?.cancel();
        if (!ok)
          throw Error(
            response.status === 503
              ? "Сервер занят. Повторите просмотр."
              : "Не удалось открыть PDF. Попробуйте снова или скачайте файл.",
          );
        if (!controller.signal.aborted) setPdfState("ready");
      })
      .catch((error) => {
        if (!controller.signal.aborted || timedOut) {
          setPdfState("error");
          setPdfError(
            timedOut
              ? "PDF не ответил вовремя. Повторите просмотр."
              : error instanceof Error
                ? error.message
                : "Не удалось открыть PDF",
          );
        }
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pdfUrl, pdfRetry]);
  useModalFocus(dialog);
  useEffect(() => {
    if (entry.type !== "folder") return;
    const controller = new AbortController();
    let disposed = false;
    const timer = setTimeout(
      () => controller.abort(new DOMException("Timeout", "TimeoutError")),
      20000,
    );
    setLoading(true);
    setError("");
    if (!offset) setContents(null);
    void fetch(url("folder-contents", entry.id, folder) + "&offset=" + offset, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        if (!(r.headers.get("content-type") || "").includes("application/json"))
          throw Error("Сервер не отвечает. Повторите открытие папки.");
        const data = await r.json();
        if (!r.ok) throw Error(data.error || "Не удалось прочитать папку");
        return data as ArchiveFolderContents;
      })
      .then((data) => {
        if (!controller.signal.aborted)
          setContents((previous) => ({
            ...data,
            items:
              offset && previous
                ? [...previous.items, ...data.items]
                : data.items,
          }));
      })
      .catch((e) => {
        if (!disposed)
          setError(
            controller.signal.aborted
              ? "Сервер долго отвечает. Попробуйте ещё раз."
              : e.message,
          );
      })
      .finally(() => {
        clearTimeout(timer);
        if (!disposed) setLoading(false);
      });
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [entry.id, entry.type, folder, offset, retry]);
  function navigate(next: string) {
    setFolder(next);
    setOffset(0);
    setMedia(null);
    setMediaError(false);
  }
  const preview =
    media ||
    (entry.type === "video"
      ? { name: entry.name, type: "video", relativePath: "" }
      : null);
  return (
    <dialog
      ref={dialog}
      className="archive-browser"
      aria-labelledby="archive-browser-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="archive-browser-card">
        <header className="archive-browser-header">
          <div className="archive-browser-heading">
            <small>{entry.source.toUpperCase()}</small>
            <h2 id="archive-browser-title">
              {preview ? preview.name : "Содержимое папки: " + entry.name}
            </h2>
          </div>
          <div className="archive-browser-corner-actions">
            <button
              type="button"
              className="archive-corner-btn"
              aria-label="Закрыть просмотр архива"
              title="Закрыть"
              onClick={onClose}
            >
              <X size={20} />
            </button>
            <a
              className="archive-corner-btn"
              aria-label={
                sharingConfigured
                  ? folder
                    ? "Поделиться исходной папкой"
                    : "Поделиться ссылкой"
                  : "Общий доступ не настроен"
              }
              title={
                sharingConfigured
                  ? folder
                    ? "Поделиться исходной папкой"
                    : "Поделиться ссылкой"
                  : "Общий доступ не настроен"
              }
              aria-disabled={!sharingConfigured}
              onClick={(event) => {
                if (!sharingConfigured) event.preventDefault();
              }}
              href={"/archive-open.html?id=" + encodeURIComponent(entry.id)}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Share2 size={18} />
            </a>
          </div>
        </header>
        {entry.type === "folder" && (media || folder) && (
          <div className="archive-browser-toolbar">
            <button
              onClick={() =>
                media
                  ? (setMedia(null), setMediaError(false))
                  : navigate(folder.split("/").slice(0, -1).join("/"))
              }
            >
              <ArrowLeft size={16} />
              Назад
            </button>
          </div>
        )}
        <div className="archive-browser-scroll">
          {preview ? (
            <>
              {preview.type === "image" ? (
                <img
                  className="archive-full-image"
                  src={url("file", entry.id, preview.relativePath)}
                  alt={preview.name}
                  onError={() => setMediaError(true)}
                />
              ) : pdfUrl ? (
                <div className="archive-pdf-preview">
                  {pdfState === "loading" && (
                    <p role="status">
                      <Loader size={16} /> Открываем PDF…
                    </p>
                  )}
                  {pdfState === "error" && (
                    <p role="alert" className="archive-browser-error">
                      {pdfError}{" "}
                      <button onClick={() => setPdfRetry((n) => n + 1)}>
                        Повторить просмотр
                      </button>
                    </p>
                  )}
                  {pdfState === "ready" && (
                    <iframe
                      key={pdfUrl}
                      className="archive-pdf-frame"
                      src={pdfUrl + "#toolbar=1&view=FitH"}
                      title={"Предпросмотр PDF: " + preview.name}
                    />
                  )}
                  <p className="archive-browser-note">
                    PDF открывается в просмотрщике браузера. Если документ не
                    отображается, откройте его в новой вкладке.
                  </p>
                  <a href={pdfUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={15} /> Открыть PDF в новой вкладке
                  </a>
                </div>
              ) : !mediaError ? (
                <video
                  key={entry.id + preview.relativePath}
                  className="archive-player"
                  src={url("file", entry.id, preview.relativePath)}
                  controls
                  playsInline
                  preload="metadata"
                  onError={() => setMediaError(true)}
                />
              ) : null}
              {mediaError && (
                <p role="alert" className="archive-browser-error">
                  Не удалось показать файл в браузере. Попробуйте скачать
                  оригинал на устройство.
                </p>
              )}
              {preview.type === "video" && (
                <p className="archive-browser-note">
                  Если исходное видео не воспроизводится в браузере, скачайте
                  оригинал. Просмотр не запускает подготовку видео.
                </p>
              )}
              <div className="archive-browser-toolbar">
                <a href={url("file", entry.id, preview.relativePath, true)}>
                  <Download size={16} />
                  Скачать оригинал
                </a>
                {entry.type === "video" && (
                  <button disabled={!canSend || busy} onClick={onSend}>
                    <Send size={16} />
                    {busy ? "Подготавливаем / отправляем…" : "В чат"}
                  </button>
                )}
              </div>
              {entry.type === "video" && (
                <p role="status" className="archive-browser-note">
                  {sendStatus ||
                    (canSend
                      ? "Отправка в: " + chatName
                      : "Сначала выберите диалог клиента, чтобы отправить видео.")}
                </p>
              )}
            </>
          ) : (
            <>
              {folder && (
                <nav
                  className="archive-breadcrumbs"
                  aria-label="Путь в архиве"
                >
                  <button onClick={() => navigate("")}>{entry.name}</button>
                  {folder
                    .split("/")
                    .filter(Boolean)
                    .map((part, n, parts) => (
                      <button
                        disabled={n === parts.length - 1}
                        aria-current={
                          n === parts.length - 1 ? "location" : undefined
                        }
                        key={n}
                        onClick={() =>
                          navigate(parts.slice(0, n + 1).join("/"))
                        }
                      >
                        {part}
                      </button>
                    ))}
                </nav>
              )}
              {error && (
                <p role="alert" className="archive-browser-error">
                  {error}{" "}
                  <button onClick={() => setRetry((n) => n + 1)}>
                    Повторить
                  </button>
                </p>
              )}
              {loading && (
                <p role="status">
                  <Loader size={16} />
                  Загружаем содержимое…
                </p>
              )}
              {contents && (
                <>
                  <div className="archive-folder-list">
                    {contents.items
                      .filter((e) => e.type === "folder")
                      .map((e) => (
                        <button
                          key={e.relativePath}
                          onClick={() => navigate(e.relativePath)}
                        >
                          <Folder size={18} />
                          <span>{e.name}</span>
                        </button>
                      ))}
                  </div>
                  <div className="archive-image-grid">
                    {contents.items
                      .filter((e) => e.type === "image")
                      .map((e) => (
                        <button
                          key={e.relativePath}
                          className="archive-media-tile"
                          onClick={() => {
                            setMedia(e);
                            setMediaError(false);
                          }}
                        >
                          <ArchiveThumbnail
                            src={url("thumb", entry.id, e.relativePath)}
                          />
                          <span className="archive-tile-name">{e.name}</span>
                        </button>
                      ))}
                    {contents.items
                      .filter((e) => e.ext === ".pdf")
                      .map((e) => (
                        <article
                          key={e.relativePath}
                          className="archive-pdf-tile"
                          data-pdf-file={e.relativePath}
                        >
                          <button
                            type="button"
                            className="archive-pdf-tile-body"
                            onClick={() => {
                              setMedia(e);
                              setMediaError(false);
                            }}
                          >
                            <span
                              className="archive-pdf-badge"
                              aria-hidden="true"
                            >
                              <FileText size={28} />
                              <span>PDF</span>
                            </span>
                            <span className="archive-tile-name">{e.name}</span>
                            <small className="archive-pdf-meta">
                              {size(e.sizeBytes)}
                              {pdfPages[e.relativePath]?.pages
                                ? " · " +
                                  pdfPagesLabel(pdfPages[e.relativePath].pages!)
                                : pdfPages[e.relativePath]
                                  ? ""
                                  : " · …"}
                            </small>
                          </button>
                          {pdfPages[e.relativePath]?.error && (
                            <button
                              type="button"
                              className="archive-pdf-count-retry"
                              title={pdfPages[e.relativePath].error}
                              onClick={() => retryPages(e.relativePath)}
                            >
                              Повторить
                            </button>
                          )}
                          <div className="archive-pdf-tile-actions">
                            <button
                              type="button"
                              aria-label={`Предпросмотр ${e.name}`}
                              title="Предпросмотр"
                              onClick={() => {
                                setMedia(e);
                                setMediaError(false);
                              }}
                            >
                              <Eye size={16} />
                              <span>Открыть</span>
                            </button>
                            <a
                              href={url("file", entry.id, e.relativePath, true)}
                              aria-label={`Скачать ${e.name}`}
                              title="Скачать"
                            >
                              <Download size={16} />
                              <span>Скачать</span>
                            </a>
                          </div>
                        </article>
                      ))}
                  </div>
                  <div className="archive-file-list">
                    {contents.items
                      .filter(
                        (e) =>
                          e.type !== "image" &&
                          e.type !== "folder" &&
                          e.ext !== ".pdf",
                      )
                      .map((e) => (
                        <article key={e.relativePath}>
                          <div>
                            <b>{e.name}</b>
                            <small>
                              {size(e.sizeBytes)} · {e.ext || "файл"}
                            </small>
                          </div>
                          <div className="archive-browser-toolbar">
                            {e.type === "video" && (
                              <button
                                onClick={() => {
                                  setMedia(e);
                                  setMediaError(false);
                                }}
                              >
                                <Video size={15} />
                                Предпросмотр
                              </button>
                            )}
                            <a
                              href={url("file", entry.id, e.relativePath, true)}
                            >
                              <Download size={15} />
                              Скачать
                            </a>
                          </div>
                        </article>
                      ))}
                  </div>
                  {!contents.items.length && (
                    <p>В папке нет доступных файлов.</p>
                  )}
                  <p className="archive-browser-note">
                    Показано: {contents.items.length} из {contents.total}
                  </p>
                  {contents.nextOffset !== null && (
                    <button
                      disabled={loading}
                      onClick={() => setOffset(contents.nextOffset!)}
                    >
                      Показать ещё
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}

function ArchiveThumbnail({ src }: { src: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    return () => clearTimeout(timer.current);
  }, [src]);
  if (failed)
    return (
      <span aria-label="Миниатюра недоступна">
        <FileText size={24} />
      </span>
    );
  return (
    <img
      src={src + (attempt ? "&retry=" + attempt : "")}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => {
        if (attempt >= 2) {
          setFailed(true);
          return;
        }
        clearTimeout(timer.current);
        timer.current = setTimeout(
          () => setAttempt((value) => value + 1),
          1000 * (attempt + 1),
        );
      }}
    />
  );
}
