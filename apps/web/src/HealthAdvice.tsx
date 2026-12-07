import { type HealthAdvice as Advice, HealthAdviceSchema } from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SentToModel } from "./Assist.js";
import { send } from "./api.js";

/**
 * What to do for someone amber or red (#384): the assistant suggests a few actions from their
 * sprint alone, for a lead or the person to decide on. Nothing is changed or posted.
 */
export function HealthAdvice({
  group,
  milestone,
  today,
  username,
  name,
  model,
}: {
  group: string;
  milestone: string;
  today: string;
  username: string;
  name: string;
  model: string | null;
}) {
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  // Another person or sprint: what was suggested was for the one before.
  const key = `${group}\n${milestone}\n${username}`;
  const current = useRef(key);
  useEffect(() => {
    current.current = key;
    setAdvice(null);
    setStatus("");
    setBusy(false);
  }, [key]);

  const ask = async () => {
    const asked = key;
    setBusy(true);
    setStatus("");
    try {
      const q = new URLSearchParams({ group, milestone, today, username });
      const v = HealthAdviceSchema.parse(await send("POST", `/api/v1/assist/health?${q}`));
      if (current.current !== asked) return;
      setAdvice(v);
      setStatus(`${v.actions.length} suggested.`);
    } catch (err) {
      if (current.current === asked) setStatus((err as Error).message);
    } finally {
      if (current.current === asked) setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="min-h-11" disabled={busy} onClick={() => void ask()}>
          <Sparkles aria-hidden="true" />
          {busy ? "Thinking…" : advice ? "Suggest again" : "Suggest what to do"}
          <span className="sr-only"> for {name}</span>
        </Button>
        <span aria-live="polite" className="text-sm text-ink-2">
          {status}
        </span>
      </div>
      {advice && (
        <section
          aria-label={`Suggested for ${name}`}
          className="flex flex-col gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm"
        >
          <p className="font-semibold">
            Suggestions <span className="font-normal text-muted-foreground">(you decide)</span>
          </p>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5">
            {advice.actions.map((a, i) => (
              // By place: the model may repeat itself word for word.
              <li key={i}>
                <span className="font-medium">{a.text}</span>
                {a.why && <span className="block text-ink-2">{a.why}</span>}
              </li>
            ))}
          </ol>
          <SentToModel sent={advice.sent} model={model} />
        </section>
      )}
    </div>
  );
}
