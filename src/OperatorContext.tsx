import { api, ApiError } from "./api";
import type { InboxState } from "../shared/inbox-sync";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  normalizeQuickReplies,
  MAX_QUICK_REPLIES,
  type QuickReply,
} from "../shared/quick-replies";
export type { QuickReply } from "../shared/quick-replies";
const Context = createContext<{
  fontSize: number;
  setFontSize: (size: number) => void;
  slots: QuickReply[];
  addTemplate: () => void;
  removeTemplate: (id: string) => void;
  updateTemplate: (id: string, field: "title" | "text", value: string) => void;
  hydrate: (value?: string, serverVersion?: string) => void;
  saveStatus: string;
  saveSlots: () => Promise<void>;
  templatesConflict: boolean;
  resolveTemplates: (keepLocal: boolean) => Promise<void>;
  moveTemplate: (id: string, direction: -1 | 1) => void;
  dark: boolean;
  toggleTheme: () => void;
}>(null!);
export const useOperator = () => useContext(Context);
export function OperatorProvider({ children }: { children: ReactNode }) {
  const [fontSize, setFontSize] = useState(() => {
    try {
      const size = Number(localStorage.getItem("jorik-font-size"));
      return [14, 15, 18].includes(size) ? size : 15;
    } catch {
      return 15;
    }
  });
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--message-font-size",
      fontSize + "px",
    );
    try {
      localStorage.setItem("jorik-font-size", String(fontSize));
    } catch {}
  }, [fontSize]);
  const [slots, setSlots] = useState<QuickReply[]>([]),
    [saveStatus, setSaveStatus] = useState("");
  const [dark, setDark] = useState(() => {
    try {
      return localStorage.getItem("jorik-theme") === "dark";
    } catch {
      return false;
    }
  });
  const [templatesConflict, setTemplatesConflict] = useState(false);
  const conflict = useRef(false);
  const latest = useRef(slots),
    dirty = useRef(false),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null),
    version = useRef(0),
    chain = useRef(Promise.resolve()),
    serverVersion = useRef<string | undefined>(undefined);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (meta) meta.content = dark ? "#131923" : "#ffffff";
    try {
      localStorage.setItem("jorik-theme", dark ? "dark" : "light");
    } catch {}
  }, [dark]);
  const hydrate = (value?: string, remoteVersion?: string) => {
    if (dirty.current) return;
    try {
      const parsed = normalizeQuickReplies(value ? JSON.parse(value) : []);
      if (parsed) {
        serverVersion.current = remoteVersion;
        latest.current = parsed;
        setSlots((old) =>
          JSON.stringify(old) === JSON.stringify(parsed) ? old : parsed,
        );
      }
    } catch {}
  };
  const headers = () => ({
    "Content-Type": "application/json",
    ...(serverVersion.current
      ? { "If-Match": JSON.stringify(serverVersion.current) }
      : {}),
  });
  async function persist(next: QuickReply[]) {
    if (conflict.current)
      throw new Error("Выберите способ разрешения конфликта шаблонов.");
    try {
      const data = await api<{ version: string }>(
        "/quick-replies",
        "PUT",
        next,
        undefined,
        headers(),
      );
      serverVersion.current = data.version;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        conflict.current = true;
        setTemplatesConflict(true);
        throw new Error(
          "Шаблоны изменены другим продавцом. Выберите, какой вариант сохранить.",
        );
      }
      throw error;
    }
  }
  async function resolveTemplates(keepLocal: boolean) {
    if (timer.current) clearTimeout(timer.current);
    await chain.current.catch(() => {});
    const remote = await api<InboxState>("/state");
    serverVersion.current = remote.quickRepliesVersion;
    conflict.current = false;
    setTemplatesConflict(false);
    if (keepLocal) await saveSlots();
    else {
      dirty.current = false;
      hydrate(remote.settings.quickReplies, remote.quickRepliesVersion);
      setSaveStatus("Сохранено");
    }
  }
  function changeTemplates(next: QuickReply[]) {
    latest.current = next;
    setSlots(next);
    dirty.current = true;
    setSaveStatus("Сохранение…");
    const revision = ++version.current;
    if (timer.current) clearTimeout(timer.current);
    if (conflict.current) {
      setSaveStatus("Шаблоны изменены на другом устройстве. Выберите версию.");
      return;
    }
    timer.current = setTimeout(() => {
      chain.current = chain.current
        .catch(() => {})
        .then(async () => {
          await persist(next);
          if (version.current === revision) {
            dirty.current = false;
            setSaveStatus("Сохранено");
          }
        })
        .catch((error: Error) =>
          setSaveStatus(
            error.message ||
              "Не удалось сохранить. Измените поле, чтобы повторить.",
          ),
        );
    }, 400);
  }
  function addTemplate() {
    if (latest.current.length >= MAX_QUICK_REPLIES) return;
    changeTemplates([
      ...latest.current,
      { id: crypto.randomUUID(), title: "", text: "" },
    ]);
  }
  function moveTemplate(id: string, direction: -1 | 1) {
    const from = latest.current.findIndex((slot) => slot.id === id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= latest.current.length) return;
    const next = [...latest.current];
    [next[from], next[to]] = [next[to], next[from]];
    changeTemplates(next);
  }
  function removeTemplate(id: string) {
    const slot = latest.current.find((slot) => slot.id === id);
    if (
      slot &&
      (slot.title.trim() || slot.text.trim()) &&
      !window.confirm("Удалить заполненный шаблон?")
    )
      return;
    changeTemplates(latest.current.filter((s) => s.id !== id));
  }
  function updateTemplate(id: string, field: "title" | "text", value: string) {
    changeTemplates(
      latest.current.map((s) => (s.id === id ? { ...s, [field]: value } : s)),
    );
  }
  async function saveSlots() {
    if (timer.current) clearTimeout(timer.current);
    const next = latest.current,
      revision = ++version.current;
    setSaveStatus("Сохранение…");
    const task = chain.current
      .catch(() => {})
      .then(async () => {
        await persist(next);
        if (version.current === revision) {
          dirty.current = false;
          setSaveStatus("Сохранено");
        }
      });
    chain.current = task.catch((error: Error) => {
      setSaveStatus(
        error.message || "Не удалось сохранить. Повторите попытку.",
      );
    });
    await task;
  }
  useEffect(() => {
    const flush = () => {
      if (dirty.current && !conflict.current)
        void fetch("/api/quick-replies", {
          method: "PUT",
          headers: headers(),
          body: JSON.stringify(latest.current),
          keepalive: new Blob([JSON.stringify(latest.current)]).size < 60000,
        }).catch(() => {});
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);
  return (
    <Context.Provider
      value={{
        fontSize,
        setFontSize,
        slots,
        addTemplate,
        removeTemplate,
        updateTemplate,
        hydrate,
        saveStatus,
        saveSlots,
        templatesConflict,
        resolveTemplates,
        moveTemplate,
        dark,
        toggleTheme: () => setDark((x) => !x),
      }}
    >
      {children}
    </Context.Provider>
  );
}
