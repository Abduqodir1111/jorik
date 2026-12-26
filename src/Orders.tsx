import { api } from "./api";
import { generateOrderReport } from "../shared/order-report";
import DayAccordion from "./DayAccordion";
import MonthPeriodPicker, { MONTH_NAMES_RU } from "./MonthPeriodPicker";
import PreviewModal from "./PreviewModal";
import AdvancedExportModal from "./AdvancedExportModal";
import {
  generateDeliveryWorksheet,
  type DeliveryFilter,
  type DeliverySource,
  type DeliveryWorksheet,
} from "../shared/delivery-export";
import CompactOrderForm from "./CompactOrderForm";
import { customerOrderHistory, nextDeliveryDate } from "../shared/order-form";
import OrderCard from "./OrderCard";
import { coalesceAsync } from "./refresh-queue";
import { useEffect, useRef, useState, useMemo, useCallback } from "react";
import { Plus, X, Download, Eye, SlidersHorizontal, Filter } from "lucide-react";
import {
  localDate,
  monthDateRange,
  pluralOrders,
  type CustomerRefusal,
  type Order,
  type OrderInput,
  type OrderPeriod,
} from "../shared/orders";
import type { Account, Conversation } from "../shared/types";
import { exportToExcel, downloadDelivery } from "./orders-export";
async function request<T>(
  route: string,
  method = "GET",
  body?: unknown,
  version?: string,
  idempotencyKey?: string,
): Promise<T> {
  return api<T>("/orders" + route, method, body, undefined, {
    ...(version ? { "If-Match": JSON.stringify(version) } : {}),
    ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
  });
}
export type OrderContext = { conversation: Conversation; account: Account };
function blank(context?: OrderContext): OrderInput {
  return {
    conversationId: context?.conversation.id ?? null,
    client: context
      ? context.conversation.username || context.conversation.name
      : "",
    source: context?.account.name ?? "Офлайн",
    date: nextDeliveryDate(),
    phone: "+998",
    deliveryType: "delivery",
    district: "",
    address: "",
    coordinates: "",
    amount: 0,
    isPaid: false,
    items: "",
  };
}
function groupTitle(value: string) {
  const d = new Date(value + "T12:00:00");
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const prefix =
    value === localDate()
      ? "Сегодня, "
      : value === localDate(tomorrow)
        ? "Завтра, "
        : "";
  return (
    prefix +
    d.toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "long",
      year: "numeric",
    })
  );
}
function compactGroupTitle(value: string, includeYear = false) {
  const d = new Date(value + "T12:00:00");
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const prefix =
    value === localDate()
      ? "Сегодня, "
      : value === localDate(tomorrow)
        ? "Завтра, "
        : "";
  return (
    prefix +
    d
      .toLocaleDateString("ru-RU", {
        day: "numeric",
        month: "short",
        ...(includeYear ? { year: "numeric" } : {}),
      })
      .replace(/\.$/, "")
      .replace(/\s*г\.?$/, "")
  );
}
function compactSumK(value: number) {
  if (value >= 1000) {
    const thousands = Math.round(value / 1000);
    return `${thousands.toLocaleString("ru-RU")}к`;
  }
  return value.toLocaleString("ru-RU");
}
function summarizeDayOrders(items: Order[]) {
  let totalAmount = 0;
  let paidAmount = 0;
  for (const order of items) {
    if (order.refused) continue;
    totalAmount += order.amount;
    if (order.isPaid) paidAmount += order.amount;
  }
  const unpaidAmount = Math.max(0, totalAmount - paidAmount);
  return { totalAmount, paidAmount, unpaidAmount };
}
export default function Orders({
  visible,
  context,
  editOrder,
  openRequest,
  closeRequest,
  onCloseRequest,
  onPanelChange,
  accounts,
  conversations,
  onOpenChat,
}: {
  visible: boolean;
  accounts: Account[];
  conversations: Conversation[];
  onOpenChat: (id: string) => void;
  context?: OrderContext;
  editOrder?: Order;
  openRequest: number;
  closeRequest: number;
  onCloseRequest: () => void;
  onPanelChange: (open: boolean) => void;
}) {
  const [orders, setOrders] = useState<Order[]>([]),
    [form, setForm] = useState<OrderInput | null>(null),
    [editing, setEditing] = useState<Order | null>(null);
  const [historyOrders, setHistoryOrders] = useState<Order[]>([]);
  const [customerRefusals, setCustomerRefusals] = useState<CustomerRefusal[]>(
    [],
  );
  const [filters, setFilters] = useState({
    q: "",
    source: "ALL",
    type: "all",
    status: "all",
    from: "",
    to: "",
  });
  const [period, setPeriod] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const [periods, setPeriods] = useState<OrderPeriod[]>([]);
  const [searchLimit, setSearchLimit] = useState(50);
  const [total, setTotal] = useState(0),
    [listBusy, setListBusy] = useState(false);
  const loadRevision = useRef(0);
  const isGlobalSearch = Boolean(filters.q.trim());
  const hasCustomRange = Boolean(filters.from || filters.to);
  const [formContext, setFormContext] = useState<OrderContext | undefined>();
  const [dayOpen, setDayOpen] = useState<Record<string, boolean>>({});
  const [preview, setPreview] = useState<{
    sheet: DeliveryWorksheet;
    filter: DeliveryFilter;
  } | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const hasActiveFilters =
    filters.source !== "ALL" ||
    filters.type !== "all" ||
    filters.status !== "all";
  const [exportDay, setExportDay] = useState<string | null>(null);
  const exportLock = useRef(false);
  const [previewDay, setPreviewDay] = useState<string | null>(null);
  const previewLock = useRef(false);
  const createAttempt = useRef<{ payload: string; key: string } | null>(null);
  const saveLock = useRef(false);
  const orderActionLock = useRef(false);
  const [ordersLoaded, setOrdersLoaded] = useState(false);
  const autoPhone = useRef(false);
  const opening = useRef(false);
  const formOrigin = useRef<HTMLElement | null>(null);
  const initialForm = useRef("");
  const [amount, setAmount] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [history, setHistory] = useState(false);
  const historyDialog = useRef<HTMLDialogElement>(null),
    currentRequest = useRef(0);
  const loadPeriods = useCallback(async () => {
    try {
      const res = await request<{ periods: OrderPeriod[] }>("/periods");
      setPeriods(res.periods);
    } catch {
      // Period counts are auxiliary UI hints.
    }
  }, []);
  const load = useCallback(async () => {
    const revision = ++loadRevision.current;
    setListBusy(true);
    try {
      const params: Record<string, string> = {
        offset: "0",
        limit: isGlobalSearch ? String(searchLimit) : "2000",
        source: filters.source,
        type: filters.type,
        status: filters.status,
      };
      if (isGlobalSearch) {
        params.q = filters.q.trim();
      } else if (hasCustomRange) {
        if (filters.from) params.from = filters.from;
        if (filters.to) params.to = filters.to;
      } else {
        params.year = String(period.year);
        params.month = String(period.month);
      }
      const query = new URLSearchParams(params);
      const page = await request<{ items: Order[]; total: number }>(
        "/browse?" + query,
      );
      if (revision !== loadRevision.current) return;
      const data = page.items;
      setTotal(page.total);
      setOrders((old) =>
        JSON.stringify(old) === JSON.stringify(data) ? old : data,
      );
    } catch (e) {
      if (revision === loadRevision.current) setError((e as Error).message);
    } finally {
      if (revision === loadRevision.current) setListBusy(false);
    }
  }, [filters, isGlobalSearch, hasCustomRange, period, searchLimit]);
  useEffect(() => {
    if (!visible && !form) return;
    let active = true;
    const update = coalesceAsync(async () => {
      if (active) await Promise.all([load(), loadPeriods()]);
    });
    const timer = setTimeout(() => void update(), 200);
    const changed = () => void update();
    window.addEventListener("jorik:orders-changed", changed);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("jorik:orders-changed", changed);
    };
  }, [visible, !!form, load, loadPeriods]);
  const open = useCallback(
    async (order?: Order, ctx?: OrderContext) => {
      if (form || opening.current) return;
      opening.current = true;
      formOrigin.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      try {
        setOrdersLoaded(false);
        const conversationId = order?.conversationId ?? ctx?.conversation.id;
        setHistoryOrders(
          conversationId
            ? await request<Order[]>(
                "?conversationId=" + encodeURIComponent(conversationId),
              )
            : [],
        );
        setOrdersLoaded(true);
        autoPhone.current = false;
        let linked = order?.conversationId
          ? conversations.find((c) => c.id === order.conversationId)
          : undefined;
        if (order?.conversationId && !linked) {
          try {
            const response = await fetch(
              "/api/conversations/" + order.conversationId,
            );
            if (response.ok) linked = (await response.json()) as Conversation;
          } catch {
            // The order remains editable from its saved customer details.
          }
        }
        const account = linked
          ? accounts.find((a) => a.id === linked.accountId)
          : undefined;
        setFormContext(
          ctx ??
            (linked && account ? { conversation: linked, account } : undefined),
        );
        createAttempt.current = null;
        setEditing(order ?? null);
        const initial = order ? { ...order } : blank(ctx);
        initialForm.current = JSON.stringify({
          form: initial,
          amount: order ? String(order.amount) : "",
        });
        setForm(initial);
        setAmount(order ? String(order.amount) : "");
        setError("");
        setHistory(false);
      } catch (error) {
        setError((error as Error).message);
      } finally {
        opening.current = false;
      }
    },
    [!!form, conversations, accounts],
  );
  useEffect(() => {
    if (openRequest && openRequest !== currentRequest.current) {
      currentRequest.current = openRequest;
      open(editOrder, context);
    }
  }, [openRequest, editOrder, context]);
  useEffect(() => {
    onPanelChange(!!form);
  }, [!!form, onPanelChange]);
  useEffect(() => {
    if (history) historyDialog.current?.showModal();
    else historyDialog.current?.close();
  }, [history]);
  useEffect(() => {
    if (closeRequest) requestClose();
  }, [closeRequest]);
  useEffect(() => {
    if (!form) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        busy ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      requestClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [form, amount, busy]);
  function requestClose() {
    if (busy) return;
    const changed =
      form && JSON.stringify({ form, amount }) !== initialForm.current;
    if (
      changed &&
      !window.confirm(
        "Закрыть форму заказа? Несохранённые данные будут потеряны.",
      )
    )
      return;
    close();
  }
  function close() {
    setForm(null);
    setHistory(false);
    onCloseRequest();
    const origin = formOrigin.current;
    requestAnimationFrame(() => {
      if (origin?.isConnected) origin.focus({ preventScroll: true });
    });
  }
  useEffect(() => {
    if (!form?.conversationId || editing || !ordersLoaded || autoPhone.current)
      return;
    autoPhone.current = true;
    const previous = historyOrders.find(
      (o) => !o.refused && o.conversationId === form.conversationId,
    );
    if (previous)
      setForm((f) =>
        f && f.conversationId === previous.conversationId && f.phone === "+998"
          ? { ...f, phone: previous.phone }
          : f,
      );
  }, [form?.conversationId, editing, ordersLoaded, historyOrders]);
  const phoneHistory = useMemo(
    () => customerOrderHistory(historyOrders, form?.phone ?? "", editing?.id),
    [historyOrders, form?.phone, editing?.id],
  );
  useEffect(() => {
    if (!form || !/^\+998\d{9}$/.test(form.phone)) return;
    let active = true;
    void request<Order[]>("?phone=" + encodeURIComponent(form.phone))
      .then((data) => {
        if (active) setHistoryOrders(data);
      })
      .catch((error) => {
        if (active) setError((error as Error).message);
      });
    return () => {
      active = false;
    };
  }, [form?.phone]);
  const valid =
    !!form &&
    !!form.client.trim() &&
    /^\+998\d{9}$/.test(form.phone) &&
    (!form.additionalPhone ||
      (/^\+998\d{9}$/.test(form.additionalPhone) &&
        form.additionalPhone !== form.phone)) &&
    !!form.date &&
    amount !== "" &&
    Number.isFinite(Number(amount)) &&
    Number(amount) > 0 &&
    Number(amount) <= 1e12 &&
    !!form.items.trim() &&
    (form.deliveryType !== "delivery" || !!form.district);
  async function save() {
    if (!valid || !form || busy || saveLock.current) return;
    saveLock.current = true;
    setBusy(true);
    setError("");
    try {
      const {
        conversationId,
        client,
        source,
        storeId,
        date,
        phone,
        additionalPhone,
        deliveryType,
        district,
        address,
        coordinates,
        isPaid,
        items,
      } = form;
      const body: OrderInput = {
        conversationId,
        client,
        source,
        storeId,
        date,
        phone,
        additionalPhone,
        deliveryType,
        district,
        address,
        coordinates,
        isPaid,
        items,
        amount: Number(amount),
      };
      const payload = JSON.stringify(body);
      if (!editing && createAttempt.current?.payload !== payload)
        createAttempt.current = { payload, key: crypto.randomUUID() };
      await request(
        editing ? "/" + editing.id : "",
        editing ? "PUT" : "POST",
        body,
        editing?.updatedAt,
        editing ? undefined : createAttempt.current!.key,
      );
      await load();
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }
  const modify = useCallback(
    async (o: Order, kind: "delete" | "refuse") => {
      if (busy || orderActionLock.current) return;
      if (
        kind === "delete" &&
        !window.confirm(
          "Удалить заказ безвозвратно? Это действие нельзя отменить.",
        )
      )
        return;
      orderActionLock.current = true;
      setBusy(true);
      try {
        await request(
          "/" + o.id + (kind === "refuse" ? "/refused" : ""),
          kind === "delete" ? "DELETE" : "PATCH",
          kind === "refuse" ? { refused: !o.refused } : undefined,
          o.updatedAt,
        );
        await load();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        orderActionLock.current = false;
        setBusy(false);
      }
    },
    [busy, load],
  );
  const refuseOrder = useCallback(
    (order: Order) => void modify(order, "refuse"),
    [modify],
  );
  const deleteOrder = useCallback(
    (order: Order) => void modify(order, "delete"),
    [modify],
  );
  const rescheduleOrder = useCallback(
    async (order: Order, nextDate: string) => {
      if (busy || orderActionLock.current || !nextDate) return;
      orderActionLock.current = true;
      setBusy(true);
      try {
        await request(
          "/" + order.id + "/reschedule",
          "POST",
          { date: nextDate },
          order.updatedAt,
        );
        await load();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        orderActionLock.current = false;
        setBusy(false);
      }
    },
    [busy, load],
  );
  const courierRefuseDeleteOrder = useCallback(
    async (order: Order) => {
      if (busy || orderActionLock.current) return;
      if (
        !window.confirm(
          "Удалить заказ и сохранить в истории клиента пометку об отказе от доставки?",
        )
      )
        return;
      orderActionLock.current = true;
      setBusy(true);
      try {
        await request(
          "/" + order.id + "/courier-refuse-delete",
          "POST",
          {},
          order.updatedAt,
        );
        await load();
      } catch (e) {
        setError((e as Error).message);
      } finally {
        orderActionLock.current = false;
        setBusy(false);
      }
    },
    [busy, load],
  );
  useEffect(() => {
    if (!form) {
      setCustomerRefusals([]);
      return;
    }
    const validPhone = /^\+998\d{9}$/.test(form.phone) ? form.phone : "";
    const convId = form.conversationId || "";
    if (!validPhone && !convId) {
      setCustomerRefusals([]);
      return;
    }
    let active = true;
    const params = new URLSearchParams();
    if (validPhone) params.set("phone", validPhone);
    if (convId) params.set("conversationId", convId);
    void request<CustomerRefusal[]>("/refusals?" + params.toString())
      .then((list) => {
        if (active) setCustomerRefusals(list);
      })
      .catch(() => {
        if (active) setCustomerRefusals([]);
      });
    return () => {
      active = false;
    };
  }, [form?.phone, form?.conversationId]);
  const groups = useMemo(() => {
    const map = new Map<string, Order[]>();
    for (const order of orders) {
      const list = map.get(order.date) || [];
      list.push(order);
      map.set(order.date, list);
    }
    return [...map]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([day, items]) => ({
        day,
        items,
        sheet: generateDeliveryWorksheet(items),
        totals: summarizeDayOrders(items),
      }));
  }, [orders]);
  async function previewDayFile(day: string) {
    if (previewLock.current) return;
    previewLock.current = true;
    setPreviewDay(day);
    try {
      const data = await request<Order[]>(
        "/export?" +
          new URLSearchParams({
            startDate: day,
            endDate: day,
            source: "ALL",
            scope: "all",
          }),
      );
      setPreview({
        sheet: generateDeliveryWorksheet(data),
        filter: {
          startDate: day,
          endDate: day,
          source: "ALL",
        },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка предпросмотра");
    } finally {
      previewLock.current = false;
      setPreviewDay(null);
    }
  }
  const periodTotals = useMemo(() => summarizeDayOrders(orders), [orders]);
  const exportDefaults = useMemo(() => {
    const source = (filters.source as DeliverySource) || "ALL";
    if (hasCustomRange) {
      const fallback = localDate();
      const startDate = filters.from || filters.to || fallback;
      const endDate = filters.to || filters.from || fallback;
      return { startDate, endDate, source };
    }
    const range = monthDateRange(period.year, period.month);
    return { startDate: range.startDate, endDate: range.endDate, source };
  }, [filters.source, filters.from, filters.to, hasCustomRange, period]);
  async function exportDayFile(day: string) {
    if (exportLock.current) return;
    exportLock.current = true;
    setExportDay(day);
    try {
      const data = await request<Order[]>(
        "/export?" +
          new URLSearchParams({
            startDate: day,
            endDate: day,
            source: "ALL",
            scope: "all",
          }),
      );
      await exportToExcel(data, day);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ошибка экспорта");
    } finally {
      exportLock.current = false;
      setExportDay(null);
    }
  }
  return (
    <>
      {visible && (
        <section className="orders-page page-content">
          <div className="orders-top-bar">
            <header className="orders-heading">
              <h1>
                Заказы <small>{total}</small>
              </h1>
              <div className="orders-heading-actions">
                <button
                  type="button"
                  className="orders-export-btn"
                  title="Расширенный экспорт"
                  aria-label="Расширенный экспорт"
                  onClick={() => setAdvanced(true)}
                >
                  <SlidersHorizontal size={16} />
                  <span>Расширенный экспорт</span>
                </button>
                <button
                  type="button"
                  className={
                    "orders-filter-toggle" +
                    (filtersOpen ? " is-open" : "") +
                    (hasActiveFilters ? " has-active" : "")
                  }
                  aria-expanded={filtersOpen}
                  aria-label="Фильтры заказов"
                  title="Фильтры"
                  onClick={() => setFiltersOpen((v) => !v)}
                >
                  <Filter size={16} />
                  <span>Фильтры</span>
                </button>
                <button
                  type="button"
                  className="primary"
                  onClick={() => open()}
                >
                  <Plus size={18} />
                  <span>Заказ</span>
                </button>
              </div>
            </header>
            <form
              className={"order-filters" + (filtersOpen ? " is-open" : "")}
              onSubmit={(e) => e.preventDefault()}
              aria-label="Фильтры заказов"
            >
              <div className="order-filter-search">
                <input
                  type="search"
                  aria-label="Поиск заказов"
                  value={filters.q}
                  placeholder="Поиск за всё время: клиент, телефон, книга"
                  onChange={(e) => {
                    setSearchLimit(50);
                    setFilters({ ...filters, q: e.target.value });
                  }}
                />
              </div>
              <div className="order-filters-extra">
                <label className="order-filter-source">
                  <span>Магазин</span>
                  <select
                    aria-label="Магазин"
                    value={filters.source}
                    onChange={(e) => {
                      setSearchLimit(50);
                      setFilters({ ...filters, source: e.target.value });
                    }}
                  >
                    <option value="ALL">Все магазины</option>
                    <option>STOREBOOKS</option>
                    <option>MANGASTORE</option>
                  </select>
                </label>
                <label className="order-filter-type">
                  <span>Получение</span>
                  <select
                    aria-label="Способ получения"
                    value={filters.type}
                    onChange={(e) => {
                      setSearchLimit(50);
                      setFilters({ ...filters, type: e.target.value });
                    }}
                  >
                    <option value="all">Получение: все</option>
                    <option value="delivery">Доставка</option>
                    <option value="pickup">Самовывоз</option>
                    <option value="mail">Почта</option>
                  </select>
                </label>
                <label className="order-filter-status">
                  <span>Статус</span>
                  <select
                    aria-label="Статус оплаты"
                    value={filters.status}
                    onChange={(e) => {
                      setSearchLimit(50);
                      setFilters({ ...filters, status: e.target.value });
                    }}
                  >
                    <option value="all">Все статусы</option>
                    <option value="unpaid">Не оплачено</option>
                    <option value="paid">Оплачено</option>
                    <option value="not_delivered">Не доставлено</option>
                    <option value="courier_refused">Отказы</option>
                  </select>
                </label>
              </div>
            </form>
          </div>
          <div className="orders-period-bar">
            <MonthPeriodPicker
              year={period.year}
              month={period.month}
              from={filters.from}
              to={filters.to}
              periods={periods}
              disabled={isGlobalSearch}
              onSelectMonth={(year, month) => {
                setPeriod({ year, month });
                setFilters((f) => ({ ...f, from: "", to: "" }));
              }}
              onApplyRange={(from, to) => {
                setFilters((f) => ({ ...f, from, to }));
              }}
              onResetCurrent={() => {
                const now = new Date();
                setPeriod({
                  year: now.getFullYear(),
                  month: now.getMonth() + 1,
                });
                setFilters((f) => ({ ...f, from: "", to: "" }));
              }}
            />
            {isGlobalSearch ? (
              <div className="orders-global-search-banner" role="status">
                <span>
                  Найдено <strong>{pluralOrders(total)}</strong> за всё время
                </span>
                <button
                  type="button"
                  className="orders-clear-search"
                  aria-label="Очистить поиск"
                  onClick={() => {
                    setSearchLimit(50);
                    setFilters((f) => ({ ...f, q: "" }));
                  }}
                >
                  <X size={14} />
                  <span>Сбросить</span>
                </button>
              </div>
            ) : (
              <div className="orders-period-summary" aria-label="Итоги периода">
                <span className="period-summary-title">
                  {hasCustomRange
                    ? "Итого за диапазон"
                    : `${MONTH_NAMES_RU[period.month - 1]} ${period.year}`}
                </span>
                <span className="day-sum-sep" aria-hidden="true">
                  ·
                </span>
                <span className="period-summary-count">
                  {pluralOrders(total)}
                </span>
                {periodTotals.totalAmount > 0 && (
                  <>
                    <span className="day-sum-sep" aria-hidden="true">
                      ·
                    </span>
                    <strong className="day-sum-total">
                      {periodTotals.totalAmount.toLocaleString("ru-RU")} сум
                    </strong>
                    <span className="day-sum-split period-summary-split-desktop">
                      (
                      <span className="day-sum-paid">
                        опл. {periodTotals.paidAmount.toLocaleString("ru-RU")}
                      </span>
                      {" / "}
                      <span className="day-sum-unpaid">
                        к опл.{" "}
                        {periodTotals.unpaidAmount.toLocaleString("ru-RU")}
                      </span>
                      )
                    </span>
                    {periodTotals.paidAmount > 0 && (
                      <span className="day-sum-split period-summary-split-mobile">
                        (опл. {compactSumK(periodTotals.paidAmount)})
                      </span>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          {error && !form && (
            <p role="alert" className="orders-error">
              {error}
            </p>
          )}
          {!orders.length && !listBusy && (
            <div className="orders-empty">
              <h2>Заказы не найдены</h2>
              <p>Измените фильтры или добавьте заказ.</p>
            </div>
          )}
          {groups.map(({ day, items, sheet, totals }, index) => (
            <DayAccordion
              key={day}
              title={groupTitle(day)}
              mobileTitle={compactGroupTitle(day, isGlobalSearch)}
              count={items.length}
              desktopSummary={
                totals.totalAmount > 0 ? (
                  <>
                    <span className="day-sum-sep" aria-hidden="true">
                      ·
                    </span>
                    <strong className="day-sum-total">
                      {totals.totalAmount.toLocaleString("ru-RU")} сум
                    </strong>
                    <span className="day-sum-split">
                      (
                      <span className="day-sum-paid">
                        опл. {totals.paidAmount.toLocaleString("ru-RU")}
                      </span>
                      {" / "}
                      <span className="day-sum-unpaid">
                        к опл. {totals.unpaidAmount.toLocaleString("ru-RU")}
                      </span>
                      )
                    </span>
                  </>
                ) : null
              }
              mobileSummary={
                totals.totalAmount > 0
                  ? totals.paidAmount > 0
                    ? `${totals.totalAmount.toLocaleString("ru-RU")} сум (опл. ${compactSumK(totals.paidAmount)})`
                    : `${totals.totalAmount.toLocaleString("ru-RU")} сум`
                  : null
              }
              open={dayOpen[day] ?? index < 3}
              onToggle={() =>
                setDayOpen((old) => ({
                  ...old,
                  [day]: !(old[day] ?? index < 3),
                }))
              }
              actions={
                <>
                  <button
                    aria-label={`Предпросмотр доставок ${day}`}
                    title="Предпросмотр"
                    disabled={!sheet.rows.length || previewDay !== null}
                    onClick={() => void previewDayFile(day)}
                  >
                    <Eye size={16} />
                    <span>{previewDay === day ? "…" : "Предпросмотр"}</span>
                  </button>
                  <button
                    aria-label={`Скачать Excel для курьера ${day}`}
                    title="Скачать Excel"
                    disabled={!sheet.rows.length || exportDay !== null}
                    onClick={() => void exportDayFile(day)}
                  >
                    <Download size={16} />
                    <span>{exportDay === day ? "…" : "Excel"}</span>
                  </button>
                </>
              }
            >
              <div
                className="orders-grid"
                role="list"
                aria-label={`Заказы на ${groupTitle(day)}`}
              >
                {items.map((o) => (
                  <OrderCard
                    key={o.id}
                    order={o}
                    busy={busy}
                    onEdit={open}
                    onRefuse={refuseOrder}
                    onDelete={deleteOrder}
                    onReschedule={rescheduleOrder}
                    onCourierRefuseDelete={courierRefuseDeleteOrder}
                    onOpenChat={onOpenChat}
                  />
                ))}
              </div>
            </DayAccordion>
          ))}
          {isGlobalSearch && orders.length < total && (
            <nav className="order-pagination" aria-label="Загрузить ещё результаты">
              <button
                type="button"
                className="secondary orders-load-more"
                disabled={listBusy}
                onClick={() => setSearchLimit((n) => n + 50)}
              >
                {listBusy
                  ? "Загрузка…"
                  : `Показать ещё (показано ${orders.length} из ${total})`}
              </button>
            </nav>
          )}
        </section>
      )}
      {advanced && (
        <AdvancedExportModal
          defaultStartDate={exportDefaults.startDate}
          defaultEndDate={exportDefaults.endDate}
          defaultSource={exportDefaults.source}
          onClose={() => setAdvanced(false)}
          onResult={async (data, filter) => {
            const sheet = generateOrderReport(data, filter);
            setAdvanced(false);
            setPreview({ sheet, filter });
          }}
        />
      )}
      {preview && (
        <PreviewModal
          sheet={preview.sheet}
          filter={preview.filter}
          onClose={() => setPreview(null)}
        />
      )}
      {form && (
        <aside
          className={
            "order-drawer compact-order-drawer " +
            (form.deliveryType !== "delivery" ? "is-pickup" : "is-delivery")
          }
          aria-label="Оформление заказа"
        >
          <CompactOrderForm
            value={form}
            context={formContext}
            amount={amount}
            onAmount={setAmount}
            onChange={(patch) => setForm((f) => (f ? { ...f, ...patch } : f))}
            history={phoneHistory}
            refusals={customerRefusals}
            onHistory={() => setHistory(true)}
            editing={!!editing}
            busy={busy}
            valid={valid}
            error={error}
            onSave={() => void save()}
            onCancel={requestClose}
          />
        </aside>
      )}
      <dialog
        ref={historyDialog}
        className="order-history"
        aria-labelledby="order-history-title"
        onCancel={() => setHistory(false)}
      >
        <header>
          <h2 id="order-history-title">Заказы {form?.phone}</h2>
          <button
            className="icon"
            aria-label="Закрыть историю"
            onClick={() => setHistory(false)}
          >
            <X />
          </button>
        </header>
        {phoneHistory.map((o) => (
          <article key={o.id}>
            <strong>
              {groupTitle(o.date)} · {o.source}
            </strong>
            <p>{o.items}</p>
            <small>
              {o.amount.toLocaleString("ru-RU")} сум ·{" "}
              {o.refused ? "Отказ" : o.isPaid ? "Оплачено" : "Не оплачено"} ·{" "}
              {o.deliveryType === "pickup"
                ? "Самовывоз"
                : o.deliveryType === "mail"
                  ? "Почта"
                  : o.district}
            </small>
          </article>
        ))}
      </dialog>
    </>
  );
}
