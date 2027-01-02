import {
  DECISIONS,
  type Decision,
  type Milestone,
  type SessionState,
  type SessionTicket,
} from "@openrituals/shared";
import { Check, ChevronRight, User, Users } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit, NEAR_LIMIT } from "@/components/ui/char-limit";
import { cn } from "@/lib/utils";
import { MyNotes } from "./PresentNotes.js";
import { TicketExtras, useTicketExtras } from "./TicketExtras.js";
import { TicketHelper } from "./TicketHelper.js";

/**
 * The Review's steps (#417), shaped like the retro's (#413): the first before the session, on
 * your own; the rest in it, together. Each is a tab anyone opens.
 */
export const REVIEW_STEPS = [
  { id: "yours", when: "before", name: "Your tickets" },
  // Refinement, the next sprint's tickets, is the Review's too (#428).
  { id: "refine", when: "before", name: "Refine next sprint" },
  // One step per person (#456): their done and unfinished tickets together.
  { id: "people", when: "session", name: "Each person's work" },
  { id: "new", when: "session", name: "New tickets" },
  { id: "goal", when: "session", name: "Was the goal met?" },
  { id: "close", when: "session", name: "Close the sprint" },
] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number]["id"];
type StepDef = { id: ReviewStep; when: "before" | "session"; name: string };

/**
 * The steps for a team (#428 review): one that refines together in the session has the Refine
 * step there, after closing the sprint, as its agenda has it; else before the session.
 */
export function reviewSteps(refineInSession = false): StepDef[] {
  if (!refineInSession) return [...REVIEW_STEPS];
  return [
    ...REVIEW_STEPS.filter((x) => x.id !== "refine"),
    { id: "refine", when: "session", name: "Refine next sprint" },
  ];
}

const WHEN = {
  before: { label: "Before the session", how: "on your own", Icon: User },
  session: { label: "In the session", how: "together", Icon: Users },
} as const;

/**
 * The step a sidebar link asks for: "before" opens Your tickets, "session" Each person's work;
 * the old "show" and "open" steps are that one now (#456).
 */
export const stepFor = (asked: string | null): ReviewStep | null =>
  asked === "before"
    ? "yours"
    : asked === "session" || asked === "show" || asked === "open" || asked === "people"
      ? "people"
      : asked === "refine"
        ? "refine"
        : null;

/** The steps as tabs, grouped by when each is done. */
export function ReviewStepTabs({
  step,
  onGo,
  steps: all = reviewSteps(),
}: {
  step: ReviewStep;
  onGo: (step: ReviewStep) => void;
  steps?: StepDef[];
}) {
  return (
    <div
      role="group"
      aria-label="Review steps"
      className="flex flex-wrap items-end gap-x-4 gap-y-2"
    >
      {(["before", "session"] as const).map((when) => {
        const { label, how, Icon } = WHEN[when];
        const steps = all.filter((x) => x.when === when);
        return (
          <div key={when} className="flex flex-col gap-1">
            <span className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-ink-2">
              <Icon aria-hidden="true" className="size-3.5" />
              {label} · {how}
            </span>
            <ol
              aria-label={`${label}, ${how}`}
              className="flex flex-wrap items-center gap-x-1 gap-y-1.5 text-sm"
            >
              {steps.map((x, k) => {
                const n = all.findIndex((y) => y.id === x.id) + 1;
                const current = x.id === step;
                return (
                  <li key={x.id} className="flex items-center gap-1">
                    {k > 0 && (
                      <ChevronRight
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                    )}
                    <button
                      type="button"
                      aria-current={current ? "step" : undefined}
                      onClick={() => onGo(x.id)}
                      className={cn(
                        "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3",
                        current
                          ? "border-primary bg-primary font-bold text-primary-foreground"
                          : "border-border bg-card text-foreground hover:bg-muted",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "grid size-5 place-items-center rounded-full text-xs font-bold",
                          current
                            ? "bg-primary-foreground text-primary"
                            : "border border-border bg-card text-ink-2",
                        )}
                      >
                        {n}
                      </span>
                      {x.name}
                    </button>
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })}
    </div>
  );
}

/** What each step is for, and when (#417), under the tabs. */
const GUIDE: Record<ReviewStep, { what: string; lead?: string }> = {
  yours: {
    what: "Your tickets in this sprint: the done ones you'll show, and for each unfinished one, what you recommend (move it on, back to the backlog, or close it) and why. Add notes and files for your turn. The team goes through your recommendations together.",
  },
  refine: {
    what: "The next sprint's tickets: fix what each is missing (why, acceptance criteria, an estimate, a priority), estimate your own, confirm estimates others set on yours, and create the ones that don't exist yet. Everything is saved to GitLab as you.",
  },
  people: {
    what: "One person at a time, everything of theirs together: their notes and files first, if they wrote any. They show each done ticket against its acceptance criteria, then say where each unfinished one stands and what they recommend.",
    lead: "Note any deviation and flag what needs refining; decide each unfinished ticket, using the recommendation with one press or all of them at once; choose the next sprint for moved tickets.",
  },
  new: {
    what: "New tickets the demo brought up, created now so Planning has them.",
  },
  goal: {
    what: "Was the sprint goal met? Say how it went, in a line.",
  },
  close: {
    what: "Carry out the decisions in GitLab: moved tickets go to the next sprint, others back to the backlog or closed. Then share the summary with anyone who wasn't there.",
  },
};

export function ReviewGuide({
  step,
  lead,
  steps = reviewSteps(),
}: {
  step: ReviewStep;
  lead: boolean;
  steps?: StepDef[];
}) {
  const x = steps.find((y) => y.id === step) ?? (steps[0] as StepDef);
  const n = steps.indexOf(x) + 1;
  const g = GUIDE[step];
  const { label, how, Icon } = WHEN[x.when];
  return (
    <section
      aria-labelledby="review-guide-h"
      className="flex flex-col gap-2 rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm"
    >
      <p
        className={cn(
          "flex items-start gap-2 rounded-lg border px-3 py-2 font-semibold",
          x.when === "before"
            ? "border-primary bg-accent text-accent-foreground"
            : "border-border bg-card text-foreground",
        )}
      >
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          {label}, {how}.
        </span>
      </p>
      <h4 id="review-guide-h" className="font-bold">
        Step {n} of {steps.length}: {x.name}
      </h4>
      <p>{g.what}</p>
      {lead && g.lead && (
        <p className="text-ink-2">
          <strong>The lead:</strong> {g.lead}
        </p>
      )}
    </section>
  );
}

/** "Move to Sprint 3", "Back to the backlog", "Close". */
export function recommendationLabel(
  d: Decision,
  s: Pick<SessionState, "nextMilestone" | "upcoming">,
  milestones: Milestone[],
) {
  if (d === "move") {
    const next =
      milestones.find((m) => m.id === s.nextMilestone)?.title ?? s.upcoming?.title ?? null;
    return next ? `Move to ${next}` : "Move to the next sprint";
  }
  return d === "backlog" ? "Back to the backlog" : "Close it";
}

const mineOf = (s: SessionState) => (t: SessionTicket) =>
  t.assignees.some((a) => a.username.toLowerCase() === s.me.toLowerCase());

/**
 * Step 1 (#417): your tickets in the sprint. The done ones to show; for each unfinished one,
 * your recommendation and why, kept for the team to go through together.
 */
export function YourTickets({
  s,
  q,
  busy,
  milestones,
  onPost,
}: {
  s: SessionState;
  q: string;
  busy: boolean;
  milestones: Milestone[];
  onPost: (
    path: string,
    body: unknown,
    method?: "POST" | "DELETE",
  ) => Promise<{ notice?: string | null }>;
}) {
  const mine = s.tickets.filter((t) => t.inMilestone && mineOf(s)(t));
  const done = mine.filter((t) => t.state === "closed");
  const open = mine.filter((t) => t.state === "open");
  if (!s.me || !mine.length) {
    // Anyone can still propose a new ticket (#424).
    return (
      <div className="flex flex-col gap-4">
        <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm">
          No tickets of yours in {s.milestone.title}.
        </p>
        {s.me && <MyNotes s={s} q={q} onPost={onPost} />}
        {s.me && <Propose s={s} q={q} busy={busy} onPost={onPost} />}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <section
        aria-labelledby="yours-done-h"
        className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
      >
        <h4 id="yours-done-h" className="text-[15px] font-bold">
          Done: you'll show {done.length === 1 ? "this one" : `these ${done.length}`}
        </h4>
        {done.length === 0 ? (
          <p className="text-muted-foreground">None done yet.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {done.map((t) => (
              <li key={t.ref}>
                <TicketLink t={t} />
              </li>
            ))}
          </ul>
        )}
        {done.length > 0 && (
          <p className="text-ink-2">
            Tick each one's acceptance criteria in GitLab, and have it running where you'll show it.
          </p>
        )}
      </section>
      <section
        aria-labelledby="yours-open-h"
        className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
      >
        <h4 id="yours-open-h" className="text-[15px] font-bold">
          Unfinished: what do you recommend?
        </h4>
        {open.length === 0 ? (
          <p className="text-muted-foreground">Nothing unfinished.</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {open.map((t) => (
              <Recommend
                key={t.ref}
                s={s}
                t={t}
                q={q}
                busy={busy}
                milestones={milestones}
                onPost={onPost}
              />
            ))}
          </ul>
        )}
      </section>
      <MyNotes s={s} q={q} onPost={onPost} />
      <Propose s={s} q={q} busy={busy} onPost={onPost} />
    </div>
  );
}

type OnPost = (
  path: string,
  body: unknown,
  method?: "POST" | "DELETE",
) => Promise<{ notice?: string | null }>;

/** The sprint's projects (#424): where a proposed ticket can go. */
const projectsOf = (s: SessionState) => [
  ...new Set(s.tickets.filter((t) => t.inMilestone).map((t) => t.ref.replace(/[#!]\d+$/, ""))),
];

/**
 * New tickets you'd propose (#424): raised before the session, created (or skipped) when the
 * team agrees at New tickets. Nothing goes to GitLab until then.
 */
function Propose({
  s,
  q,
  busy,
  onPost,
}: {
  s: SessionState;
  q: string;
  busy: boolean;
  onPost: OnPost;
}) {
  const id = useId();
  const projects = projectsOf(s);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [project, setProject] = useState("");
  const [status, setStatus] = useState("");
  const [made, setMade] = useState(0);
  // After proposing, on to the next one: the button disables with the title cleared (#461 review).
  const titleBox = useRef<HTMLInputElement>(null);
  const extras = useTicketExtras();
  const target = projects.includes(project) ? project : (projects[0] ?? "");
  const mine = s.review.proposals.filter(
    (p) => p.by.toLowerCase() === s.me.toLowerCase() && p.status === "proposed",
  );
  const call = async (path: string, body: unknown, method: "POST" | "DELETE" = "POST") => {
    setStatus("");
    try {
      await onPost(path, body, method);
      return true;
    } catch (err) {
      setStatus((err as Error).message);
      return false;
    }
  };
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <h4 id={`${id}-h`} className="text-[15px] font-bold">
        New tickets you'd propose
      </h4>
      <p className="text-ink-2">
        A follow-up, a bug you found, tech debt: the team creates or skips each at New tickets.
      </p>
      {mine.length > 0 && (
        <ul className="flex flex-col gap-1">
          {mine.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{p.title}</span>
              <span className="text-ink-2">in {p.project}</span>
              <Button
                size="sm"
                variant="outline"
                className="min-h-11"
                disabled={busy}
                onClick={() =>
                  void call(
                    `/api/v1/sessions/review/proposals/${encodeURIComponent(p.id)}?${q}`,
                    undefined,
                    "DELETE",
                  ).then((ok) => ok && setStatus("Taken back."))
                }
              >
                Take back<span className="sr-only">: {p.title}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {projects.length === 0 ? (
        <p className="text-muted-foreground">
          The sprint has no tickets, so no project to propose in.
        </p>
      ) : (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!title.trim()) return;
            const ok = await call(`/api/v1/sessions/review/proposals?${q}`, {
              title: title.trim(),
              text: text.trim(),
              project: target,
              estimateDays: extras.estimateDays,
              labels: extras.labels,
            });
            if (ok) {
              setTitle("");
              setText("");
              extras.clear();
              setMade((n) => n + 1);
              setStatus("Proposed.");
              titleBox.current?.focus();
            }
          }}
        >
          {/* From the project's templates, or drafted from a note (#438). */}
          <TicketHelper
            // Afresh after each proposal (#438 review): no template or note left over.
            reset={made}
            group={s.group}
            project={target}
            title={title}
            description={text}
            maxLength={5000}
            milestone={s.milestone.id}
            onFill={(f) => {
              if (f.title) setTitle(f.title);
              setText(f.description);
            }}
            onSuggest={extras.onSuggest}
          >
            <label htmlFor={`${id}-title`} className="text-xs font-semibold">
              Title
            </label>
            <input
              ref={titleBox}
              id={`${id}-title`}
              maxLength={255}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="min-h-11 rounded-md border border-input bg-card px-2"
              aria-describedby={`${id}-title-count`}
              data-full={title.length >= 255 || undefined}
            />
            {title.length >= 255 * NEAR_LIMIT && (
              <CharLimit id={`${id}-title-count`} length={title.length} max={255} />
            )}
            <label htmlFor={`${id}-text`} className="text-xs font-semibold">
              What it's for
            </label>
            <textarea
              id={`${id}-text`}
              rows={text.includes("\n") ? 8 : 2}
              maxLength={5000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="rounded-md border border-input bg-card px-2 py-1.5"
              aria-describedby={`${id}-text-count`}
              data-full={text.length >= 5000 || undefined}
            />
            <CharLimit id={`${id}-text-count`} length={text.length} max={5000} />
            <label htmlFor={`${id}-proj`} className="text-xs font-semibold">
              Project
            </label>
            <select
              id={`${id}-proj`}
              value={target}
              onChange={(e) => setProject(e.target.value)}
              className="min-h-11 rounded-md border border-input bg-card px-2"
            >
              {projects.map((p) => (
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
            <div>
              <Button type="submit" className="min-h-11" disabled={busy || !title.trim()}>
                Propose it
              </Button>
            </div>
          </TicketHelper>
        </form>
      )}
      <p aria-live="polite" className="text-xs text-ink-2">
        {status}
      </p>
    </section>
  );
}

/** At New tickets (#424): what was proposed before the session, to create or skip. */
export function Proposals({
  s,
  q,
  busy,
  present,
  onPost,
}: {
  s: SessionState;
  q: string;
  busy: boolean;
  present: boolean;
  onPost: OnPost;
}) {
  const id = useId();
  const [status, setStatus] = useState("");
  const list = s.review.proposals;
  const name = (u: string) => s.people.find((p) => p.username === u)?.name ?? u;
  const act = async (p: { id: string; title: string }, what: "create" | "skip") => {
    setStatus("");
    try {
      const r = await onPost(
        `/api/v1/sessions/review/proposals/${encodeURIComponent(p.id)}/${what}?${q}`,
        undefined,
      );
      setStatus(r.notice ?? (what === "create" ? `Created: ${p.title}.` : `Skipped: ${p.title}.`));
    } catch (err) {
      setStatus((err as Error).message);
    }
  };
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <h4 id={`${id}-h`} className="text-[15px] font-bold">
        Proposed before the session
      </h4>
      {list.length === 0 ? (
        <p className="text-muted-foreground">None proposed.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.map((p) => (
            <li key={p.id} className="flex flex-col gap-1 rounded-lg border border-border p-3">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold">{p.title}</span>
                <span className="text-ink-2">
                  in {p.project}, proposed by {name(p.by)}
                </span>
              </span>
              {p.text && <span className="text-ink-2">{p.text}</span>}
              {/* Its estimate and labels (#470), set in GitLab when it's created. */}
              {(p.estimateDays !== null || p.labels.length > 0) && (
                <span className="text-ink-2">
                  {[
                    p.estimateDays !== null &&
                      `Estimate ${p.estimateDays} day${p.estimateDays === 1 ? "" : "s"}`,
                    p.labels.length > 0 && `Labels: ${p.labels.join(", ")}`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
              {p.status === "created" ? (
                <span className="text-ok-ink">
                  Created:{" "}
                  {p.url ? (
                    <a href={p.url} target="_blank" rel="noreferrer noopener" className="underline">
                      {p.ref}
                    </a>
                  ) : (
                    p.ref
                  )}
                </span>
              ) : p.status === "skipped" ? (
                <span className="text-muted-foreground">Skipped</span>
              ) : p.status === "creating" ? (
                <span className="text-muted-foreground">Being created in GitLab…</span>
              ) : s.lead && !present ? (
                <span className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    className="min-h-11"
                    disabled={busy || !s.canWrite}
                    onClick={() => void act(p, "create")}
                  >
                    Create<span className="sr-only">: {p.title}</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => void act(p, "skip")}
                  >
                    Skip<span className="sr-only">: {p.title}</span>
                  </Button>
                </span>
              ) : (
                <span className="text-muted-foreground">Proposed</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {s.lead && !present && !s.canWrite && list.some((p) => p.status === "proposed") && (
        <p className="text-xs text-muted-foreground">Creating tickets needs the api scope.</p>
      )}
      <p aria-live="polite" className="text-xs text-ink-2">
        {status}
      </p>
    </section>
  );
}

function TicketLink({ t }: { t: SessionTicket }) {
  return (
    <a
      href={t.webUrl}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex min-h-11 items-center gap-1.5 no-underline!"
    >
      <span className="shrink-0 font-mono text-xs underline">{t.ref}</span>
      <span className="text-foreground">{t.title}</span>
    </a>
  );
}

/** One unfinished ticket's recommendation, saved when chosen; the reason when it's left. */
function Recommend({
  s,
  t,
  q,
  busy,
  milestones,
  onPost,
}: {
  s: SessionState;
  t: SessionTicket;
  q: string;
  busy: boolean;
  milestones: Milestone[];
  onPost: (
    path: string,
    body: unknown,
    method?: "POST" | "DELETE",
  ) => Promise<{ notice?: string | null }>;
}) {
  const id = useId();
  const said = s.review.recommendations[t.ref];
  const [reason, setReason] = useState(said?.reason ?? "");
  // Follow what's saved (another tab, a lead), not while typing; taking a recommendation back
  // keeps the words typed, for the next one.
  useEffect(() => {
    if (said?.reason !== undefined) setReason(said.reason);
  }, [said?.reason]);
  const choices = useRef<HTMLFieldSetElement>(null);
  const [status, setStatus] = useState("");
  const save = async (decision: Decision | null, why = reason) => {
    setStatus("");
    try {
      await onPost(`/api/v1/sessions/review/recommend?${q}`, {
        ref: t.ref,
        decision,
        reason: why.trim(),
      });
      setStatus(decision ? "Saved." : "Taken back.");
    } catch (err) {
      setStatus((err as Error).message);
    }
  };
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-border p-3">
      <TicketLink t={t} />
      {t.blocker && <p className="text-xs text-ink-2">Blocker from standups: {t.blocker}</p>}
      <fieldset ref={choices} className="flex flex-wrap items-center gap-2">
        <legend className="sr-only">Your recommendation for {t.ref}</legend>
        {DECISIONS.map((d) => {
          const on = said?.decision === d;
          return (
            <button
              key={d}
              type="button"
              aria-pressed={on}
              disabled={busy}
              onClick={() => void save(on ? null : d)}
              className={cn(
                "inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3",
                on
                  ? "border-primary bg-accent font-semibold text-accent-foreground"
                  : "border-input bg-card",
              )}
            >
              {on && <Check aria-hidden="true" className="size-4" />}
              {recommendationLabel(d, s, milestones)}
            </button>
          );
        })}
      </fieldset>
      <label htmlFor={`${id}-why`} className="text-xs font-semibold">
        Why
      </label>
      <input
        id={`${id}-why`}
        maxLength={300}
        value={reason}
        placeholder="Where it stands, and what's left"
        className="min-h-11 rounded-md border border-input bg-card px-2"
        onChange={(e) => setReason(e.target.value)}
        onBlur={(e) => {
          // On to one of the choices: that press saves the words with it.
          if (choices.current?.contains(e.relatedTarget as Node | null)) return;
          if (said && reason.trim() !== said.reason) void save(said.decision);
        }}
        aria-describedby={`${id}-why-count`}
        data-full={reason.length >= 300 || undefined}
      />
      {reason.length >= 300 * NEAR_LIMIT && (
        <CharLimit id={`${id}-why-count`} length={reason.length} max={300} />
      )}
      {!said && reason.trim() && (
        <p className="text-xs text-ink-2">Pick a recommendation above to save it.</p>
      )}
      <p aria-live="polite" className="text-xs text-ink-2">
        {status}
      </p>
    </li>
  );
}

/** Under a ticket's decision at Each person's work (#417, #456): what its developer recommends, to take. */
export function RecommendationLine({
  s,
  t,
  decision,
  editable,
  busy,
  milestones,
  onUse,
}: {
  s: SessionState;
  t: SessionTicket;
  decision: Decision | null;
  editable: boolean;
  busy: boolean;
  milestones: Milestone[];
  onUse: (d: Decision) => void;
}) {
  const r = s.review.recommendations[t.ref];
  if (!r || t.state !== "open") return null;
  const who = s.people.find((p) => p.username === r.by)?.name ?? r.by;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-ink-2">
      <span>
        <span className="font-semibold">{who} recommends:</span>{" "}
        {recommendationLabel(r.decision, s, milestones)}
        {r.reason ? `. ${r.reason}` : ""}
      </span>
      {editable && decision !== r.decision && (
        <Button
          size="sm"
          variant="outline"
          className="min-h-11"
          disabled={busy}
          onClick={() => onUse(r.decision)}
        >
          Use it<span className="sr-only">: {t.ref}</span>
        </Button>
      )}
    </p>
  );
}
