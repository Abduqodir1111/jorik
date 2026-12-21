import { useId, useRef, useLayoutEffect, type ReactNode } from "react";
import { pluralOrders } from "../shared/orders";
import { ChevronDown } from "lucide-react";
export default function DayAccordion({
  title,
  mobileTitle,
  count,
  desktopSummary,
  mobileSummary,
  open,
  onToggle,
  actions,
  children,
}: {
  title: string;
  mobileTitle?: string;
  count: number;
  desktopSummary?: ReactNode;
  mobileSummary?: ReactNode;
  open: boolean;
  onToggle: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  const id = useId(),
    content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = content.current;
    if (!el) return;
    if (open) el.removeAttribute("hidden");
    else el.setAttribute("hidden", "until-found");
    const match = () => {
      if (!open) onToggle();
    };
    el.addEventListener("beforematch", match);
    return () => el.removeEventListener("beforematch", match);
  }, [open, onToggle]);
  return (
    <section className="order-group day-accordion">
      <header>
        <button
          className="day-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
        >
          <ChevronDown size={18} className={open ? "is-open" : ""} />
          <span className="day-toggle-text">
            <span className="day-toggle-headline">
              <h2 className="day-title-desktop">{title}</h2>
              <h2 className="day-title-mobile">{mobileTitle || title}</h2>
              <span className="day-count-desktop">{pluralOrders(count)}</span>
              <span className="day-count-mobile">· {count}</span>
              {desktopSummary && (
                <span className="day-summary-desktop">{desktopSummary}</span>
              )}
            </span>
            {mobileSummary && (
              <span className="day-summary-mobile">{mobileSummary}</span>
            )}
          </span>
        </button>
        <div className="day-actions">{actions}</div>
      </header>
      <div ref={content} id={id}>
        {children}
      </div>
    </section>
  );
}
