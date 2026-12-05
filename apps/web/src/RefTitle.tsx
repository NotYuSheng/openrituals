import { RefTitlesSchema, type RefTitle as Title } from "@openrituals/shared";
import { useEffect, useSyncExternalStore } from "react";
import { fetchParsed } from "./api.js";

/**
 * Referenced tickets' titles (#221), as GitHub shows a reference: `core#12 Fix the parser
 * retries`. Every reference on a page is gathered for a moment and asked for together (one
 * request per 50), then kept for the page's life; one GitLab doesn't know, or the reader
 * can't see, stays a plain number.
 */
const BATCH = 50;
const known = new Map<string, Title | null>(); // group \n ref → title, or null when there's none
const waiting = new Map<string, Set<string>>(); // group → refs to ask for
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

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
  await Promise.all(
    batches.map(async ({ group, refs }) => {
      try {
        const res = await fetchParsed(
          `/api/v1/refs/titles?${new URLSearchParams({ group, refs: refs.join(",") })}`,
          (v) => RefTitlesSchema.parse(v),
        );
        const got = new Map(res.refs.map((t) => [t.ref, t]));
        for (const ref of refs) known.set(keyOf(group, ref), got.get(ref) ?? null);
      } catch {
        // A help, not the text: on failure the references stay plain, and may be asked again.
        for (const ref of refs) asked.delete(keyOf(group, ref));
      }
    }),
  );
  changed();
}

function want(group: string, ref: string) {
  const key = keyOf(group, ref);
  if (asked.has(key)) return;
  asked.add(key);
  waiting.set(group, (waiting.get(group) ?? new Set()).add(ref));
  timer ??= setTimeout(() => void flush(), 30);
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
    if (group && ref) want(group, ref);
  }, [group, ref]);
  return group && ref ? known.get(keyOf(group, ref)) : undefined;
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
