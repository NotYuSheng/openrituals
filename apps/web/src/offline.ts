/**
 * Offline state (#29). The service worker answers API reads from its cache when the network
 * is down, marking them with X-OpenRituals-Offline (when the data was saved); the page shows
 * that, instead of pretending the data is live.
 */
type Listener = (savedAt: string | null) => void;

let savedAt: string | null = null;
const listeners = new Set<Listener>();

/** Notes whether a response came from the offline cache. */
export function noteResponse(res: Response) {
  const offline = res.headers.get("X-OpenRituals-Offline");
  if (offline !== savedAt) {
    savedAt = offline;
    for (const l of listeners) l(savedAt);
  }
}

export function onOfflineData(l: Listener): () => void {
  listeners.add(l);
  l(savedAt);
  return () => listeners.delete(l);
}

/** Forgets cached API data, e.g. on sign-out on a shared device. */
export async function clearOfflineData() {
  navigator.serviceWorker?.controller?.postMessage("clear-api-cache");
  // Each team's last agenda, kept for the sidebar (#357): the teams someone is in.
  try {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith("openrituals:agenda:")) localStorage.removeItem(k);
    }
  } catch {
    // Storage unavailable: nothing was kept.
  }
  await globalThis.caches?.delete("or-api-v1").catch(() => false);
}

/**
 * Stops this browser's push reminders for the person signing out, in every team, and drops
 * the browser's subscription, so the next person on the device doesn't get them.
 */
export async function forgetPush() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    if (!sub) return;
    await fetch("/api/v1/push/forget", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ endpoint: sub.endpoint }),
    }).catch(() => undefined);
    await sub.unsubscribe();
  } catch {
    // Signing out goes ahead regardless.
  }
}

/** Registers the service worker (production builds only: Vite's dev server has none). */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
