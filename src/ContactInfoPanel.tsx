import { Check, Mail, Package, X } from "lucide-react";
import Avatar from "./Avatar";
import StoreBadge from "./StoreBadge";
import type { Order } from "../shared/orders";
import type { Account, Conversation } from "../shared/types";

function shortOrderDate(value: string) {
  const d = new Date(value + "T12:00:00");
  if (!Number.isFinite(+d)) return value;
  return d
    .toLocaleDateString("ru-RU", { day: "numeric", month: "short" })
    .replace(/\.$/, "");
}

function orderStatusMeta(order: Order) {
  if (order.refused || order.courierRefused) {
    return { label: "Отказ", tone: "refused" as const };
  }
  if (order.isPaid) {
    return { label: "Оплачено", tone: "paid" as const };
  }
  return { label: "Не оплачено", tone: "unpaid" as const };
}

export default function ContactInfoPanel({
  c,
  a,
  messageCount,
  unreadMarked,
  latestOrder,
  onOpenOrder,
  onClose,
  onMarkUnread,
  onDelete,
}: {
  c: Conversation;
  a: Account;
  messageCount: number;
  unreadMarked?: boolean;
  latestOrder?: Order | null;
  onOpenOrder?: (order: Order) => void;
  onClose: () => void;
  onMarkUnread: () => void;
  onDelete: () => void;
}) {
  const status = latestOrder ? orderStatusMeta(latestOrder) : null;
  return (
    <aside className="info-panel">
      <button
        className="icon"
        aria-label="Закрыть информацию"
        onClick={onClose}
      >
        <X size={19} />
      </button>
      <Avatar name={c.name} conversationId={c.id} hasAvatar={c.hasAvatar} />
      <h2>{c.name}</h2>
      {c.username && <p>@{c.username.replace(/^@/, "")}</p>}
      <div className="info-panel-meta">
        <StoreBadge name={a.name} color={a.color} />
        <span aria-hidden="true">•</span>
        <span>{messageCount} сообщений</span>
      </div>
      {c.hasRefusal && (
        <div className="contact-refusal-banner" role="alert">
          <strong>⚠️ Был отказ</strong>
          {c.refusalNote && <small>{c.refusalNote}</small>}
        </div>
      )}
      {latestOrder && status && (
        <button
          type="button"
          className="contact-latest-order"
          title="Открыть и отредактировать заказ"
          onClick={() => onOpenOrder?.(latestOrder)}
        >
          <div className="contact-latest-order-head">
            <span className="contact-latest-order-title">
              <Package size={14} />
              Последний заказ
            </span>
            <span className={"contact-order-pill is-" + status.tone}>
              {status.label}
            </span>
          </div>
          <div className="contact-latest-order-body">
            <span>{shortOrderDate(latestOrder.date)}</span>
            <span aria-hidden="true">·</span>
            <strong>{latestOrder.amount.toLocaleString("ru-RU")} сум</strong>
          </div>
        </button>
      )}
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
