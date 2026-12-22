/* App-shell caching only: authenticated /api/* data must never enter Cache Storage. */
const SHELL_CACHE = "jorik-shell-v7";
const SHELL_URLS = [
  "/",
  "/manifest.webmanifest",
  "/push-icon-192.png",
  "/apple-touch-icon.png",
  "/favicon.svg",
];
const STATIC_SHELL_PATHS = new Set([
  "/manifest.webmanifest",
  "/favicon.svg",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/push-icon-192.png",
  "/push-icon-512.png",
  "/audio/incoming.wav",
]);

function hasCaches() {
  return typeof caches !== "undefined";
}

async function updateAppBadge(count) {
  const nav = self.navigator;
  if (!nav || typeof count !== "number" || !Number.isFinite(count)) return;
  const n = Math.max(0, Math.floor(count));
  try {
    if (n > 0 && typeof nav.setAppBadge === "function") {
      await nav.setAppBadge(n);
    } else if (n === 0 && typeof nav.clearAppBadge === "function") {
      await nav.clearAppBadge();
    } else if (n === 0 && typeof nav.setAppBadge === "function") {
      await nav.setAppBadge(0);
    }
  } catch {
    /* Badging API is optional and must never break push delivery. */
  }
}

self.addEventListener("install", (event) => {
  const tasks = [self.skipWaiting()];
  if (hasCaches()) {
    tasks.push(
      caches
        .open(SHELL_CACHE)
        .then((cache) => cache.addAll(SHELL_URLS))
        .catch(() => {}),
    );
  }
  if (event && typeof event.waitUntil === "function") {
    event.waitUntil(Promise.all(tasks));
  }
});

self.addEventListener("activate", (event) => {
  const tasks = [self.clients.claim()];
  if (hasCaches()) {
    tasks.push(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((k) => k.startsWith("jorik-shell-") && k !== SHELL_CACHE)
              .map((k) => caches.delete(k)),
          ),
        )
        .catch(() => {}),
    );
  }
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener("fetch", (event) => {
  if (!hasCaches() || !event.request || event.request.method !== "GET") return;
  let url;
  try {
    url = new URL(event.request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname === "/sw.js" ||
    url.pathname === "/privacy" ||
    url.pathname === "/data-deletion"
  ) {
    return;
  }

  // Navigation requests (e.g. "/" or "/?conversation=...") serve cached shell immediately
  // and revalidate "/" in the background so cold/resumed PWA opens are instant.
  if (event.request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const cached = await cache.match("/");
        const refresh = fetch("/", { cache: "no-cache" })
          .then((res) => {
            const type = res.headers.get("content-type") || "";
            if (res.ok && type.includes("text/html")) {
              void cache.put("/", res.clone());
            }
            return res;
          })
          .catch(() => undefined);
        if (cached) {
          if (typeof event.waitUntil === "function") event.waitUntil(refresh);
          return cached;
        }
        const fresh = await refresh;
        if (fresh) return fresh;
        return fetch(event.request);
      })(),
    );
    return;
  }

  // Content-hashed Vite assets are immutable: cache-first.
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const cached = await cache.match(event.request);
        if (cached) return cached;
        const res = await fetch(event.request);
        if (res.ok) void cache.put(event.request, res.clone());
        return res;
      })(),
    );
    return;
  }

  // Static shell icons, manifest and notification sound: stale-while-revalidate.
  if (STATIC_SHELL_PATHS.has(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        const cached = await cache.match(event.request);
        const refresh = fetch(event.request)
          .then((res) => {
            if (res.ok) void cache.put(event.request, res.clone());
            return res;
          })
          .catch(() => undefined);
        if (cached) {
          if (typeof event.waitUntil === "function") event.waitUntil(refresh);
          return cached;
        }
        const fresh = await refresh;
        if (fresh) return fresh;
        return fetch(event.request);
      })(),
    );
  }
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data?.json() || {};
  } catch {
    /* Show a visible fallback. */
  }
  let url = new URL("/", self.location.origin);
  try {
    const candidate = new URL(data.url || "/", self.location.origin);
    if (candidate.origin === self.location.origin) url = candidate;
  } catch {
    /* Never open an untrusted URL. */
  }
  const tasks = [
    self.registration.showNotification(
      typeof data.title === "string" ? data.title.slice(0, 120) : "Jorik",
      {
        body:
          typeof data.body === "string"
            ? data.body.slice(0, 180)
            : "Новое сообщение",
        icon: "/push-icon-192.png",
        badge: "/push-icon-192.png",
        tag: typeof data.tag === "string" ? data.tag : undefined,
        data: { url: url.href },
      },
    ),
  ];
  if (typeof data.badge === "number") {
    tasks.push(updateAppBadge(data.badge));
  }
  event.waitUntil(Promise.all(tasks));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = new URL(
        event.notification.data?.url || "/",
        self.location.origin,
      );
      if (url.origin !== self.location.origin) return;
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const client = windows.find(
        (w) => new URL(w.url).origin === self.location.origin,
      );
      if (client) {
        // Keep the current page and unsent drafts alive.
        client.postMessage({
          type: "OPEN_CONVERSATION",
          conversationId: url.searchParams.get("conversation"),
        });
        await client.focus();
      } else await self.clients.openWindow(url.href);
    })(),
  );
});
