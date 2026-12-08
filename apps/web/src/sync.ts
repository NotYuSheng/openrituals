import { useEffect, useRef } from "react";

/**
 * When the team's GitLab data was last read (#69): noted from the pages' own responses, which
 * carry sync.syncedAt, so showing it never causes a GitLab request of its own.
 */
type Listener = (syncedAt: string | null) => void;

let latest: string | null = null;
let shownGroup: string | null = null;
const listeners = new Set<Listener>();

/**
 * Notes a response body's sync time, if it has one. With the request's URL, a late answer for
 * another team (asked before the switch) is ignored.
 */
export function noteSync(body: unknown, url?: string) {
  if (url && shownGroup !== null) {
    const asked = new URL(url, "http://localhost").searchParams.get("group");
    if (asked !== null && asked !== shownGroup) return;
  }
  const at = (body as { sync?: { syncedAt?: unknown } } | null)?.sync?.syncedAt;
  if (typeof at !== "string" || at === latest) return;
  latest = at;
  for (const l of listeners) l(latest);
}

/** Forgets the time (another team was chosen). */
export function resetSync() {
  latest = null;
  for (const l of listeners) l(null);
}

/**
 * Forgets the time only when the team really changes, so a second status (the phone drawer
 * opening next to the sidebar) doesn't wipe it on mount.
 */
export function syncGroup(group: string) {
  if (shownGroup !== null && shownGroup !== group) resetSync();
  shownGroup = group;
}

export function onSync(l: Listener): () => void {
  listeners.add(l);
  l(latest);
  return () => listeners.delete(l);
}

/**
 * Catching up with GitLab (#486): open pages read the team's GitLab data again every few
 * minutes while the tab is in view, and when you come back to it. The server's cache still
 * answers (5 minutes fresh), so GitLab isn't asked more often than before.
 */
export const CATCH_UP_MS = 3 * 60_000;
/** Back in view sooner than this after the last catch-up: nothing new to read yet. */
const BACK_MIN_MS = 60_000;
const catchers = new Set<() => void>();
let lastCatchUp = Date.now();
let stop: (() => void) | null = null;

function catchUp() {
  lastCatchUp = Date.now();
  for (const c of catchers) c();
}

function start() {
  const t = setInterval(() => {
    if (document.visibilityState === "visible") catchUp();
  }, CATCH_UP_MS);
  const back = () => {
    if (document.visibilityState === "visible" && Date.now() - lastCatchUp >= BACK_MIN_MS)
      catchUp();
  };
  document.addEventListener("visibilitychange", back);
  return () => {
    clearInterval(t);
    document.removeEventListener("visibilitychange", back);
  };
}

/** Called at each catch-up until the returned function is called. */
export function subscribeCatchUp(c: () => void): () => void {
  // A page just opened has just read (#486 review): coming back soon after reads nothing.
  lastCatchUp = Date.now();
  catchers.add(c);
  stop ??= start();
  return () => {
    catchers.delete(c);
    if (!catchers.size) {
      stop?.();
      stop = null;
    }
  };
}

/**
 * Runs `read` at each catch-up (not on mount): a page's quiet re-read, which must keep what's
 * typed, chosen and shown.
 */
export function useCatchUp(read: () => void) {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => subscribeCatchUp(() => latest.current()), []);
}
