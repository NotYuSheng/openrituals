import {
  type AssistStatus,
  AssistStatusSchema,
  GOAL_ANSWER_MAX,
  GOAL_CRITERION_NAME,
  type GoalAnswer,
  type GoalCheck,
  GoalCheckSchema,
  type GoalOptions,
  GoalOptionsSchema,
  PRODUCT_GOAL_CRITERION_NAME,
  type ProductGoalCheck,
  ProductGoalCheckSchema,
  type RefContext,
  type RefineMessage,
  RefineMessageSchema,
  type Tidy,
  TidySchema,
} from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fetchParsed, send } from "./api.js";
import { Markdown } from "./Markdown.js";

/** Whether the team's assistance (#145) is available and on; null while loading or failed. */
export function useAssist(group: string): AssistStatus | null {
  const [status, setStatus] = useState<AssistStatus | null>(null);
  useEffect(() => {
    let live = true;
    setStatus(null);
    fetchParsed(`/api/v1/assist?group=${encodeURIComponent(group)}`, (v) =>
      AssistStatusSchema.parse(v),
    )
      .then((v) => live && setStatus(v))
      .catch(() => undefined); // assistance is optional
    return () => {
      live = false;
    };
  }, [group]);
  return status;
}

/** What went to the model, for the record. */
export function SentToModel({ sent, model }: { sent: string; model: string | null }) {
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="inline-flex min-h-11 cursor-pointer items-center">
        What was sent to the model{model ? ` (${model})` : ""}
      </summary>
      <pre className="mt-1 max-h-60 overflow-auto rounded-md bg-muted p-2 whitespace-pre-wrap">
        {sent}
      </pre>
    </details>
  );
}

/**
 * Planning (#145): suggest sprint goals, and check the one written. Advisory: choosing a
 * suggestion or a rewrite only fills the goal field; saving is the lead's.
 */
export function GoalCoach({
  group,
  milestone,
  today,
  goal,
  items,
  canEdit,
  model,
  onUse,
}: {
  group: string;
  milestone: string;
  today: string;
  goal: string;
  /** The plan's tickets as shown, saved or not: what the coach looks at. */
  items: { ref: string; assignees: string[] }[];
  canEdit: boolean;
  model: string | null;
  onUse: (goal: string) => void;
}) {
  const id = useId();
  const [options, setOptions] = useState<GoalOptions | null>(null);
  // Answers to the coach's questions (#225), kept for the page so it doesn't ask again.
  const [answers, setAnswers] = useState<GoalAnswer[]>([]);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<GoalCheck | null>(null);
  const [busy, setBusy] = useState<"suggest" | "check" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Questions sent without an answer (#337): said, not silently refused.
  const [missing, setMissing] = useState<string[]>([]);
  // The first unanswered question, focused after its message is on the page.
  const [focusTo, setFocusTo] = useState<string | null>(null);
  useEffect(() => {
    if (!focusTo) return;
    document.getElementById(`${id}-${focusTo}`)?.focus();
    setFocusTo(null);
  }, [focusTo, id]);
  const q = new URLSearchParams({ group, milestone, today }).toString();

  const run = async (what: "suggest" | "check", given: GoalAnswer[] = answers) => {
    setBusy(what);
    setError(null);
    // A new set of questions starts unmarked.
    setMissing([]);
    try {
      if (what === "suggest") {
        setCheck(null);
        setOptions(
          GoalOptionsSchema.parse(
            await send("POST", `/api/v1/assist/goal/suggest?${q}`, {
              goal,
              items,
              answers: given,
            }),
          ),
        );
      } else {
        setOptions(null);
        setCheck(
          GoalCheckSchema.parse(
            await send("POST", `/api/v1/assist/goal/check?${q}`, { goal, items, answers }),
          ),
        );
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex max-w-[720px] flex-col gap-2 rounded-lg border border-border bg-card p-3"
    >
      <h4 id={`${id}-h`} className="flex items-center gap-1.5 text-sm font-semibold">
        <Sparkles className="size-4" aria-hidden="true" />
        Sprint goal coach
        <span className="font-normal text-muted-foreground">(suggestions; you decide)</span>
      </h4>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy !== null} onClick={() => void run("suggest")}>
          {busy === "suggest" ? "Thinking…" : "Suggest goals"}
        </Button>
        <Button
          variant="outline"
          disabled={busy !== null || !goal.trim()}
          onClick={() => void run("check")}
        >
          {busy === "check" ? "Checking…" : "Check this goal"}
        </Button>
      </div>
      <p aria-live="polite" className="sr-only">
        {busy
          ? "Asking the model…"
          : missing.length
            ? `${missing.length === 1 ? "One question still needs" : `${missing.length} questions still need`} an answer.`
            : options?.questions.length
              ? "A few questions first."
              : options
                ? "Suggestions ready."
                : check
                  ? "Check ready."
                  : ""}
      </p>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {options && options.questions.length > 0 && (
        // A few things first, so the suggestions aren't guesses (#225).
        <form
          className="flex flex-col gap-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            // Once at a time: Ctrl+Enter submits past the disabled button.
            if (busy !== null) return;
            // Each question needs an answer: say which, and go to the first (#337), once the
            // messages are on the page (an effect), so they're read with the field.
            const open = options.questions.filter((x) => !(draft[x.id] ?? "").trim());
            if (open.length) {
              setMissing(open.map((x) => x.id));
              setFocusTo(open[0]?.id ?? null);
              return;
            }
            setMissing([]);
            const more = options.questions
              .filter((x) => (draft[x.id] ?? "").trim())
              .map((x) => ({ id: x.id, question: x.question, answer: (draft[x.id] ?? "").trim() }));
            const all = [...answers.filter((a) => !more.some((m) => m.id === a.id)), ...more];
            setAnswers(all);
            void run("suggest", all);
          }}
        >
          <p className="text-ink-2">
            {options.questions.length === 1
              ? "One thing first, so the suggestions fit:"
              : `${options.questions.length} things first, so the suggestions fit. Answer each, then Suggest goals:`}
          </p>
          {options.questions.map((x, i) => (
            <fieldset key={x.id} className="flex flex-col gap-1.5">
              <legend className="mb-1 font-semibold">
                {options.questions.length > 1 && (
                  <span className="text-muted-foreground">
                    {i + 1} of {options.questions.length}:{" "}
                  </span>
                )}
                {x.question}
              </legend>
              {x.choices.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {x.choices.map((choice) => (
                    <Button
                      key={choice}
                      type="button"
                      size="sm"
                      variant={draft[x.id] === choice ? "default" : "outline"}
                      aria-pressed={draft[x.id] === choice}
                      className="min-h-11"
                      onClick={() => {
                        setDraft({ ...draft, [x.id]: choice });
                        setMissing(missing.filter((m) => m !== x.id));
                      }}
                    >
                      {choice}
                    </Button>
                  ))}
                </div>
              )}
              <label className="sr-only" htmlFor={`${id}-${x.id}`}>
                {x.question}
              </label>
              {/* Wraps and grows (#319): room for some context, not one line. */}
              <textarea
                id={`${id}-${x.id}`}
                rows={3}
                className="min-h-24 resize-y rounded-md border border-input bg-card px-3 py-2 [field-sizing:content]"
                placeholder={
                  x.choices.length
                    ? "Or say it in your words: as much context as helps"
                    : "As much context as helps"
                }
                maxLength={GOAL_ANSWER_MAX}
                value={draft[x.id] ?? ""}
                aria-invalid={missing.includes(x.id) || undefined}
                aria-describedby={missing.includes(x.id) ? `${id}-${x.id}-need` : undefined}
                onChange={(e) => {
                  setDraft({ ...draft, [x.id]: e.target.value });
                  if (e.target.value.trim()) setMissing(missing.filter((m) => m !== x.id));
                }}
                // Enter makes a new line; Ctrl or Cmd+Enter sends (#337).
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              {missing.includes(x.id) && (
                <span id={`${id}-${x.id}-need`} className="text-warn-ink">
                  {x.choices.length
                    ? "Pick one, or answer in your words."
                    : missing.length > 1
                      ? "Answer this one too."
                      : "Answer this one."}
                </span>
              )}
            </fieldset>
          ))}
          <Button type="submit" className="min-h-11 self-start" disabled={busy !== null}>
            {busy === "suggest" ? "Thinking…" : "Suggest goals"}
          </Button>
          <span className="text-muted-foreground">
            Enter adds a line; Ctrl+Enter (⌘+Enter) sends.
          </span>
        </form>
      )}
      {options && options.options.length > 0 && (
        <>
          <ul className="flex flex-col gap-2">
            {options.options.map((o) => (
              <li key={o.goal} className="flex flex-col gap-1 rounded-md bg-muted p-2.5 text-sm">
                <strong>{o.goal}</strong>
                <span className="text-ink-2">{o.why}</span>
                {o.measure && (
                  <span className="text-ink-2">
                    <strong className="font-semibold">Met when:</strong> {o.measure}
                  </span>
                )}
                {o.serves.length > 0 && (
                  <span className="text-ink-2">
                    <strong className="font-semibold">Served by:</strong> {o.serves.join(", ")}
                  </span>
                )}
                {canEdit && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="min-h-11 self-start"
                    onClick={() => onUse(o.goal)}
                  >
                    Use this goal
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <SentToModel sent={options.sent} model={model} />
        </>
      )}
      {check && (
        <>
          <ul className="flex flex-col gap-1 text-sm">
            {check.criteria.map((c) => (
              <li key={c.id} className="flex gap-2">
                <span aria-hidden="true" className={c.ok ? "text-ok-ink" : "text-warn-ink"}>
                  {c.ok ? "✓" : "!"}
                </span>
                <span>
                  <strong>{GOAL_CRITERION_NAME[c.id]}:</strong> {c.ok ? "yes" : "not yet"}. {c.note}
                </span>
              </li>
            ))}
          </ul>
          {check.summary && <p className="text-sm text-ink-2">{check.summary}</p>}
          {check.rewrite && (
            <div className="flex flex-col gap-1 rounded-md bg-muted p-2.5 text-sm">
              <span>
                <strong>Clearer:</strong> {check.rewrite}
              </span>
              {canEdit && (
                <Button
                  size="sm"
                  variant="outline"
                  className="min-h-11 self-start"
                  onClick={() => onUse(check.rewrite ?? goal)}
                >
                  Use this wording
                </Button>
              )}
            </div>
          )}
          <SentToModel sent={check.sent} model={model} />
        </>
      )}
    </section>
  );
}

/**
 * Standups (#145): a clearer version of what was written, side by side, to use or discard.
 * The API refuses a suggestion that changed a reference or mention.
 */
export function TidyUp({
  group,
  done,
  next,
  blockers,
  rag,
  model,
  onUse,
}: {
  group: string;
  done: string;
  next: string;
  blockers: string;
  rag: "green" | "amber" | "red" | null;
  model: string | null;
  onUse: (v: { done: string; next: string; blockers: string }) => void;
}) {
  const id = useId();
  const [tidy, setTidy] = useState<Tidy | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = !done.trim() && !next.trim() && !blockers.trim();
  // A suggestion is for the text it was made from: typing on drops it, so "Use this" never
  // overwrites newer words.
  useEffect(() => {
    setTidy(null);
  }, [done, next, blockers]);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      setTidy(
        TidySchema.parse(
          await send("POST", `/api/v1/assist/standup/tidy?group=${encodeURIComponent(group)}`, {
            done,
            next,
            blockers,
            rag,
          }),
        ),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const label = rag === "amber" || rag === "red" ? "What would help" : "Blockers";
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="outline"
        className="self-start"
        disabled={busy || empty}
        onClick={() => void run()}
      >
        <Sparkles aria-hidden="true" />
        {busy ? "Tidying…" : "Tidy up"}
      </Button>
      <p aria-live="polite" className="sr-only">
        {busy ? "Asking the model…" : tidy ? "A tidier version is ready below." : ""}
      </p>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {tidy && (
        <section
          aria-labelledby={`${id}-h`}
          className="flex flex-col gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm"
        >
          <h4 id={`${id}-h`} className="font-semibold">
            Suggested (nothing is posted until you post)
          </h4>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
            <dt className="font-semibold">Done</dt>
            <dd className="whitespace-pre-line">{tidy.done || "—"}</dd>
            <dt className="font-semibold">Next</dt>
            <dd className="whitespace-pre-line">{tidy.next || "—"}</dd>
            <dt className="font-semibold">{label}</dt>
            <dd className="whitespace-pre-line">{tidy.blockers || "—"}</dd>
          </dl>
          {tidy.missing.length > 0 && (
            <p className="text-amber-ink">
              <strong>Your ask doesn't say yet:</strong> {tidy.missing.join("; ")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-11"
              onClick={() => {
                onUse({ done: tidy.done, next: tidy.next, blockers: tidy.blockers });
                setTidy(null);
              }}
            >
              Use this
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11"
              onClick={() => setTidy(null)}
            >
              Keep mine
            </Button>
          </div>
          <SentToModel sent={tidy.sent} model={model} />
        </section>
      )}
    </div>
  );
}

/**
 * Settings → Sprints (#263): check the product goal as written. Advisory: a rewrite only fills
 * the field; saving is the lead's.
 */
export function ProductGoalCheck({
  group,
  goal,
  onUse,
}: {
  group: string;
  goal: string;
  onUse: (goal: string) => void;
}) {
  const status = useAssist(group);
  const [busy, setBusy] = useState(false);
  // A failure, with the goal it was for: hidden once the goal is edited.
  const [failure, setFailure] = useState<{ goal: string; message: string } | null>(null);
  const error = failure && failure.goal === goal.trim() ? failure.message : null;
  // The result, with the goal it was for: once the goal is edited, it no longer applies.
  const [result, setResult] = useState<{ goal: string; check: ProductGoalCheck } | null>(null);
  const check = result && result.goal === goal.trim() ? result.check : null;
  // Only where it can work: a model, and the team's goal coach on (no dead button).
  if (!status?.available || !status.planning || status.problem) return null;
  const run = async () => {
    setBusy(true);
    setFailure(null);
    setResult(null);
    const checked = goal.trim();
    try {
      setResult({
        goal: checked,
        check: ProductGoalCheckSchema.parse(
          await send(
            "POST",
            `/api/v1/assist/product-goal/check?group=${encodeURIComponent(group)}`,
            { goal: checked },
          ),
        ),
      });
    } catch (err) {
      setFailure({ goal: checked, message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="outline"
        className="min-h-11 self-start"
        disabled={busy || !goal.trim()}
        onClick={() => void run()}
      >
        <Sparkles aria-hidden="true" />
        {busy ? "Checking…" : "Check with assistance"}
      </Button>
      <div aria-live="polite" className="flex flex-col gap-2">
        {error && <p className="text-sm text-warn-ink">{error}</p>}
        {check && (
          <>
            <ul className="flex flex-col gap-1 text-sm">
              {check.criteria.map((c) => (
                <li key={c.id} className="flex gap-2">
                  <span aria-hidden="true" className={c.ok ? "text-ok-ink" : "text-warn-ink"}>
                    {c.ok ? "✓" : "!"}
                  </span>
                  <span>
                    <strong>{PRODUCT_GOAL_CRITERION_NAME[c.id]}:</strong> {c.ok ? "yes" : "not yet"}
                    . {c.note}
                  </span>
                </li>
              ))}
            </ul>
            {check.summary && <p className="text-sm text-ink-2">{check.summary}</p>}
            {check.rewrite && (
              <div className="flex flex-col gap-1 rounded-md bg-muted p-2.5 text-sm">
                <span>
                  <strong>Clearer:</strong> {check.rewrite}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-11 self-start"
                  onClick={() => onUse(check.rewrite ?? goal)}
                >
                  Use this wording
                </Button>
              </div>
            )}
            <SentToModel sent={check.sent} model={status.model} />
          </>
        )}
      </div>
    </div>
  );
}

/** Forgets a team's kept assistance status, e.g. once its settings are saved (#508 review). */
export function forgetAssistStatus(group: string) {
  statusCache.delete(group);
}

/** The team's assistance status, read once a minute at most per team, for many small forms. */
const statusCache = new Map<string, { at: number; status: Promise<AssistStatus | null> }>();
function useCachedAssist(group: string): AssistStatus | null {
  const [status, setStatus] = useState<AssistStatus | null>(null);
  useEffect(() => {
    let live = true;
    const kept = statusCache.get(group);
    const entry =
      kept && Date.now() - kept.at < 60_000
        ? kept
        : {
            at: Date.now(),
            status: fetchParsed(`/api/v1/assist?group=${encodeURIComponent(group)}`, (v) =>
              AssistStatusSchema.parse(v),
            ).catch(() => {
              // A failed read isn't kept (#508 review): the next form asks again.
              statusCache.delete(group);
              return null;
            }),
          };
    statusCache.set(group, entry);
    void entry.status.then((v) => live && setStatus(v));
    return () => {
      live = false;
    };
  }, [group]);
  return status;
}

/**
 * Refine (#507): a clearer version of a reply, comment or team message, from the team's model.
 * Advisory: "Use this" only puts it in the box; nothing is posted until the person posts.
 * Shown only while the team has it on and a model is set.
 */
export function RefineText({
  group,
  kind,
  text,
  ctx,
  onUse,
}: {
  group: string;
  kind: "reply" | "team";
  text: string;
  /** To show the suggestion as it will look, references linked. */
  ctx: RefContext;
  onUse: (text: string) => void;
}) {
  const id = useId();
  const assist = useCachedAssist(group);
  // The words in the box now: an answer for other words is dropped (#508 review), so a late
  // one never replaces newer typing or a message already posted.
  const current = useRef(text);
  current.current = text;
  const [refined, setRefined] = useState<RefineMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A suggestion is for the words it was made from: typing on drops it.
  useEffect(() => {
    setRefined(null);
    setError(null);
  }, [text]);
  if (!assist?.available || !assist.messages) return null;
  const run = async () => {
    setBusy(true);
    setError(null);
    const asked = text;
    try {
      const answer = RefineMessageSchema.parse(
        await send("POST", `/api/v1/assist/message/refine?group=${encodeURIComponent(group)}`, {
          text: asked,
          kind,
        }),
      );
      if (current.current === asked) setRefined(answer);
    } catch (err) {
      if (current.current === asked) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        disabled={busy || !text.trim()}
        onClick={() => void run()}
      >
        <Sparkles aria-hidden="true" />
        {busy ? "Refining…" : "Refine"}
      </Button>
      <p aria-live="polite" className="sr-only">
        {busy ? "Asking the model…" : refined ? "A refined version is ready below." : ""}
      </p>
      {error && (
        <p role="alert" className="basis-full text-sm text-warn-ink">
          {error}
        </p>
      )}
      {refined && (
        <section
          aria-labelledby={`${id}-h`}
          className="flex basis-full flex-col gap-2 rounded-lg border border-border bg-muted/50 p-3 text-sm"
        >
          <h4 id={`${id}-h`} className="font-semibold">
            Suggested (nothing is posted until you post)
          </h4>
          <Markdown text={refined.text} ctx={ctx} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-11"
              onClick={() => {
                onUse(refined.text);
                setRefined(null);
              }}
            >
              Use this
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11"
              onClick={() => setRefined(null)}
            >
              Keep mine
            </Button>
          </div>
          <SentToModel sent={refined.sent} model={assist.model} />
        </section>
      )}
    </>
  );
}
