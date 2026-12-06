import { type Prep, PrepSchema } from "@openrituals/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";
import { GuideLink } from "./GuideLink.js";
import { localToday } from "./Roadmap.js";
import { longDay, PrepCard } from "./Today.js";

/**
 * Rituals → Get ready (#293): everything to do before the next retro or sprint session, by the
 * part it prepares, ticked off as on Today. It opens a few working days before (a team setting).
 */
export function GetReadyPage({ group }: { group: string }) {
  const today = localToday();
  const [prep, setPrep] = useState<Prep | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A tick's answer outranks a load that started before it.
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    fetchParsed(`/api/v1/prep?${new URLSearchParams({ group, today, timeZone: tz })}`, (v) =>
      PrepSchema.parse(v),
    )
      .then((v) => {
        if (n !== seq.current) return;
        setPrep(v);
        setError(null);
      })
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group, today]);
  useEffect(load, [load]);
  const tickPrep = useCallback(
    async (save: () => Promise<Prep>) => {
      const n = ++seq.current;
      try {
        const v = await save();
        if (n === seq.current) {
          setPrep(v);
          setError(null);
        }
      } catch (err) {
        load();
        throw err;
      }
    },
    [load],
  );
  return (
    <section aria-labelledby="prep-h" className="flex flex-col gap-3">
      <h3 id="prep-h" className="text-[26px] font-bold">
        Get ready
      </h3>
      <p className="max-w-[75ch] text-ink-2">
        What to do on your own before the next retro or sprint session, by the part it prepares, so
        the session itself is short. Leads have a few items of their own.
      </p>
      <GuideLink ritual="session" />
      {error && <p role="alert">{error}</p>}
      {!prep && !error && <p>Loading…</p>}
      {prep && !prep.ritual && (
        <p className="text-muted-foreground">No retro or sprint session is coming up yet.</p>
      )}
      {prep?.ritual && prep.items.length === 0 && (
        <p className="text-muted-foreground">
          Your team has no checklist (Settings → Retros & sessions).
        </p>
      )}
      {prep?.ritual && prep.items.length > 0 && (
        <>
          {!prep.shown && prep.from && (
            <p className="text-sm text-muted-foreground">
              It shows on Today from {longDay(prep.from)}. You can tick items off here already; the
              ones OpenRituals checks for you are checked from then.
            </p>
          )}
          <PrepCard prep={prep} group={group} today={today} tickPrep={tickPrep} />
        </>
      )}
    </section>
  );
}
