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
