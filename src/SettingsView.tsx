import ConversationTrash from "./ConversationTrash";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Plus,
  Trash2,
  Check,
  LogOut,
  Volume2,
  Sun,
  Moon,
  Save,
  Users,
  ChevronRight,
  Bell,
  RefreshCw,
} from "lucide-react";
import { useOperator } from "./OperatorContext";
import { api } from "./api";
import type { CourierSyncConfig, CourierSyncStatus } from "../shared/orders";
import type { Mode } from "../shared/types";
import "./settings-view.css";
import { MAX_QUICK_REPLIES, quickReplyHotkey } from "../shared/quick-replies";
import { useWebPush } from "./useWebPush";

type Props = {
  accountsContent: ReactNode;
  accountsExpanded: boolean;
  onToggleAccounts: () => void;
  ownerName: string;
  online: boolean;
  mode: Mode;
  sound: {
    enabled: boolean;
    setEnabled: (v: boolean) => void;
    play: (preview?: boolean) => void;
    status: string;
  };
  onSaveOwner: (name: string) => Promise<void>;
  onLogout?: () => void;
};
export default function SettingsView({
  accountsContent,
  accountsExpanded,
  onToggleAccounts,
  ownerName,
  online,
  mode,
  sound,
  onSaveOwner,
  onLogout,
}: Props) {
  const push = useWebPush();
  const {
    fontSize,
    setFontSize,
    dark,
    toggleTheme,
    slots,
    addTemplate,
    removeTemplate,
    updateTemplate,
    saveStatus,
    saveSlots,
    templatesConflict,
    resolveTemplates,
    moveTemplate,
  } = useOperator();
  const [retrying, setRetrying] = useState(false);
  const [expandedSlotId, setExpandedSlotId] = useState<string | null>(null);
  const previousSlotCount = useRef(slots.length);
  const [name, setName] = useState(ownerName),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState("");
  const [courierUrl, setCourierUrl] = useState("");
  const [courierConfig, setCourierConfig] = useState<CourierSyncConfig | null>(
    null,
  );
  const [courierBusy, setCourierBusy] = useState(false);
  const [courierMsg, setCourierMsg] = useState("");
  useEffect(() => {
    let active = true;
    api<CourierSyncConfig>("/courier-sync/config")
      .then((cfg) => {
        if (!active) return;
        setCourierConfig(cfg);
        setCourierUrl(cfg.url);
      })
      .catch((e) => {
        if (!active) return;
        setCourierMsg(
          e instanceof Error
            ? e.message
            : "Не удалось загрузить настройки таблицы курьера",
        );
      });
    return () => {
      active = false;
    };
  }, []);
  async function saveCourierUrl() {
    if (courierBusy) return;
    setCourierBusy(true);
    setCourierMsg("");
    try {
      const cfg = await api<CourierSyncConfig>("/courier-sync/config", "PUT", {
        url: courierUrl,
      });
      setCourierConfig(cfg);
      setCourierUrl(cfg.url);
      setCourierMsg(
        cfg.spreadsheetId ? "Ссылка сохранена" : "Синхронизация отключена",
      );
    } catch (e) {
      setCourierMsg(
        e instanceof Error ? e.message : "Не удалось сохранить ссылку",
      );
    } finally {
      setCourierBusy(false);
    }
  }
  async function runCourierSync() {
    if (courierBusy) return;
    setCourierBusy(true);
    setCourierMsg("");
    try {
      const res = await api<{ ok: boolean; status: CourierSyncStatus }>(
        "/courier-sync/run",
        "POST",
        {},
      );
      setCourierConfig((old) =>
        old ? { ...old, status: res.status } : old,
      );
      setCourierMsg(
        res.status.error
          ? res.status.error
          : `Листов: ${res.status.checkedSheets} · Наших строк: ${res.status.matchedRows ?? 0} · Обновлено: ${res.status.updatedTotal} (оплачено: ${res.status.updatedPaid}, отказов: ${res.status.updatedRefused})`,
      );
    } catch (e) {
      setCourierMsg(
        e instanceof Error ? e.message : "Не удалось выполнить синхронизацию",
      );
    } finally {
      setCourierBusy(false);
    }
  }
  const previousOwnerName = useRef(ownerName);
  useEffect(() => {
    const previous = previousOwnerName.current;
    setName((current) => (current === previous ? ownerName : current));
    previousOwnerName.current = ownerName;
  }, [ownerName]);
  useEffect(() => {
    if (slots.length > previousSlotCount.current) {
      const added = slots.at(-1);
      if (added) setExpandedSlotId(added.id);
    }
    previousSlotCount.current = slots.length;
  }, [slots]);
  async function resolveQuickReplies(keepLocal: boolean) {
    if (retrying) return;
    setRetrying(true);
    try {
      await resolveTemplates(keepLocal);
    } catch (error) {
      setResult(
        error instanceof Error ? error.message : "Не удалось обновить шаблоны",
      );
    } finally {
      setRetrying(false);
    }
  }
  async function save() {
    if (busy) return;
    if (!name.trim()) {
      setResult("Введите отображаемое имя.");
      return;
    }
    setBusy(true);
    setResult("");
    try {
      await onSaveOwner(name.trim());
      setResult("Имя сохранено");
    } catch (e) {
      setResult(
        e instanceof Error ? e.message : "Не удалось сохранить настройки",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content settings-page redesigned-settings">
      <div className="settings-inner">
        <header className="settings-title">
          <h1>Настройки</h1>
        </header>

        <section className="settings-card settings-row-card accounts-settings-card">
          <button
            type="button"
            className="settings-accounts-toggle"
            aria-expanded={accountsExpanded}
            aria-controls="settings-account-connections"
            onClick={onToggleAccounts}
          >
            <Users size={19} aria-hidden="true" />
            <span>Аккаунты и подключения</span>
            <ChevronRight
              size={18}
              className={
                "settings-chevron" + (accountsExpanded ? " is-open" : "")
              }
              aria-hidden="true"
            />
          </button>
          {accountsExpanded && (
            <div id="settings-account-connections">{accountsContent}</div>
          )}
        </section>

        <section className="settings-card preferences-card">
          <header>
            <h2>Уведомления и внешний вид</h2>
          </header>

          <div className="settings-pref-row">
            <span className="settings-pref-label">
              <Bell size={16} aria-hidden="true" />
              Push-уведомления
            </span>
            {push.hint ? (
              <small className="settings-push-hint">{push.hint}</small>
            ) : (
              <button
                type="button"
                className="settings-switch"
                role="switch"
                aria-label={
                  push.enabled
                    ? "Отключить push-уведомления"
                    : "Включить push-уведомления"
                }
                aria-checked={push.enabled}
                disabled={!push.ready || push.busy}
                onClick={() =>
                  void (push.enabled ? push.disable() : push.enable())
                }
              >
                <span />
              </button>
            )}
          </div>
          {push.status && (
            <small className="settings-inline-status" role="status">
              {push.status}
            </small>
          )}
          {!push.hint && !push.ready && push.status && (
            <button
              type="button"
              className="secondary settings-retry-btn"
              onClick={push.retry}
            >
              Повторить подготовку уведомлений
            </button>
          )}

          <div className="settings-pref-row">
            <span className="settings-pref-label">Звук уведомлений</span>
            <div className="sound-controls-inline">
              <button
                type="button"
                className="sound-preview-icon"
                aria-label="Тест звука"
                title="Тест звука"
                onClick={() => sound.play(true)}
              >
                <Volume2 size={16} />
              </button>
              <button
                type="button"
                className="settings-switch"
                role="switch"
                aria-label="Звук новых сообщений"
                aria-checked={sound.enabled}
                onClick={() => sound.setEnabled(!sound.enabled)}
              >
                <span />
              </button>
            </div>
          </div>
          {sound.status && (
            <small className="settings-inline-status" role="status">
              {sound.status}
            </small>
          )}

          <div className="settings-pref-row settings-pref-segment-row">
            <span id="theme-label" className="settings-pref-label">
              Тема
            </span>
            <div
              className="settings-segments"
              role="group"
              aria-labelledby="theme-label"
            >
              <button
                type="button"
                aria-pressed={!dark}
                onClick={() => {
                  if (dark) toggleTheme();
                }}
              >
                <Sun size={14} />
                Светлая
              </button>
              <button
                type="button"
                aria-pressed={dark}
                onClick={() => {
                  if (!dark) toggleTheme();
                }}
              >
                <Moon size={14} />
                Тёмная
              </button>
            </div>
          </div>

          <div className="settings-pref-row settings-pref-segment-row">
            <span id="message-size-label" className="settings-pref-label">
              Размер текста
            </span>
            <div
              className="settings-segments"
              role="group"
              aria-labelledby="message-size-label"
            >
              {[14, 15, 18].map((size) => (
                <button
                  type="button"
                  key={size}
                  aria-pressed={fontSize === size}
                  onClick={() => setFontSize(size)}
                >
                  {size} px
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="settings-card replies-card">
          <header>
            <h2>Быстрые ответы</h2>
            <span className="slot-count">
              {slots.length} / {MAX_QUICK_REPLIES}
            </span>
          </header>
          <div className="template-accordion-list">
            {slots.map((slot, i) => {
              const isOpen = expandedSlotId === slot.id;
              const hotkey = quickReplyHotkey(i);
              return (
                <div
                  key={slot.id}
                  className={
                    "template-accordion-item" + (isOpen ? " is-open" : "")
                  }
                >
                  <button
                    type="button"
                    className="template-accordion-row"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedSlotId((cur) =>
                        cur === slot.id ? null : slot.id,
                      )
                    }
                  >
                    <span className="template-row-num">{i + 1}</span>
                    <span className="template-row-title">
                      {slot.title.trim() || `Слот ${i + 1}`}
                    </span>
                    {hotkey && <kbd className="template-hotkey">{hotkey}</kbd>}
                    <ChevronRight
                      size={16}
                      className={
                        "settings-chevron" + (isOpen ? " is-open" : "")
                      }
                      aria-hidden="true"
                    />
                  </button>
                  {isOpen && (
                    <div className="template-accordion-editor">
                      <div className="template-editor-bar">
                        <div className="template-order">
                          <button
                            type="button"
                            aria-label={`Переместить шаблон ${i + 1} вверх`}
                            disabled={i === 0}
                            onClick={() => moveTemplate(slot.id, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            aria-label={`Переместить шаблон ${i + 1} вниз`}
                            disabled={i === slots.length - 1}
                            onClick={() => moveTemplate(slot.id, 1)}
                          >
                            ↓
                          </button>
                        </div>
                        <button
                          type="button"
                          className="template-delete-inline"
                          aria-label={`Удалить шаблон ${i + 1}`}
                          onClick={() => removeTemplate(slot.id)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                      <label>
                        Название кнопки
                        <input
                          aria-label={`Название слота ${i + 1}`}
                          maxLength={40}
                          value={slot.title}
                          placeholder="Например, Доставка"
                          onChange={(e) => {
                            setResult("");
                            updateTemplate(slot.id, "title", e.target.value);
                          }}
                        />
                      </label>
                      <label>
                        Текст шаблона
                        <textarea
                          aria-label={`Текст слота ${i + 1}`}
                          rows={2}
                          maxLength={4000}
                          value={slot.text}
                          onChange={(e) => {
                            setResult("");
                            updateTemplate(slot.id, "text", e.target.value);
                          }}
                        />
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className="template-add"
            disabled={slots.length >= MAX_QUICK_REPLIES}
            onClick={addTemplate}
          >
            <Plus size={16} /> Добавить шаблон
          </button>
          {saveStatus && (
            <small className="settings-inline-status" role="status">
              {saveStatus}
            </small>
          )}
          {templatesConflict && (
            <div role="alert" className="template-conflict-box">
              <p>
                Шаблоны изменены другим продавцом. Ваши правки сохранены в
                форме.
              </p>
              <button
                type="button"
                disabled={retrying}
                onClick={() => void resolveQuickReplies(false)}
              >
                Загрузить с сервера
              </button>
              <button
                type="button"
                disabled={retrying}
                onClick={() => void resolveQuickReplies(true)}
              >
                Перезаписать моими шаблонами
              </button>
            </div>
          )}
          {!templatesConflict &&
            saveStatus &&
            !["Сохранено", "Сохранение…"].includes(saveStatus) && (
              <button
                type="button"
                className="secondary template-save-retry"
                disabled={retrying}
                onClick={async () => {
                  if (retrying) return;
                  setRetrying(true);
                  try {
                    await saveSlots();
                  } catch {
                    /* The shared save status contains the error. */
                  } finally {
                    setRetrying(false);
                  }
                }}
              >
                {retrying ? "Сохраняем…" : "Повторить сохранение шаблонов"}
              </button>
            )}
        </section>

        <section className="settings-card profile-card">
          <header>
            <h2>Профиль и синхронизация</h2>
          </header>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div className="profile-name-row">
              <input
                required
                maxLength={80}
                value={name}
                disabled={busy}
                onChange={(e) => {
                  setName(e.target.value);
                  setResult("");
                }}
                id="owner-display-name"
                aria-label="Отображаемое имя"
                placeholder="Имя владельца или оператора"
              />
              <button
                type="submit"
                className="primary settings-save"
                disabled={busy || !name.trim()}
                aria-label="Сохранить имя"
                title="Сохранить имя"
              >
                <Save size={16} />
                <span>{busy ? "…" : "Сохранить"}</span>
              </button>
            </div>
          </form>
          {result && (
            <small className="settings-inline-status" role="status">
              {result === "Имя сохранено" && <Check size={14} />}
              {result}
            </small>
          )}
          <div className="settings-server-compact">
            <span className={online ? "server-dot" : "server-dot offline"} />
            <span>
              {online ? "Соединение активно" : "Нет соединения"}
              {mode === "demo" ? " · Демо" : ""}
            </span>
          </div>
        </section>

        <section className="settings-card courier-sync-card">
          <header>
            <h2>Таблица курьера (Google Sheets)</h2>
          </header>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void saveCourierUrl();
            }}
          >
            <div className="profile-name-row">
              <input
                type="url"
                value={courierUrl}
                disabled={courierBusy}
                onChange={(e) => {
                  setCourierUrl(e.target.value);
                  setCourierMsg("");
                }}
                aria-label="Ссылка на Google Таблицу курьера"
                placeholder="https://docs.google.com/spreadsheets/d/…"
                autoComplete="off"
              />
              <button
                type="submit"
                className="primary settings-save"
                disabled={courierBusy}
                aria-label="Сохранить ссылку таблицы"
              >
                <Save size={16} />
                <span>Сохранить</span>
              </button>
            </div>
          </form>
          <div className="courier-sync-actions">
            <button
              type="button"
              className="secondary courier-sync-run"
              disabled={courierBusy || !courierConfig?.spreadsheetId}
              onClick={() => void runCourierSync()}
            >
              <RefreshCw
                size={15}
                className={courierBusy ? "is-spinning" : ""}
              />
              <span>
                {courierBusy ? "Синхронизация…" : "Синхронизировать сейчас"}
              </span>
            </button>
          </div>
          {courierConfig?.status.lastSyncAt && (
            <small className="settings-inline-status">
              Последняя синхронизация:{" "}
              {new Date(courierConfig.status.lastSyncAt).toLocaleString(
                "ru-RU",
                {
                  day: "2-digit",
                  month: "2-digit",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                },
              )}{" "}
              {courierConfig.status.error
                ? `· ошибка: ${courierConfig.status.error}`
                : `· листов: ${courierConfig.status.checkedSheets} · наших строк: ${courierConfig.status.matchedRows ?? 0} · обновлено: ${courierConfig.status.updatedTotal}`}
            </small>
          )}
          {courierMsg && (
            <small className="settings-inline-status" role="status">
              {courierMsg}
            </small>
          )}
        </section>

        <ConversationTrash />

        {onLogout && (
          <button
            type="button"
            className="settings-logout settings-logout-full"
            onClick={onLogout}
          >
            <LogOut size={16} aria-hidden="true" />
            Выйти из системы
          </button>
        )}
      </div>
    </div>
  );
}
