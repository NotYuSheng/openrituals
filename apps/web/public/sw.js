/*
 * OpenRituals service worker (#29). No build step: plain JavaScript.
 *
 * - The app shell (pages, scripts, styles, icons) is cached as it loads, so the app opens
 *   without a network.
 * - API reads (GET /api/v1/...) go to the network first; each answer is kept, and served
 *   when the network is down, marked with an X-OpenRituals-Offline header carrying the time
 *   it was saved. Sign-in, writes, event streams and calendar feeds are never cached.
 * - Push messages show a notification; tapping it opens the page it names.
 */
const SHELL = "or-shell-v4";
const API = "or-api-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(["/", "/theme.js", "/manifest.webmanifest", "/icons/icon-192.png"])),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL && k !== API).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

// Who you are (/api/v1/me) is cached too, so the app opens offline; sign-out clears it.
const neverCache = (url) =>
  url.pathname.startsWith("/auth/") ||
  // Served by the API, not the app: never the offline shell.
  url.pathname === "/llms.txt" ||
  url.pathname === "/mcp" ||
  url.pathname === "/openapi.json" ||
  url.pathname.startsWith("/docs") ||
  url.pathname.endsWith("/events") ||
  url.pathname.startsWith("/api/v1/calendar/feed/");

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || neverCache(url)) return;

  if (url.pathname.startsWith("/api/v1/")) {
    event.respondWith(apiRead(req));
  } else if (req.mode === "navigate") {
    event.respondWith(page(req));
  } else {
    event.respondWith(shellAsset(req));
  }
});

/**
 * Pages: the network, else the cached shell (one page app: every route is index.html). Each
 * page that loads becomes the shell, so the offline copy matches the deployed assets.
 */
async function page(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    // Only the app's own page becomes the offline shell, never another document.
    if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) {
      await cache.put("/", res.clone());
      await pruneAssets(cache, await res.clone().text());
    }
    return res;
  } catch {
    return (await cache.match("/")) || Response.error();
  }
}

/** Drops built assets the current page no longer uses, so old builds don't pile up. */
async function pruneAssets(cache, html) {
  for (const req of await cache.keys()) {
    const path = new URL(req.url).pathname;
    if (path.startsWith("/assets/") && !html.includes(path)) await cache.delete(req);
  }
}

/**
 * What a read is saved and found under. The team conversation's grows as it's read again (#542
 * review), so each sprint has one copy, the latest; older pages and links aren't kept apart.
 */
function savedAs(req) {
  const url = new URL(req.url);
  if (url.pathname !== "/api/v1/team-conversation") return { key: req, save: true };
  const part = url.searchParams.has("before");
  const save = !part && !url.searchParams.has("message");
  if (!part) for (const p of ["from", "message"]) url.searchParams.delete(p);
  return { key: url.href, save };
}

async function apiRead(req) {
  const { key, save } = savedAs(req);
  const cache = await caches.open(API);
  try {
    const res = await fetch(req);
    if (res.ok && save) {
      const copy = res.clone();
      const headers = new Headers(copy.headers);
      headers.set("X-OpenRituals-Saved", new Date().toISOString());
      await cache.put(key, new Response(await copy.blob(), { status: copy.status, headers }));
    }
    return res;
  } catch (err) {
    const saved = await cache.match(key);
    if (!saved) throw err;
    const headers = new Headers(saved.headers);
    headers.set("X-OpenRituals-Offline", saved.headers.get("X-OpenRituals-Saved") || "unknown");
    return new Response(await saved.blob(), { status: saved.status, headers });
  }
}

async function shellAsset(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req);
  // Hashed assets never change; others refresh in the background.
  const update = fetch(req)
    .then(async (res) => {
      if (res.ok) await cache.put(req, res.clone());
      return res;
    })
    .catch(() => hit || Response.error());
  return hit || update;
}

// The page asks for this on sign-out, so a shared device keeps no one's data.
self.addEventListener("message", (event) => {
  if (event.data === "clear-api-cache") event.waitUntil(caches.delete(API));
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "OpenRituals", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "OpenRituals", {
      body: data.body || "",
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: data.tag || "openrituals",
      data: { url: data.url || "/today" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/today", self.location.origin).href;
  event.waitUntil(
    (async () => {
      // Only windows this worker controls (matchAll's default) can be navigated; use one,
      // else open a new window.
      const mine = (await self.clients.matchAll({ type: "window" }))[0];
      if (mine) {
        try {
          const w = await mine.navigate(url);
          if (w) return w.focus();
        } catch {
          // Not controlled after all (e.g. opened before this worker): open a fresh window.
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
