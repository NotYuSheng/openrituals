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
  await globalThis.caches?.delete("or-api-v1").catch(() => false);
}

/** Registers the service worker (production builds only: Vite's dev server has none). */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
