import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

function createSwHarness(options?: { failBadge?: boolean; failNetwork?: boolean }) {
  const handlers: Record<string, Function> = {};
  const cacheMap = new Map<string, Map<string, any>>();
  const badgeCalls: Array<number | "clear"> = [];
  let shown: any;
  const fetchCalls: string[] = [];

  const getStore = (name: string) => {
    let store = cacheMap.get(name);
    if (!store) {
      store = new Map();
      cacheMap.set(name, store);
    }
    return store;
  };
  const keyOf = (req: any) => (typeof req === "string" ? req : req.url);

  const caches = {
    open: async (name: string) => {
      const store = getStore(name);
      return {
        match: async (req: any) => store.get(keyOf(req)),
        put: async (req: any, res: any) => {
          store.set(keyOf(req), res);
        },
        addAll: async (urls: string[]) => {
          for (const url of urls) {
            store.set(url, {
              ok: true,
              body: `cached:${url}`,
              headers: new Headers({ "content-type": "text/html" }),
              clone() {
                return this;
              },
            });
          }
        },
      };
    },
    keys: async () => [...cacheMap.keys()],
    delete: async (name: string) => cacheMap.delete(name),
  };

  const fetch = async (req: any) => {
    const url = keyOf(req);
    fetchCalls.push(url);
    if (options?.failNetwork) {
      throw new Error("offline");
    }
    return {
      ok: true,
      body: `network:${url}`,
      headers: new Headers({
        "content-type": url === "/" ? "text/html; charset=utf-8" : "application/javascript",
      }),
      clone() {
        return this;
      },
    };
  };

  const selfObj: any = {
    location: { origin: "https://inbox.storebooks.uz" },
    addEventListener: (name: string, fn: Function) => {
      handlers[name] = fn;
    },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => [],
      openWindow: async () => {},
    },
    registration: {
      showNotification: async (title: string, opts: any) => {
        shown = { title, ...opts };
      },
    },
    navigator: {
      setAppBadge: async (n: number) => {
        if (options?.failBadge) throw new Error("unsupported");
        badgeCalls.push(n);
      },
      clearAppBadge: async () => {
        if (options?.failBadge) throw new Error("unsupported");
        badgeCalls.push("clear");
      },
    },
  };

  vm.runInNewContext(fs.readFileSync("public/sw.js", "utf8"), {
    self: selfObj,
    caches,
    fetch,
    URL,
  });

  return {
    handlers,
    badgeCalls,
    fetchCalls,
    getShown: () => shown,
    cacheMap,
  };
}

test("sw push updates app badge count and keeps notification resilient if badge fails", async () => {
  const h = createSwHarness();
  let pending: Promise<unknown> = Promise.resolve();
  const waitUntil = (p: Promise<unknown>) => {
    pending = p;
  };

  h.handlers.push({
    data: { json: () => ({ title: "Клиент", body: "Привет", url: "/?conversation=1", badge: 4 }) },
    waitUntil,
  });
  await pending;
  assert.equal(h.getShown().title, "Клиент");
  assert.deepEqual(h.badgeCalls, [4]);

  h.handlers.push({
    data: { json: () => ({ title: "Клиент", body: "Прочитано", url: "/", badge: 0 }) },
    waitUntil,
  });
  await pending;
  assert.deepEqual(h.badgeCalls, [4, "clear"]);

  const resilient = createSwHarness({ failBadge: true });
  resilient.handlers.push({
    data: { json: () => ({ title: "Клиент", body: "Тест", url: "/", badge: 2 }) },
    waitUntil,
  });
  await pending;
  assert.equal(resilient.getShown().body, "Тест");
});

test("sw caches app shell and hashed assets while bypassing /api/* and /sw.js", async () => {
  const h = createSwHarness();
  let pending: Promise<unknown> = Promise.resolve();
  const waitUntil = (p: Promise<unknown>) => {
    pending = p;
  };

  h.handlers.install({ waitUntil });
  await pending;

  // Never intercept /api/*, /sw.js, or /archive-open.html
  for (const path of ["/api/inbox-sync", "/api/events", "/sw.js", "/archive-open.html?id=abc"]) {
    let responded = false;
    h.handlers.fetch({
      request: { method: "GET", mode: path.includes("archive-open") ? "navigate" : "cors", url: "https://inbox.storebooks.uz" + path },
      respondWith: () => {
        responded = true;
      },
      waitUntil,
    });
    assert.equal(responded, false, `must bypass ${path}`);
  }

  // Navigation request uses network-first and updates cached "/"
  let navResponse: Promise<any> | undefined;
  h.handlers.fetch({
    request: {
      method: "GET",
      mode: "navigate",
      url: "https://inbox.storebooks.uz/?conversation=abc",
    },
    respondWith: (p: Promise<any>) => {
      navResponse = p;
    },
    waitUntil,
  });
  const firstNav = await navResponse;
  assert.equal(firstNav.body, "network:/");
  assert.ok(h.fetchCalls.includes("/"));

  // Offline navigation falls back to cached "/"
  const offline = createSwHarness({ failNetwork: true });
  offline.handlers.install({ waitUntil });
  await pending;
  let offlineNav: Promise<any> | undefined;
  offline.handlers.fetch({
    request: {
      method: "GET",
      mode: "navigate",
      url: "https://inbox.storebooks.uz/?conversation=abc",
    },
    respondWith: (p: Promise<any>) => {
      offlineNav = p;
    },
    waitUntil,
  });
  assert.equal((await offlineNav).body, "cached:/");

  // Hashed /assets/* is cache-first
  const assetUrl = "https://inbox.storebooks.uz/assets/index-Abc123.js";
  let assetRes: Promise<any> | undefined;
  h.handlers.fetch({
    request: { method: "GET", mode: "no-cors", url: assetUrl },
    respondWith: (p: Promise<any>) => {
      assetRes = p;
    },
    waitUntil,
  });
  assert.equal((await assetRes).body, `network:${assetUrl}`);
  const callsAfterFirst = h.fetchCalls.length;

  h.handlers.fetch({
    request: { method: "GET", mode: "no-cors", url: assetUrl },
    respondWith: (p: Promise<any>) => {
      assetRes = p;
    },
    waitUntil,
  });
  assert.equal((await assetRes).body, `network:${assetUrl}`);
  assert.equal(h.fetchCalls.length, callsAfterFirst);
});
