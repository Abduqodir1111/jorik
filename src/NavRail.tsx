import {
  MessageSquare,
  Package,
  Search,
  Settings,
  Moon,
  Sun,
} from "lucide-react";
export type NavPage = "inbox" | "orders" | "settings";
export default function NavRail({
  page,
  setPage,
  archiveOpen,
  setArchiveOpen,
  dark,
  toggleTheme,
  unreadCount,
  onResetChat,
}: {
  page: NavPage;
  setPage: (page: NavPage) => void;
  archiveOpen: boolean;
  setArchiveOpen: (value: boolean) => void;
  dark: boolean;
  toggleTheme: () => void;
  unreadCount: number;
  onResetChat: () => void;
}) {
  return (
    <aside
      className="sidebar bg-slate-900 dark:bg-black text-slate-400"
      aria-label="Основная навигация"
    >
      <button
        type="button"
        className="rail-logo"
        aria-label="Закрыть чат"
        title="Закрыть чат"
        onClick={onResetChat}
      >
        j<span aria-hidden="true">•</span>
      </button>
      <button
        className={"rail-button " + (page === "inbox" ? "active" : "")}
        aria-label="Входящие"
        aria-current={page === "inbox" ? "page" : undefined}
        title="Входящие"
        onClick={() => setPage("inbox")}
      >
        <MessageSquare size={22} />
        <span className="rail-label">Входящие</span>
        {unreadCount > 0 && <span className="rail-count">{unreadCount}</span>}
      </button>
      <button
        className={"rail-button " + (page === "orders" ? "active" : "")}
        aria-label="Заказы"
        aria-current={page === "orders" ? "page" : undefined}
        title="Заказы"
        onClick={() => setPage("orders")}
      >
        <Package size={22} />
        <span className="rail-label">Заказы</span>
      </button>
      <button
        className={"rail-button archive-nav " + (archiveOpen ? "active" : "")}
        aria-label="Поиск по архиву"
        title="Поиск по архиву"
        aria-haspopup="dialog"
        aria-expanded={archiveOpen}
        aria-controls="archive-search-drawer"
        onClick={() => setArchiveOpen(true)}
      >
        <Search size={22} />
        <span className="rail-label">Поиск</span>
      </button>
      <div className="rail-bottom">
        <button
          className="rail-button theme-nav"
          aria-label={dark ? "Светлая тема" : "Тёмная тема"}
          title={dark ? "Светлая тема" : "Тёмная тема"}
          onClick={toggleTheme}
        >
          {dark ? <Sun size={22} /> : <Moon size={22} />}
          <span className="rail-label">{dark ? "День" : "Ночь"}</span>
        </button>
        <button
          className={"rail-button " + (page === "settings" ? "active" : "")}
          aria-label="Настройки"
          aria-current={page === "settings" ? "page" : undefined}
          title="Настройки"
          onClick={() => setPage("settings")}
        >
          <Settings size={22} />
          <span className="rail-label">Настройки</span>
        </button>
      </div>
    </aside>
  );
}
