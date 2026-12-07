import {
  phaseGuide,
  phaseName,
  type RetroOrder,
  type RetroPhase,
  type RetroVoting,
  retroPhases,
} from "@openrituals/shared";
import { Check, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The retro's steps as a breadcrumb (#289): numbered, in order, done ones ticked and the current
 * one marked, all the same height. A lead moves to a step by pressing it.
 */
export function RetroSteps({
  phase,
  lead,
  busy,
  onGo,
  voting = "dots",
  order = "last_actions_first",
}: {
  phase: RetroPhase;
  lead: boolean;
  busy: boolean;
  onGo: (phase: RetroPhase) => void;
  voting?: RetroVoting;
  /** Write first or last retro's actions first (#374). */
  order?: RetroOrder;
}) {
  const phases = retroPhases(order);
  const at = phases.indexOf(phase);
  return (
    <ol aria-label="Retro steps" className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-sm">
      {phases.map((p, i) => {
        const current = i === at;
        const done = i < at;
        const look = cn(
          "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3",
          current
            ? "border-primary bg-primary font-bold text-primary-foreground"
            : done
              ? "border-border bg-card text-foreground"
              : "border-border bg-card text-muted-foreground",
        );
        const content = (
          <>
            <span
              aria-hidden="true"
              className={cn(
                "grid size-5 place-items-center rounded-full text-xs font-bold",
                current
                  ? "bg-primary-foreground text-primary"
                  : "border border-border bg-card text-ink-2",
              )}
            >
              {done ? <Check className="size-3.5" /> : i + 1}
            </span>
            {phaseName(p, voting)}
            {done && <span className="sr-only"> (done)</span>}
          </>
        );
        return (
          <li key={p} className="flex items-center gap-1">
            {i > 0 && (
              <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            )}
            {lead && !current ? (
              <button
                type="button"
                className={cn(look, "hover:bg-muted")}
                disabled={busy}
                onClick={() => onGo(p)}
              >
                {content}
                <span className="sr-only">: go to this step</span>
              </button>
            ) : (
              <span className={look} aria-current={current ? "step" : undefined}>
                {content}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** What the current step is, what it's for and what to do (#289). */
export function StepGuide({
  phase,
  voting = "dots",
  order = "last_actions_first",
}: {
  phase: RetroPhase;
  voting?: RetroVoting;
  order?: RetroOrder;
}) {
  const g = phaseGuide(phase, voting, order);
  const phases = retroPhases(order);
  const n = phases.indexOf(phase) + 1;
  return (
    <section
      aria-labelledby="step-guide-h"
      className="flex flex-col gap-1 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm"
    >
      <h4 id="step-guide-h" className="font-bold">
        Step {n} of {phases.length}: {phaseName(phase, voting)}
      </h4>
      <p>
        {g.what} <span className="text-ink-2">{g.why}</span>
      </p>
      <p>
        <strong>What to do:</strong> {g.everyone}
      </p>
      <p className="text-ink-2">
        <strong>The lead:</strong> {g.lead}
        {g.minutes !== null && ` Suggested time: ${g.minutes} minutes.`}
      </p>
    </section>
  );
}
