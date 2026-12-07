import { phaseGuide, phaseName, type Retro, type RetroPhase, timerLeft } from "@openrituals/shared";
import { Pause, Play, Square } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { IconAction } from "./IconAction.js";

/** "4:05". */
export const clockText = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** The timer's state for its controls (#281). */
export function timerState(left: number | null, paused: boolean) {
  if (left === null) return "idle" as const;
  if (paused) return "paused" as const;
  return left === 0 ? ("up" as const) : ("running" as const);
}

/**
 * The retro's shared timer (#281): everyone sees the time left and how far along it is; a lead
 * sets its length with a slider, starts, pauses, resumes, nudges it by five seconds, or stops it.
 */
export function RetroTimer({
  retro,
  phase,
  lead,
  busy,
  now,
  onChange,
}: {
  retro: Pick<Retro, "timerEndsAt" | "timerPausedLeft" | "timerTotal" | "voting" | "order">;
  /** The step it timeboxes (#289), for its suggested length. */
  phase: RetroPhase;
  lead: boolean;
  busy: boolean;
  now: number;
  /** Sends a change; settles when the retro has answered, whether it applied or not. */
  onChange: (body: Record<string, unknown>) => Promise<unknown> | void;
}) {
  const id = useId();
  // Starts at the step's suggested length (#289), and follows the step.
  const suggested = phaseGuide(phase, retro.voting, retro.order).minutes;
  const [minutes, setMinutes] = useState(suggested ?? 5);
  useEffect(() => {
    if (suggested !== null) setMinutes(suggested);
  }, [suggested]);
  // The length while it runs (#283): moved freely, sent when let go.
  const totalMinutes = Math.max(1, Math.round((retro.timerTotal ?? 0) / 60));
  // The API takes up to 120 minutes.
  const maxMinutes = Math.min(120, Math.max(30, totalMinutes));
  const [length, setLength] = useState<number | null>(null);
  const shownLength = length ?? totalMinutes;
  const sent = useRef<number | null>(null);
  const wait = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitLength = () => {
    if (wait.current) clearTimeout(wait.current);
    wait.current = null;
    // Compared with the exact length: a nudged 5:30 can be set to 6 minutes.
    if (length !== null && length * 60 !== retro.timerTotal && length !== sent.current) {
      sent.current = length;
      // Once answered, the slider follows the timer again, whether or not it applied.
      void Promise.resolve(onChange({ timerTotalMinutes: length })).finally(() => {
        sent.current = null;
        setLength(null);
      });
    }
  };
  // Arrow keys: sent once they pause, so several presses make one change.
  const commitSoon = () => {
    if (wait.current) clearTimeout(wait.current);
    wait.current = setTimeout(commitLength, 600);
  };
  // A timer started, stopped or changed by someone else: the slider follows it.
  useEffect(() => {
    if (sent.current === null) setLength(null);
  }, [retro.timerEndsAt, retro.timerTotal]);
  useEffect(
    () => () => {
      if (wait.current) clearTimeout(wait.current);
    },
    [],
  );
  const left = timerLeft(
    { endsAt: retro.timerEndsAt, pausedLeft: retro.timerPausedLeft, total: retro.timerTotal },
    now,
  );
  const state = timerState(left, retro.timerPausedLeft !== null);
  const total = Math.max(retro.timerTotal ?? 0, left ?? 0, 1);
  const nudge = (seconds: number, label: string, text: string) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-auto min-h-11 min-w-11 rounded-full px-2.5 font-semibold text-muted-foreground tabular-nums"
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={() => onChange({ timerAdjustSeconds: seconds })}
    >
      {text}
    </Button>
  );
  // Nothing to timebox once the retro is done (the API stops a timer when the step changes).
  if (state === "idle" && (!lead || suggested === null)) return null;
  return (
    <section
      aria-label="Timer"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-3 py-2"
    >
      {state === "idle" ? (
        <>
          <div className="flex basis-full flex-col">
            <label htmlFor={id} className="text-sm font-semibold">
              Timebox this step
            </label>
            <span className="text-xs text-muted-foreground">
              A shared countdown everyone sees, so {phaseName(phase, retro.voting)} doesn't run
              over. Suggested: {suggested} minutes.
            </span>
          </div>
          <input
            id={id}
            type="range"
            min={1}
            max={30}
            step={1}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value))}
            aria-valuetext={minutes === 1 ? "1 minute" : `${minutes} minutes`}
            className="h-11 w-40 accent-primary"
          />
          <span className="w-14 text-sm font-semibold tabular-nums" aria-hidden="true">
            {minutes} min
          </span>
          <IconAction
            icon={Play}
            label={`Start a ${minutes} minute timer`}
            disabled={busy}
            onClick={() => onChange({ timerMinutes: minutes })}
          />
        </>
      ) : (
        <>
          <div className="flex min-w-36 flex-1 flex-col gap-1">
            <div className="flex items-baseline gap-2">
              <span
                role="timer"
                aria-label="Time left"
                className={cn("text-xl font-bold tabular-nums", state === "up" && "text-warn-ink")}
              >
                {state === "up" ? "Time's up" : clockText(left ?? 0)}
              </span>
              {state === "paused" && (
                <span className="text-sm font-semibold text-ink-2">Paused</span>
              )}
            </div>
            {/* How far along, to see at a glance; the time above is what's read out. */}
            <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-1000 ease-linear",
                  state === "up" ? "bg-warn" : state === "paused" ? "bg-ink-2" : "bg-primary",
                )}
                style={{ width: `${Math.round(((left ?? 0) / total) * 100)}%` }}
              />
            </div>
          </div>
          {lead && state !== "up" && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${id}-length`} className="text-sm text-ink-2">
                Length
              </label>
              <input
                id={`${id}-length`}
                type="range"
                min={1}
                max={maxMinutes}
                step={1}
                value={shownLength}
                disabled={busy}
                onChange={(e) => setLength(Number(e.target.value))}
                onPointerUp={commitLength}
                onPointerCancel={commitLength}
                onTouchEnd={commitLength}
                onKeyUp={commitSoon}
                onBlur={commitLength}
                aria-valuetext={shownLength === 1 ? "1 minute" : `${shownLength} minutes`}
                className="h-11 w-28 accent-primary"
              />
              <span className="w-12 text-sm font-semibold tabular-nums" aria-hidden="true">
                {shownLength} min
              </span>
            </div>
          )}
          {lead && (
            <div className="flex items-center gap-0.5">
              {nudge(-5, "5 seconds less", "−5s")}
              {state === "paused" ? (
                <IconAction
                  icon={Play}
                  label="Resume"
                  disabled={busy}
                  onClick={() => onChange({ timer: "resume" })}
                />
              ) : state === "running" ? (
                <IconAction
                  icon={Pause}
                  label="Pause"
                  disabled={busy}
                  onClick={() => onChange({ timer: "pause" })}
                />
              ) : null}
              {nudge(5, "5 seconds more", "+5s")}
              <IconAction
                icon={Square}
                label="Stop"
                disabled={busy}
                onClick={() => onChange({ timer: "stop" })}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
