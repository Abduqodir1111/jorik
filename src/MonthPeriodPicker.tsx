import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import type { OrderPeriod } from "../shared/orders";

export const MONTH_NAMES_RU = [
  "Январь",
  "Февраль",
  "Март",
  "Апрель",
  "Май",
  "Июнь",
  "Июль",
  "Август",
  "Сентябрь",
  "Октябрь",
  "Ноябрь",
  "Декабрь",
] as const;

export const MONTH_SHORT_RU = [
  "Янв",
  "Фев",
  "Мар",
  "Апр",
  "Май",
  "Июн",
  "Июл",
  "Авг",
  "Сен",
  "Окт",
  "Ноя",
  "Дек",
] as const;

function shiftYearMonth(year: number, month: number, delta: number) {
  const d = new Date(year, month - 1 + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

function formatShortDate(iso: string) {
  if (!iso) return "…";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}.${m}.${y.slice(-2)}`;
}

export default function MonthPeriodPicker({
  year,
  month,
  from,
  to,
  periods,
  disabled,
  onSelectMonth,
  onApplyRange,
  onResetCurrent,
}: {
  year: number;
  month: number;
  from: string;
  to: string;
  periods: OrderPeriod[];
  disabled?: boolean;
  onSelectMonth: (year: number, month: number) => void;
  onApplyRange: (from: string, to: string) => void;
  onResetCurrent: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuYear, setMenuYear] = useState(year);
  const [draftFrom, setDraftFrom] = useState(from);
  const [draftTo, setDraftTo] = useState(to);
  const rootRef = useRef<HTMLDivElement>(null);

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const hasCustomRange = Boolean(from || to);
  const isCurrentMonth =
    !hasCustomRange && year === currentYear && month === currentMonth;

  const countByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of periods) {
      map.set(`${p.year}-${p.month}`, p.count);
    }
    return map;
  }, [periods]);

  const years = useMemo(() => {
    const set = new Set<number>([currentYear, year, menuYear]);
    for (const p of periods) set.add(p.year);
    return [...set].sort((a, b) => b - a);
  }, [periods, currentYear, year, menuYear]);

  const next = shiftYearMonth(year, month, 1);
  const nextCount = countByKey.get(`${next.year}-${next.month}`) ?? 0;

  useEffect(() => {
    if (!open) return;
    setMenuYear(year);
    setDraftFrom(from);
    setDraftTo(to);
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, year, from, to]);

  const triggerLabel = hasCustomRange
    ? `${formatShortDate(from)} — ${formatShortDate(to)}`
    : `${MONTH_NAMES_RU[month - 1]} ${year}`;

  return (
    <div
      ref={rootRef}
      className={"period-picker" + (disabled ? " is-muted" : "")}
    >
      <div className="period-stepper" role="group" aria-label="Выбор месяца">
        <button
          type="button"
          className="period-nav-btn"
          aria-label="Предыдущий месяц"
          title="Предыдущий месяц"
          onClick={() => {
            const prev = shiftYearMonth(year, month, -1);
            onSelectMonth(prev.year, prev.month);
            setOpen(false);
          }}
        >
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className={
            "period-trigger" + (hasCustomRange ? " is-custom-range" : "")
          }
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => setOpen((v) => !v)}
        >
          <Calendar size={14} aria-hidden="true" />
          <span>{triggerLabel}</span>
          <ChevronDown
            size={14}
            className={open ? "is-open" : ""}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          className={
            "period-nav-btn" +
            (!hasCustomRange && nextCount > 0 ? " has-next-orders" : "")
          }
          aria-label={
            nextCount > 0
              ? `Следующий месяц: ${MONTH_NAMES_RU[next.month - 1]} (${nextCount})`
              : "Следующий месяц"
          }
          title={
            nextCount > 0
              ? `${MONTH_NAMES_RU[next.month - 1]} ${next.year}: ${nextCount}`
              : "Следующий месяц"
          }
          onClick={() => {
            onSelectMonth(next.year, next.month);
            setOpen(false);
          }}
        >
          {!hasCustomRange && nextCount > 0 && (
            <span className="period-next-hint">
              {MONTH_NAMES_RU[next.month - 1]} ({nextCount})
            </span>
          )}
          <ChevronRight size={16} />
        </button>
      </div>

      {!isCurrentMonth && (
        <button
          type="button"
          className="period-current-btn"
          title="Вернуться к текущему месяцу"
          onClick={() => {
            onResetCurrent();
            setOpen(false);
          }}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>Текущий месяц</span>
        </button>
      )}

      {open && (
        <div
          className="period-popover"
          role="dialog"
          aria-label="Выбор периода заказов"
        >
          <div className="period-years" role="tablist" aria-label="Год">
            {years.map((y) => (
              <button
                key={y}
                type="button"
                role="tab"
                aria-selected={menuYear === y}
                className={menuYear === y ? "is-active" : ""}
                onClick={() => setMenuYear(y)}
              >
                {y}
              </button>
            ))}
          </div>

          <div className="period-months-grid">
            {MONTH_SHORT_RU.map((label, idx) => {
              const m = idx + 1;
              const cnt = countByKey.get(`${menuYear}-${m}`) ?? 0;
              const active = !hasCustomRange && year === menuYear && month === m;
              const isNow = currentYear === menuYear && currentMonth === m;
              return (
                <button
                  key={m}
                  type="button"
                  className={
                    "period-month-btn" +
                    (active ? " is-active" : "") +
                    (isNow ? " is-current" : "") +
                    (cnt === 0 ? " is-empty" : "")
                  }
                  onClick={() => {
                    onSelectMonth(menuYear, m);
                    setOpen(false);
                  }}
                >
                  <span>{label}</span>
                  {cnt > 0 && <small>{cnt}</small>}
                </button>
              );
            })}
          </div>

          <div className="period-custom-range">
            <div className="period-custom-title">Свой диапазон</div>
            <div className="period-custom-inputs">
              <label>
                <span>С</span>
                <input
                  type="date"
                  aria-label="Дата с"
                  value={draftFrom}
                  onChange={(e) => setDraftFrom(e.target.value)}
                />
              </label>
              <label>
                <span>По</span>
                <input
                  type="date"
                  aria-label="Дата по"
                  value={draftTo}
                  min={draftFrom || undefined}
                  onChange={(e) => setDraftTo(e.target.value)}
                />
              </label>
            </div>
            <div className="period-custom-actions">
              {(hasCustomRange || draftFrom || draftTo) && (
                <button
                  type="button"
                  className="period-range-clear"
                  onClick={() => {
                    setDraftFrom("");
                    setDraftTo("");
                    onApplyRange("", "");
                    setOpen(false);
                  }}
                >
                  Сбросить
                </button>
              )}
              <button
                type="button"
                className="primary period-range-apply"
                disabled={!draftFrom && !draftTo}
                onClick={() => {
                  onApplyRange(draftFrom, draftTo);
                  setOpen(false);
                }}
              >
                Применить
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
