import {
  phaseGuide,
  phaseName,
  phaseWhen,
  type RetroOrder,
  type RetroPhase,
  type RetroVoting,
  retroPhases,
} from "@openrituals/shared";
import { Check, ChevronRight, TriangleAlert, User, Users } from "lucide-react";
import { cn } from "@/lib/utils";

/** When a step is done (#376): on your own before the sprint session, or together in it. */
const WHEN_LABEL = { before: "Before the session", session: "In the session" } as const;
const WHEN_HOW = { before: "on your own", session: "together" } as const;

/** "Tue 8 Dec" (or "8 Dec" without the weekday), for a date with no time. */
export function dayText(date: string, weekday = true) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).toLocaleDateString("en-GB", {
    ...(weekday && { weekday: "short" as const }),
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}

/**
 * What a lead is asked before moving a write-first retro (#374) from writing into the
 * session's steps ahead of the retro's day (#376); null when there's nothing to ask. Asked
 * once: moving between the session's steps, or back to writing, isn't. Any move from a finished
 * retro is asked about: a press on a step to look at it would reopen it.
 */
export function earlyMoveQuestion(m: {
  from: RetroPhase;
  to: RetroPhase;
  order: RetroOrder;
  voting: RetroVoting;
  due: string | null;
  today: string;
}): string | null {
  if (m.from === "done" && m.to !== "done") {
    return `This retro is finished. Reopen it at ${phaseName(m.to, m.voting)}? It stays open until you finish it again.`;
  }
  if (m.order !== "write_first" || !m.due || m.today >= m.due) return null;
  if (phaseWhen(m.from, m.order) !== "before" || phaseWhen(m.to, m.order) !== "session") {
    return null;
  }
  return `${phaseName(m.to, m.voting)} is for the retro on ${dayText(m.due)}, done together in the session. Move the retro to it now anyway?`;
}

/**
 * The retro's steps as a breadcrumb (#289): numbered, in order, done ones ticked and the current
 * one marked, all the same height. A lead moves to a step by pressing it. Grouped by when each
 * is done (#376): before the session, on your own, or in it, together.
 */
export function RetroSteps({
  phase,
  lead,
  busy,
  onGo,
  voting = "dots",
  order = "last_actions_first",
  free = false,
}: {
  phase: RetroPhase;
  lead: boolean;
  busy: boolean;
  onGo: (phase: RetroPhase) => void;
  voting?: RetroVoting;
  /** Write first or last retro's actions first (#374). */
  order?: RetroOrder;
  /**
   * A free retro (#413): the steps are tabs anyone opens, `phase` the one open here; nothing
   * is ticked, as no step has to come before another.
   */
  free?: boolean;
}) {
  // A free retro is done by committing, not by a tab (#413): Done shows once it is.
  const phases = retroPhases(order, voting).filter(
    (p) => !free || p !== "done" || phase === "done",
  );
  const at = phases.indexOf(phase);
  const parts = (["before", "session"] as const)
    .map((when) => ({ when, steps: phases.filter((p) => phaseWhen(p, order) === when) }))
    .filter((x) => x.steps.length > 0);
  return (
    <div role="group" aria-label="Retro steps" className="flex flex-wrap items-end gap-x-4 gap-y-2">
      {parts.map(({ when, steps }) => (
        <div key={when} className="flex flex-col gap-1">
          <span className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-ink-2">
            {when === "before" ? (
              <User aria-hidden="true" className="size-3.5" />
            ) : (
              <Users aria-hidden="true" className="size-3.5" />
            )}
            {WHEN_LABEL[when]} · {WHEN_HOW[when]}
          </span>
          <ol
            aria-label={`${WHEN_LABEL[when]}, ${WHEN_HOW[when]}`}
            className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-sm"
          >
            {steps.map((p, k) => {
              const i = phases.indexOf(p);
              const current = i === at;
              const done = !free && i < at;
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
                  {k > 0 && (
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  )}
                  {free ? (
                    // A tab: opens the step here, moving nobody else.
                    <button
                      type="button"
                      className={cn(look, !current && "hover:bg-muted")}
                      aria-current={current ? "step" : undefined}
                      onClick={() => onGo(p)}
                    >
                      {content}
                    </button>
                  ) : lead && !current ? (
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
        </div>
      ))}
    </div>
  );
}

/**
 * What the current step is, what it's for and what to do (#289), under a banner saying when it's
 * done (#376). Before the session's day, a step meant for the session says so too.
 */
export function StepGuide({
  phase,
  voting = "dots",
  order = "last_actions_first",
  due = null,
  today,
  othersShown = false,
  free = false,
}: {
  phase: RetroPhase;
  voting?: RetroVoting;
  order?: RetroOrder;
  /** The day the retro is held, when known. */
  due?: string | null;
  today: string;
  /** The team shows everyone's cards while writing (#394). */
  othersShown?: boolean;
  /** A free retro (#413): nobody moves it from step to step. */
  free?: boolean;
}) {
  const guide = phaseGuide(phase, voting, order, othersShown);
  // A free retro's lead moves nobody on: what's said of moving goes.
  const g = free
    ? { ...guide, lead: guide.lead.replace(/[;,] (?:then )?move to [^.;]*(?=[.;])/i, "") }
    : guide;
  // Counted as the tabs show them (#458): a free retro's Done appears once it's committed, so
  // until then it isn't a step to count ("3 of 4" with no fourth to open).
  const phases = retroPhases(order, voting).filter(
    (p) => !free || p !== "done" || phase === "done",
  );
  const n = phases.indexOf(phase) + 1;
  const when = phaseWhen(phase, order);
  // Only a write-first retro marks its steps for the session (#374), so only it warns.
  const early = order === "write_first" && Boolean(due && today < due);
  return (
    <section
      aria-labelledby="step-guide-h"
      className="flex flex-col gap-2 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm"
    >
      <p
        className={cn(
          "flex items-start gap-2 rounded-lg border px-3 py-2 font-semibold",
          when === "before"
            ? "border-primary bg-accent text-accent-foreground"
            : early
              ? "border-warn-ink bg-warn-soft text-warn-ink"
              : "border-border bg-card text-foreground",
        )}
      >
        {when === "before" ? (
          <User aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        ) : early ? (
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        ) : (
          <Users aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        )}
        <span>
          {when === "before"
            ? `Before the session, on your own${due && today <= due ? `: by the retro on ${dayText(due)}` : ""}.`
            : early && due
              ? `In the session, together: this step is for the retro on ${dayText(due)}. You can still go ahead, but the team is meant to do it together then.`
              : "In the session, together."}
        </span>
      </p>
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
