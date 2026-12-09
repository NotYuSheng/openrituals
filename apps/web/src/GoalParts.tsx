import {
  GOAL_OUTCOME_NAMES,
  type GoalOutcome,
  type GoalPartOutcome,
  type LastSprint,
  MAX_GOAL_PARTS,
} from "@openrituals/shared";
import { Plus, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit, NEAR_LIMIT } from "@/components/ui/char-limit";
import { cn } from "@/lib/utils";

/** Each outcome's look: green met, amber partly, orange not met; each with its word too. */
export const OUTCOME_LOOK: Record<GoalOutcome | "none", string> = {
  met: "border-ok bg-ok-soft text-ok-ink",
  partly: "border-amber-line bg-amber-faint text-amber-ink",
  not_met: "border-warn bg-warn-soft text-warn-ink",
  none: "border-border bg-muted text-foreground",
};

/**
 * The goal's parts (#480), under the goal on Planning: optional, each an outcome of its own that
 * the Review says was met or not. Added, changed or removed here; saved with the plan.
 */
export function GoalPartsEditor({
  parts,
  disabled,
  onChange,
}: {
  parts: string[];
  disabled: boolean;
  onChange: (parts: string[]) => void;
}) {
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  const [said, setSaid] = useState("");
  // A part just added gets focus once its box is there, so nothing typed is lost.
  const focusNext = useRef<number | null>(null);
  useEffect(() => {
    const i = focusNext.current;
    if (i === null) return;
    const box = list.current?.querySelectorAll<HTMLInputElement>("input")[i];
    if (!box) return;
    focusNext.current = null;
    box.focus();
  });
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="font-semibold">Parts of the goal (optional)</legend>
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        Only when the goal has separate outcomes, each met or not on its own ("Path A works end to
        end"). The Review records each, with what's left. Say each as an outcome, not as whose it
        is.
      </p>
      {parts.length > 0 && (
        <ol ref={list} className="flex flex-col gap-1.5">
          {parts.map((p, i) => (
            // Keyed by place: parts are edited in place, and their text changes as they are.
            <li key={i} className="flex items-center gap-1.5">
              <label htmlFor={`${id}-${i}`} className="sr-only">
                Part {i + 1} of the goal
              </label>
              {/* The field and its count, one column in the row (#504 review). */}
              <div className="flex min-w-0 flex-1 flex-col">
                <input
                  id={`${id}-${i}`}
                  value={p}
                  maxLength={200}
                  disabled={disabled}
                  aria-describedby={`${id}-help ${id}-${i}-count`}
                  className="min-h-11 w-full rounded-md border border-input bg-card px-3"
                  onChange={(e) => onChange(parts.map((x, j) => (j === i ? e.target.value : x)))}
                  data-full={p.length >= 200 || undefined}
                />
                {p.length >= 200 * NEAR_LIMIT && (
                  <CharLimit id={`${id}-${i}-count`} length={p.length} max={200} />
                )}
              </div>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 min-w-11"
                disabled={disabled}
                aria-label={`Remove part ${i + 1}${p.trim() ? `: ${p.trim()}` : ""}`}
                onClick={() => {
                  onChange(parts.filter((_, j) => j !== i));
                  setSaid(`Removed part ${i + 1}.`);
                }}
              >
                <X aria-hidden="true" className="size-4" />
              </Button>
            </li>
          ))}
        </ol>
      )}
      {!disabled && parts.length < MAX_GOAL_PARTS && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start"
          onClick={() => {
            focusNext.current = parts.length;
            onChange([...parts, ""]);
          }}
        >
          <Plus aria-hidden="true" className="size-4" />
          Add a part
        </Button>
      )}
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
    </fieldset>
  );
}

/** A part already among these, whatever its case. */
export const hasPart = (parts: readonly string[], part: string) =>
  parts.some((p) => p.trim().toLowerCase() === part.trim().toLowerCase());

/** The goal's parts as saved: trimmed, none empty. */
export const cleanParts = (parts: readonly string[]) => parts.map((p) => p.trim()).filter(Boolean);

/**
 * The last sprint's goal (#480), at the top of Planning: how its Review said it went, part by
 * part with what's left, so the new goal starts from it. A part not fully met is carried into
 * this sprint's parts with one press (its "what's left", else the part itself).
 */
export function LastGoal({
  last,
  parts,
  canEdit,
  onCarry,
}: {
  last: LastSprint;
  /** This sprint's parts as they stand, so one carried already says so. */
  parts: readonly string[];
  canEdit: boolean;
  onCarry: (part: string) => void;
}) {
  const id = useId();
  if (!last.goal.trim()) return null;
  const outcome = last.goalOutcome;
  // Whatever the case (#480 review): the plan takes each part once, case aside.
  const carried = (p: GoalPartOutcome) => hasPart(parts, carryText(p));
  return (
    <section
      aria-labelledby={`${id}-h`}
      className={cn(
        "flex max-w-[720px] flex-col gap-2 rounded-xl border px-4 py-3 text-sm",
        OUTCOME_LOOK[outcome ?? "none"],
      )}
    >
      <h3 id={`${id}-h`} className="font-bold">
        {last.milestone.title}'s goal
        {outcome ? `: ${GOAL_OUTCOME_NAMES[outcome]}` : ", not yet recorded at its Review"}
      </h3>
      <p className="text-foreground">
        {last.goal}
        {last.goalNote.trim() ? ` · ${last.goalNote.trim()}` : ""}
      </p>
      {last.goalParts.length > 0 && (
        <ul className="flex flex-col gap-1.5 text-foreground">
          {last.goalParts.map((p) => (
            <li
              key={p.text}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-card px-3 py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{p.text}</span>
                {": "}
                {p.outcome ? GOAL_OUTCOME_NAMES[p.outcome] : "not recorded"}
                {p.left.trim() && <span className="block text-ink-2">What's left: {p.left}</span>}
              </span>
              {canEdit &&
                p.outcome !== "met" &&
                (carried(p) ? (
                  <span className="text-ink-2">In this sprint's parts</span>
                ) : (
                  parts.length < MAX_GOAL_PARTS && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => onCarry(carryText(p))}
                    >
                      Carry into this sprint
                      <span className="sr-only">: {carryText(p)}</span>
                    </Button>
                  )
                ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What a part not fully met becomes in the next goal: what's left of it, else itself. */
export const carryText = (p: GoalPartOutcome) => (p.left.trim() || p.text).slice(0, 200);
