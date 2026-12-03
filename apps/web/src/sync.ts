/**
 * When the team's GitLab data was last read (#69): noted from the pages' own responses, which
 * carry sync.syncedAt, so showing it never causes a GitLab request of its own.
 */
type Listener = (syncedAt: string | null) => void;

let latest: string | null = null;
const listeners = new Set<Listener>();

/** Notes a response body's sync time, if it has one. */
export function noteSync(body: unknown) {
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

export function onSync(l: Listener): () => void {
  listeners.add(l);
  l(latest);
  return () => listeners.delete(l);
}
