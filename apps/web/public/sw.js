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
const SHELL = "or-shell-v2";
const API = "or-api-v1";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL).then((c) => c.addAll(["/", "/manifest.webmanifest", "/icons/icon-192.png"])),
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
    // Pages: the network, else the cached shell (one page app: every route is index.html).
    event.respondWith(fetch(req).catch(() => caches.match("/").then((r) => r || Response.error())));
  } else {
    event.respondWith(shellAsset(req));
  }
});

async function apiRead(req) {
  const cache = await caches.open(API);
  try {
    const res = await fetch(req);
    if (res.ok) {
      const copy = res.clone();
      const headers = new Headers(copy.headers);
      headers.set("X-OpenRituals-Saved", new Date().toISOString());
      cache.put(req, new Response(await copy.blob(), { status: copy.status, headers }));
    }
    return res;
  } catch (err) {
    const saved = await cache.match(req);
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
    .then((res) => {
      if (res.ok) cache.put(req, res.clone());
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
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const open = wins.find((w) => w.url.startsWith(self.location.origin));
      if (open) return open.navigate(url).then((w) => (w || open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
