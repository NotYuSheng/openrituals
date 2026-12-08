import {
  type Criteria,
  CriteriaSchema,
  type SessionState,
  sessionSummary,
} from "@openrituals/shared";
import { Flag, MessageSquarePlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fetchParsed } from "./api.js";
import { TicketHelper } from "./TicketHelper.js";

const CARD = "rounded-xl border border-border bg-card";

/** Each step's part of the Review (#417), as its heading says it. */
const PART_TITLE = {
  done: "Demo",
  open: "Unfinished, and what's blocking it",
  new: "New tickets",
  close: "What slipped, and the summary",
} as const;

/**
 * The Sprint Review (#236): the done tickets one at a time against their acceptance criteria,
 * with a deviation note, a flag for refinement and feedback taken as a comment or a new ticket;
 * the unfinished ones with what's blocking them; follow-ups with owners and dates; and the
 * summary to send stakeholders who weren't there.
 */
export function ReviewPanel({
  s,
  q,
  busy,
  present,
  onChange,
  onPost,
  only,
}: {
  s: SessionState;
  /** One Review step's part (#417); all of them when not given. */
  only?: "done" | "open" | "new" | "close";
  /** The session's query string (group, milestone, time zone). */
  q: string;
  busy: boolean;
  present: boolean;
  onChange: (body: unknown) => Promise<boolean>;
  /** POSTs and takes the session it answers with; busy while it runs. */
  onPost: (path: string, body: unknown) => Promise<{ notice?: string | null }>;
}) {
  const id = useId();
  const done = s.tickets.filter((t) => t.inMilestone && t.state === "closed");
  const open = s.tickets.filter((t) => t.inMilestone && t.state === "open");
  const [at, setAt] = useState(0);
  // Fewer done tickets than before (some reopened): stay on the last one.
  useEffect(() => {
    if (at > 0 && at >= done.length) setAt(Math.max(0, done.length - 1));
  }, [at, done.length]);
  const t = done[Math.min(at, Math.max(0, done.length - 1))];
  const shown = t?.ref ?? null;
  const [criteria, setCriteria] = useState<Record<string, Criteria | "failed">>({});
  const [deviation, setDeviation] = useState("");
  const [feedback, setFeedback] = useState("");
  const [title, setTitle] = useState("");
  // Where a new ticket goes: a project of the sprint's tickets, the shown ticket's by default.
  const projects = new Map<string, string>();
  for (const x of s.tickets.filter((x) => x.inMilestone)) {
    const path = x.ref.replace(/[#!]\d+$/, "");
    if (!projects.has(path)) projects.set(path, x.ref);
  }
  const [project, setProject] = useState("");
  const shownProject = t?.ref.replace(/[#!]\d+$/, "") ?? "";
  const target = projects.has(project)
    ? project
    : projects.has(shownProject)
      ? shownProject
      : ([...projects.keys()][0] ?? "");
  const [status, setStatus] = useState("");
  // After a comment or a ticket its button disables with the box cleared: focus goes on to the
  // box for the next one (#461 review).
  const feedbackBox = useRef<HTMLTextAreaElement>(null);
  const titleBox = useRef<HTMLInputElement>(null);

  // The deviation box starts from the saved note when another ticket is shown, and only then:
  // a refresh mid-sentence mustn't wipe what's being typed.
  const deviations = useRef(s.review.deviations);
  deviations.current = s.review.deviations;
  useEffect(() => {
    if (shown) setDeviation(deviations.current[shown] ?? "");
  }, [shown]);
  // The shown ticket's criteria, read once.
  const asked = useRef(new Set<string>());
  useEffect(() => {
    // Only where the demo shows (#417): another step reads nothing for it.
    if (!shown || asked.current.has(shown) || (only && only !== "done")) return;
    asked.current.add(shown);
    fetchParsed(`/api/v1/sessions/criteria?${q}&ref=${encodeURIComponent(shown)}`, (v) =>
      CriteriaSchema.parse(v),
    )
      .then((c) => setCriteria((x) => ({ ...x, [shown]: c })))
      .catch(() => {
        // Asked again the next time it's shown: the failure may have passed.
        asked.current.delete(shown);
        setCriteria((x) => ({ ...x, [shown]: "failed" }));
      });
  }, [shown, q, only]);

  const give = async (kind: "comment" | "ticket", ref: string) => {
    setStatus("");
    try {
      const r = await onPost(`/api/v1/sessions/feedback?${q}`, {
        kind,
        ref,
        text: feedback.trim(),
        ...(kind === "ticket" && { title: title.trim() }),
      });
      setFeedback("");
      setTitle("");
      setStatus(r.notice ?? (kind === "comment" ? `Commented on ${ref}.` : "Ticket created."));
      (kind === "ticket"
        ? (titleBox.current ?? feedbackBox.current)
        : feedbackBox.current
      )?.focus();
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  const c = t ? criteria[t.ref] : undefined;
  const flagged = (ref: string) => s.review.flags.includes(ref);
  return (
    <section
      aria-labelledby={`${id}-h`}
      className={cn(CARD, "flex flex-col gap-4 p-4", present && "text-lg")}
    >
      <h4 id={`${id}-h`} className="text-lg font-bold">
        {only ? PART_TITLE[only] : "Sprint Review"}
      </h4>

      {/* 1. Demo: one done ticket at a time. */}
      <div className={cn("flex flex-col gap-2", only && only !== "done" && "hidden")}>
        <div className="flex flex-wrap items-center gap-2">
          <h5 className="font-semibold">
            Demo{done.length ? `: ${Math.min(at, done.length - 1) + 1} of ${done.length} done` : ""}
          </h5>
          {done.length > 1 && (
            <span className="ml-auto flex gap-1">
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                disabled={at <= 0}
                onClick={() => setAt(Math.max(0, at - 1))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="min-h-11"
                disabled={at >= done.length - 1}
                onClick={() => setAt(Math.min(done.length - 1, at + 1))}
              >
                Next ticket
              </Button>
            </span>
          )}
        </div>
        {!t && <p className="text-sm text-muted-foreground">No done tickets to show yet.</p>}
        {t && (
          <article
            aria-label={`${t.ref} ${t.title}`}
            className="flex flex-col gap-2 rounded-lg bg-muted/50 p-3"
          >
            <a
              href={t.webUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="font-semibold text-primary underline"
            >
              {t.ref} {t.title}
            </a>
            <span className="text-sm text-ink-2">
              {t.assignees.map((a) => a.name).join(", ") || "No one assigned"}
            </span>
            <div className="flex flex-col gap-1">
              <span className="text-sm font-semibold">Acceptance criteria</span>
              {c === undefined && <span className="text-sm text-muted-foreground">Reading…</span>}
              {c === "failed" && (
                <span className="text-sm text-muted-foreground">Couldn't read the ticket.</span>
              )}
              {c && c !== "failed" && c.criteria.length === 0 && (
                <span className="text-sm text-muted-foreground">
                  {c.description
                    ? "The ticket has no task list to check against."
                    : "The ticket has no description."}
                </span>
              )}
              {c && c !== "failed" && c.criteria.length > 0 && (
                <ul className="flex flex-col gap-0.5 text-sm">
                  {c.criteria.map((x, i) => (
                    <li key={i} className="flex gap-2">
                      <span aria-hidden="true" className={x.done ? "text-ok-ink" : "text-warn-ink"}>
                        {x.done ? "✓" : "○"}
                      </span>
                      <span>
                        {x.text}
                        <span className="sr-only">{x.done ? " (ticked)" : " (not ticked)"}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {s.lead && !present ? (
              <form
                className="flex flex-col gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void onChange({ deviation: { ref: t.ref, note: deviation } });
                }}
              >
                <Label htmlFor={`${id}-dev`} className="text-sm">
                  Deviation from the requirements (if any)
                </Label>
                <textarea
                  id={`${id}-dev`}
                  rows={2}
                  maxLength={1000}
                  className="rounded-md border border-input bg-card px-2.5 py-2 text-sm"
                  value={deviation}
                  onChange={(e) => setDeviation(e.target.value)}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    className="min-h-11"
                    disabled={busy}
                  >
                    Save the note
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={flagged(t.ref) ? "default" : "outline"}
                    aria-pressed={flagged(t.ref)}
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => void onChange({ flag: { ref: t.ref, on: !flagged(t.ref) } })}
                  >
                    <Flag aria-hidden="true" />
                    {flagged(t.ref) ? "Flagged for refinement" : "Flag for refinement"}
                  </Button>
                </div>
              </form>
            ) : (
              s.review.deviations[t.ref] && (
                <p className="text-sm">
                  <strong className="font-semibold">Deviation:</strong> {s.review.deviations[t.ref]}
                </p>
              )
            )}
          </article>
        )}
      </div>

      {/* 2. Unfinished work and what's blocking it (decided in the table above). */}
      {only === "open" && open.length === 0 && (
        <p className="text-sm text-muted-foreground">No unfinished tickets.</p>
      )}
      {only === "new" && !(s.lead && !present) && (
        <p className="text-sm text-muted-foreground">
          {present
            ? "Leave present mode to create new tickets."
            : "A lead creates the new tickets the team agrees on."}
        </p>
      )}
      {open.length > 0 && (!only || only === "open") && (
        <div className="flex flex-col gap-1">
          {!only && <h5 className="font-semibold">Unfinished, and what's blocking it</h5>}
          <ul className="flex flex-col gap-1 text-sm">
            {open.map((x) => (
              <li key={x.ref} className="flex flex-wrap items-baseline gap-x-2">
                <a
                  href={x.webUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-primary underline"
                >
                  {x.ref}
                </a>
                <span>{x.title}</span>
                {x.blocked && (
                  <span className="rounded bg-danger-soft px-1.5 text-xs font-semibold text-destructive">
                    blocked
                  </span>
                )}
                <span className="basis-full text-ink-2">
                  {x.blocker ? `What would help: ${x.blocker}` : "No blocker said in standups."}
                </span>
                {s.lead && !present && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="min-h-11 px-2 text-xs"
                    aria-pressed={flagged(x.ref)}
                    disabled={busy}
                    onClick={() => void onChange({ flag: { ref: x.ref, on: !flagged(x.ref) } })}
                  >
                    <Flag aria-hidden="true" />
                    {flagged(x.ref) ? "Flagged" : "Flag for refinement"}
                    <span className="sr-only"> {x.ref}</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* What slipped: past due on the roadmap, and what's moving on (#236). */}
      {(!only || only === "close") && <SlippedLinks s={s} q={q} />}

      {/* 3. Feedback: as a comment on the shown ticket, or a new ticket. */}
      {/* At the demo, feedback on the ticket shown; at New tickets, a new one (#417). */}
      {s.lead && !present && (!only || only === "new" || only === "done") && (
        <div className="flex flex-col gap-1.5">
          {only !== "new" && <h5 className="font-semibold">Feedback</h5>}
          {(() => {
            const box = (
              <>
                <Label htmlFor={`${id}-fb`} className={only === "new" ? "text-xs" : "sr-only"}>
                  {only === "new" ? "What the new ticket is for" : "Feedback"}
                </Label>
                <textarea
                  ref={feedbackBox}
                  id={`${id}-fb`}
                  rows={only === "new" && feedback.includes("\n") ? 8 : 2}
                  maxLength={5000}
                  // At New tickets the label says it; at the demo it's hidden, so say it here.
                  placeholder={only === "new" ? undefined : "What stakeholders or the team said"}
                  className="rounded-md border border-input bg-card px-2.5 py-2 text-sm"
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                />
              </>
            );
            // At New tickets (#417) there's no ticket on show to comment on.
            const comment = only !== "new" && (
              <Button
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={busy || !feedback.trim() || !t || !s.canWrite}
                onClick={() => t && void give("comment", t.ref)}
              >
                <MessageSquarePlus aria-hidden="true" />
                Comment on {t ? t.ref : "the ticket"}
              </Button>
            );
            const newTicket = (
              <Button
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={
                  busy || !feedback.trim() || !title.trim() || !s.canWrite || !projects.get(target)
                }
                onClick={() => {
                  const ref = projects.get(target);
                  if (ref) void give("ticket", ref);
                }}
              >
                New ticket
              </Button>
            );
            // At the demo, feedback on the ticket shown: no ticket form to help with.
            if (only === "done") {
              return (
                <>
                  {box}
                  <div className="flex flex-wrap gap-2">{comment}</div>
                </>
              );
            }
            return (
              <>
                {/* With every part shown, the comment stays outside the new ticket's form
                    (#461 review): the same words, but no template or draft replaces them. */}
                {!only && (
                  <>
                    {box}
                    <div className="flex flex-wrap gap-2">{comment}</div>
                  </>
                )}
                {/* From the project's templates, or drafted from a note (#438), beside the
                    new ticket's form (#455). */}
                <TicketHelper
                  // Afresh after each ticket (#438 review), the form kept (#461 review).
                  reset={s.review.feedback.length}
                  group={s.group}
                  project={target}
                  title={title}
                  description={feedback}
                  maxLength={5000}
                  onFill={(f) => {
                    if (f.title) setTitle(f.title);
                    setFeedback(f.description);
                  }}
                >
                  <Label htmlFor={`${id}-title`} className="text-xs">
                    Title, for a new ticket
                  </Label>
                  <Input
                    id={`${id}-title`}
                    maxLength={255}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  {only === "new" && box}
                  <Label htmlFor={`${id}-proj`} className="text-xs">
                    New ticket in
                  </Label>
                  <select
                    id={`${id}-proj`}
                    className="h-11 rounded-md border border-input bg-card px-2 text-sm"
                    value={target}
                    onChange={(e) => setProject(e.target.value)}
                  >
                    {[...projects.keys()].map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                  <div className="flex flex-wrap gap-2">{newTicket}</div>
                </TicketHelper>
              </>
            );
          })()}
          {!s.canWrite && (
            <p className="text-xs text-muted-foreground">Writing to GitLab needs the api scope.</p>
          )}
          {s.review.feedback.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-sm text-ink-2">
              {s.review.feedback.map((f) => (
                <li key={f.id}>
                  {f.kind === "ticket" ? "New ticket " : "On "}
                  {f.url ? (
                    <a
                      href={f.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="text-primary underline"
                    >
                      {f.ref}
                    </a>
                  ) : (
                    f.ref
                  )}
                  : {f.text}
                </li>
              ))}
            </ul>
          )}
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {status}
          </p>
        </div>
      )}

      {/* Follow-ups are the retro's now (#417): who does what next is agreed there. */}

      {/* For stakeholders who weren't there. */}
      {!present && (!only || only === "close") && <CopySummary s={s} />}
    </section>
  );
}

function CopySummary({ s }: { s: SessionState }) {
  const [said, setSaid] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        className="min-h-11"
        onClick={() => {
          const text = sessionSummary({ ...s, hoursPerDay: 8 });
          // Over plain http (not localhost) there's no clipboard: say so, don't fail.
          if (!navigator.clipboard?.writeText) {
            setSaid("Couldn't copy: the clipboard needs a secure (https) address.");
            return;
          }
          navigator.clipboard
            .writeText(text)
            .then(() => setSaid("Summary copied: paste it for stakeholders who weren't there."))
            .catch(() => setSaid("Couldn't copy; your browser blocked the clipboard."));
        }}
      >
        Copy the summary for stakeholders
      </Button>
      <span aria-live="polite" className="text-sm text-muted-foreground">
        {said}
      </span>
    </div>
  );
}

/** What slipped: this sprint's overdue tickets on the roadmap, and those moving to the next. */
function SlippedLinks({ s, q }: { s: SessionState; q: string }) {
  const p = new URLSearchParams(q);
  const roadmap = new URLSearchParams({
    group: p.get("group") ?? "",
    milestone: p.get("milestone") ?? "",
    filter: "overdue",
  });
  const late = s.tickets.filter((t) => t.inMilestone && t.pastDue).length;
  const moving = s.tickets.filter(
    (t) => t.inMilestone && t.state === "open" && s.decisions[t.ref] === "move",
  );
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h5 className="font-semibold">What slipped</h5>
      <a href={`/?${roadmap}`} className="inline-flex min-h-11 items-center text-primary underline">
        {late
          ? `${late} past due: see them on the roadmap`
          : "Nothing went past due: see the roadmap"}
      </a>
      {moving.length > 0 && (
        <p className="text-ink-2">
          Moving to the next sprint: {moving.map((t) => t.ref).join(", ")}
        </p>
      )}
    </div>
  );
}
