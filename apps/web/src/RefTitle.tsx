import { RefTitlesSchema, type RefTitle as Title } from "@openrituals/shared";
import { useEffect, useSyncExternalStore } from "react";
import { fetchParsed } from "./api.js";

/**
 * Referenced tickets' titles (#221), as GitHub shows a reference: `core#12 Fix the parser
 * retries`. Every reference on a page is gathered for a moment and asked for together (one
 * request per 50); one GitLab doesn't know, or the reader can't see, stays a plain number.
 * Only answers the API confirms are kept, for ten minutes; a minute's ticker asks again for
 * references still on screen that weren't answered (GitLab busy, offline) or have gone stale.
 */
const BATCH = 50;
const FRESH_MS = 10 * 60_000;
const TICK_MS = 60_000;
/** group \n ref → the title (null: GitLab says there's none for you) and when it was asked. */
const known = new Map<string, { title: Title | null; at: number }>();
const waiting = new Map<string, Set<string>>(); // group → refs to ask for
const inFlight = new Set<string>();
/** References on screen now, with how many places show them. */
const shown = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;

const keyOf = (group: string, ref: string) => `${group}\n${ref}`;

function changed() {
  version++;
  for (const l of listeners) l();
}

async function flush() {
  timer = null;
  const batches = [...waiting].flatMap(([group, refs]) => {
    const list = [...refs];
    return Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => ({
      group,
      refs: list.slice(i * BATCH, (i + 1) * BATCH),
    }));
  });
  waiting.clear();
  // One batch after another, so a page of references is never a burst.
  for (const { group, refs } of batches) {
    try {
      const res = await fetchParsed(
        `/api/v1/refs/titles?${new URLSearchParams({ group, refs: refs.join(",") })}`,
        (v) => RefTitlesSchema.parse(v),
      );
      const got = new Map(res.refs.map((t) => [t.ref, t]));
      const later = new Set(res.unresolved);
      const at = Date.now();
      for (const ref of refs) {
        // Couldn't be answered just now: not remembered, so the ticker asks again.
        if (!later.has(ref)) known.set(keyOf(group, ref), { title: got.get(ref) ?? null, at });
      }
    } catch {
      // A help, not the text: on failure the references stay plain until the ticker asks again.
    } finally {
      for (const ref of refs) inFlight.delete(keyOf(group, ref));
    }
  }
  changed();
}

function want(group: string, ref: string) {
  const key = keyOf(group, ref);
  const k = known.get(key);
  if (inFlight.has(key) || (k && Date.now() - k.at < FRESH_MS)) return;
  inFlight.add(key);
  waiting.set(group, (waiting.get(group) ?? new Set()).add(ref));
  timer ??= setTimeout(() => void flush(), 30);
}

/** Asks again for what's on screen and unanswered or stale; runs while anything is shown. */
function tick() {
  for (const key of shown.keys()) {
    const [group = "", ref = ""] = key.split("\n");
    want(group, ref);
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** A full reference's title once known; undefined while asked, null when there's none. */
export function useRefTitle(group: string | null, ref: string | null): Title | null | undefined {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  useEffect(() => {
    if (!group || !ref) return;
    const key = keyOf(group, ref);
    shown.set(key, (shown.get(key) ?? 0) + 1);
    ticker ??= setInterval(tick, TICK_MS);
    want(group, ref);
    return () => {
      const n = (shown.get(key) ?? 1) - 1;
      if (n > 0) shown.set(key, n);
      else shown.delete(key);
      if (shown.size === 0 && ticker) {
        clearInterval(ticker);
        ticker = null;
      }
    };
  }, [group, ref]);
  return group && ref ? known.get(keyOf(group, ref))?.title : undefined;
}

const STATE: Record<Title["state"], string | null> = {
  opened: null,
  locked: null,
  closed: "closed",
  merged: "merged",
};

/** The title after a reference's link: cut short to fit, in full on hover and to screen readers. */
export function RefTitleText({ group, refText }: { group: string | null; refText: string }) {
  const t = useRefTitle(group, refText);
  if (!t) return null;
  const state = STATE[t.state];
  return (
    <>
      {" "}
      {/* A label beside the number, set apart from the sentence it sits in. */}
      <span
        title={t.title}
        className="inline-flex max-w-full items-baseline gap-1 rounded bg-muted px-1.5 align-baseline text-[0.85em] text-ink-2"
      >
        <span className="max-w-[36ch] truncate">{t.title}</span>
        {state && <span className="shrink-0 font-semibold">{state}</span>}
      </span>
    </>
  );
}
