import {
  GOAL_OUTCOME_NAMES,
  type GoalOutcome,
  type GoalOutcomeAdvice,
  GoalOutcomeAdviceSchema,
} from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SentToModel } from "./Assist.js";
import { send } from "./api.js";

/**
 * Was the sprint goal met? (#419) The assistant reads the goal and what was and wasn't done,
 * and suggests an outcome with a reason; a lead uses it or not. Nothing is recorded until then.
 */
export function GoalSuggestion({
  group,
  milestone,
  model,
  busy,
  onUse,
}: {
  group: string;
  milestone: string;
  model: string | null;
  busy: boolean;
  onUse: (outcome: GoalOutcome, note: string) => void;
}) {
  const [advice, setAdvice] = useState<GoalOutcomeAdvice | null>(null);
  const [asking, setAsking] = useState(false);
  const [status, setStatus] = useState("");
  // Another sprint: the suggestion was for the one before.
  const key = `${group}\n${milestone}`;
  const current = useRef(key);
  useEffect(() => {
    current.current = key;
    setAdvice(null);
    setStatus("");
    setAsking(false);
  }, [key]);
  const ask = async () => {
    const asked = key;
    setAsking(true);
    setStatus("");
    try {
      const q = new URLSearchParams({ group, milestone });
      const v = GoalOutcomeAdviceSchema.parse(
        await send("POST", `/api/v1/assist/goal-outcome?${q}`),
      );
      if (current.current !== asked) return;
      setAdvice(v);
    } catch (err) {
      if (current.current === asked) setStatus((err as Error).message);
    } finally {
      if (current.current === asked) setAsking(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="min-h-11" disabled={asking} onClick={() => void ask()}>
          <Sparkles aria-hidden="true" />
          {asking ? "Thinking…" : advice ? "Suggest again" : "Suggest whether it was met"}
        </Button>
        <span aria-live="polite" className="text-sm text-ink-2">
          {status}
        </span>
      </div>
      {advice && (
        <section
          aria-label="Suggested outcome"
          className="flex flex-col gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm"
        >
          <p>
            <span className="font-semibold">Suggestion: {GOAL_OUTCOME_NAMES[advice.outcome]}.</span>{" "}
            <span className="text-muted-foreground">(you decide)</span>
          </p>
          <p>{advice.why}</p>
          <div>
            {/* Not disabled while a note saves: leaving the note for this button saves it,
                and the press must still land (#420 review). */}
            <Button className="min-h-11" onClick={() => onUse(advice.outcome, advice.why)}>
              Use it
            </Button>
          </div>
          <SentToModel sent={advice.sent} model={model} />
        </section>
      )}
    </div>
  );
}
