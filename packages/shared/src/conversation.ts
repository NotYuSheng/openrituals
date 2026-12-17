/**
 * A page of the team conversation (#538): whole threads, newest last. The stores give the threads
 * in order; which of them a request gets is decided here.
 */

/** A message to the team and the answers under it, by its first message. */
export interface ThreadStart {
  id: string;
  createdAt: string;
}

/** Where a page starts. Opaque to clients; it still works once that message is deleted. */
export const threadCursor = (t: ThreadStart) => `${t.createdAt}~${t.id}`;

/** The thread a cursor points at, or the first one written since when it's gone. */
function indexOf(threads: readonly ThreadStart[], cursor: string): number {
  const at = cursor.lastIndexOf("~");
  const exact = threads.findIndex((t) => t.id === cursor.slice(at + 1));
  if (exact >= 0) return exact;
  const since = threads.findIndex((t) => t.createdAt >= cursor.slice(0, at));
  return since >= 0 ? since : threads.length;
}

export interface ThreadPageInput {
  /** The most threads; without, all of them. */
  limit?: number | undefined;
  /** Only those before this cursor. */
  before?: string | undefined;
  /** Reach back at least to this cursor, whatever the limit: what's already been loaded. */
  from?: string | undefined;
  /** Reach back at least to the thread this message started, whatever the limit. */
  thread?: string | undefined;
}

/** `threads` oldest first. */
export function threadPage(threads: readonly ThreadStart[], input: ThreadPageInput) {
  const end = input.before ? indexOf(threads, input.before) : threads.length;
  let start = input.limit ? Math.max(0, end - input.limit) : 0;
  if (!input.before) {
    if (input.from) start = Math.min(start, indexOf(threads, input.from));
    const i = input.thread ? threads.findIndex((t) => t.id === input.thread) : -1;
    if (i >= 0) start = Math.min(start, i);
  }
  const page = threads.slice(start, end);
  return {
    ids: page.map((t) => t.id),
    start: page[0] ? threadCursor(page[0]) : null,
    hasOlder: start > 0,
  };
}
