import { type Prep, PrepSchema } from "@openrituals/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";

/** The server asks GitLab again at most this often for someone; sooner, it gives its copy. */
const GAP_MS = 10_500;
/** When each team's checklist was last read from GitLab, whichever page asked. */
const lastFresh = new Map<string, number>();

/** How long to wait before GitLab would really be asked again: 0 when it can be now. */
export const freshIn = (last: number | undefined, now: number): number =>
  last === undefined ? 0 : Math.max(0, last + GAP_MS - now);

/**
 * Your checklist for the next ritual, for Today and Get ready (#577): what's known at once, then
 * as GitLab has it now; and again on coming back to the page or the tab, as people go to GitLab
 * to do what the checklist says. A re-read that fails leaves what's shown.
 */
export function usePrep(group: string, today: string, active: boolean) {
  const [prep, setPrep] = useState<Prep | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Answered, or failed.
  const [loaded, setLoaded] = useState(false);
  // The latest asked for wins: a tick's answer outranks a read that started before it.
  const seq = useRef(0);
  const has = useRef(false);
  // A read started while a tick is being saved could miss it: it's owed for afterwards, as is
  // one the tick overtook.
  const saving = useRef(0);
  const owed = useRef(false);
  const reading = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(
    async (fresh: boolean) => {
      if (!group) return;
      if (fresh) {
        clearTimeout(timer.current);
        if (saving.current) {
          owed.current = true;
          return;
        }
        const wait = has.current ? freshIn(lastFresh.get(group), Date.now()) : 0;
        if (wait) {
          timer.current = setTimeout(() => void latest.current(true), wait);
          return;
        }
      }
      const n = ++seq.current;
      const q = new URLSearchParams({
        group,
        today,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(fresh && { refresh: "true" }),
      });
      if (fresh) reading.current = n;
      try {
        const v = await fetchParsed(`/api/v1/prep?${q}`, (v) => PrepSchema.parse(v), {
          // The copy kept for offline may be older than what's shown.
          live: has.current,
        });
        if (fresh) lastFresh.set(group, Date.now());
        if (n !== seq.current) return;
        has.current = true;
        setPrep(v);
        setError(null);
      } catch (err) {
        if (n === seq.current && !has.current) setError((err as Error).message);
      } finally {
        if (reading.current === n) reading.current = 0;
        if (n === seq.current) setLoaded(true);
      }
    },
    [group, today],
  );
  const latest = useRef(load);
  latest.current = load;

  // Another team's answers never count for this one.
  useEffect(() => {
    seq.current++;
    has.current = false;
    owed.current = false;
    setPrep(null);
    setError(null);
    setLoaded(false);
  }, [group]);

  useEffect(() => {
    if (!active) return;
    if (has.current) void load(true);
    else
      void load(false).then(() => {
        if (latest.current === load) void load(true);
      });
    const seen = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      clearTimeout(timer.current);
    };
  }, [active, load]);

  /** Saves a tick and shows what the server then says; if it's refused, reads the list again. */
  const tick = useCallback(async (save: () => Promise<Prep>) => {
    const n = ++seq.current;
    if (reading.current) owed.current = true;
    saving.current++;
    try {
      const v = await save();
      if (n === seq.current) {
        has.current = true;
        setPrep(v);
        setError(null);
      }
    } catch (err) {
      // Out of date (the next ritual moved on, say).
      void latest.current(false);
      throw err;
    } finally {
      saving.current--;
      if (!saving.current && owed.current) {
        owed.current = false;
        void latest.current(true);
      }
    }
  }, []);
  return { prep, error, loaded, tick };
}
