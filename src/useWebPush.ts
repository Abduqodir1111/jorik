import { api } from "./api";
import { useEffect, useState } from "react";
let registration: Promise<ServiceWorkerRegistration> | undefined;
export function registerPushWorker() {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
  return (registration ??= navigator.serviceWorker
    .register("/sw.js", { updateViaCache: "none" })
    .then(() => navigator.serviceWorker.ready)
    .catch((e) => {
      registration = undefined;
      throw e;
    }));
}
function pushApi(url: string, method = "GET", body?: unknown) {
  return api<{ publicKey: string }>("/push/" + url, method, body);
}
function serverKey(value: string) {
  return Uint8Array.from(
    atob(
      (value + "=".repeat((4 - (value.length % 4)) % 4))
        .replace(/-/g, "+")
        .replace(/_/g, "/"),
    ),
    (c) => c.charCodeAt(0),
  );
}
function keysMatch(
  existing: ArrayBuffer | null | undefined,
  expected: Uint8Array,
) {
  if (!existing) return true;
  const current = new Uint8Array(existing);
  if (current.length !== expected.length) return false;
  for (let i = 0; i < current.length; i++) {
    if (current[i] !== expected[i]) return false;
  }
  return true;
}
/**
 * Re-registers an already-granted browser push subscription with the server
 * (e.g. after re-login, session expiry, or VAPID key rotation). Safe no-op if
 * push is unsupported or permission was not previously granted.
 */
export async function reconcilePushSubscription() {
  if (
    !window.isSecureContext ||
    !("Notification" in window) ||
    Notification.permission !== "granted" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return false;
  }
  const [reg, { publicKey }] = await Promise.all([
    registerPushWorker(),
    pushApi("config"),
  ]);
  if (!reg || !publicKey) return false;
  const key = serverKey(publicKey);
  let sub = await reg.pushManager.getSubscription();
  if (!sub) return false;
  if (!keysMatch(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe().catch(() => {});
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
  }
  await pushApi("subscriptions", "POST", sub.toJSON());
  return true;
}
export function useWebPush() {
  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  const needsInstall = ios && !standalone;
  const supported =
    window.isSecureContext &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window;
  const [retry, setRetry] = useState(0);
  const [ready, setReady] = useState(false),
    [enabled, setEnabled] = useState(false),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState("");
  useEffect(() => {
    if (!supported || needsInstall) return;
    let active = true;
    Promise.all([registerPushWorker(), pushApi("config")])
      .then(async ([reg]) => {
        const sub = await reg?.pushManager.getSubscription();
        if (sub && Notification.permission === "granted")
          await pushApi("subscriptions", "POST", sub.toJSON());
        if (active) {
          setEnabled(!!sub && Notification.permission === "granted");
          setReady(true);
        }
      })
      .catch(() => {
        if (active)
          setStatus(
            "Не удалось подготовить уведомления. Откройте настройки ещё раз.",
          );
      });
    return () => {
      active = false;
    };
  }, [supported, needsInstall, retry]);
  async function enable() {
    if (busy || !ready) return;
    // Must run synchronously inside the tap handler, before fetch/await (iOS).
    const permission = Notification.requestPermission();
    setBusy(true);
    setStatus("");
    try {
      if ((await permission) !== "granted")
        throw Error(
          "Уведомления не разрешены. Доступ можно изменить в настройках браузера или iPhone.",
        );
      const [{ publicKey }, reg] = await Promise.all([
        pushApi("config"),
        registerPushWorker(),
      ]);
      if (!reg) throw Error("Service Worker недоступен");
      let sub = await reg.pushManager.getSubscription();
      const key = serverKey(publicKey);
      if (
        sub &&
        sub.options.applicationServerKey &&
        Array.from(new Uint8Array(sub.options.applicationServerKey)).join() !==
          Array.from(key).join()
      ) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
      await pushApi("subscriptions", "POST", sub.toJSON());
      setEnabled(true);
      setStatus("Уведомления включены на этом устройстве.");
    } catch (e) {
      setStatus(
        e instanceof Error ? e.message : "Не удалось включить уведомления",
      );
    } finally {
      setBusy(false);
    }
  }
  async function disable() {
    if (busy) return;
    setBusy(true);
    setStatus("");
    try {
      const sub = await (
        await registerPushWorker()
      )?.pushManager.getSubscription();
      if (sub) {
        await pushApi("subscriptions", "DELETE", { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setEnabled(false);
      setStatus("Уведомления отключены на этом устройстве.");
    } catch {
      setStatus("Не удалось отключить уведомления. Повторите попытку.");
    } finally {
      setBusy(false);
    }
  }
  return {
    enabled,
    busy,
    ready,
    retry: () => setRetry((value) => value + 1),
    status,
    enable,
    disable,
    hint: needsInstall
      ? "На iPhone/iPad с iOS 16.4+ добавьте Jorik на экран «Домой» через меню «Поделиться» и откройте его по иконке."
      : !supported
        ? "Push-уведомления недоступны в этом браузере. Нужны HTTPS и поддержка Web Push."
        : "",
  };
}
