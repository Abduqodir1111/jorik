import { Check, Mail, X } from "lucide-react";
import Avatar from "./Avatar";
import StoreBadge from "./StoreBadge";
import type { Account, Conversation } from "../shared/types";

export default function ContactInfoPanel({
  c,
  a,
  messageCount,
  unreadMarked,
  onClose,
  onMarkUnread,
  onDelete,
}: {
  c: Conversation;
  a: Account;
  messageCount: number;
  unreadMarked?: boolean;
  onClose: () => void;
  onMarkUnread: () => void;
  onDelete: () => void;
}) {
  return (
    <aside className="info-panel">
      <button
        className="icon"
        aria-label="Закрыть информацию"
        onClick={onClose}
      >
        <X size={19} />
      </button>
      <Avatar name={c.name} conversationId={c.id} />
      <h2>{c.name}</h2>
      {c.username && <p>@{c.username.replace(/^@/, "")}</p>}
      <div className="info-panel-meta">
        <StoreBadge name={a.name} color={a.color} />
        <span aria-hidden="true">•</span>
        <span>{messageCount} сообщений</span>
      </div>
      <button
        type="button"
        className={
          "secondary info-unread-btn" + (unreadMarked ? " is-confirmed" : "")
        }
        onClick={onMarkUnread}
      >
        {unreadMarked ? <Check size={16} /> : <Mail size={16} />}
        <span>
          {unreadMarked ? "Отмечено непрочитанным" : "Отметить непрочитанным"}
        </span>
      </button>
      <button
        type="button"
        className="secondary conversation-delete"
        onClick={onDelete}
      >
        Удалить диалог
      </button>
    </aside>
  );
}
