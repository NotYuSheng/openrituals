import {
  type Criteria,
  CriteriaSchema,
  DECISIONS,
  type Decision,
  type Milestone,
  type PresentNotes,
  type SessionState,
  type SessionTicket,
} from "@openrituals/shared";
import { ChevronDown, ChevronLeft, ChevronRight, Flag, MessageSquarePlus } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit } from "@/components/ui/char-limit";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { PersonNotes } from "./PresentNotes.js";
import { RecommendationLine } from "./ReviewSteps.js";
import { days, decisionLabel, OUTCOME_LOOK, SELECT, shownDecision, Tag } from "./Session.js";

/** Whose tickets these are: a person, or nobody (unassigned). */
export interface PersonWork {
  /** Username; null for tickets with no one assigned. */
  username: string | null;
  name: string;
  avatarUrl: string | null;
  tickets: SessionTicket[];
}

/** As each person's counts say it. */
const OUTCOME_LABEL: Record<SessionTicket["outcome"], string> = {
  done: "Done",
  partly: "Partly done",
  not_started: "Not started",
};

const RANK: Record<SessionTicket["outcome"], number> = { done: 0, partly: 1, not_started: 2 };

/**
 * The sprint's tickets by person (#456): each assignee's done, partly done and not started
 * tickets together (a ticket with two assignees is under both), ordered by name, with the
 * unassigned ones last. Tickets taken out of the sprint come after the rest.
 */
export function workByPerson(
  tickets: readonly SessionTicket[],
  /** People with notes to present get a turn, tickets or not. */
  presenting: readonly PresentNotes[] = [],
): PersonWork[] {
  const shown = tickets.filter((t) => t.inMilestone || t.planned);
  const people = new Map<string, PersonWork>();
  const nobody: PersonWork = {
    username: null,
    name: "No one assigned",
    avatarUrl: null,
    tickets: [],
  };
  for (const t of shown) {
    if (t.assignees.length === 0) nobody.tickets.push(t);
    for (const a of t.assignees) {
      const key = a.username.toLowerCase();
      const p = people.get(key) ?? {
        username: a.username,
        name: a.name,
        avatarUrl: a.avatarUrl,
        tickets: [],
      };
      p.tickets.push(t);
      people.set(key, p);
    }
  }
  for (const { username, name, avatarUrl } of presenting) {
    const key = username.toLowerCase();
    if (!people.has(key)) people.set(key, { username, name, avatarUrl, tickets: [] });
  }
  const order = (list: SessionTicket[]) =>
    [...list].sort(
      (a, b) =>
        Number(!a.inMilestone) - Number(!b.inMilestone) || RANK[a.outcome] - RANK[b.outcome],
    );
  const all = [...people.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ ...p, tickets: order(p.tickets) }));
  return nobody.tickets.length ? [...all, { ...nobody, tickets: order(nobody.tickets) }] : all;
}

/** "2 done · 1 partly done · 1 not started", leaving out what there's none of. */
export function workCounts(tickets: readonly SessionTicket[]): string {
  const live = tickets.filter((t) => t.inMilestone);
  const n = (o: SessionTicket["outcome"]) => live.filter((t) => t.outcome === o).length;
  const parts = [
    n("done") && `${n("done")} done`,
    n("partly") && `${n("partly")} partly done`,
    n("not_started") && `${n("not_started")} not started`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No tickets left in the sprint";
}

type OnChange = (body: unknown) => Promise<boolean>;
type OnPost = (path: string, body: unknown) => Promise<{ notice?: string | null }>;

/**
 * Each person's work (#456): one person at a time, everything of theirs together, so they talk
 * once: the done tickets to show (opening the demo: acceptance criteria, a deviation note, a
 * flag, feedback), and the unfinished ones with the decision and what they recommend.
 */
export function PeopleWork({
  s,
  q,
  milestones,
  busy,
  present,
  onChange,
  onPost,
}: {
  s: SessionState;
  q: string;
  milestones: Milestone[];
  busy: boolean;
  present: boolean;
  onChange: OnChange;
  onPost: OnPost;
}) {
  const id = useId();
  const notes = Object.values(s.review.presenting);
  const people = workByPerson(s.tickets, notes);
  const [picked, setPicked] = useState<string | null>(null);
  const key = (p: PersonWork) => p.username ?? "";
  // The one picked; if they've no tickets left after a refresh, the one now in their place
  // (said aloud below), never a silent jump to the first (#464 review).
  const lastAt = useRef(0);
  const found = people.findIndex((p) => key(p) === picked);
  const at = found >= 0 ? found : Math.max(0, Math.min(lastAt.current, people.length - 1));
  lastAt.current = at;
  const person = people[at];
  // Whoever is shown first stays shown: someone writing notes now mustn't take their place.
  const shown = person && key(person);
  useEffect(() => {
    if (picked === null && shown !== undefined) setPicked(shown);
  }, [picked, shown]);
  const heading = useRef<HTMLHeadingElement>(null);
  const go = (i: number) => {
    const p = people[i];
    if (!p) return;
    setPicked(key(p));
    // On to that person's work, for whoever is reading it out (and a screen reader).
    requestAnimationFrame(() => heading.current?.focus());
  };
  if (!person) {
    return (
      <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm">
        No tickets in {s.milestone.title}.
      </p>
    );
  }
  return (
    <section
      aria-labelledby={`${id}-h`}
      className={cn(
        "flex flex-col gap-4 rounded-xl border border-border bg-card p-4",
        present && "text-lg",
      )}
    >
      <h4 id={`${id}-h`} className="text-lg font-bold">
        Each person's work
      </h4>
      {/* Everyone at a glance; pick whose turn it is. */}
      <ul aria-label="People" className="flex flex-wrap gap-2">
        {people.map((p, i) => {
          const on = i === at;
          return (
            <li key={key(p)}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => go(i)}
                className={cn(
                  "flex min-h-11 items-center gap-2 rounded-full border py-1 pr-3.5 pl-1 text-left text-sm",
                  on
                    ? "border-primary bg-accent font-semibold text-accent-foreground"
                    : "border-border bg-card hover:bg-muted",
                )}
              >
                <PersonFace p={p} size={32} />
                <span className="flex flex-col leading-tight">
                  <span className="font-semibold">{p.name}</span>
                  <span className="text-xs text-ink-2">{workCounts(p.tickets)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p aria-live="polite" className="sr-only">
        Showing {person.name}'s work
      </p>
      {/* Everyone's stays mounted, hidden but the one picked (#464 review): what's typed in a
          demo, and which demos are open, survive a look at someone else. */}
      {people.map((p, i) => (
        <PersonPanel
          key={key(p)}
          p={p}
          shown={i === at}
          headingRef={i === at ? heading : undefined}
          nav={
            people.length > 1 && (
              <span className="flex gap-1">
                <Button
                  variant="outline"
                  className="min-h-11"
                  disabled={at <= 0}
                  onClick={() => go(at - 1)}
                >
                  <ChevronLeft aria-hidden="true" />
                  Previous<span className="sr-only"> person</span>
                </Button>
                <Button
                  variant="outline"
                  className="min-h-11"
                  disabled={at >= people.length - 1}
                  onClick={() => go(at + 1)}
                >
                  Next person
                  <ChevronRight aria-hidden="true" />
                </Button>
              </span>
            )
          }
        >
          {p.username && (
            <PersonNotes s={s} q={q} username={p.username} present={present} onPost={onPost} />
          )}
          <ul className="flex flex-col gap-2.5">
            {p.tickets.map((t) => (
              <TicketWork
                key={t.ref}
                s={s}
                t={t}
                q={q}
                milestones={milestones}
                busy={busy}
                present={present}
                onChange={onChange}
                onPost={onPost}
              />
            ))}
          </ul>
        </PersonPanel>
      ))}
    </section>
  );
}

/** One person's heading and tickets; hidden, not unmounted, when someone else is picked. */
function PersonPanel({
  p,
  shown,
  headingRef,
  nav,
  children,
}: {
  p: PersonWork;
  shown: boolean;
  headingRef: Ref<HTMLHeadingElement> | undefined;
  nav: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <article aria-labelledby={`${id}-who`} hidden={!shown} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 border-b border-border pb-3">
        <PersonFace p={p} size={56} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h5
            id={`${id}-who`}
            ref={headingRef}
            tabIndex={-1}
            className="text-xl font-bold outline-none"
          >
            {p.name}
          </h5>
          <span className="text-sm text-ink-2">
            {p.username && `@${p.username} · `}
            {workCounts(p.tickets)}
          </span>
        </div>
        {nav}
      </div>
      {children}
    </article>
  );
}

function PersonFace({ p, size }: { p: PersonWork; size: number }) {
  if (p.username) return <Avatar name={p.name} url={p.avatarUrl} size={size} />;
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full border border-dashed border-border bg-muted text-ink-2"
      style={{ width: size, height: size }}
    >
      ?
    </span>
  );
}

/** One ticket of a person's: what it is, how far it got, and what the team does with it. */
function TicketWork({
  s,
  t,
  q,
  milestones,
  busy,
  present,
  onChange,
  onPost,
}: {
  s: SessionState;
  t: SessionTicket;
  q: string;
  milestones: Milestone[];
  busy: boolean;
  present: boolean;
  onChange: OnChange;
  onPost: OnPost;
}) {
  const id = useId();
  const editable = s.lead && !present;
  const decision = shownDecision(s, t);
  const flagged = s.review.flags.includes(t.ref);
  const done = t.state === "closed";
  const [open, setOpen] = useState(false);
  // Once opened, kept (hidden when closed): its typing and criteria survive closing it.
  const [opened, setOpened] = useState(false);
  return (
    <li
      className={cn(
        "flex flex-col gap-2 rounded-lg border-l-4 border-y border-r border-border p-3",
        t.outcome === "done"
          ? "border-l-ok"
          : t.outcome === "partly"
            ? "border-l-amber-line"
            : "border-l-border",
      )}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <a
          href={t.webUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex min-h-11 min-w-0 flex-[1_1_240px] items-center gap-1.5 no-underline!"
        >
          <span className="shrink-0 font-mono text-xs whitespace-nowrap text-primary underline">
            {t.ref}
          </span>
          <span className="font-semibold text-foreground">{t.title}</span>
        </a>
        <span className="flex flex-wrap items-center gap-1.5 pt-2.5 text-sm">
          <span
            className={cn(
              "rounded px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
              OUTCOME_LOOK[t.outcome],
            )}
          >
            {OUTCOME_LABEL[t.outcome]}
          </span>
          <span className="text-ink-2 tabular-nums">
            {days(t.estimate)} / {days(t.spent)} d
          </span>
          {!t.planned && <Tag>added</Tag>}
          {!t.inMilestone && <Tag>taken out</Tag>}
          {t.pastDue && <Tag late>past due</Tag>}
          {!done && t.blocked && <Tag late>blocked</Tag>}
        </span>
      </div>
      {!done && t.blocker && (
        <p className="text-sm text-ink-2">
          <span className="font-semibold">Blocker from standups:</span> {t.blocker}
        </p>
      )}
      {t.inMilestone && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {done && (
            <Button
              variant="outline"
              className="min-h-11"
              aria-expanded={open}
              aria-controls={`${id}-demo`}
              onClick={() => {
                setOpen((x) => !x);
                setOpened(true);
              }}
            >
              <ChevronDown
                aria-hidden="true"
                className={cn("transition-transform", open && "rotate-180")}
              />
              {open ? "Hide the demo" : "Show it: acceptance criteria"}
              <span className="sr-only"> for {t.ref}</span>
            </Button>
          )}
          {editable ? (
            <>
              <label htmlFor={`${id}-d`} className="font-semibold">
                Decision
              </label>
              <select
                id={`${id}-d`}
                className={cn(SELECT, "min-w-[200px]")}
                disabled={busy}
                value={decision ?? ""}
                onChange={(e) => {
                  const v = (e.target.value || null) as Decision | null;
                  // Closing a done ticket is no change: clear the decision instead.
                  const stored = done && v === "close" ? null : v;
                  void onChange({ decisions: { [t.ref]: stored } });
                }}
              >
                {!done && <option value="">Not decided</option>}
                {DECISIONS.map((d) => (
                  <option key={d} value={d}>
                    {decisionLabel(d, t, s, milestones)}
                  </option>
                ))}
              </select>
            </>
          ) : (
            // A done ticket shows one only when it's being reopened (#464 review).
            (!done || decision !== "close") && (
              <span>
                <span className="font-semibold">Decision:</span>{" "}
                {decision ? decisionLabel(decision, t, s, milestones) : "Not decided"}
              </span>
            )
          )}
          {editable && !done && (
            <Button
              size="sm"
              variant={flagged ? "default" : "ghost"}
              className="min-h-11"
              aria-pressed={flagged}
              disabled={busy}
              onClick={() => void onChange({ flag: { ref: t.ref, on: !flagged } })}
            >
              <Flag aria-hidden="true" />
              {flagged ? "Flagged for refinement" : "Flag for refinement"}
              <span className="sr-only"> {t.ref}</span>
            </Button>
          )}
        </div>
      )}
      {t.inMilestone && !done && (
        <RecommendationLine
          s={s}
          t={t}
          decision={decision}
          editable={editable}
          busy={busy}
          milestones={milestones}
          onUse={(d) => void onChange({ decisions: { [t.ref]: d } })}
        />
      )}
      {done && opened && (
        <div id={`${id}-demo`} hidden={!open}>
          <Demo
            s={s}
            t={t}
            q={q}
            busy={busy}
            present={present}
            onChange={onChange}
            onPost={onPost}
          />
        </div>
      )}
    </li>
  );
}

/**
 * A done ticket shown (#236, #456): its acceptance criteria from GitLab; for a lead, a note of
 * any deviation from the requirements, a flag for refinement and feedback as a comment on it.
 */
function Demo({
  s,
  t,
  q,
  busy,
  present,
  onChange,
  onPost,
}: {
  s: SessionState;
  t: SessionTicket;
  q: string;
  busy: boolean;
  present: boolean;
  onChange: OnChange;
  onPost: OnPost;
}) {
  const id = useId();
  const [criteria, setCriteria] = useState<Criteria | "failed" | null>(null);
  const [deviation, setDeviation] = useState(s.review.deviations[t.ref] ?? "");
  const [feedback, setFeedback] = useState("");
  const [status, setStatus] = useState("");
  const feedbackBox = useRef<HTMLTextAreaElement>(null);
  const flagged = s.review.flags.includes(t.ref);
  // Read once, when first opened (it stays mounted after).
  useEffect(() => {
    let live = true;
    fetchParsed(`/api/v1/sessions/criteria?${q}&ref=${encodeURIComponent(t.ref)}`, (v) =>
      CriteriaSchema.parse(v),
    )
      .then((c) => live && setCriteria(c))
      .catch(() => live && setCriteria("failed"));
    return () => {
      live = false;
    };
  }, [q, t.ref]);
  const comment = async () => {
    setStatus("");
    try {
      const r = await onPost(`/api/v1/sessions/feedback?${q}`, {
        kind: "comment",
        ref: t.ref,
        text: feedback.trim(),
      });
      setFeedback("");
      setStatus(r.notice ?? `Commented on ${t.ref}.`);
      // Its button disables with the box cleared: on to the box for the next one.
      feedbackBox.current?.focus();
    } catch (err) {
      setStatus((err as Error).message);
    }
  };
  const c = criteria;
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-muted/50 p-3 text-sm">
      <div className="flex flex-col gap-1">
        <span className="font-semibold">Acceptance criteria</span>
        {c === null && <span className="text-muted-foreground">Reading…</span>}
        {c === "failed" && <span className="text-muted-foreground">Couldn't read the ticket.</span>}
        {c && c !== "failed" && c.criteria.length === 0 && (
          <span className="text-muted-foreground">
            {c.description
              ? "The ticket has no task list to check against."
              : "The ticket has no description."}
          </span>
        )}
        {c && c !== "failed" && c.criteria.length > 0 && (
          <ul className="flex flex-col gap-0.5">
            {c.criteria.map((x, i) => (
              // Positional: a task list's items, read once, never reordered.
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
        <>
          <form
            className="flex flex-col gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              void onChange({ deviation: { ref: t.ref, note: deviation } });
            }}
          >
            <Label htmlFor={`${id}-dev`}>Deviation from the requirements (if any)</Label>
            <textarea
              id={`${id}-dev`}
              rows={2}
              maxLength={1000}
              className="rounded-md border border-input bg-card px-2.5 py-2"
              value={deviation}
              onChange={(e) => setDeviation(e.target.value)}
              aria-describedby={`${id}-dev-count`}
              data-full={deviation.length >= 1000 || undefined}
            />
            <CharLimit id={`${id}-dev-count`} length={deviation.length} max={1000} />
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
                variant={flagged ? "default" : "outline"}
                aria-pressed={flagged}
                className="min-h-11"
                disabled={busy}
                onClick={() => void onChange({ flag: { ref: t.ref, on: !flagged } })}
              >
                <Flag aria-hidden="true" />
                {flagged ? "Flagged for refinement" : "Flag for refinement"}
              </Button>
            </div>
          </form>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-fb`}>Feedback, as a comment on {t.ref}</Label>
            <textarea
              ref={feedbackBox}
              id={`${id}-fb`}
              rows={2}
              maxLength={5000}
              placeholder="What stakeholders or the team said"
              className="rounded-md border border-input bg-card px-2.5 py-2"
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              aria-describedby={`${id}-fb-count`}
              data-full={feedback.length >= 5000 || undefined}
            />
            <CharLimit id={`${id}-fb-count`} length={feedback.length} max={5000} />
            <div>
              <Button
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={busy || !feedback.trim() || !s.canWrite}
                onClick={() => void comment()}
              >
                <MessageSquarePlus aria-hidden="true" />
                Comment on {t.ref}
              </Button>
            </div>
            {!s.canWrite && (
              <p className="text-xs text-muted-foreground">
                Writing to GitLab needs the api scope.
              </p>
            )}
            <p aria-live="polite" className="text-xs text-ink-2">
              {status}
            </p>
          </div>
        </>
      ) : (
        s.review.deviations[t.ref] && (
          <p>
            <strong className="font-semibold">Deviation:</strong> {s.review.deviations[t.ref]}
          </p>
        )
      )}
    </div>
  );
}
