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
  Server,
  Users,
  ChevronDown,
} from "lucide-react";
import { useOperator } from "./OperatorContext";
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
  const [name, setName] = useState(ownerName),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState("");
  const previousOwnerName = useRef(ownerName);
  useEffect(() => {
    const previous = previousOwnerName.current;
    setName((current) => (current === previous ? ownerName : current));
    previousOwnerName.current = ownerName;
  }, [ownerName]);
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
  const saveButton = (label: string) => (
    <button
      type="submit"
      className="primary settings-save"
      disabled={busy || !name.trim()}
    >
      <Save size={15} />
      {busy ? "Сохраняем…" : label}
    </button>
  );
  return (
    <div className="page-content settings-page redesigned-settings">
      <div className="settings-inner">
        <header className="settings-title">
          <div>
            <span className="eyebrow">ВАШЕ ПРОСТРАНСТВО</span>
            <h1>Настройки</h1>
            <p>
              Управление диалогами, быстрыми ответами и рабочим пространством.
            </p>
          </div>
        </header>
        <section className="settings-card accounts-settings-card">
          <button
            type="button"
            className="settings-accounts-toggle"
            aria-expanded={accountsExpanded}
            aria-controls="settings-account-connections"
            onClick={onToggleAccounts}
          >
            <Users size={20} aria-hidden="true" />
            <span>Аккаунты и подключения</span>
            <ChevronDown
              size={18}
              aria-hidden="true"
              style={{
                transform: accountsExpanded ? "rotate(180deg)" : undefined,
              }}
            />
          </button>
          <p>
            Управление подключениями Telegram и Instagram. Ответ отправляется
            через аккаунт, в который написал клиент.
          </p>
          {accountsExpanded && (
            <div id="settings-account-connections">{accountsContent}</div>
          )}
        </section>
        <section className="settings-card">
          <h2>Push-уведомления</h2>
          <p>
            Новые сообщения Telegram и Instagram, даже когда Jorik закрыт.
            Настройка действует для этого устройства.
          </p>
          {push.hint ? (
            <p>{push.hint}</p>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={!push.ready || push.busy}
              onClick={() =>
                void (push.enabled ? push.disable() : push.enable())
              }
            >
              {push.busy
                ? "Подождите…"
                : push.enabled
                  ? "Отключить push-уведомления"
                  : "Включить push-уведомления"}
            </button>
          )}
          {push.status && <p role="status">{push.status}</p>}
          {!push.hint && !push.ready && push.status && (
            <button type="button" onClick={push.retry}>
              Повторить подготовку уведомлений
            </button>
          )}
        </section>
        <section className="settings-card preferences-card">
          <header>
            <h2>Внешний вид и уведомления</h2>
            <p>
              Шрифт, тема и звук сохраняются на этом устройстве сразу после
              изменения.
            </p>
          </header>
          <div className="preferences-grid">
            <div>
              <span id="message-size-label">Размер текста сообщений</span>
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
            <div>
              <span>Звуковое уведомление</span>
              <div className="sound-controls">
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
                <span>{sound.enabled ? "Включён" : "Отключён"}</span>
                <button
                  type="button"
                  className="sound-preview"
                  onClick={() => sound.play(true)}
                >
                  <Volume2 size={14} />
                  Тест звука
                </button>
              </div>
              <small>Мягкий двойной сигнал для Telegram и Instagram.</small>
              {sound.status && <small role="status">{sound.status}</small>}
            </div>
          </div>
          <div className="theme-row">
            <div>
              <span id="theme-label">Цветовое оформление</span>
              <p>Выберите удобную тему для работы.</p>
            </div>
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
        </section>
        <section className="settings-card replies-card">
          <header>
            <div>
              <h2>Быстрые ответы на панели</h2>
              <p>
                Кнопка вставляет текст. Ctrl + 1–9 сразу отправляет шаблон в
                чат.
              </p>
            </div>
            <span className="slot-count">
              {slots.length} / {MAX_QUICK_REPLIES} шаблонов
            </span>
          </header>
          <div className="settings-slots">
            {slots.map((slot, i) => (
              <fieldset key={slot.id}>
                <legend>Слот {i + 1}</legend>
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
                {quickReplyHotkey(i) && <kbd>{quickReplyHotkey(i)}</kbd>}
                <button
                  type="button"
                  className="template-delete"
                  aria-label={`Удалить шаблон ${i + 1}`}
                  onClick={() => removeTemplate(slot.id)}
                >
                  <Trash2 size={16} />
                </button>
                <label>
                  Название кнопки
                  <input
                    aria-label={`Название слота ${i + 1}`}
                    maxLength={40}
                    value={slot.title}
                    placeholder="Например, 🚚 Доставка"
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
                    placeholder="Текст ответа клиенту…"
                    onChange={(e) => {
                      setResult("");
                      updateTemplate(slot.id, "text", e.target.value);
                    }}
                  />
                </label>
              </fieldset>
            ))}
          </div>
          <button
            type="button"
            className="template-add"
            disabled={slots.length >= MAX_QUICK_REPLIES}
            onClick={addTemplate}
          >
            <Plus size={16} /> Добавить шаблон
          </button>
          <small role="status">
            {saveStatus ||
              "Быстрые ответы автоматически сохраняются на сервере."}
          </small>
          {templatesConflict && (
            <div role="alert">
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
            <p>
              Измените имя и нажмите «Сохранить имя». Остальные параметры
              сохраняются в своих разделах.
            </p>
          </header>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <div>
              <label htmlFor="owner-display-name">Отображаемое имя</label>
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
                {saveButton("Сохранить имя")}
              </div>
            </div>
          </form>
          <p role="status">
            {result && (
              <>
                {result === "Имя сохранено" && <Check size={15} />}
                {result}
              </>
            )}
          </p>
          <div className="settings-server">
            <div>
              <strong>
                <Server size={16} />
                <span
                  className={online ? "server-dot" : "server-dot offline"}
                />
                {online
                  ? "Соединение с Jorik активно"
                  : "Нет соединения с Jorik"}
              </strong>
              <p>
                История, заказы и черновики хранятся на сервере.
                {mode === "demo" ? " Демонстрационный режим." : ""}
              </p>
            </div>
          </div>
        </section>
        <ConversationTrash />
        {onLogout && (
          <section
            className="settings-card settings-session-card"
            aria-label="Выход из аккаунта"
          >
            <p>Приём сообщений продолжится на сервере после выхода.</p>
            <button
              type="button"
              className="settings-logout"
              onClick={onLogout}
            >
              <LogOut size={16} aria-hidden="true" />
              Выйти из системы
            </button>
          </section>
        )}
      </div>
    </div>
  );
}
