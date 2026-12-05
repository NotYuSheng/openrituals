import { z } from "zod";

/**
 * Pages through growing lists (#207): newest first, `limit` per page, and an opaque `cursor`
 * naming the last item already shown (its time and id), so a page never repeats or skips an
 * item when new ones arrive. Answers carry `next`: the cursor for the following page, or null.
 */
export interface Cursor {
  at: string;
  id: string;
}

export const encodeCursor = (c: Cursor): string =>
  Buffer.from(JSON.stringify([c.at, c.id])).toString("base64url");

/** An ISO 8601 instant with an offset: what cursors carry, nothing looser. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
/** Ids as the lists have them: an audit entry's number, or a UUID. */
export const NUMERIC_ID = /^\d{1,18}$/;
export const UUID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The cursor a client sent back, or null when it isn't one of ours: a strict instant and an id
 * of the list's own shape, so a crafted one is a 400, never a server error or a silent restart.
 */
export function decodeCursor(s: string, id: RegExp): Cursor | null {
  try {
    const v = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    if (
      Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === "string" &&
      INSTANT.test(v[0]) &&
      !Number.isNaN(Date.parse(v[0])) &&
      typeof v[1] === "string" &&
      id.test(v[1])
    ) {
      return { at: v[0], id: v[1] };
    }
  } catch {
    // not a cursor
  }
  return null;
}

export const cursorParam = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .meta({ description: "From the previous page's `next`: the page after it" });

export const limitParam = (fallback: number, most: number) =>
  z.coerce
    .number()
    .int()
    .min(1)
    .max(most)
    .default(fallback)
    .meta({ description: `How many per page (at most ${most})` });

/**
 * One page from a list fetched with `limit + 1` items: the page, and the cursor for the next
 * one when there's more.
 */
export function pageOf<T>(
  items: readonly T[],
  limit: number,
  cursorOf: (item: T) => Cursor,
): { items: T[]; next: string | null } {
  const shown = items.slice(0, limit);
  const last = shown.at(-1);
  return {
    items: shown,
    next: items.length > limit && last ? encodeCursor(cursorOf(last)) : null,
  };
}

export const badCursor = {
  error: "invalid_request",
  message: "That cursor isn't from this list: start again without one",
} as const;
