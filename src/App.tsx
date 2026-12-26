import LoginScreen from "./LoginScreen";
import NavRail, { type NavPage } from "./NavRail";
import { ApiError, api } from "./api";
import { ErrorBoundary } from "./ErrorBoundary";
import { reconcilePushSubscription } from "./useWebPush";
import type { InboxSync } from "../shared/inbox-sync";
import { compatibleImage } from "./image-upload";
import { uploadVideoFile } from "./video-upload";
import {
  isSupportedVideoFile,
  maxVideoBytesForPlatform,
  maxVideoMegabytesForPlatform,
} from "../shared/video";
import { replyPreview } from "./message-content";
import { InboxSyncClient } from "./inbox-sync";
import { DeleteConversationDialog } from "./ConversationTrash";
import ConversationContextMenu from "./ConversationContextMenu";
import { DraftSync } from "./draft-sync";
const ArchiveSearch = lazy(() => import("./ArchiveSearch"));
import { quickReplyHotkey, nextTemplateIndex } from "../shared/quick-replies";
const SettingsView = lazy(() => import("./SettingsView"));
import LogoutDialog from "./LogoutDialog";
import StoreBadge from "./StoreBadge";
import type { OrderContext } from "./Orders";
const Orders = lazy(() => import("./Orders"));
import { useNotificationSound } from "./NotificationSound";
import { useOperator } from "./OperatorContext";
import { confirmVideoIntent } from "./video-intents";
import type { ArchiveJob } from "../shared/archive";
import { archiveTimeline, mergeArchiveJobs } from "./archive-job-state";
import { ChatCache } from "./chat-cache";
import { reconcileList } from "./reconcile-list";
import { shouldAutoMarkRead } from "./auto-read";
import PlatformIcon from "./PlatformIcon";
import AccountName from "./AccountName";
import { recentConversations } from "../shared/inbox";
import {
  formatMetaRemaining,
  instagramReplyWindow,
} from "../shared/instagram-reply-window";
import type { Order } from "../shared/orders";
import TelegramConnect from "./TelegramConnect";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import ContactInfoPanel from "./ContactInfoPanel";
import ConversationRow from "./ConversationRow";
import EmojiButton from "./EmojiButton";
import MessageTimeline from "./MessageTimeline";
import { time, date } from "./message-format";
import { coalesceAsync } from "./refresh-queue";
import {
  Check,
  Package,
  Send,
  Search,
  ArrowLeft,
  ArrowDown,
  Info,
  Plus,
  Reply,
  Zap,
  Upload,
  AlertCircle,
  WifiOff,
  X,
  Paperclip,
  Mail,
  Video,
} from "lucide-react";
import type { Account, Conversation, Message, Mode } from "../shared/types";
function syncAppBadge(count: number) {
  const nav = navigator as Navigator & {
    setAppBadge?: (contents?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  const n = Math.max(0, Math.floor(count));
  if (n > 0) void nav.setAppBadge?.(n).catch(() => {});
  else if (nav.clearAppBadge) void nav.clearAppBadge().catch(() => {});
  else void nav.setAppBadge?.(0).catch(() => {});
}
function InstagramReplyWindowBadge({
  conversation,
  messages,
  onExpired,
}: {
  conversation: Conversation;
  messages: Message[];
  onExpired: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const windowState = instagramReplyWindow(conversation, messages, now);
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;

  useEffect(() => {
    setNow(Date.now());
  }, [conversation.id, messages]);

  useEffect(() => {
    if (windowState.closed) {
      onExpiredRef.current();
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [windowState.closed]);

  const urgent = !windowState.closed && windowState.remainingMinutes < 120;

  return (
    <span
      className={
        "meta-reply-window" +
        (windowState.closed ? " closed" : urgent ? " urgent" : "")
      }
      title="Расчёт от последнего входящего сообщения; возможность ответа также зависит от разрешений Meta"
    >
      {windowState.closed
        ? "Окно ответа Meta закрыто"
        : `Окно Meta: ${formatMetaRemaining(windowState.remainingMinutes)}`}
    </span>
  );
}
function shortChatOrderDate(value: string) {
  const d = new Date(value + "T12:00:00");
  if (!Number.isFinite(+d)) return value;
  return d
    .toLocaleDateString("ru-RU", { day: "numeric", month: "short" })
    .replace(/\.$/, "");
}
function pickLatestChatOrder(orders: Order[]): Order | null {
  if (!orders.length) return null;
  return orders.find((o) => !o.refused) ?? orders[0] ?? null;
}
export default function App() {
  const { slots, hydrate, dark, toggleTheme } = useOperator();
  const [orderContext, setOrderContext] = useState<OrderContext | undefined>();
  const [orderToEdit, setOrderToEdit] = useState<Order | undefined>();
  const [chatLatestOrder, setChatLatestOrder] = useState<Order | null>(null);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [orderRequest, setOrderRequest] = useState(0);
  const [orderCloseRequest, setOrderCloseRequest] = useState(0);
  const [instagramWindowExpiredId, setInstagramWindowExpiredId] = useState<
    string | null
  >(null);
  const [orderPanelOpen, setOrderPanelOpen] = useState(false);
  const [replyTargets, setReplyTargets] = useState<
    Record<string, Message | undefined>
  >({});
  const [uploads, setUploads] = useState<
    Record<
      string,
      { id: string; name: string; kind: "image" | "video"; size?: number } | undefined
    >
  >({});
  const [uploadProgress, setUploadProgress] = useState<{
    conversationId: string;
    name: string;
    percent: number;
    loaded: number;
    total: number;
  } | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false),
    [dragging, setDragging] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false),
    [templateIndex, setTemplateIndex] = useState(0);
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const inputRef = useRef<HTMLTextAreaElement>(null),
    fileInput = useRef<HTMLInputElement>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  useEffect(() => {
    const root = document.documentElement.style;
    const viewport = window.visualViewport;
    const isEditable = (el: EventTarget | null) =>
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLElement && el.isContentEditable);
    const clearVars = () => {
      root.removeProperty("--visual-viewport-height");
      root.removeProperty("--visual-viewport-top");
      root.removeProperty("--chat-viewport-height");
      root.removeProperty("--chat-viewport-top");
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
    };
    const syncViewport = () => {
      if (!viewport) return;
      const focused = composerFocused || isEditable(document.activeElement);
      if (!focused) {
        clearVars();
        return;
      }
      if (window.scrollY !== 0 || window.scrollX !== 0) window.scrollTo(0, 0);
      const height = `${Math.round(viewport.height)}px`;
      const top = `${Math.round(viewport.offsetTop)}px`;
      root.setProperty("--visual-viewport-height", height);
      root.setProperty("--visual-viewport-top", top);
      root.setProperty("--chat-viewport-height", height);
      root.setProperty("--chat-viewport-top", top);
    };
    syncViewport();
    viewport?.addEventListener("resize", syncViewport);
    viewport?.addEventListener("scroll", syncViewport);
    window.addEventListener("resize", syncViewport);
    document.addEventListener("focusin", syncViewport);
    document.addEventListener("focusout", syncViewport);
    return () => {
      viewport?.removeEventListener("resize", syncViewport);
      viewport?.removeEventListener("scroll", syncViewport);
      window.removeEventListener("resize", syncViewport);
      document.removeEventListener("focusin", syncViewport);
      document.removeEventListener("focusout", syncViewport);
      clearVars();
    };
  }, [composerFocused]);

  const [auth, setAuth] = useState(false),
    [configured, setConfigured] = useState(true),
    [mode, setMode] = useState<Mode>("demo"),
    [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showAllChats, setShowAllChats] = useState(false);
  const [rememberLogin, setRememberLogin] = useState(true);
  const [accountsExpanded, setAccountsExpanded] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveMode, setArchiveMode] = useState<"all" | "videos">("all");
  const [ordersMounted, setOrdersMounted] = useState(false);
  const [archiveMounted, setArchiveMounted] = useState(false);
  const closeArchive = useCallback(() => setArchiveOpen(false), []);
  const setNavArchiveOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setArchiveOpen((prev) => {
        const open = typeof next === "function" ? next(prev) : next;
        if (open) setArchiveMode("all");
        return open;
      });
    },
    [],
  );
  const openVideoReviews = useCallback(() => {
    setArchiveMode("videos");
    setArchiveOpen(true);
  }, []);
  useEffect(() => {
    if (!auth) setArchiveOpen(false);
  }, [auth]);
  const [accounts, setAccounts] = useState<Account[]>([]),
    [conversations, setConversations] = useState<Conversation[]>([]),
    [messages, setMessages] = useState<Message[]>([]),
    [selected, setSelected] = useState<string | null>(null),
    [page, setPage] = useState<NavPage>("inbox");
  const [deletionTarget, setDeletionTarget] = useState<Conversation | null>(
    null,
  );
  const [conversationMenu, setConversationMenu] = useState<{
    conversation: Conversation;
    x: number;
    y: number;
  } | null>(null);
  const openConversationMenu = useCallback(
    (conversation: Conversation, x: number, y: number) => {
      setConversationMenu({ conversation, x, y });
    },
    [],
  );
  const [archiveJobs, setArchiveJobs] = useState<ArchiveJob[]>([]);
  const acceptArchiveJobs = useCallback((jobs: ArchiveJob[]) => {
    for (const job of jobs)
      if (!job.local && job.clientKey) confirmVideoIntent(job.clientKey);
    setArchiveJobs((old) => mergeArchiveJobs(old, jobs));
  }, []);
  const receiveArchiveJob = useCallback(
    (job: ArchiveJob) => acceptArchiveJobs([job]),
    [acceptArchiveJobs],
  );
  const onVideoJob = useCallback(
    (job: ArchiveJob) => {
      receiveArchiveJob(job);
      if (job.local && job.state === "preparing" && job.conversationId) {
        setPage("inbox");
        setSelected(job.conversationId);
      }
    },
    [receiveArchiveJob],
  );
  const displayMessages = useMemo(
    () => archiveTimeline(messages, archiveJobs, selected),
    [messages, archiveJobs, selected],
  );
  useEffect(() => {
    setComposerFocused(
      Boolean(
        auth &&
        page === "inbox" &&
        selected &&
        inputRef.current &&
        document.activeElement === inputRef.current,
      ),
    );
  }, [auth, page, selected]);
  const [filter, setFilter] = useState("all"),
    [q, setQ] = useState(""),
    [searchIds, setSearchIds] = useState<string[]>([]),
    [unread, setUnread] = useState(false),
    [info, setInfo] = useState(false),
    [online, setOnline] = useState(true),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [sending, setSending] = useState(false),
    [ownerName, setOwnerName] = useState("Владелец");
  const [visibleChats, setVisibleChats] = useState(100);
  useEffect(() => setVisibleChats(100), [q, filter, unread, showAllChats]);
  const [drafts, setDrafts] = useState<Record<string, string>>({}),
    [draftState, setDraftState] = useState(""),
    [historyLoading, setHistoryLoading] = useState(false);
  const sendLock = useRef(false),
    pending = useRef<{ id: string; text: string; key: string } | null>(null),
    selectedRef = useRef(selected),
    bottom = useRef<HTMLDivElement>(null);
  const chatCache = useRef<ChatCache | null>(null);
  const cacheMode = useRef<string | null>(null);
  const historyPages = useRef(new Map<string, number>());
  const [moreHistory, setMoreHistory] = useState<Record<string, boolean>>({});
  const [historyPagingId, setHistoryPagingId] = useState<string | null>(null);
  const historyPaging = historyPagingId === selected;
  const [showLatest, setShowLatest] = useState(false);
  const historyRequests = useRef(new Map<string, Promise<void>>());
  const syncRequests = useRef(new Map<string, Promise<void>>());
  const followLatest = useRef(true);
  const chatScrollTop = useRef(0);
  selectedRef.current = selected;
  const [draftConflicts, setDraftConflicts] = useState<string[]>([]);
  const draftSync = useRef<DraftSync | null>(null);
  if (!draftSync.current)
    draftSync.current = new DraftSync(async (id, value) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const response = await fetch(`/api/conversations/${id}/draft`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
          signal: controller.signal,
        });
        const contentType = response.headers.get("content-type") || "";
        if (!/application\/(?:[\w.+-]*\+)?json/i.test(contentType)) {
          throw new ApiError(
            "Сервер временно недоступен. Повторите попытку.",
            response.status,
          );
        }
        let data: {
          version?: number;
          error?: string;
          currentDraft?: { text: string; version: number };
        };
        try {
          data = await response.json();
        } catch {
          throw new ApiError(
            "Сервер вернул неполный ответ. Повторите попытку.",
            response.status,
          );
        }
        if (!response.ok) {
          throw Object.assign(
            new ApiError(
              data.error || "Не удалось сохранить черновик",
              response.status,
            ),
            { currentDraft: data.currentDraft },
          );
        }
        return { version: data.version ?? value.version };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw new ApiError(
            "Не удалось сохранить черновик: сервер не отвечает.",
            0,
          );
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    });
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (draftTimer.current) clearTimeout(draftTimer.current);
    },
    [],
  );
  const report = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) {
      inboxSync.reset();
      chatCache.current?.clear();
      setAuth(false);
      setError("");
      return;
    }
    setError(
      e instanceof Error ? e.message : "Не удалось выполнить действие",
    );
  }, []);
  const [manualUnreadId, setManualUnreadId] = useState<string | null>(null);
  const selectConversation = useCallback((id: string) => {
    setManualUnreadId(null);
    setSelected(id);
    setTemplatesOpen(false);
  }, []);
  useEffect(() => {
    setManualUnreadId((current) => (current === selected ? current : null));
  }, [selected]);
  const [editing, setEditing] = useState<{
    message: Message;
    text: string;
  } | null>(null);
  const patchMessage = useCallback((message: Message) => {
    const cache = chatCache.current;
    const entry = cache?.get(message.conversationId);
    if (entry)
      cache?.put(
        message.conversationId,
        entry.messages.map((m) => (m.id === message.id ? message : m)),
      );
    if (selectedRef.current === message.conversationId)
      setMessages((old) => old.map((m) => (m.id === message.id ? message : m)));
    setConversations((old) =>
      old.map((c) =>
        c.id === message.conversationId
          ? {
              ...c,
              preview: cache?.get(c.id)?.messages.at(-1)?.text || c.preview,
            }
          : c,
      ),
    );
  }, []);
  const editMessage = useCallback((message: Message) => {
    setEditing({ message, text: message.text });
    setTemplatesOpen(false);
    inputRef.current?.focus();
  }, []);
  const reactMessage = useCallback(
    async (message: Message, emoji: string | null) => {
      patchMessage(
        await api<Message>(`/messages/${message.id}/reaction`, "PUT", {
          emoji,
        }),
      );
    },
    [patchMessage],
  );
  function removeMessage(deleted: {
    id: string;
    conversationId: string;
    preview?: string;
  }) {
    const cache = chatCache.current,
      entry = cache?.get(deleted.conversationId);
    if (entry)
      cache?.put(
        deleted.conversationId,
        entry.messages.filter((m) => m.id !== deleted.id),
      );
    if (selectedRef.current === deleted.conversationId)
      setMessages((old) => old.filter((m) => m.id !== deleted.id));
    setReplyTargets((old) => ({
      ...old,
      [deleted.conversationId]:
        old[deleted.conversationId]?.id === deleted.id
          ? undefined
          : old[deleted.conversationId],
    }));
    setArchiveJobs((old) =>
      old.map((job) =>
        job.messageId === deleted.id ? { ...job, deleted: true } : job,
      ),
    );
    setEditing((old) => (old?.message.id === deleted.id ? null : old));
    setConversations((old) =>
      old.map((c) =>
        c.id === deleted.conversationId
          ? { ...c, preview: cache?.get(c.id)?.messages.at(-1)?.text || "" }
          : c,
      ),
    );
  }
  const deleteMessage = useCallback(async (message: Message) => {
    const result = await api<{
      id: string;
      conversationId: string;
      preview?: string;
    }>(`/messages/${message.id}`, "DELETE");
    removeMessage(result);
  }, []);
  async function saveEdit() {
    if (!editing || sendLock.current || !editing.text.trim()) return;
    sendLock.current = true;
    setSending(true);
    const current = editing;
    try {
      patchMessage(
        await api<Message>(`/messages/${current.message.id}/text`, "PATCH", {
          text: current.text,
          expectedText: current.message.text,
        }),
      );
      setEditing(null);
    } catch (e) {
      report(e);
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }
  useEffect(() => setEditing(null), [selected]);
  const replyToMessage = useCallback((message: Message) => {
    setReplyTargets((old) => ({ ...old, [message.conversationId]: message }));
    inputRef.current?.focus();
  }, []);
  const [localAccess, setLocalAccess] = useState(false);
  const notificationSound = useNotificationSound(auth);
  const [inboxSync] = useState(
    () => new InboxSyncClient((url) => api<InboxSync>(url)),
  );
  const refreshOnceRef = useRef<() => Promise<void>>(async () => {});
  const refreshQueue = useRef<(() => Promise<void>) | null>(null);
  refreshOnceRef.current = refreshOnce;
  function refresh() {
    if (!refreshQueue.current)
      refreshQueue.current = coalesceAsync(() => refreshOnceRef.current());
    return refreshQueue.current();
  }
  async function refreshOnce() {
    const s = await inboxSync.read();
    if (cacheMode.current !== s.mode) {
      let storage: Storage | undefined;
      try {
        storage = window.sessionStorage;
      } catch {}
      chatCache.current = new ChatCache(s.mode, storage);
      cacheMode.current = s.mode;
    }
    const visibleIds = new Set<string>(
      s.conversations.map((item: Conversation) => item.id),
    );
    chatCache.current?.retain(visibleIds);
    setConversationMenu((old) => {
      if (!old) return null;
      const fresh = s.conversations.find(
        (item: Conversation) => item.id === old.conversation.id,
      );
      return fresh ? { ...old, conversation: fresh } : null;
    });
    if (selectedRef.current && !visibleIds.has(selectedRef.current)) {
      selectedRef.current = null;
      setSelected(null);
      setInfo(false);
      setDeletionTarget(null);
    }
    hydrate(s.settings.quickReplies, s.quickRepliesVersion);
    setAccounts((old) => reconcileList(old, s.accounts));
    setConversations((old) => reconcileList(old, s.conversations));
    setMode(s.mode);
    setLocalAccess(!!s.localAccess);
    setOwnerName(s.settings.ownerName ?? "Владелец");
    setDrafts((old) => {
      const next = { ...old };
      for (const c of s.conversations) {
        if (draftSync.current!.hydrate(c.id, c.draftVersion ?? 0))
          next[c.id] = c.draft;
      }
      return next;
    });
    setOnline(true);
    setAuth(true);
    setLoading(false);
  }
  async function history(id: string) {
    const existing = historyRequests.current.get(id);
    if (existing) return existing;
    const cache = chatCache.current;
    const task = (async () => {
      let ms: Message[] = [];
      const pages = historyPages.current.get(id) || 1;
      let before: string | undefined,
        more = false;
      for (let n = 0; n < pages; n++) {
        const batch = await api<Message[]>(
          `/conversations/${id}/messages?limit=40${before ? "&before=" + encodeURIComponent(before) : ""}`,
        );
        ms = [...batch, ...ms];
        more = batch.length === 40;
        if (!more) break;
        before = batch[0].id;
      }
      setMoreHistory((old) => ({ ...old, [id]: more }));
      if (cache !== chatCache.current) return;
      const entry = cache?.put(id, ms);
      if (selectedRef.current === id) {
        setMessages(entry?.messages ?? ms);
        setHistoryLoading(false);
      }
    })();
    historyRequests.current.set(id, task);
    try {
      await task;
    } finally {
      if (historyRequests.current.get(id) === task)
        historyRequests.current.delete(id);
    }
  }
  const [pendingOpenConversationId, setPendingOpenConversationId] = useState<
    string | null
  >(() => {
    try {
      return new URL(window.location.href).searchParams.get("conversation");
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!auth) return;
    void reconcilePushSubscription().catch(() => {});
  }, [auth]);
  useEffect(() => {
    if (!auth) return;
    const url = new URL(window.location.href);
    const id = pendingOpenConversationId || url.searchParams.get("conversation");
    if (!id || !conversations.some((c) => c.id === id)) return;
    setPage("inbox");
    setShowAllChats(true);
    setFilter("all");
    setUnread(false);
    setQ("");
    selectConversation(id);
    setPendingOpenConversationId(null);
    if (url.searchParams.has("conversation")) {
      url.searchParams.delete("conversation");
      window.history.replaceState(null, "", url);
    }
  }, [auth, conversations, pendingOpenConversationId, selectConversation]);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const open = (event: MessageEvent) => {
      if (
        (event.origin && event.origin !== window.location.origin) ||
        event.data?.type !== "OPEN_CONVERSATION" ||
        typeof event.data.conversationId !== "string"
      )
        return;
      const targetId = event.data.conversationId;
      const url = new URL(window.location.href);
      url.searchParams.set("conversation", targetId);
      window.history.replaceState(null, "", url);
      setPendingOpenConversationId(targetId);
      if (auth) void refresh().catch(report);
    };
    navigator.serviceWorker.addEventListener("message", open);
    return () => navigator.serviceWorker.removeEventListener("message", open);
  }, [auth]);
  useEffect(() => {
    if (page === "orders" || orderRequest > 0 || orderPanelOpen)
      setOrdersMounted(true);
  }, [page, orderRequest, orderPanelOpen]);
  useEffect(() => {
    if (!auth || !selected) {
      setChatLatestOrder(null);
      return;
    }
    let active = true;
    const loadLatest = () => {
      void api<Order[]>(
        "/orders?conversationId=" + encodeURIComponent(selected),
      )
        .then((list) => {
          if (active) setChatLatestOrder(pickLatestChatOrder(list));
        })
        .catch(() => {
          if (active) setChatLatestOrder(null);
        });
    };
    loadLatest();
    window.addEventListener("jorik:orders-changed", loadLatest);
    return () => {
      active = false;
      window.removeEventListener("jorik:orders-changed", loadLatest);
    };
  }, [auth, selected]);
  useEffect(() => {
    if (archiveOpen) setArchiveMounted(true);
  }, [archiveOpen]);
  useEffect(() => {
    // Try syncing directly first to save a round-trip for authenticated users.
    refresh()
      .catch(async () => {
        try {
          const status = await api<{
            configured: boolean;
            mode: Mode;
            authenticated: boolean;
          }>("/auth-status");
          setConfigured(status.configured);
          setMode(status.mode);
          if (status.authenticated) await refresh();
          else {
            setAuth(false);
            setLoading(false);
          }
        } catch {
          setAuth(false);
          setLoading(false);
        }
      });
  }, []);
  const unreadChats = useMemo(
    () => conversations.filter((item) => item.unread > 0).length,
    [conversations],
  );
  const unreadChatsRef = useRef(unreadChats);
  unreadChatsRef.current = unreadChats;
  useEffect(() => {
    if (loading) return;
    syncAppBadge(auth ? unreadChats : 0);
  }, [loading, auth, unreadChats]);
  useEffect(() => {
    if (!auth) return;
    let active = true;
    let jobsNeeded = true;
    let events: EventSource | null = null;
    const update = coalesceAsync(async () => {
      if (!active) return;
      await refresh();
      if (active && selectedRef.current) await history(selectedRef.current);
      if (jobsNeeded) {
        const jobs = await api<ArchiveJob[]>("/archive/jobs");
        jobsNeeded = false;
        if (active) acceptArchiveJobs(jobs);
      }
    });
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;
    const clearReconnect = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };
    const scheduleReconnect = () => {
      if (!active || reconnectTimer) return;
      const base = Math.min(30_000, 1000 * Math.pow(2, reconnectAttempt));
      reconnectAttempt = Math.min(reconnectAttempt + 1, 5);
      const delay = base + Math.floor(Math.random() * 500);
      reconnectTimer = setTimeout(async () => {
        reconnectTimer = null;
        if (!active) return;
        try {
          const status = await api<{ authenticated: boolean }>("/auth-status");
          if (!active) return;
          if (!status.authenticated) {
            inboxSync.reset();
            chatCache.current?.clear();
            setAuth(false);
            return;
          }
          connect();
          void update().catch(report);
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            report(err);
            return;
          }
          scheduleReconnect();
        }
      }, delay);
    };
    const connect = () => {
      if (!active) return;
      clearReconnect();
      events?.close();
      const next = new EventSource("/api/events");
      events = next;
      next.addEventListener("message-update", (event) => {
        try {
          patchMessage(JSON.parse((event as MessageEvent).data));
        } catch {
          /* Ignore malformed stream events. */
        }
      });
      next.addEventListener("message-deleted", (event) => {
        try {
          removeMessage(JSON.parse((event as MessageEvent).data));
        } catch {}
      });
      next.addEventListener("archive-job", (event) => {
        try {
          receiveArchiveJob(JSON.parse((event as MessageEvent).data));
        } catch {}
      });
      next.addEventListener("incoming", () => notificationSound.play());
      next.addEventListener("orders-changed", () =>
        window.dispatchEvent(new Event("jorik:orders-changed")),
      );
      next.onopen = () => {
        if (events !== next || !active) return;
        reconnectAttempt = 0;
        jobsNeeded = true;
        setOnline(true);
        window.dispatchEvent(new Event("jorik:orders-changed"));
      };
      next.onerror = () => {
        if (events !== next || !active) return;
        setOnline(false);
        if (next.readyState === EventSource.CLOSED) {
          scheduleReconnect();
        }
      };
      next.onmessage = (event) => {
        if (events !== next || !active) return;
        setOnline(true);
        if (event.data === "connected") return;
        void update().catch(report);
      };
    };
    let lastResumeAt = 0;
    const resume = () => {
      if (!active) return;
      const now = Date.now();
      if (now - lastResumeAt < 400) return;
      lastResumeAt = now;
      reconnectAttempt = 0;
      jobsNeeded = true;
      syncAppBadge(unreadChatsRef.current);
      if (!events || events.readyState !== EventSource.OPEN) {
        connect();
      }
      void update().catch((e) => {
        console.warn("Resume sync failed", e);
        report(e);
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") resume();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) resume();
    };
    connect();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", resume);
    return () => {
      active = false;
      clearReconnect();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", resume);
      events?.close();
      events = null;
    };
  }, [auth]);
  useLayoutEffect(() => {
    const cached = selected ? chatCache.current?.get(selected) : undefined;
    setMessages(cached?.messages || []);
    setHistoryLoading(!!selected && !cached);
  }, [selected]);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    history(selected)
      .then(async () => {
        const conv = conversations.find((c) => c.id === selected);
        const account = accounts.find((a) => a.id === conv?.accountId);
        if (
          mode === "real" &&
          (account?.adapter === "telegram-mtproto" ||
            account?.adapter === "instagram-graph") &&
          account.state === "connected" &&
          Date.now() - (chatCache.current?.get(selected)?.syncedAt || 0) >
            300_000
        ) {
          let task = syncRequests.current.get(selected);
          if (!task) {
            const cache = chatCache.current;
            task = (async () => {
              await api(`/${account.platform}/history/${selected}`, "POST", {});
              await history(selected);
              const entry = cache?.get(selected);
              if (entry && cache === chatCache.current)
                cache?.put(selected, entry.messages, Date.now());
            })();
            syncRequests.current.set(selected, task);
            void task
              .finally(() => {
                if (syncRequests.current.get(selected) === task)
                  syncRequests.current.delete(selected);
              })
              .catch(() => {});
          }
          await task;
        }
      })
      .catch((e) => {
        if (active) report(e);
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selected]);
  const selectedConversation = conversations.find(
    (conversation) => conversation.id === selected,
  );
  const selectedUnread = selectedConversation?.unread ?? 0;
  const visibleIncomingId = messages
    .filter((m) => m.direction === "in" && m.conversationId === selected)
    .at(-1)?.id;
  const autoRead = shouldAutoMarkRead({
    selected,
    page,
    historyLoading,
    selectedUnread,
    manualUnreadId,
    visibleIncomingId,
    lastIncomingAt: selectedConversation?.lastIncomingAt,
  });
  useEffect(() => {
    if (!selected || !autoRead.shouldMark) return;
    const markVisibleRead = () => {
      if (document.visibilityState !== "visible") return;
      api(`/conversations/${selected}/read`, "POST", {
        unread: false,
        ...(autoRead.throughId ? { throughId: autoRead.throughId } : {}),
      })
        .then(() => refresh())
        .catch(report);
    };
    markVisibleRead();
    document.addEventListener("visibilitychange", markVisibleRead);
    return () =>
      document.removeEventListener("visibilitychange", markVisibleRead);
  }, [selected, autoRead.shouldMark, autoRead.throughId]);
  useLayoutEffect(() => {
    followLatest.current = true;
    setShowLatest(false);
    chatScrollTop.current = 0;
  }, [selected]);
  useLayoutEffect(() => {
    const container = bottom.current?.parentElement?.parentElement;
    if (!container || page !== "inbox") return;
    container.scrollTop = followLatest.current
      ? container.scrollHeight
      : chatScrollTop.current;
  }, [displayMessages, selected, historyLoading, page]);
  useLayoutEffect(() => {
    const content = bottom.current?.parentElement;
    const container = content?.parentElement;
    if (!content || !container || page !== "inbox") return;
    const observer = new ResizeObserver(() => {
      // Photos can resize after history is rendered. Keep the last message visible
      // only while the reader has not scrolled back into the conversation.
      if (followLatest.current) container.scrollTop = container.scrollHeight;
    });
    observer.observe(content);
    observer.observe(container);
    return () => observer.disconnect();
  }, [selected, page, auth]);
  useEffect(() => {
    let active = true;
    if (!q) {
      setSearchIds([]);
      return;
    }
    const controller = new AbortController();
    const t = setTimeout(
      () =>
        api<{ ids: string[] }>(
          "/search?q=" + encodeURIComponent(q),
          "GET",
          undefined,
          controller.signal,
        )
          .then((s) => {
            if (active) setSearchIds(s.ids);
          })
          .catch((e) => {
            if (active) report(e);
          }),
      180,
    );
    return () => {
      active = false;
      controller.abort();
      clearTimeout(t);
    };
  }, [q]);
  const accountsById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );
  const c = conversations.find((c) => c.id === selected),
    a = c ? accountsById.get(c.accountId) : undefined;
  useEffect(() => {
    setInstagramWindowExpiredId(null);
  }, [selected, messages]);
  const instagramWindowClosed =
    a?.adapter === "instagram-graph" &&
    (instagramReplyWindow(c, messages, Date.now()).closed ||
      instagramWindowExpiredId === c?.id);
  const filtered = useMemo(() => {
    const query = q.toLocaleLowerCase();
    const matches = new Set(searchIds);
    const source =
      showAllChats || q ? conversations : recentConversations(conversations);
    return source.filter((c) => {
      const a = accountsById.get(c.accountId);
      return (
        (filter === "all" || filter === a?.platform || filter === a?.id) &&
        (!unread || c.unread > 0) &&
        (!q ||
          `${c.name} ${c.username} ${c.preview} ${a?.name || ""}`
            .toLocaleLowerCase()
            .includes(query) ||
          matches.has(c.id))
      );
    });
  }, [conversations, accountsById, filter, unread, q, searchIds, showAllChats]);
  const logoutLock = useRef(false);
  async function logout() {
    if (logoutLock.current) return;
    logoutLock.current = true;
    try {
      await flushDrafts();
      await api("/logout", "POST");
      syncAppBadge(0);
      inboxSync.reset();
      chatCache.current?.clear();
      chatCache.current = null;
      cacheMode.current = null;
      setArchiveJobs([]);
      setSelected(null);
      setMessages([]);
      setLogoutOpen(false);
      setAuth(false);
    } catch (e) {
      report(e);
    } finally {
      logoutLock.current = false;
    }
  }
  function flushDrafts() {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    return draftSync
      .current!.flush()
      .then(() => {
        setDraftState(
          draftSync.current!.pending.size ? "Сохранение…" : "Черновик сохранён",
        );
      })
      .catch((error) => {
        setDraftConflicts([...draftSync.current!.conflicts.keys()]);
        setDraftState("Черновик не сохранён");
        report(error);
        throw error;
      });
  }
  function resolveDraft(keepLocal: boolean) {
    if (!selected) return;
    const remote = draftSync.current!.resolve(selected, keepLocal);
    setDraftConflicts([...draftSync.current!.conflicts.keys()]);
    if (!keepLocal && remote)
      setDrafts((old) => ({ ...old, [selected]: remote.text }));
    else void flushDrafts().catch(() => {});
  }
  useEffect(() => {
    const flush = () => {
      for (const [id, value] of draftSync.current!.pending)
        void fetch(`/api/conversations/${id}/draft`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(value),
          keepalive: true,
        });
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  function draft(text: string) {
    if (!selected) return;
    const id = selected;
    setDrafts((d) => ({ ...d, [id]: text }));
    draftSync.current!.edit(id, text);
    setDraftState("Сохранение…");
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(
      () => void flushDrafts().catch(() => {}),
      250,
    );
  }
  const sentFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!sending && sentFocus.current) {
      const id = sentFocus.current;
      sentFocus.current = null;
      if (selectedRef.current === id && page === "inbox")
        inputRef.current?.focus({ preventScroll: true });
    }
  }, [sending, page]);
  const composerValue = editing?.text ?? drafts[selected ?? ""] ?? "";
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const resize = () => {
      input.style.height = "40px";
      input.style.height = `${Math.min(112, input.scrollHeight)}px`;
      input.style.overflowY = input.scrollHeight > 112 ? "auto" : "hidden";
      const composer = input.closest<HTMLElement>(".composer-wrap");
      composer
        ?.closest<HTMLElement>(".chat")
        ?.style.setProperty("--composer-height", `${composer.offsetHeight}px`);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(input.parentElement!);
    const composer = input.closest(".composer-wrap");
    if (composer) observer.observe(composer);
    return () => observer.disconnect();
  }, [composerValue, selected, page]);
  async function send(override?: string) {
    if (
      !c ||
      !a ||
      a.state !== "connected" ||
      !a.capabilities.text ||
      instagramWindowClosed ||
      uploading ||
      sendLock.current
    )
      return;
    const content = override ?? drafts[c.id] ?? "";
    const attachment = override === undefined ? uploads[c.id] : undefined;
    const replyTarget = override === undefined ? replyTargets[c.id] : undefined;
    if (!content.trim() && !attachment) return;
    if (attachment && a.platform === "instagram" && content.trim()) {
      setError(
        attachment.kind === "video"
          ? "В Instagram отправьте видео и текст отдельными сообщениями."
          : "В Instagram отправьте фото и текст отдельными сообщениями.",
      );
      return;
    }
    inputRef.current?.focus({ preventScroll: true });
    sendLock.current = true;
    setSending(true);
    const id = c.id,
      text = content.trim();
    if (
      !pending.current ||
      pending.current.id !== id ||
      pending.current.text !==
        JSON.stringify([text, attachment?.id, replyTarget?.id])
    )
      pending.current = {
        id,
        text: JSON.stringify([text, attachment?.id, replyTarget?.id]),
        key: crypto.randomUUID(),
      };
    try {
      if (override === undefined) {
        if (draftTimer.current) clearTimeout(draftTimer.current);
        draftSync.current?.pending.delete(id);
      } else if (draftSync.current?.pending.size) {
        await flushDrafts();
      }
      const sent = await api<{
        id: string;
        message?: Message;
        draftVersion?: number;
      }>(
        `/conversations/${id}/messages`,
        "POST",
        {
          text,
          key: pending.current.key,
          uploadId: attachment?.kind === "image" ? attachment.id : undefined,
          videoUploadId: attachment?.kind === "video" ? attachment.id : undefined,
          replyToId: replyTarget?.id,
          preserveDraft: override !== undefined,
        },
      );
      if (typeof sent.draftVersion === "number") {
        draftSync.current?.syncServerVersion(id, sent.draftVersion);
        setDraftConflicts([...(draftSync.current?.conflicts.keys() ?? [])]);
      }
      pending.current = null;
      sentFocus.current = id;
      if (override === undefined) {
        setDrafts((d) => ({ ...d, [id]: "" }));
        setUploads((old) => ({ ...old, [id]: undefined }));
        setReplyTargets((old) => ({ ...old, [id]: undefined }));
      }
      setDraftState("");
      setManualUnreadId((current) => (current === id ? null : current));
      if (sent.message && selectedRef.current === id) {
        const created = sent.message;
        followLatest.current = true;
        setMessages((old) =>
          old.some((m) => m.id === created.id) ? old : [...old, created],
        );
      } else {
        void history(id).catch(() => {});
      }
      void refresh().catch(() => {});
    } catch (e) {
      report(e);
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }
  const [unreadMarkedId, setUnreadMarkedId] = useState<string | null>(null);
  const unreadMarkedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (unreadMarkedTimer.current) clearTimeout(unreadMarkedTimer.current);
    },
    [],
  );
  const markUnreadLock = useRef(new Set<string>());
  const pinLock = useRef(new Set<string>());
  const actionLock = useRef(false);
  async function markUnread(id: string) {
    if (markUnreadLock.current.has(id)) return;
    markUnreadLock.current.add(id);
    if (selectedRef.current === id) setManualUnreadId(id);
    try {
      await api(`/conversations/${id}/read`, "POST", { unread: true });
      setUnreadMarkedId(id);
      if (unreadMarkedTimer.current) clearTimeout(unreadMarkedTimer.current);
      unreadMarkedTimer.current = setTimeout(() => {
        setUnreadMarkedId((current) => (current === id ? null : current));
      }, 1400);
      await refresh();
    } catch (e) {
      setManualUnreadId((current) => (current === id ? null : current));
      report(e);
    } finally {
      markUnreadLock.current.delete(id);
    }
  }
  async function markRead(id: string) {
    if (markUnreadLock.current.has(id)) return;
    markUnreadLock.current.add(id);
    if (selectedRef.current === id) {
      setManualUnreadId((current) => (current === id ? null : current));
    }
    try {
      await api(`/conversations/${id}/read`, "POST", { unread: false });
      await refresh();
    } catch (e) {
      report(e);
    } finally {
      markUnreadLock.current.delete(id);
    }
  }
  async function togglePin(id: string, pinned: boolean) {
    if (pinLock.current.has(id)) return;
    pinLock.current.add(id);
    try {
      await api(`/conversations/${id}/pin`, "POST", { pinned });
      await refresh();
    } catch (e) {
      report(e);
    } finally {
      pinLock.current.delete(id);
    }
  }
  async function action(fn: () => Promise<unknown>) {
    if (actionLock.current) return;
    actionLock.current = true;
    try {
      await fn();
      await refresh();
    } catch (e) {
      report(e);
    } finally {
      actionLock.current = false;
    }
  }
  async function attach(file?: File) {
    if (!file || !c || !a || uploading) return;
    const isImage = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    const isVideo =
      file.type.startsWith("video/") || isSupportedVideoFile(file.name, file.type);
    if (!isImage && !isVideo) {
      setError(
        "Выберите фото (JPG, PNG, WebP до 8 МБ) или видео (MP4, MOV, WebM).",
      );
      return;
    }
    const id = c.id;
    if (isVideo) {
      if (!isSupportedVideoFile(file.name, file.type)) {
        setError(
          "Формат видео не поддерживается. Выберите MP4, MOV или WebM.",
        );
        return;
      }
      const maxBytes = maxVideoBytesForPlatform(a.platform);
      const maxMb = maxVideoMegabytesForPlatform(a.platform);
      if (file.size > maxBytes) {
        setError(
          `Видео слишком большое для ${a.platform === "instagram" ? "Instagram" : "Telegram"} (максимум ${maxMb} МБ).`,
        );
        return;
      }
      const controller = new AbortController();
      uploadAbortRef.current = controller;
      setUploading(true);
      setUploadProgress({
        conversationId: id,
        name: file.name || "Видео",
        percent: 0,
        loaded: 0,
        total: file.size,
      });
      try {
        const saved = await uploadVideoFile({
          conversationId: id,
          file,
          signal: controller.signal,
          onProgress: (p) =>
            setUploadProgress({
              conversationId: id,
              name: file.name || "Видео",
              ...p,
            }),
        });
        setUploads((old) => ({
          ...old,
          [id]: { id: saved.id, name: saved.name, kind: "video", size: saved.size },
        }));
      } catch (e) {
        if (!(e instanceof DOMException && e.name === "AbortError")) report(e);
      } finally {
        if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
        setUploadProgress(null);
        setUploading(false);
      }
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("Выберите изображение JPG, PNG или WebP размером до 8 МБ.");
      return;
    }
    setUploading(true);
    try {
      const prepared = await compatibleImage(file);
      if (prepared.size > 8 * 1024 * 1024)
        throw new Error("Изображение после преобразования превышает 8 МБ.");
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(prepared);
      });
      const saved = await api<{ id: string; name: string }>(
        `/conversations/${id}/uploads`,
        "POST",
        {
          name: prepared.name,
          data,
        },
      );
      setUploads((old) => ({
        ...old,
        [id]: { ...saved, kind: "image" },
      }));
    } catch (e) {
      report(e);
    } finally {
      setUploading(false);
    }
  }
  useEffect(() => {
    setTemplateIndex((i) => Math.min(i, Math.max(0, slots.length - 1)));
  }, [slots]);
  function insertTemplate(index: number) {
    if (!slots[index]?.text || !selected || editing) return;
    draft(slots[index].text);
    setTemplatesOpen(false);
    inputRef.current?.focus();
  }
  const keyboardHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyboardHandler.current = (event: KeyboardEvent) => {
    if (
      !auth ||
      page !== "inbox" ||
      event.isComposing ||
      event.repeat ||
      document.querySelector("dialog[open]")
    )
      return;
    if (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const index = filtered.findIndex((x) => x.id === selected);
      const next = Math.max(
        0,
        Math.min(
          filtered.length - 1,
          index + (event.key === "ArrowDown" ? 1 : -1),
        ),
      );
      if (filtered[next]) {
        setVisibleChats((n) => Math.max(n, next + 1));
        setSelected(filtered[next].id);
        setTemplatesOpen(false);
      }
    }
    if (
      !editing &&
      event.ctrlKey &&
      !event.altKey &&
      /^[1-9]$/.test(event.key)
    ) {
      const slot = slots[Number(event.key) - 1];
      if (slot?.text.trim()) {
        event.preventDefault();
        void send(slot.text);
      }
    }
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => keyboardHandler.current(event);
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  if (loading || !auth)
    return (
      <LoginScreen
        loading={loading}
        configured={configured}
        mode={mode}
        password={password}
        setPassword={setPassword}
        showPassword={showPassword}
        setShowPassword={setShowPassword}
        rememberLogin={rememberLogin}
        setRememberLogin={setRememberLogin}
        error={error}
        onSubmit={() =>
          void action(async () => {
            await api("/login", "POST", { password, remember: rememberLogin });
            setPassword("");
            setShowPassword(false);
            await refresh();
          })
        }
      />
    );
  return (
    <div
      className={`app ${orderPanelOpen ? "has-order-panel" : ""} ${page === "inbox" ? "inbox-page" : ""} ${composerFocused && page === "inbox" && selected ? "composer-focused" : ""}`}
    >
      <NavRail
        page={page}
        setPage={setPage}
        archiveOpen={archiveOpen}
        setArchiveOpen={setNavArchiveOpen}
        dark={dark}
        toggleTheme={toggleTheme}
        unreadCount={conversations.reduce((n, c) => n + c.unread, 0)}
        onResetChat={() => {
          setArchiveOpen(false);
          setPage("inbox");
          setSelected(null);
          setInfo(false);
          setTemplatesOpen(false);
        }}
      />
      <main>
        <header
          className={
            page === "orders"
              ? "topbar orders-topbar"
              : page === "settings"
                ? "topbar settings-topbar"
                : "topbar"
          }
        >
          <div>
            <b>
              {page === "inbox"
                ? "Входящие"
                : page === "orders"
                  ? "Заказы"
                  : "Настройки"}
            </b>
          </div>
          {mode === "demo" && (
            <span className="demo-label">Демонстрационный режим</span>
          )}
        </header>
        {!online && (
          <div className="connection-alert" role="alert">
            <WifiOff size={16} />
            Нет связи с сервером. Переподключаемся; при восстановлении обновим
            историю.
          </div>
        )}
        {error && (
          <div className="error-banner" role="alert">
            <AlertCircle size={17} />
            {error}
            <button aria-label="Закрыть ошибку" onClick={() => setError("")}>
              <X size={17} />
            </button>
          </div>
        )}
        <div
          className={"inbox " + (selected ? "has-selection" : "")}
          style={page === "inbox" ? undefined : { display: "none" }}
        >
          <section className="conversation-list bg-white dark:bg-slate-900 dark:text-slate-200">
            <div className="list-heading">
              <div className="list-heading-main">
                <h1>
                  Входящие <span>{filtered.length}</span>
                </h1>
                <span
                  role="status"
                  className={"list-online-dot " + (online ? "is-online" : "")}
                  title={online ? "Онлайн" : "Нет связи"}
                  aria-label={online ? "Онлайн" : "Нет связи"}
                />
              </div>
              <div
                className="channel-toggles"
                role="group"
                aria-label="Фильтр канала"
              >
                <button
                  type="button"
                  className="channel-toggle telegram"
                  aria-label="Фильтр: Telegram"
                  title="Фильтр: Telegram"
                  aria-pressed={filter === "telegram"}
                  onClick={() =>
                    setFilter((cur) => (cur === "telegram" ? "all" : "telegram"))
                  }
                >
                  <PlatformIcon platform="telegram" />
                </button>
                <button
                  type="button"
                  className="channel-toggle instagram"
                  aria-label="Фильтр: Instagram"
                  title="Фильтр: Instagram"
                  aria-pressed={filter === "instagram"}
                  onClick={() =>
                    setFilter((cur) =>
                      cur === "instagram" ? "all" : "instagram",
                    )
                  }
                >
                  <PlatformIcon platform="instagram" />
                </button>
              </div>
            </div>
            <div
              className="inbox-status-segment"
              role="group"
              aria-label="Фильтр статуса"
            >
              <button
                type="button"
                aria-pressed={!unread}
                onClick={() => setUnread(false)}
              >
                Все
              </button>
              <button
                type="button"
                aria-pressed={unread}
                onClick={() => setUnread(true)}
              >
                Ждут ответа
              </button>
            </div>
            <div className="search">
              <Search size={17} />
              <input
                aria-label="Поиск диалогов и сообщений"
                placeholder="Поиск диалогов и сообщений"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
            <button
              className="conversation-limit"
              onClick={() => setShowAllChats((value) => !value)}
            >
              {showAllChats ? "Показать 50 последних" : "Показать все диалоги"}
            </button>
            <div className="conversation-scroll">
              {filtered.slice(0, visibleChats).map((c, i) => {
                const account = accountsById.get(c.accountId);
                return account ? (
                  <ConversationRow
                    key={c.id}
                    conversation={c}
                    account={account}
                    index={i}
                    selected={selected === c.id}
                    draft={drafts[c.id] ?? ""}
                    onSelect={selectConversation}
                    onOpenMenu={openConversationMenu}
                  />
                ) : null;
              })}
              {visibleChats < filtered.length && (
                <button
                  className="secondary"
                  onClick={() => setVisibleChats((n) => n + 100)}
                >
                  Показать ещё диалоги
                </button>
              )}
              {filtered.length === 0 && (
                <div className="empty">
                  <Search />
                  <h3>Диалогов пока нет</h3>
                  <p>
                    {q
                      ? "Попробуйте другой поисковый запрос"
                      : mode === "demo"
                        ? "Добавьте примеры командой npm run seed"
                        : "Для загрузки переписки откройте «Настройки» → «Аккаунты и подключения» и войдите в Telegram."}
                  </p>
                </div>
              )}
            </div>
          </section>
          <section
            className="chat bg-slate-50 dark:bg-slate-950"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes("Files")) {
                e.preventDefault();
                setDragging(true);
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node))
                setDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void attach(e.dataTransfer.files[0]);
            }}
          >
            {dragging && (
              <div className="drop-overlay absolute inset-0 bg-blue-500/20 backdrop-blur-sm">
                <Upload />
                <strong>Отпустите файл для отправки</strong>
                <small>Изображение появится в поле ответа</small>
              </div>
            )}
            {c && a ? (
              <>
                <div className="chat-top-bar">
                  <header className="chat-header">
                    <button
                      className="back"
                      aria-label="Назад к списку"
                      onClick={() => setSelected(null)}
                    >
                      <ArrowLeft size={20} />
                    </button>
                    <span className={"workspace-platform " + a.platform}>
                      <PlatformIcon platform={a.platform} />
                    </span>
                    <div className="workspace-contact">
                      <div className="workspace-contact-title">
                        <h2
                          title={
                            c.username
                              ? "@" + c.username.replace(/^@/, "")
                              : c.name
                          }
                        >
                          {c.username
                            ? "@" + c.username.replace(/^@/, "")
                            : c.name}
                        </h2>
                        <StoreBadge name={a.name} color={a.color} />
                        {c.hasRefusal && (
                          <span
                            className="refusal-warning-badge"
                            title={
                              c.refusalNote || "У клиента был отказ от доставки"
                            }
                          >
                            ⚠️ Был отказ
                          </span>
                        )}
                      </div>
                      {a.adapter === "instagram-graph" && (
                        <InstagramReplyWindowBadge
                          conversation={c}
                          messages={messages}
                          onExpired={() => setInstagramWindowExpiredId(c.id)}
                        />
                      )}
                    </div>
                    <button
                      className="icon create-order"
                      title="Создать заказ"
                      aria-label={
                        orderPanelOpen
                          ? "Свернуть панель заказа"
                          : "Создать заказ"
                      }
                      aria-pressed={orderPanelOpen}
                      onClick={() => {
                        if (orderPanelOpen) {
                          setOrderCloseRequest((x) => x + 1);
                          return;
                        }
                        setOrderToEdit(undefined);
                        setOrderContext({ conversation: c, account: a });
                        setOrderRequest((x) => x + 1);
                      }}
                    >
                      <Package size={17} />
                      <span>
                        {orderPanelOpen ? "Свернуть заказ" : "Создать заказ"}
                      </span>
                    </button>
                    <button
                      title="Информация о клиенте"
                      aria-label="Информация о клиенте"
                      className={info ? "icon active-icon" : "icon"}
                      onClick={() => setInfo(!info)}
                    >
                      <Info size={21} />
                    </button>
                  </header>
                  <div className="chat-context">
                    <select
                      className="stage-select"
                      aria-label="Статус диалога"
                      value={c.stage || ""}
                      onChange={(e) =>
                        void action(() =>
                          api(`/conversations/${c.id}/stage`, "PATCH", {
                            stage: e.target.value,
                          }),
                        )
                      }
                    >
                      <option value="">Без статуса</option>
                      <option value="new">Новый</option>
                      <option value="paid">Оплачен</option>
                      <option value="waiting">Ждёт</option>
                    </select>
                    <button
                      className={
                        "icon mark-unread" +
                        (unreadMarkedId === c.id ? " is-confirmed" : "")
                      }
                      title={
                        unreadMarkedId === c.id
                          ? "Отмечено непрочитанным"
                          : "Отметить непрочитанным"
                      }
                      aria-label="Отметить непрочитанным"
                      onClick={() => void markUnread(c.id)}
                    >
                      {unreadMarkedId === c.id ? (
                        <Check size={20} />
                      ) : (
                        <Mail size={20} />
                      )}
                    </button>
                    {chatLatestOrder && (
                      <button
                        type="button"
                        className={
                          "chat-order-badge " +
                          (chatLatestOrder.refused ||
                          chatLatestOrder.courierRefused
                            ? "is-refused"
                            : chatLatestOrder.isPaid
                              ? "is-paid"
                              : "is-unpaid")
                        }
                        title={`Последний заказ: ${shortChatOrderDate(chatLatestOrder.date)}, ${chatLatestOrder.amount.toLocaleString("ru-RU")} сум — нажмите для редактирования`}
                        onClick={() => {
                          setOrderToEdit(chatLatestOrder);
                          setOrderContext({ conversation: c, account: a });
                          setOrderRequest((x) => x + 1);
                        }}
                      >
                        <span>{shortChatOrderDate(chatLatestOrder.date)}</span>
                        <span aria-hidden="true">·</span>
                        <strong>
                          {chatLatestOrder.amount.toLocaleString("ru-RU")} сум
                        </strong>
                        <span aria-hidden="true">·</span>
                        <span>
                          {chatLatestOrder.refused ||
                          chatLatestOrder.courierRefused
                            ? "Отказ"
                            : chatLatestOrder.isPaid
                              ? "Опл."
                              : "Не опл."}
                        </span>
                      </button>
                    )}
                    <span className="context-right">
                      {a.state === "connected"
                        ? "Подключено"
                        : a.state === "offline"
                          ? "Нет подключения"
                          : "Не настроено"}
                    </span>
                  </div>
                </div>
                <div
                  className="messages"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    if (page !== "inbox") return;
                    chatScrollTop.current = el.scrollTop;
                    const distance =
                      el.scrollHeight - el.clientHeight - el.scrollTop;
                    followLatest.current = distance < 48;
                    setShowLatest(distance > 200);
                  }}
                >
                  <div className="messages-content">
                    {historyLoading && (
                      <p className="date-separator">Загружаем историю…</p>
                    )}
                    {selected && moreHistory[selected] && (
                      <button
                        className="secondary history-more"
                        disabled={historyPaging}
                        onClick={async () => {
                          if (historyPaging) return;
                          const id = selected;
                          setHistoryPagingId(id);
                          const el = bottom.current?.closest(".messages");
                          const height = el?.scrollHeight || 0,
                            top = el?.scrollTop || 0;
                          historyPages.current.set(
                            id,
                            (historyPages.current.get(id) || 1) + 1,
                          );
                          followLatest.current = false;
                          try {
                            await history(id);
                            requestAnimationFrame(() => {
                              if (el && selectedRef.current === id)
                                el.scrollTop = top + el.scrollHeight - height;
                            });
                          } catch (e) {
                            historyPages.current.set(
                              id,
                              Math.max(
                                1,
                                (historyPages.current.get(id) || 2) - 1,
                              ),
                            );
                            report(e);
                          } finally {
                            setHistoryPagingId((current) =>
                              current === id ? null : current,
                            );
                          }
                        }}
                      >
                        {historyPaging
                          ? "Загружаем…"
                          : "Загрузить предыдущие сообщения"}
                      </button>
                    )}
                    <MessageTimeline
                      messages={displayMessages}
                      platform={a.platform}
                      dismissed={dismissed}
                      setDismissed={setDismissed}
                      onReply={replyToMessage}
                      onEdit={editMessage}
                      onReact={reactMessage}
                      onDelete={deleteMessage}
                    />
                    <div ref={bottom} />
                  </div>
                </div>
                {showLatest && (
                  <button
                    className="latest-messages"
                    aria-label="К последним сообщениям"
                    onClick={() => {
                      followLatest.current = true;
                      bottom.current?.scrollIntoView({ block: "end" });
                      setShowLatest(false);
                    }}
                  >
                    <ArrowDown size={20} />
                  </button>
                )}
                <div className="composer-wrap">
                  {draftConflicts.includes(c.id) && (
                    <div role="alert" className="draft-conflict">
                      <p>
                        Черновик изменён на другом устройстве. Ваш текст
                        остаётся в поле.
                      </p>
                      <button type="button" onClick={() => resolveDraft(true)}>
                        Сохранить мой вариант
                      </button>
                      <button type="button" onClick={() => resolveDraft(false)}>
                        Взять вариант с сервера
                      </button>
                    </div>
                  )}
                  <div className="reply-account">
                    <span className={"platform " + a.platform}>
                      <PlatformIcon platform={a.platform} />
                    </span>
                    Ответ от <b>{a.name}</b>
                    <span className="draft-status">{draftState}</span>
                  </div>
                  <div className="quick-replies flex gap-2 mb-2">
                    <span className="quick-replies-label">Шаблоны:</span>
                    <div className="quick-reply-slots">
                      {slots.map((slot, i) => (
                        <button
                          key={slot.id}
                          className="bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-300"
                          title={
                            slot.text || "Настройте этот слот в настройках"
                          }
                          onClick={() =>
                            slot.text ? insertTemplate(i) : setPage("settings")
                          }
                        >
                          {slot.title || `+ Слот ${i + 1}`}
                        </button>
                      ))}
                    </div>
                    <button
                      className="ml-auto"
                      onClick={() => {
                        setTemplatesOpen((x) => !x);
                        setTemplateIndex(0);
                      }}
                    >
                      <Zap size={14} /> Шаблоны
                    </button>
                  </div>
                  {templatesOpen && (
                    <div
                      className="template-menu"
                      role="listbox"
                      aria-label="Шаблоны ответов"
                    >
                      {slots.map((slot, i) => (
                        <button
                          key={slot.id}
                          role="option"
                          aria-selected={templateIndex === i}
                          disabled={!slot.text}
                          className={templateIndex === i ? "selected" : ""}
                          onClick={() => insertTemplate(i)}
                        >
                          <b>{slot.title || `Слот ${i + 1}`}</b>
                          <span>{slot.text || "Не настроен"}</span>
                          {quickReplyHotkey(i) && (
                            <kbd>{quickReplyHotkey(i)}</kbd>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  {replyTargets[c.id] && !editing && (
                    <div className="reply-strip is-quote">
                      <Reply size={16} />
                      <div>
                        <b>Ответ на сообщение</b>
                        <span>{replyPreview(replyTargets[c.id]!)}</span>
                      </div>
                      <button
                        aria-label="Отменить ответ"
                        onClick={() =>
                          setReplyTargets((old) => ({
                            ...old,
                            [c.id]: undefined,
                          }))
                        }
                      >
                        <X size={16} />
                      </button>
                    </div>
                  )}
                  {uploadProgress && uploadProgress.conversationId === c.id && (
                    <div className="reply-strip is-upload-progress" role="status" aria-live="polite">
                      <div className="upload-progress-body">
                        <span>
                          Загрузка видео: {uploadProgress.name} · {uploadProgress.percent}% (
                          {(uploadProgress.loaded / (1024 * 1024)).toFixed(1)} /{" "}
                          {(uploadProgress.total / (1024 * 1024)).toFixed(1)} МБ)
                        </span>
                        <div className="upload-progress-track">
                          <span style={{ width: `${uploadProgress.percent}%` }} />
                        </div>
                      </div>
                      <button
                        aria-label="Отменить загрузку видео"
                        onClick={() => uploadAbortRef.current?.abort()}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  )}
                  {uploads[c.id] && !editing && (
                    <div className="reply-strip">
                      {uploads[c.id]?.kind === "video" ? (
                        <Upload size={18} />
                      ) : (
                        <img
                          src={"/api/uploads/" + uploads[c.id]?.id}
                          alt="Изображение для отправки"
                        />
                      )}
                      <span>
                        {uploads[c.id]?.name}
                        {uploads[c.id]?.kind === "video" && uploads[c.id]?.size
                          ? ` (${((uploads[c.id]!.size! / (1024 * 1024))).toFixed(1)} МБ)`
                          : ""}
                      </span>
                      <button
                        aria-label={
                          uploads[c.id]?.kind === "video"
                            ? "Убрать видео"
                            : "Убрать изображение"
                        }
                        onClick={() =>
                          setUploads((old) => ({ ...old, [c.id]: undefined }))
                        }
                      >
                        <X size={16} />
                      </button>
                    </div>
                  )}
                  {editing && (
                    <div className="reply-strip">
                      <span>Редактирование сообщения</span>
                      <button
                        aria-label="Отменить редактирование"
                        onClick={() => setEditing(null)}
                      >
                        <X size={16} />
                      </button>
                    </div>
                  )}
                  <div className="composer">
                    <div className="composer-input">
                      <textarea
                        ref={inputRef}
                        aria-label="Текст ответа"
                        placeholder="Напишите сообщение…"
                        value={editing?.text ?? drafts[c.id] ?? ""}
                        readOnly={sending}
                        onFocus={() => setComposerFocused(true)}
                        onBlur={(e) => {
                          if (!(
                            e.relatedTarget instanceof Element &&
                            e.relatedTarget.closest(
                              ".composer-wrap, .emoji-popover",
                            )
                          ))
                            setComposerFocused(false);
                        }}
                        onPaste={(e) => {
                          if (sending || uploading || editing) return;
                          const item = [...e.clipboardData.items].find(
                            (item) =>
                              item.kind === "file" &&
                              item.type.startsWith("image/"),
                          );
                          const file = item?.getAsFile();
                          if (file) {
                            e.preventDefault();
                            void attach(file);
                          }
                        }}
                        onChange={(e) => {
                          if (editing) {
                            setEditing({ ...editing, text: e.target.value });
                            return;
                          }
                          draft(e.target.value);
                          if (e.target.value === "/") {
                            setTemplatesOpen(true);
                            setTemplateIndex(0);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (
                            templatesOpen &&
                            [
                              "ArrowDown",
                              "ArrowUp",
                              "Enter",
                              "Escape",
                            ].includes(e.key)
                          ) {
                            e.preventDefault();
                            if (e.key === "Escape") setTemplatesOpen(false);
                            else if (e.key === "Enter")
                              insertTemplate(templateIndex);
                            else
                              setTemplateIndex((i) =>
                                nextTemplateIndex(
                                  i,
                                  e.key === "ArrowDown" ? 1 : -1,
                                  slots.length,
                                ),
                              );
                            return;
                          }
                          if (
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            !window.matchMedia("(pointer: coarse)").matches
                          ) {
                            e.preventDefault();
                            if (editing) void saveEdit();
                            else void send();
                          }
                        }}
                      />
                      <EmojiButton
                        key={c.id + ":" + (editing?.message.id ?? "draft")}
                        input={inputRef}
                        value={editing?.text ?? drafts[c.id] ?? ""}
                        disabled={sending}
                        onOpen={() => setTemplatesOpen(false)}
                        onChange={(text) => {
                          if (editing) setEditing({ ...editing, text });
                          else draft(text);
                        }}
                      />
                    </div>
                    <div className="composer-toolbar">
                      <input
                        ref={fileInput}
                        type="file"
                        accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/x-m4v,video/webm,.mov,.mp4,.m4v,.webm"
                        hidden
                        onChange={(e) => {
                          void attach(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                      <button
                        className="attachment-note"
                        aria-label="Прикрепить фото или видео"
                        disabled={uploading || sending || !!editing}
                        onClick={() => fileInput.current?.click()}
                      >
                        <Paperclip size={18} />
                        {uploading
                          ? uploadProgress
                            ? `${uploadProgress.percent}%`
                            : "Загрузка…"
                          : "Медиа"}
                      </button>
                      <button
                        type="button"
                        className="composer-video-search"
                        title="Поиск видеообзоров"
                        aria-label="Поиск видеообзоров"
                        disabled={sending}
                        onClick={openVideoReviews}
                      >
                        <Video size={18} />
                      </button>
                      <button
                        className="send"
                        aria-label={
                          sending
                            ? "Отправка…"
                            : editing
                              ? "Сохранить"
                              : "Отправить"
                        }
                        onPointerDown={(e) => e.preventDefault()}
                        disabled={
                          sending ||
                          (!(editing?.text ?? drafts[c.id])?.trim() &&
                            !uploads[c.id]) ||
                          uploading ||
                          instagramWindowClosed ||
                          !a.capabilities.text ||
                          a.state !== "connected"
                        }
                        onClick={() =>
                          editing ? void saveEdit() : void send()
                        }
                      >
                        <span className="send-label">
                          {sending
                            ? "Подождите…"
                            : editing
                              ? "Сохранить"
                              : "Отправить"}
                        </span>
                        {editing ? <Check size={16} /> : <Send size={16} />}
                      </button>
                    </div>
                  </div>
                  {instagramWindowClosed && (
                    <p className="instagram-window-note">
                      Для ответа через Jorik нужно новое сообщение клиента:
                      стандартное окно Instagram — 24 часа. Сейчас можно
                      ответить в приложении Instagram.
                    </p>
                  )}
                  {mode === "demo" && (
                    <div className="composer-bottom">
                      <button
                        onClick={() =>
                          action(() =>
                            api("/demo/incoming", "POST", {
                              conversationId: c.id,
                            }),
                          )
                        }
                      >
                        <Plus size={13} />
                        Тестовое входящее
                      </button>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="empty chat-empty">
                {mode === "real" && conversations.length === 0 ? (
                  <>
                    <h2>Подключите ваш Telegram</h2>
                    <p>
                      Вы уже вошли в Jorik. Теперь войдите в Telegram по номеру
                      телефона, чтобы загрузить ваши диалоги.
                    </p>
                    <button
                      className="primary"
                      style={{ marginTop: 20 }}
                      onClick={() => {
                        setAccountsExpanded(true);
                        setPage("settings");
                      }}
                    >
                      Подключить Telegram
                    </button>
                  </>
                ) : (
                  <>
                    <h2>Диалог не выбран</h2>
                    <p>Выберите диалог слева, чтобы ответить клиенту.</p>
                  </>
                )}
              </div>
            )}
          </section>
          {info && c && a && (
            <ContactInfoPanel
              c={c}
              a={a}
              messageCount={messages.length}
              unreadMarked={unreadMarkedId === c.id}
              latestOrder={chatLatestOrder}
              onOpenOrder={(order) => {
                setOrderToEdit(order);
                setOrderContext({ conversation: c, account: a });
                setOrderRequest((x) => x + 1);
              }}
              onClose={() => setInfo(false)}
              onMarkUnread={() => void markUnread(c.id)}
              onDelete={() =>
                void action(async () => {
                  await flushDrafts();
                  setDeletionTarget(c);
                })
              }
            />
          )}
        </div>
        {conversationMenu && (
          <ConversationContextMenu
            conversation={conversationMenu.conversation}
            x={conversationMenu.x}
            y={conversationMenu.y}
            onClose={() => setConversationMenu(null)}
            onToggleUnread={async (id, nextUnread) => {
              if (nextUnread) await markUnread(id);
              else await markRead(id);
            }}
            onTogglePin={togglePin}
          />
        )}
        {deletionTarget && (
          <DeleteConversationDialog
            conversation={deletionTarget}
            onClose={() => setDeletionTarget(null)}
            onDeleted={() => {
              setDeletionTarget(null);
              setSelected(null);
              setInfo(false);
              void refresh().catch(report);
            }}
          />
        )}
        {ordersMounted && (
          <ErrorBoundary inline fallbackTitle="Не удалось открыть заказы">
            <Suspense fallback={null}>
              <Orders
                onOpenChat={(id) => {
                  setPage("inbox");
                  setSelected(id);
                }}
                accounts={accounts}
                conversations={conversations}
                visible={page === "orders"}
                context={orderContext}
                editOrder={orderToEdit}
                openRequest={orderRequest}
                closeRequest={orderCloseRequest}
                onCloseRequest={() => {
                  setOrderContext(undefined);
                  setOrderToEdit(undefined);
                }}
                onPanelChange={setOrderPanelOpen}
              />
            </Suspense>
          </ErrorBoundary>
        )}
        {archiveMounted && (
          <ErrorBoundary inline fallbackTitle="Не удалось открыть архив">
            <Suspense fallback={null}>
              <ArchiveSearch
                open={archiveOpen}
                mode={archiveMode}
                onClose={closeArchive}
                onVideoJob={onVideoJob}
                sendingEntries={archiveJobs
                  .filter(
                    (j) =>
                      !j.deleted &&
                      j.conversationId === c?.id &&
                      ["preparing", "queued", "sending"].includes(j.state),
                  )
                  .flatMap((j) => (j.entryId ? [j.entryId] : []))}
                conversationId={c?.id}
                chatName={
                  c
                    ? `${c.username ? "@" + c.username.replace(/^@/, "") : c.name} (${a?.name || ""})`
                    : undefined
                }
              />
            </Suspense>
          </ErrorBoundary>
        )}
        {page === "settings" && (
          <ErrorBoundary inline fallbackTitle="Не удалось открыть настройки">
            <Suspense
              fallback={<p className="page-content">Загружаем настройки…</p>}
            >
              <SettingsView
              accountsExpanded={accountsExpanded}
              onToggleAccounts={() => setAccountsExpanded((value) => !value)}
              accountsContent={
                <>
                  <div className="account-grid">
                    {accounts.map((a) => (
                      <article className="account-card" key={a.id}>
                        <div className="account-card-top">
                          <span className={"platform large " + a.platform}>
                            <PlatformIcon platform={a.platform} />
                          </span>
                          <span className={"state-pill " + a.state}>
                            {a.state === "connected"
                              ? "Подключено"
                              : a.state === "offline"
                                ? "Нет связи"
                                : "Не настроено"}
                          </span>
                        </div>
                        <h2 className="account-display-name">
                          <StoreBadge name={a.name} color={a.color} />
                        </h2>
                        <p className="account-platform-label">
                          {a.platform === "telegram" ? "Telegram" : "Instagram"}{" "}
                          ·{" "}
                          {a.state === "connected"
                            ? "Готов к работе"
                            : "Требует внимания"}
                        </p>
                        <details className="account-details">
                          <summary>Настройка подключения</summary>
                          <AccountName account={a} onSaved={refresh} />
                          <p>
                            {a.platform === "telegram"
                              ? "Telegram"
                              : "Instagram"}{" "}
                            ·{" "}
                            {a.mode === "demo"
                              ? "Демонстрация"
                              : "Реальное подключение"}
                          </p>
                          <dl>
                            <dt>Адаптер</dt>
                            <dd>
                              {a.adapter === "demo"
                                ? "Демонстрационный"
                                : a.adapter === "telegram-mtproto"
                                  ? "Telegram MTProto"
                                  : a.adapter === "instagram-graph"
                                    ? "Instagram · Meta API"
                                    : "Не выбран"}
                            </dd>
                            <dt>Синхронизация</dt>
                            <dd>
                              {a.lastSync
                                ? `${date(a.lastSync)}, ${time(a.lastSync)}`
                                : "Ещё не выполнялась"}
                            </dd>
                            <dt>Возможности</dt>
                            <dd>
                              {a.capabilities.text
                                ? a.capabilities.images
                                  ? "Текст, фото, сохранённая история"
                                  : "Текст, сохранённая история"
                                : "Ожидают выбора API"}
                            </dd>
                          </dl>
                          {a.error && <p className="error">{a.error}</p>}
                          {mode === "real" && a.platform === "telegram" && (
                            <TelegramConnect
                              accountId={a.id}
                              active={page === "settings" && accountsExpanded}
                              onChange={() => void refresh().catch(report)}
                            />
                          )}
                          {mode === "real" && a.platform === "instagram" && (
                            <div className="instagram-connect">
                              <p>
                                {a.receiveMode === "webhook"
                                  ? a.webhookConfigured
                                    ? "Приём через вебхуки Meta. Фоновая загрузка списка чатов отключена. История выбранного диалога — до 10 сообщений по запросу."
                                    : "Фоновая загрузка отключена. Для новых сообщений нужно завершить настройку вебхуков Meta. Сохранённые чаты доступны."
                                  : "Проверка новых сообщений каждые 5 секунд: до 50 диалогов и 30 сообщений при открытии."}{" "}
                                Текстовые ответы — в течение 24 часов после
                                сообщения клиента. Фото и видео открываются в
                                чате; недоступные вложения — в Instagram.
                              </p>
                              <button
                                className="secondary"
                                onClick={() =>
                                  action(() =>
                                    api("/instagram/sync", "POST", {
                                      accountId: a.id,
                                    }),
                                  )
                                }
                              >
                                {a.receiveMode === "webhook"
                                  ? "Проверить подключение"
                                  : "Обновить Instagram"}
                              </button>
                              <button
                                className="secondary"
                                disabled={a.recentImport?.state === "running"}
                                onClick={() =>
                                  action(() =>
                                    api("/instagram/import-recent", "POST", {
                                      accountId: a.id,
                                    }),
                                  )
                                }
                              >
                                {a.recentImport?.state === "running"
                                  ? `Загружаем: ${a.recentImport.imported} из 50…`
                                  : "Загрузить 50 последних чатов"}
                              </button>
                              {a.recentImport?.error && (
                                <p className="error">{a.recentImport.error}</p>
                              )}
                            </div>
                          )}
                          {mode === "demo" && (
                            <button
                              className="secondary"
                              onClick={() =>
                                action(() =>
                                  api(
                                    `/demo/accounts/${a.id}/toggle`,
                                    "POST",
                                    {},
                                  ),
                                )
                              }
                            >
                              {a.state === "connected"
                                ? "Симулировать потерю связи"
                                : "Восстановить подключение"}
                            </button>
                          )}
                        </details>
                      </article>
                    ))}
                  </div>
                  <div className="note">
                    <Info size={20} />
                    <p>
                      {mode === "demo"
                        ? "Демонстрационный адаптер работает только локально. Сообщения не уходят во внешние сервисы."
                        : "Подключите каждый Telegram-аккаунт отдельно. Диалоги и ответы привязаны к выбранному аккаунту. Instagram принимает сообщения через вебхуки Meta."}
                    </p>
                  </div>
                </>
              }
              ownerName={ownerName}
              online={online}
              mode={mode}
              sound={notificationSound}
              onSaveOwner={async (name) => {
                await api("/settings", "PUT", { ownerName: name });
                setOwnerName(name);
              }}
              onLogout={localAccess ? undefined : () => setLogoutOpen(true)}
            />
            </Suspense>
          </ErrorBoundary>
        )}
      </main>
      {logoutOpen && (
        <LogoutDialog
          onCancel={() => setLogoutOpen(false)}
          onConfirm={logout}
        />
      )}
    </div>
  );
}
