import { type SessionState, sessionSummary } from "@openrituals/shared";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit } from "@/components/ui/char-limit";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { copyText } from "./copy.js";
import { TicketExtras, useTicketExtras } from "./TicketExtras.js";
import { TicketHelper } from "./TicketHelper.js";

const CARD = "rounded-xl border border-border bg-card";

/** Each step's part of the Review (#417), as its heading says it. */
const PART_TITLE = {
  new: "New tickets",
  close: "What slipped, and the summary",
} as const;

/**
 * The Review's parts outside Each person's work (#456): at New tickets, a new ticket from what
 * the demo brought up (from a template or drafted from a note, #438); at Close the sprint, what
 * slipped and the summary to send stakeholders who weren't there.
 */
export function ReviewPanel({
  s,
  q,
  busy,
  present,
  onPost,
  only,
}: {
  s: SessionState;
  /** One Review step's part (#417). */
  only: "new" | "close";
  /** The session's query string (group, milestone, time zone). */
  q: string;
  busy: boolean;
  present: boolean;
  /** POSTs and takes the session it answers with; busy while it runs. */
  onPost: (path: string, body: unknown) => Promise<{ notice?: string | null }>;
}) {
  const id = useId();
  const [feedback, setFeedback] = useState("");
  const [title, setTitle] = useState("");
  // Where a new ticket goes: a project of the sprint's tickets.
  const projects = new Map<string, string>();
  for (const x of s.tickets.filter((x) => x.inMilestone)) {
    const path = x.ref.replace(/[#!]\d+$/, "");
    if (!projects.has(path)) projects.set(path, x.ref);
  }
  const [project, setProject] = useState("");
  const target = projects.has(project) ? project : ([...projects.keys()][0] ?? "");
  const [status, setStatus] = useState("");
  // After a ticket its button disables with the boxes cleared: focus goes on to the title for
  // the next one (#461 review).
  const titleBox = useRef<HTMLInputElement>(null);
  const extras = useTicketExtras();

  const create = async (ref: string) => {
    setStatus("");
    try {
      const r = await onPost(`/api/v1/sessions/feedback?${q}`, {
        kind: "ticket",
        ref,
        text: feedback.trim(),
        title: title.trim(),
        estimateDays: extras.estimateDays,
        labels: extras.labels,
      });
      setFeedback("");
      setTitle("");
      extras.clear();
      setStatus(r.notice ?? "Ticket created.");
      titleBox.current?.focus();
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  return (
    <section
      aria-labelledby={`${id}-h`}
      className={cn(CARD, "flex flex-col gap-4 p-4", present && "text-lg")}
    >
      <h4 id={`${id}-h`} className="text-lg font-bold">
        {PART_TITLE[only]}
      </h4>

      {only === "new" && !(s.lead && !present) && (
        <p className="text-sm text-muted-foreground">
          {present
            ? "Leave present mode to create new tickets."
            : "A lead creates the new tickets the team agrees on."}
        </p>
      )}

      {/* What slipped: past due on the roadmap, and what's moving on (#236). */}
      {only === "close" && <SlippedLinks s={s} q={q} />}

      {s.lead && !present && only === "new" && (
        <div className="flex flex-col gap-1.5">
          {/* From the project's templates, or drafted from a note (#438), beside the new
              ticket's form (#455). */}
          <TicketHelper
            // Afresh after each ticket (#438 review), the form kept (#461 review).
            reset={s.review.feedback.length}
            group={s.group}
            project={target}
            title={title}
            description={feedback}
            maxLength={5000}
            milestone={s.milestone.id}
            onFill={(f) => {
              if (f.title) setTitle(f.title);
              setFeedback(f.description);
            }}
            onSuggest={extras.onSuggest}
          >
            <Label htmlFor={`${id}-title`} className="text-xs">
              Title, for a new ticket
            </Label>
            <Input
              ref={titleBox}
              id={`${id}-title`}
              maxLength={255}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <Label htmlFor={`${id}-fb`} className="text-xs">
              What the new ticket is for
            </Label>
            <textarea
              id={`${id}-fb`}
              rows={feedback.includes("\n") ? 8 : 2}
              maxLength={5000}
              className="rounded-md border border-input bg-card px-2.5 py-2 text-sm"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              aria-describedby={`${id}-fb-count`}
              data-full={feedback.length >= 5000 || undefined}
            />
            <CharLimit id={`${id}-fb-count`} length={feedback.length} max={5000} />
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
            <TicketExtras
              group={s.group}
              project={target}
              estimateDays={extras.estimateDays}
              labels={extras.labels}
              why={extras.why}
              onChange={extras.onChange}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={
                  busy || !feedback.trim() || !title.trim() || !s.canWrite || !projects.get(target)
                }
                onClick={() => {
                  const ref = projects.get(target);
                  if (ref) void create(ref);
                }}
              >
                New ticket
              </Button>
            </div>
          </TicketHelper>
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
      {!present && only === "close" && <CopySummary s={s} />}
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
          // Over plain HTTP too (#527 review): copied by selecting where there's no clipboard.
          void copyText(text).then((ok) =>
            setSaid(
              ok
                ? "Summary copied: paste it for stakeholders who weren't there."
                : "Couldn't copy; your browser blocked the clipboard.",
            ),
          );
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
    ...(s.dueDateMeans === "plan" && { filter: "overdue" }),
  });
  const late = s.tickets.filter((t) => t.inMilestone && t.pastDue).length;
  const moving = s.tickets.filter(
    (t) => t.inMilestone && t.state === "open" && s.decisions[t.ref] === "move",
  );
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h5 className="font-semibold">What slipped</h5>
      <a href={`/?${roadmap}`} className="inline-flex min-h-11 items-center text-primary underline">
        {s.dueDateMeans === "finished"
          ? "See the sprint on the roadmap"
          : late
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
