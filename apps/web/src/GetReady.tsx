import { type Prep, PrepSchema } from "@openrituals/shared";
import { Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fetchParsed, send } from "./api.js";
import { GuideLink } from "./GuideLink.js";
import { localToday } from "./Roadmap.js";
import { readyText, TeamReadinessCard } from "./SessionReadiness.js";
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
  // Bumped when you say you're ready, so the team's card shows it at once.
  const [said, setSaid] = useState(0);
  const tickPrep = useCallback(
    async (save: () => Promise<Prep>) => {
      const n = ++seq.current;
      try {
        const v = await save();
        // The team's card reads it again at once, a tick or "ready" alike (#434 review).
        setSaid((x) => x + 1);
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
      {prep?.ritual && (
        <>
          <ReadyBar
            prep={prep}
            onSay={(ready) =>
              tickPrep(async () => {
                const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
                const v = PrepSchema.parse(
                  await send(
                    "PUT",
                    `/api/v1/prep/ready?${new URLSearchParams({ group, today, timeZone: tz })}`,
                    { milestone: prep.ritual?.milestone.id, ready },
                  ),
                );
                return v;
              })
            }
          />
          {/* Who else is (#434), as the Sprint session page shows it. */}
          <TeamReadinessCard group={group} milestone={prep.ritual.milestone.id} refresh={said} />
        </>
      )}
    </section>
  );
}

/**
 * Done with your items (#434): say you're ready for the session, with when you said it, and
 * take it back if something comes up.
 */
function ReadyBar({ prep, onSay }: { prep: Prep; onSay: (ready: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const say = async (ready: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onSay(ready);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const name = prep.ritual?.name.toLowerCase() ?? "session";
  return (
    <section
      aria-label="Ready for the session"
      className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3"
    >
      {prep.readyAt ? (
        <>
          <span className="flex items-center gap-2 font-semibold text-ok-ink">
            <Check aria-hidden="true" className="size-4" />
            Ready since {readyText(prep.readyAt)}
          </span>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={busy}
            onClick={() => void say(false)}
          >
            Not ready after all
          </Button>
        </>
      ) : (
        <>
          <span className="text-ink-2">Done with what you need for the {name}?</span>
          <Button className="min-h-11" disabled={busy} onClick={() => void say(true)}>
            I'm ready
          </Button>
        </>
      )}
      <span aria-live="polite" className="text-sm text-warn-ink">
        {error}
      </span>
    </section>
  );
}
