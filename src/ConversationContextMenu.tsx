import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Mail, MailOpen, Pin, PinOff } from "lucide-react";
import type { Conversation } from "../shared/types";

export default function ConversationContextMenu({
  conversation,
  x,
  y,
  onClose,
  onToggleUnread,
  onTogglePin,
}: {
  conversation: Conversation;
  x: number;
  y: number;
  onClose: () => void;
  onToggleUnread: (id: string, unread: boolean) => Promise<void>;
  onTogglePin: (id: string, pinned: boolean) => Promise<void>;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const menu = useRef<HTMLDivElement>(null);
  const lock = useRef(false);
  const [position, setPosition] = useState({ x, y });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPosition({
      x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
    if (window.matchMedia("(pointer:fine)").matches) {
      el.focus({ preventScroll: true });
    }
  }, [x, y]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onScroll = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) onClose();
    };
    const close = () => onClose();

    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("wheel", onScroll, { passive: true, capture: true });
    window.addEventListener("touchmove", onScroll, {
      passive: true,
      capture: true,
    });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("wheel", onScroll, true);
      window.removeEventListener("touchmove", onScroll, true);
    };
  }, [onClose]);

  async function perform(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      if (mounted.current) onClose();
    } catch (e) {
      if (mounted.current) {
        setError(
          e instanceof Error ? e.message : "Не удалось выполнить действие",
        );
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const isUnread = conversation.unread > 0;
  const isPinned = Boolean(conversation.pinnedAt);

  return createPortal(
    <div
      ref={menu}
      className="message-context-menu conversation-context-menu"
      style={{ left: position.x, top: position.y }}
      role="menu"
      aria-label="Действия с диалогом"
      tabIndex={-1}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        role="menuitem"
        disabled={busy}
        onClick={() =>
          void perform(() => onToggleUnread(conversation.id, !isUnread))
        }
      >
        {isUnread ? <MailOpen size={16} /> : <Mail size={16} />}
        <span>
          {isUnread ? "Отметить прочитанным" : "Отметить непрочитанным"}
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={busy}
        onClick={() =>
          void perform(() => onTogglePin(conversation.id, !isPinned))
        }
      >
        {isPinned ? <PinOff size={16} /> : <Pin size={16} />}
        <span>{isPinned ? "Открепить" : "Закрепить"}</span>
      </button>
      {error && <p role="alert">{error}</p>}
    </div>,
    document.body,
  );
}
