import {
  ESTIMATE_MAX,
  EstimateSuggestionsSchema,
  EstimatesResultSchema,
  type RefineTicket,
} from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SentToModel } from "./Assist.js";
import { send } from "./api.js";

/** One ticket's suggestion, as the lead has it now: days editable. */
export type Suggestion = { days: string; reason: string; sent: string };

/** What GitLab takes: from an hour to 60 days. Others are marked, not sent. */
const inRange = (d: string) => Number(d) >= 0.125 && Number(d) <= 60;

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
  // A new sprint starts afresh: no suggestions carried over (#341).
  useEffect(() => {
    void q;
    setSuggested({});
    setSaid({});
    setStatus("");
  }, [q]);

  const suggest = useCallback(
    async (refs: readonly string[]) => {
      const asked = refs.slice(0, ESTIMATE_MAX);
      if (!asked.length) return;
      setAsking(new Set(asked));
      setStatus("");
      setSaid((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !asked.includes(k))));
      try {
        const r = EstimateSuggestionsSchema.parse(
          await send("POST", `/api/v1/assist/estimates?${q}`, { refs: asked }),
        );
        setSuggested((x) => ({
          ...x,
          ...Object.fromEntries(
            r.estimates.map((e) => [
              e.ref,
              { days: String(e.days), reason: e.reason, sent: r.sent },
            ]),
          ),
        }));
        const got = new Set(r.estimates.map((e) => e.ref));
        const missed = asked.filter((ref) => !got.has(ref));
        setSaid((x) => ({
          ...x,
          ...Object.fromEntries(missed.map((ref) => [ref, "No suggestion: estimate it yourself."])),
        }));
        const later = refs.length - asked.length;
        setStatus(
          [
            refs.length > 1 ? `${r.estimates.length} suggested, on each ticket below.` : "",
            later > 0
              ? `Only the first ${asked.length} were asked about; ask again for the rest.`
              : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
      } catch (err) {
        const message = (err as Error).message;
        if (refs.length === 1) setSaid((x) => ({ ...x, [asked[0] as string]: message }));
        else setStatus(message);
      } finally {
        setAsking(new Set());
      }
    },
    [q],
  );

  const change = (ref: string, days: string) =>
    setSuggested((x) => (x[ref] ? { ...x, [ref]: { ...x[ref], days } } : x));
  const discard = (ref: string) =>
    setSuggested((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== ref)));

  const apply = async (ref: string) => {
    const s = suggested[ref];
    if (!s || !inRange(s.days)) return;
    setSetting(ref);
    try {
      const { results } = EstimatesResultSchema.parse(
        await send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
          estimates: [{ ref, days: Number(s.days) }],
        }),
      );
      const result = results.find((x) => x.ref === ref);
      if (result?.ok) {
        // Set: it leaves, so it's never sent twice, and the ticket shows its estimate.
        discard(ref);
        setSaid((x) => ({ ...x, [ref]: `${s.days} days set in GitLab.` }));
        onSet();
      } else {
        setSaid((x) => ({ ...x, [ref]: `Not set: ${result?.error ?? "GitLab refused it"}` }));
      }
    } catch (err) {
      setSaid((x) => ({ ...x, [ref]: (err as Error).message }));
    } finally {
      setSetting(null);
    }
  };

  return { suggested, asking, setting, said, status, suggest, change, discard, apply };
}

export type Estimates = ReturnType<typeof useEstimates>;

/** Above the tickets: ask about all of them without an estimate at once (#341). */
export function SuggestAll({ e, tickets }: { e: Estimates; tickets: readonly RefineTicket[] }) {
  if (!tickets.length) return null;
  const n = Math.min(tickets.length, ESTIMATE_MAX);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={e.asking.size > 0 || e.setting !== null}
          onClick={() => void e.suggest(tickets.map((t) => t.ref))}
        >
          <Sparkles aria-hidden="true" />
          {e.asking.size > 1
            ? "Thinking…"
            : tickets.length > n
              ? `Suggest estimates for the first ${n} of ${tickets.length} without one`
              : `Suggest estimates for the ${tickets.length} without one`}
        </Button>
        <span className="text-sm text-muted-foreground">
          From each ticket and how long this sprint's finished ones took; each shows on its ticket,
          for you to decide.
        </span>
      </div>
      <p aria-live="polite" className="text-sm text-ink-2">
        {e.status}
      </p>
    </div>
  );
}

/** On a ticket without an estimate (#380): ask, then keep, edit and set its suggestion. */
export function TicketEstimate({
  t,
  e,
  canSet,
  model,
}: {
  t: RefineTicket;
  e: Estimates;
  /** A lead whose GitLab sign-in can write. */
  canSet: boolean;
  model: string | null;
}) {
  const s = e.suggested[t.ref];
  const asking = e.asking.has(t.ref);
  const note = e.said[t.ref];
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
        {note && (
          <span aria-live="polite" className="text-sm text-ink-2">
            {note}
          </span>
        )}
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
            min={0.5}
            max={60}
            step={0.5}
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
            disabled={!ok || e.setting !== null}
            onClick={() => void e.apply(t.ref)}
          >
            {e.setting === t.ref ? "Setting…" : "Set in GitLab"}
            <span className="sr-only"> for {t.ref}</span>
          </Button>
        ) : (
          <span className="text-muted-foreground">
            A Maintainer or Owner with write access sets it.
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
      {s.reason && <p className="text-ink-2">{s.reason}</p>}
      {note && (
        <p aria-live="polite" className="text-ink-2">
          {note}
        </p>
      )}
      <SentToModel sent={s.sent} model={model} />
    </div>
  );
}
