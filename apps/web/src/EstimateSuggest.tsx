import {
  ESTIMATE_MAX,
  EstimateSuggestionsSchema,
  EstimatesResultSchema,
  type RefineTicket,
} from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SentToModel } from "./Assist.js";
import { send } from "./api.js";

/**
 * One ticket's suggestion, as the lead has it now: days editable. `sent` is the prompt when it
 * was asked about alone; a batch's is shown once, above the tickets.
 */
export type Suggestion = {
  days: string;
  reason: string;
  sent: string;
  /** Estimates with what each assumes (#392), to pick from. */
  options: { days: number; assumes: string }[];
  /** The one the model would pick, and why (`reason`), whatever's in the box now. */
  picked: number;
};

const daysText = (d: number | string) => `${d} ${Number(d) === 1 ? "day" : "days"}`;

/** What GitLab takes: from an hour (0.125 of a day) to 60 days. Others are marked, not sent. */
const inRange = (d: string) => Number(d) >= 0.125 && Number(d) <= 60;

const without = <T,>(x: Record<string, T>, refs: readonly string[]) =>
  Object.fromEntries(Object.entries(x).filter(([k]) => !refs.includes(k)));

/**
 * Estimates for refinement's tickets without one (#341), per ticket (#380): the model suggests,
 * for one ticket or all of them at once, and each ticket shows its own to keep, edit and set.
 */
export function useEstimates(q: string, onSet: () => void) {
  const [suggested, setSuggested] = useState<Record<string, Suggestion>>({});
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set());
  const [setting, setSetting] = useState<string | null>(null);
  const [said, setSaid] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const [batchSent, setBatchSent] = useState("");
  // The sprint being refined: an answer for another (asked before switching) is dropped.
  const current = useRef(q);
  // A new sprint starts afresh: no suggestions carried over (#341).
  useEffect(() => {
    current.current = q;
    setSuggested({});
    setSaid({});
    setStatus("");
    setBatchSent("");
    setAsking(new Set());
    setSetting(null);
  }, [q]);

  const suggest = useCallback(
    async (refs: readonly string[]) => {
      const asked = refs.slice(0, ESTIMATE_MAX);
      if (!asked.length) return;
      const batch = refs.length > 1;
      setAsking(new Set(asked));
      // The shared line is the batch's: asking about one ticket leaves it.
      if (batch) setStatus("");
      setSaid((x) => without(x, asked));
      try {
        const r = EstimateSuggestionsSchema.parse(
          await send("POST", `/api/v1/assist/estimates?${q}`, { refs: asked }),
        );
        if (current.current !== q) return;
        setSuggested((x) => ({
          ...x,
          ...Object.fromEntries(
            r.estimates.map((e) => [
              e.ref,
              {
                days: String(e.days),
                reason: e.reason,
                sent: batch ? "" : r.sent,
                options: e.options,
                picked: e.days,
              },
            ]),
          ),
        }));
        if (batch) setBatchSent(r.sent);
        const got = new Set(r.estimates.map((e) => e.ref));
        const missed = asked.filter((ref) => !got.has(ref));
        setSaid((x) => ({
          ...x,
          ...Object.fromEntries(missed.map((ref) => [ref, "No suggestion: estimate it yourself."])),
        }));
        if (batch) {
          const later = refs.length - asked.length;
          setStatus(
            [
              `${r.estimates.length} suggested, each on its ticket below.`,
              later > 0 ? `${later} more without one: suggest again for those.` : "",
            ]
              .filter(Boolean)
              .join(" "),
          );
        }
      } catch (err) {
        if (current.current !== q) return;
        const message = (err as Error).message;
        if (batch) setStatus(message);
        else setSaid((x) => ({ ...x, [asked[0] as string]: message }));
      } finally {
        if (current.current === q) setAsking(new Set());
      }
    },
    [q],
  );

  const change = (ref: string, days: string) =>
    setSuggested((x) => (x[ref] ? { ...x, [ref]: { ...x[ref], days } } : x));
  const discard = (ref: string) => {
    setSuggested((x) => without(x, [ref]));
    setSaid((x) => without(x, [ref]));
  };

  /** `replaces`: the estimate the ticket had when shown, in seconds (0: none). */
  const apply = async (ref: string, replaces = 0) => {
    const s = suggested[ref];
    if (!s || !inRange(s.days)) return;
    setSetting(ref);
    try {
      const { results } = EstimatesResultSchema.parse(
        await send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
          estimates: [{ ref, days: Number(s.days), ...(replaces > 0 && { replaces }) }],
        }),
      );
      if (current.current !== q) return;
      const result = results.find((x) => x.ref === ref);
      if (result?.ok) {
        // Set: it leaves, so it's never sent twice, and the ticket shows its estimate. Said
        // where it stays (the ticket's own box goes once it has an estimate).
        discard(ref);
        setStatus(`${ref}: ${s.days} days set in GitLab.`);
        onSet();
      } else {
        setSaid((x) => ({ ...x, [ref]: `Not set: ${result?.error ?? "GitLab refused it"}` }));
      }
    } catch (err) {
      if (current.current === q) setSaid((x) => ({ ...x, [ref]: (err as Error).message }));
    } finally {
      if (current.current === q) setSetting(null);
    }
  };

  return {
    suggested,
    asking,
    setting,
    said,
    status,
    batchSent,
    suggest,
    change,
    discard,
    apply,
  };
}

export type Estimates = ReturnType<typeof useEstimates>;

/**
 * Above the tickets: ask about all of them without an estimate or a suggestion yet (#341), and
 * what's been said about them. Its live line stays mounted, so changes are announced.
 */
export function SuggestAll({
  e,
  tickets,
  model,
  canAll,
}: {
  e: Estimates;
  tickets: readonly RefineTicket[];
  model: string | null;
  /** Leads ask about every ticket at once; everyone sees what's been said here (#392). */
  canAll: boolean;
}) {
  // Not ones already suggested (edited days are kept) or being asked about.
  const open = tickets.filter((t) => !e.suggested[t.ref] && !e.asking.has(t.ref));
  const n = Math.min(open.length, ESTIMATE_MAX);
  return (
    <div className="flex flex-col gap-1">
      {canAll && open.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            disabled={e.asking.size > 0 || e.setting !== null}
            onClick={() => void e.suggest(open.map((t) => t.ref))}
          >
            <Sparkles aria-hidden="true" />
            {e.asking.size > 1
              ? "Thinking…"
              : open.length > n
                ? `Suggest estimates for the first ${n} of ${open.length} without one`
                : `Suggest estimates for the ${open.length} without one`}
          </Button>
          <span className="text-sm text-muted-foreground">
            From each ticket and how long this sprint's finished ones took; each shows on its
            ticket, for you to decide.
          </span>
        </div>
      )}
      <p aria-live="polite" className="text-sm text-ink-2">
        {e.status}
      </p>
      {e.batchSent && <SentToModel sent={e.batchSent} model={model} />}
    </div>
  );
}

/**
 * On a ticket without an estimate (#380): ask, then pick from its options (#392), edit and set
 * it. On your own ticket you confirm you can meet it first: the estimate is yours to give.
 */
export function TicketEstimate({
  t,
  e,
  canSet,
  mine,
  model,
}: {
  t: RefineTicket;
  e: Estimates;
  /** Its assignee or a lead, whose GitLab sign-in can write. */
  canSet: boolean;
  /** You're its assignee. */
  mine: boolean;
  model: string | null;
}) {
  const s = e.suggested[t.ref];
  const [confirmed, setConfirmed] = useState(false);
  // A new number to stand behind: confirmed again.
  const days = s?.days;
  useEffect(() => {
    void days;
    setConfirmed(false);
  }, [days]);
  const asking = e.asking.has(t.ref);
  const note = e.said[t.ref] ?? "";
  // Mounted either way, so a note that appears is announced.
  const said = (
    <span aria-live="polite" className="text-sm text-ink-2">
      {note}
    </span>
  );
  if (!s) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          className="min-h-11"
          disabled={e.asking.size > 0 || e.setting !== null}
          onClick={() => void e.suggest([t.ref])}
        >
          <Sparkles aria-hidden="true" />
          {asking ? "Thinking…" : "Suggest an estimate"}
          <span className="sr-only"> for {t.ref}</span>
        </Button>
        {said}
      </div>
    );
  }
  const ok = inRange(s.days);
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-card p-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 font-semibold">
          <Sparkles aria-hidden="true" className="size-4" />
          Suggested estimate
        </span>
        <label className="flex items-center gap-1.5">
          <input
            type="number"
            min={0.125}
            max={60}
            step="any"
            aria-label={`Days for ${t.ref}`}
            className="h-11 w-20 rounded-md border border-input bg-card px-2"
            aria-invalid={!ok || undefined}
            value={s.days}
            onChange={(ev) => e.change(t.ref, ev.target.value)}
          />
          days
        </label>
        {canSet ? (
          <Button
            size="sm"
            className="min-h-11"
            disabled={!ok || e.setting !== null || (mine && !confirmed)}
            onClick={() => void e.apply(t.ref, t.estimate)}
          >
            {e.setting === t.ref ? "Setting…" : mine ? "Set as my estimate" : "Set in GitLab"}
            <span className="sr-only"> for {t.ref}</span>
          </Button>
        ) : (
          <span className="text-muted-foreground">
            Its assignee, or a Maintainer or Owner, with write access sets it.
          </span>
        )}
        <Button
          size="sm"
          variant="outline"
          className="min-h-11"
          disabled={e.setting !== null}
          onClick={() => e.discard(t.ref)}
        >
          Discard<span className="sr-only"> the estimate for {t.ref}</span>
        </Button>
      </div>
      {!ok && <p className="text-warn-ink">Between 0.125 and 60 days.</p>}
      {s.options.length > 0 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 font-semibold">Options (pick one, or type your own)</legend>
          {s.options.map((o) => (
            <label key={o.days} className="flex min-h-11 cursor-pointer items-start gap-2 py-1">
              <input
                type="radio"
                name={`est-${t.ref}`}
                className="mt-1 size-5"
                checked={Number(s.days) === o.days}
                onChange={() => e.change(t.ref, String(o.days))}
              />
              <span>
                <span className="font-semibold">{daysText(o.days)}</span>{" "}
                <span className="text-ink-2">if {o.assumes.replace(/^if\s+/i, "")}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {s.reason && (
        <p className="text-ink-2">
          <span className="font-semibold">The assistant would pick {daysText(s.picked)}:</span>{" "}
          {s.reason}
        </p>
      )}
      {mine && canSet && (
        <label className="flex min-h-11 cursor-pointer items-start gap-2 py-1">
          <input
            type="checkbox"
            className="mt-1 size-5"
            checked={confirmed}
            disabled={!ok}
            onChange={(ev) => setConfirmed(ev.target.checked)}
          />
          <span>
            I can get {t.ref} done in {s.days ? daysText(s.days) : "…"} of work.
          </span>
        </label>
      )}
      {said}
      {s.sent && <SentToModel sent={s.sent} model={model} />}
    </div>
  );
}
