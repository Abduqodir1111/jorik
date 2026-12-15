import { X } from "lucide-react";
import Avatar from "./Avatar";
import type { Account, Conversation } from "../shared/types";
export default function ContactInfoPanel({
  c,
  a,
  messageCount,
  onClose,
  onMarkUnread,
  onDelete,
}: {
  c: Conversation;
  a: Account;
  messageCount: number;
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
      <p>@{c.username}</p>
      <dl>
        <dt>Источник</dt>
        <dd style={{ color: a.color }}>{a.name}</dd>
        <dt>История</dt>
        <dd>{messageCount} сообщений</dd>
      </dl>
      <button className="secondary" onClick={onMarkUnread}>
        Отметить непрочитанным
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
