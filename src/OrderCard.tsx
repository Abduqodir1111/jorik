import { memo, useState } from "react";
import {
  Ban,
  Calendar,
  Mail,
  MapPin,
  Package,
  Pencil,
  Phone,
  Trash2,
  Truck,
  MessageSquare,
} from "lucide-react";
import type { Order } from "../shared/orders";
import { formatUzPhone, nextDeliveryDate } from "../shared/order-form";
import { orderYandexMapUrl } from "../shared/location";

function orderSourceClass(source: string) {
  const s = source.trim().toLowerCase();
  if (s.includes("storebooks")) return "order-source-storebooks";
  if (s.includes("mangastore")) return "order-source-mangastore";
  return "order-source-other";
}

function orderSourceLabel(source: string) {
  const s = source.trim().toLowerCase();
  if (s.includes("storebooks")) return "Storebooks";
  if (s.includes("mangastore")) return "Mangastore";
  return source.trim();
}

type Props = {
  order: Order;
  busy: boolean;
  onEdit: (order: Order) => void;
  onRefuse: (order: Order) => void;
  onDelete: (order: Order) => void;
  onReschedule: (order: Order, nextDate: string) => void;
  onCourierRefuseDelete: (order: Order) => void;
  onOpenChat: (id: string) => void;
};
export default memo(function OrderCard({
  order,
  busy,
  onEdit,
  onRefuse,
  onDelete,
  onReschedule,
  onCourierRefuseDelete,
  onOpenChat,
}: Props) {
  const [rescheduling, setRescheduling] = useState(false);
  const [newDate, setNewDate] = useState(() => nextDeliveryDate());
  const phone = formatUzPhone(order.phone);
  const type =
    order.deliveryType === "mail"
      ? "Почта"
      : order.deliveryType === "pickup"
        ? "Самовывоз"
        : "Доставка";
  const Icon =
    order.deliveryType === "mail"
      ? Mail
      : order.deliveryType === "pickup"
        ? Package
        : Truck;
  const rawAddress = [order.district, order.address].filter(Boolean).join(", ");
  const addressText = rawAddress || "Адрес не указан";
  const mapUrl = orderYandexMapUrl(order.coordinates, rawAddress);
  const sourceClass = orderSourceClass(order.source);
  const storeLabel = orderSourceLabel(order.source);
  return (
    <article
      role="listitem"
      className={`order-card ${sourceClass} ${order.courierRefused ? "order-courier-refused" : ""} ${order.refused ? "order-refused" : order.isPaid ? "order-paid" : ""}`}
      aria-labelledby={`order-client-${order.id}`}
      title={order.source}
    >
      {order.courierRefused && (
        <div className="courier-refused-banner" role="alert">
          <span className="courier-refused-pill">Отказ у курьера</span>
          {!rescheduling ? (
            <div className="courier-refused-actions">
              <button
                type="button"
                className="courier-btn-reschedule"
                disabled={busy}
                onClick={() => {
                  setNewDate(nextDeliveryDate());
                  setRescheduling(true);
                }}
              >
                <Calendar size={13} aria-hidden="true" />
                Перенести
              </button>
              <button
                type="button"
                className="courier-btn-delete"
                disabled={busy}
                onClick={() => onCourierRefuseDelete(order)}
              >
                <Trash2 size={13} aria-hidden="true" />
                Удалить (отказ)
              </button>
            </div>
          ) : (
            <div className="courier-reschedule-row">
              <input
                type="date"
                aria-label="Новая дата доставки"
                value={newDate}
                onChange={(e) => setNewDate(e.target.value)}
              />
              <button
                type="button"
                className="primary courier-btn-confirm"
                disabled={busy || !newDate}
                onClick={() => {
                  onReschedule(order, newDate);
                  setRescheduling(false);
                }}
              >
                ОК
              </button>
              <button
                type="button"
                className="courier-btn-cancel"
                disabled={busy}
                onClick={() => setRescheduling(false)}
              >
                Отмена
              </button>
            </div>
          )}
        </div>
      )}
      <header className="order-card-header">
        <div className="order-card-client">
          <div className="order-client-line">
            <h3 id={`order-client-${order.id}`} title={order.client}>
              {order.client}
            </h3>
            {storeLabel && (
              <span className={"order-store-label " + sourceClass}>
                {storeLabel}
              </span>
            )}
          </div>
          {order.refused && <span className="order-tag refused">Отказ</span>}
        </div>
        <div
          className="order-actions"
          role="group"
          aria-label={`Действия с заказом ${order.client}`}
        >
          <button
            title="Редактировать заказ"
            aria-label="Редактировать заказ"
            onClick={() => onEdit(order)}
          >
            <Pencil size={16} />
          </button>
          <button
            disabled={busy}
            title={order.refused ? "Вернуть заказ" : "Отказ"}
            aria-label={order.refused ? "Вернуть заказ" : "Отказ"}
            onClick={() => onRefuse(order)}
          >
            <Ban size={16} />
          </button>
          <button
            disabled={busy}
            title="Удалить заказ"
            aria-label="Удалить заказ"
            onClick={() => onDelete(order)}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </header>
      <div className="order-card-contact">
        <a href={`tel:${order.phone}`}>
          <Phone size={14} aria-hidden="true" />
          {phone}
        </a>
        {order.additionalPhone && (
          <a href={`tel:${order.additionalPhone}`}>
            <Phone size={14} aria-hidden="true" />
            {formatUzPhone(order.additionalPhone)} <small>доп.</small>
          </a>
        )}
        <div className="order-card-logistics">
          <span className="order-card-type">
            <Icon size={14} aria-hidden="true" />
            <span>{type}</span>
            {order.deliveryType === "delivery" &&
              order.deliveryStatus === "delivered" && (
                <span className="delivery-status-badge is-delivered">
                  {order.courierPaymentMethod === "cash"
                    ? "Доставлено · Нал"
                    : order.courierPaymentMethod === "card"
                      ? "Доставлено · Карта"
                      : "Доставлено ✓"}
                </span>
              )}
            {order.deliveryType === "delivery" &&
              order.deliveryStatus === "in_transit" && (
                <span className="delivery-status-badge is-transit">В пути</span>
              )}
          </span>
          {order.deliveryType === "delivery" && (
            <div className="order-address-line">
              <p>{addressText}</p>
              {mapUrl && (
                <a
                  className="order-geo-link"
                  href={mapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={
                    order.coordinates
                      ? `Открыть в Яндекс Картах: ${order.coordinates}`
                      : `Найти адрес в Яндекс Картах: ${rawAddress}`
                  }
                  aria-label="Открыть в Яндекс Картах"
                >
                  <MapPin size={16} aria-hidden="true" />
                </a>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="order-card-items">
        <p className="order-items">{order.items}</p>
      </div>
      <footer className="order-card-footer">
        {order.conversationId && (
          <button
            type="button"
            onClick={() => onOpenChat(order.conversationId!)}
          >
            <MessageSquare size={14} aria-hidden="true" />В чат
          </button>
        )}
        <strong className="order-money">
          {order.amount.toLocaleString("ru-RU")} <small>сум</small>
        </strong>
        <span
          className={`order-tag ${order.refused ? "refused" : order.isPaid ? "paid" : "unpaid"}`}
        >
          {order.refused && !order.isPaid
            ? "—"
            : order.isPaid
              ? "Оплачено"
              : "Не оплачено"}
        </span>
      </footer>
    </article>
  );
});
