import {
  type AgendaItem,
  type AgendaStep,
  ApplyResultSchema,
  AUDIENCE_NAMES,
  audienceOf,
  DECISION_NAMES,
  type Decision,
  GOAL_OUTCOME_NAMES,
  GOAL_OUTCOMES,
  type GoalOutcome,
  type GoalPartOutcome,
  HOURS_PER_DAY,
  type Milestone,
  MilestonesResponseSchema,
  missingParts,
  moveTargets,
  NextRitualsSchema,
  outcomeFromParts,
  type SessionState,
  SessionStateSchema,
  type SessionTicket,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useAssist } from "./Assist.js";
import { fetchParsed, send } from "./api.js";
import { GoalSuggestion } from "./GoalSuggestion.js";
import { GuideLink } from "./GuideLink.js";
import { NextRitualLine } from "./NextRitual.js";
import { openPage, type Page, pageHref, useUrlRequest } from "./nav.js";
import { clockText } from "./Retro.js";
import { PeopleWork } from "./ReviewPeople.js";
import {
  Proposals,
  ReviewGuide,
  type ReviewStep,
  ReviewStepTabs,
  reviewSteps,
  stepFor,
  YourTickets,
} from "./ReviewSteps.js";
import { localToday } from "./Roadmap.js";
import { SayStepWhen } from "./SayStepWhen.js";
import { PartPages, TeamReadinessCard } from "./SessionReadiness.js";
import { RefinePanel } from "./SessionRefine.js";
import { ReviewPanel } from "./SessionReview.js";
import { currentSprint } from "./standupLayout.js";
import { useCatchUp } from "./sync.js";
import { WhatsNext } from "./WhatsNext.js";

/** Seconds left in the running agenda item; negative once it overruns. */
export function itemSecondsLeft(
  s: Pick<SessionState, "agenda" | "current" | "itemStartedAt">,
  now: number,
) {
  const item = s.agenda[s.current];
  if (!item || !s.itemStartedAt) return null;
  return Math.round(item.minutes * 60 - (now - Date.parse(s.itemStartedAt)) / 1000);
}

export const leftText = (s: number) => (s >= 0 ? clockText(s) : `${clockText(-s)} over`);

/** "Tue 8 Dec, 1:30 PM · 2 h" for when the session is held and how long the agenda runs. */
export function scheduleText(scheduledAt: string | null, minutes: number, timeZone?: string) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const length = h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
  if (!scheduledAt) return length;
  const at = new Date(scheduledAt);
  const opts = timeZone ? { timeZone } : {};
  const day = at.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...opts,
  });
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...opts });
  return `${day}, ${time} · ${length}`;
}

/**
 * What What's next follows (#305): the next sprint, and the tickets' state, so carrying out
 * decisions (tickets moved into the next sprint) reloads it.
 */
const whatsNextKey = (s: SessionState) =>
  `${s.upcoming?.id ?? ""}|${s.tickets.map((t) => `${t.ref}:${t.state}:${t.inMilestone}`).join(",")}`;

/** A page's title before its sprint loads (#293). */
const PART_TITLE = {
  session: "Sprint session",
  review: "Review",
} as const;

/** Seconds as working days, one decimal: "2.5". */
export const days = (sec: number) => `${Math.round((sec / (HOURS_PER_DAY * 3600)) * 10) / 10}`;

/** The decision a row shows: a done ticket stays closed unless the review sends it back. */
export const shownDecision = (
  s: Pick<SessionState, "decisions" | "sendBack">,
  t: SessionTicket,
): Decision | null =>
  t.state === "closed"
    ? s.sendBack.includes(t.ref)
      ? (s.decisions[t.ref] ?? "close")
      : "close" // closed after it was decided on: finished, nothing to carry out
    : (s.decisions[t.ref] ?? null);

/** Decisions that still change something in GitLab. */
export function pendingDecisions(s: Pick<SessionState, "decisions" | "tickets" | "sendBack">) {
  return Object.entries(s.decisions).filter(([ref, d]) => {
    const t = s.tickets.find((x) => x.ref === ref);
    if (!t?.inMilestone) return false;
    return t.state === "open" || (d !== "close" && s.sendBack.includes(ref));
  }).length;
}

/** "3 Dec, 17:05" in the viewer's time zone. */
export const exportedText = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** A datetime-local value (local time) for an ISO time, and back. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * Rituals → Session (#28): review, retro, refinement and planning from one agenda. With `part`,
 * one part on its own page (#293): the review (what was delivered, decisions) or refinement.
 */
export function SessionSection({
  group,
  part = null,
}: {
  group: string;
  /** The Review's page (#417); Refinement is one of its steps now (#428). */
  part?: "review" | null;
}) {
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  const [milestone, setMilestone] = useState("");
  const [s, setS] = useState<SessionState | null>(null);
  // Milestones failing to load replaces the view; a session failing to load doesn't.
  const [error, setError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [present, setPresent] = useState(false);
  const [now, setNow] = useState(Date.now());
  const seq = useRef(0);
  /** The newest write: its answer is shown even if a poll started meanwhile. */
  const lastWrite = useRef(0);
  const id = useId();
  const g = encodeURIComponent(group);

  // A link can ask for a sprint (?milestone=, e.g. from a draft in the Inbox): open it.
  const [wanted, done] = useUrlRequest("milestone", part ?? "session");
  // The Review's open step (#417): the sidebar's link asks for one; else before the session
  // starts, your tickets, and once it has, the demo.
  const [stepAsked, stepDone] = useUrlRequest("step", part ?? "session");
  const [reviewStep, setReviewStep] = useState<ReviewStep | null>(null);
  const assist = useAssist(group);
  useEffect(() => {
    const asked = stepFor(stepAsked);
    if (part !== "review" || !asked) return;
    setReviewStep(asked);
    stepDone();
  }, [part, stepAsked, stepDone]);
  useEffect(() => {
    if (!wanted || !milestones) return;
    if (milestones.some((m) => m.id === wanted)) setMilestone(wanted);
    done();
  }, [wanted, done, milestones]);

  useEffect(() => {
    const today = localToday();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    Promise.all([
      fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v)),
      // The sprint whose session is next (#242): on the next sprint's first day it's the one
      // just ended, not the one starting. A help: without it, the current sprint.
      fetchParsed(
        `/api/v1/rituals/next?${new URLSearchParams({ group, today, timeZone: tz })}`,
        (v) => NextRitualsSchema.parse(v),
      ).catch(() => null),
    ])
      .then(([v, next]) => {
        setMilestones(v.milestones);
        const due = next?.session?.milestone.id;
        setMilestone(
          (due && v.milestones.some((m) => m.id === due) ? due : null) ??
            currentSprint(v.milestones, today)?.id ??
            v.milestones[0]?.id ??
            "",
        );
      })
      .catch((err: Error) => setError(err.message));
  }, [g]);

  // Catching up with GitLab (#486): the sprints; the one shown stays (the session follows by itself).
  useCatchUp(() => {
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => setMilestones(v.milestones))
      .catch(() => undefined);
  });

  // The browser's time zone, so "went past due" uses the team's own dates.
  const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const q = `group=${g}&milestone=${encodeURIComponent(milestone)}&timeZone=${tz}`;
  const milestoneShown = useRef(q);
  milestoneShown.current = q;
  const reload = useCallback(() => {
    if (!milestone) return;
    const n = ++seq.current;
    fetchParsed(`/api/v1/sessions?${q}`, (v) => SessionStateSchema.parse(v))
      .then((v) => n === seq.current && setS(v))
      .catch((err: Error) => n === seq.current && setSessionError(err.message));
  }, [milestone, q]);
  useEffect(() => {
    setS(null);
    setSessionError(null);
    setStatus("");
    reload();
  }, [reload]);

  // Every screen follows the session: a present screen moves when the lead moves on.
  useEffect(() => {
    const t = setInterval(reload, 15_000);
    return () => clearInterval(t);
  }, [reload]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** A change through the API; returns whether it went through. */
  const change = async (body: unknown) => {
    setBusy(true);
    setSessionError(null);
    try {
      const n = ++seq.current;
      lastWrite.current = n;
      const v = SessionStateSchema.parse(await send("PATCH", `/api/v1/sessions?${q}`, body));
      if (n === seq.current) setS(v);
      return true;
    } catch (err) {
      setSessionError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** A POST that answers with the session (#236): busy while it runs, behind the poll's guard. */
  const post = async (path: string, body: unknown, method: "POST" | "DELETE" = "POST") => {
    setBusy(true);
    try {
      const n = ++seq.current;
      lastWrite.current = n;
      const shown = milestoneShown.current;
      const raw = await send(method, path, body);
      const v = SessionStateSchema.parse(raw);
      if (n === lastWrite.current && shown === milestoneShown.current) {
        // A poll still on its way may have read from before this write: dropped.
        seq.current++;
        setS(v);
      }
      return raw as { notice?: string | null };
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    setStatus("");
    try {
      const r = ApplyResultSchema.parse(await send("POST", `/api/v1/sessions/apply?${q}`));
      const bad = r.results.filter((x) => !x.ok);
      setStatus(
        bad.length
          ? `Done, except: ${bad.map((x) => `${x.ref} (${x.error})`).join("; ")}`
          : `Carried out ${r.results.length} decision${r.results.length === 1 ? "" : "s"} in GitLab.`,
      );
      reload();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Closing the sprint's milestone (#448): every page moves on to the next sprint. Closed
  // ones, so the button goes once it's done (#449 review).
  const [closedIds, setClosedIds] = useState<string[]>([]);
  const closeSprint = async () => {
    if (!s) return;
    if (
      !window.confirm(
        `Close ${s.milestone.title} in GitLab? Every page then moves on to the next sprint.`,
      )
    )
      return;
    setBusy(true);
    setStatus("");
    try {
      await send("POST", `/api/v1/sessions/close-milestone?${q}`);
      setClosedIds((x) => [...x, s.milestone.id]);
      setStatus(`${s.milestone.title} is closed: pages move on to the next sprint.`);
      reload();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const exportIt = async () => {
    setBusy(true);
    setStatus("");
    try {
      const n = ++seq.current;
      const v = SessionStateSchema.parse(await send("POST", `/api/v1/sessions/export?${q}`));
      if (n === seq.current) setS(v);
      setStatus("Summary written to the milestone's description.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p role="alert">{error}</p>;
  if (!milestones) return <p>Loading milestones…</p>;
  if (!milestones.length) return <p>This group has no milestones yet.</p>;

  return (
    <section
      aria-labelledby="session-h"
      className={cn("flex flex-col gap-4 [&_a]:text-primary [&_a]:underline", present && "text-lg")}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 id="session-h" className={cn("text-[26px] font-bold", present && "text-4xl")}>
            {s
              ? part === "review"
                ? `${s.milestone.title} review`
                : `${s.milestone.title} session`
              : PART_TITLE[part ?? "session"]}
          </h3>
          {s && (
            <span className="text-ink-2">
              {part === "review"
                ? `What was delivered against the goal, what slipped, what happens to each ticket, and what's next. For ${AUDIENCE_NAMES[audienceOf(s.agenda.find((a) => a.id === "review") ?? { id: "review" })].toLowerCase()}.`
                : `${scheduleText(s.scheduledAt, agendaMinutes(s))} · ${s.agenda.map((a) => a.title).join(", ")}`}
            </span>
          )}
          {!present && <GuideLink ritual="session" />}
          {!present && !part && (
            <NextRitualLine
              group={group}
              kind="session"
              version={
                s
                  ? `${s.milestone.id}:${s.itemStartedAt ?? ""}:${s.notes.length > 0}:${s.scheduledAt ?? ""}`
                  : ""
              }
            />
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-milestone`} className="text-xs text-muted-foreground">
              Milestone
            </Label>
            <select
              id={`${id}-milestone`}
              className={SELECT}
              value={milestone}
              onChange={(e) => setMilestone(e.target.value)}
            >
              {milestones.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>
          {s?.lead && !present && !part && (
            <Button variant="outline" disabled={busy || !s.canWrite} onClick={exportIt}>
              Export notes to milestone
            </Button>
          )}
          {/* Refinement is the team's work (#349): nothing to present on its step (#428). */}
          {!(part === "review" && reviewStep === "refine") && (
            <Button aria-pressed={present} onClick={() => setPresent(!present)}>
              {present ? "Leave present mode" : "Present"}
            </Button>
          )}
        </div>
      </div>
      {s && !part && (
        <Header s={s} busy={busy} status={status} present={present} onChange={change} />
      )}
      {/* The session's header says how things went; a part's page says it here. */}
      {part && (
        <p role="status" className="text-sm text-ink-2 empty:hidden">
          {status}
        </p>
      )}
      {sessionError && (
        <p role="alert" className="text-destructive">
          {sessionError}
        </p>
      )}
      {!s && !sessionError && <p>Loading the session…</p>}
      {s &&
        part === "review" &&
        (() => {
          const step = reviewStep ?? (s.current >= 0 ? "people" : "yours");
          const steps = reviewSteps(s.agenda.some((a) => a.id === "refine"));
          // One panel for New tickets and Close (#417), so what's typed survives a look at
          // another step; hidden on the steps without it.
          const part = ({ new: "new", close: "close" } as const)[step as "new" | "close"];
          const panel = (
            <div className={part ? "contents" : "hidden"}>
              <ReviewPanel
                s={s}
                q={q}
                busy={busy}
                present={present}
                onPost={post}
                // Hidden: a part that reads nothing from GitLab.
                only={part ?? "close"}
              />
            </div>
          );
          return (
            <div className="flex min-w-0 flex-col gap-4">
              {/* Steps (#417): your tickets before the session, then each part in it. */}
              <SayStepWhen
                page="review"
                when={steps.find((x) => x.id === step)?.when ?? "session"}
              />
              <ReviewStepTabs step={step} onGo={setReviewStep} steps={steps} />
              {!present && <ReviewGuide step={step} lead={s.lead} steps={steps} />}
              {/* Kept mounted (#428 review): what's typed survives a look at another step. */}
              <div className={step === "refine" ? "contents" : "hidden"}>
                {/* When the team meets to refine (#358), if it does. */}
                {!present && step === "refine" && (
                  <NextRitualLine group={group} kind="refinement" />
                )}
                <RefinePanel
                  q={q}
                  present={present}
                  active={step === "refine"}
                  reloadKey={`${s.review.flags.join(" ")}|${s.nextMilestone ?? ""}`}
                />
              </div>
              {step === "yours" && (
                <YourTickets s={s} q={q} busy={busy} milestones={milestones} onPost={post} />
              )}
              {/* Each person's work (#456): the numbers, then one person at a time. */}
              {step === "people" && (
                <Delivery
                  s={s}
                  milestones={milestones}
                  busy={busy}
                  present={present}
                  onChange={change}
                  onApply={apply}
                  only="decide"
                />
              )}
              {/* Kept mounted (#464 review): who's picked, open demos and what's typed in them
                  survive a look at another step. */}
              <div className={step === "people" ? "contents" : "hidden"}>
                <PeopleWork
                  s={s}
                  q={q}
                  milestones={milestones}
                  busy={busy}
                  present={present}
                  onChange={change}
                  onPost={post}
                />
              </div>
              {step === "close" && (
                <Delivery
                  s={s}
                  milestones={milestones}
                  busy={busy}
                  present={present}
                  onChange={change}
                  onApply={apply}
                  {...(!closedIds.includes(s.milestone.id) && {
                    onClose: () => void closeSprint(),
                  })}
                  only="apply"
                />
              )}
              {/* Proposed before the session (#424), above the live form. */}
              {step === "new" && (
                <Proposals s={s} q={q} busy={busy} present={present} onPost={post} />
              )}
              {panel}
              {step === "goal" && (
                <>
                  <Goal s={s} busy={busy} editable={s.lead && !present} onChange={change} />
                  {/* The assistant's read of it (#419), for a lead to use or not. */}
                  {s.lead && !present && s.goal && assist?.available && assist.planning && (
                    <GoalSuggestion
                      group={group}
                      milestone={s.milestone.id}
                      model={assist.model}
                      busy={busy}
                      onUse={(goalOutcome, goalNote) => void change({ goalOutcome, goalNote })}
                    />
                  )}
                </>
              )}
              {step === "close" && (
                <WhatsNext
                  group={group}
                  next={s.upcoming}
                  lead={s.lead}
                  present={present}
                  reloadKey={whatsNextKey(s)}
                />
              )}
            </div>
          );
        })()}
      {s && !part && (
        <div className="flex flex-wrap items-start gap-4">
          <Agenda s={s} busy={busy} present={present} now={now} group={group} onChange={change} />
          {/* The run sheet (#406): who's ready before it, each part's page during it. The
              Review and Refinement panels live on their own pages. */}
          <div className="flex min-w-0 flex-[999_1_640px] flex-col gap-4">
            {/* Before it only: once the session has started, who's ready is past. */}
            {!present && !s.itemStartedAt && (
              <TeamReadinessCard group={group} milestone={s.milestone.id} />
            )}
            <PartPages s={s} group={group} />
            {!present && <Notes s={s} busy={busy} onSave={(notes) => change({ notes })} />}
          </div>
        </div>
      )}
    </section>
  );
}

const agendaMinutes = (s: Pick<SessionState, "agenda">) =>
  s.agenda.reduce((t, a) => t + a.minutes, 0);

/** A native select in the kit's look: 44 px tall, the input border. */
export const SELECT = "h-11 rounded-md border border-input bg-card px-2 text-sm";
const CARD = "rounded-xl border border-border bg-card";

/** Done items get a tick on green, the running one blue, the rest grey (as drafted). */
function AgendaNumber({ n, state }: { n: number; state: "past" | "now" | "next" }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-[22px] flex-none items-center justify-center rounded-full text-xs font-bold",
        state === "past" && "bg-ok-soft text-ok-ink",
        state === "now" && "bg-primary text-primary-foreground",
        state === "next" && "bg-muted text-ink-2",
      )}
    >
      {state === "past" ? "✓" : n}
    </span>
  );
}

/** Where a step is done (#235), as a page in OpenRituals. */
const STEP_PAGE: Record<NonNullable<AgendaStep["link"]>, { page: Page; name: string } | null> = {
  session: null, // this page
  roadmap: { page: "roadmap", name: "the roadmap" },
  retro: { page: "retro", name: "the retro" },
  planning: { page: "planning", name: "Planning" },
  tickets: { page: "roadmap", name: "the tickets" },
  health: { page: "health", name: "Health" },
};

/**
 * A built-in part added back (#357), as it ships, with step IDs of its own: never one it had,
 * which may be ticked by the time the agenda is saved, nor one ticked or in use (review).
 */
export function partBack(
  part: AgendaItem,
  agenda: readonly AgendaItem[],
  ticked: readonly string[],
): AgendaItem {
  const taken = new Set<string>(ticked);
  for (const a of agenda) for (const st of a.steps ?? []) taken.add(st.id);
  const steps = (part.steps ?? []).map((st) => {
    let n = 2;
    while (taken.has(`${st.id}-${n}`)) n++;
    const id = `${st.id}-${n}`;
    taken.add(id);
    return { ...st, id };
  });
  return { ...structuredClone(part), steps };
}

/**
 * Step IDs from text (#235): an unchanged line keeps its step's ID, so its tick stays; a new line
 * gets an ID used nowhere in the agenda, by a removed step, or by a tick (so it never comes
 * back ticked).
 */
export function stepsFrom(
  text: string,
  partId: string,
  before: AgendaStep[],
  /** IDs taken elsewhere: other parts' steps, removed steps, ticks. */
  taken: Set<string>,
): AgendaStep[] {
  const base =
    partId
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/^-+/, "")
      .slice(0, 24) || "part";
  const lines = text
    .split("\n")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 15);
  // Unchanged lines first: their IDs are reserved before any new line is numbered.
  const kept = new Map<number, AgendaStep>();
  const reserved = new Set<string>();
  lines.forEach((t, i) => {
    const same = before.find((b) => b.text === t && !reserved.has(b.id));
    if (same) {
      kept.set(i, same);
      reserved.add(same.id);
    }
  });
  let n = 1;
  const fresh = () => {
    let id = `${base}-${n}`;
    while (reserved.has(id) || taken.has(id) || before.some((b) => b.id === id))
      id = `${base}-${++n}`;
    reserved.add(id);
    return id;
  };
  return lines.map((t, i) => {
    const same = kept.get(i);
    return same ? { ...same } : { id: fresh(), text: t.slice(0, 200), link: null };
  });
}

/**
 * The current part's steps (#235), ticked as the team goes: leads tick them; everyone sees
 * them, in present mode too. Each links to where it's done.
 */
function Steps({
  part,
  done,
  lead,
  busy,
  group,
  onChange,
}: {
  part: AgendaItem;
  done: readonly string[];
  lead: boolean;
  busy: boolean;
  group: string;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  if (!part.steps.length) return null;
  return (
    <div className="flex flex-col gap-1 border-t border-muted px-2.5 pt-2.5">
      <h5 className="text-sm font-semibold">{part.title}: steps</h5>
      <ul className="flex flex-col">
        {part.steps.map((st) => {
          const ticked = done.includes(st.id);
          const where = st.link ? STEP_PAGE[st.link] : null;
          return (
            <li key={st.id} className="flex flex-col">
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={ticked}
                  disabled={!lead || busy}
                  onChange={(e) => void onChange({ step: { id: st.id, done: e.target.checked } })}
                />
                <span className={ticked ? "text-muted-foreground line-through" : undefined}>
                  {st.text}
                </span>
              </label>
              {where && (
                <a
                  href={pageHref(where.page, group)}
                  className="-mt-2 ml-6 inline-flex min-h-11 items-center self-start text-xs text-primary underline"
                  onClick={(e) => {
                    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    openPage(where.page, group);
                  }}
                >
                  Open {where.name}
                </a>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Agenda({
  s,
  busy,
  present,
  now,
  group,
  onChange,
}: {
  s: SessionState;
  busy: boolean;
  present: boolean;
  now: number;
  group: string;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<AgendaItem[]>(s.agenda);
  const [stepText, setStepText] = useState<Record<string, string>>({});
  const [asDefault, setAsDefault] = useState(false);

  const total = agendaMinutes(s);
  const item = s.agenda[s.current];
  const left = itemSecondsLeft(s, now);
  // Leads can run the agenda while presenting; editing it waits until they stop.
  const canRun = s.lead;
  return (
    <section
      aria-labelledby="agenda-h"
      className={cn(CARD, "flex min-w-0 flex-[1_1_280px] flex-col gap-1 p-3")}
    >
      <h4 id="agenda-h" className="flex justify-between px-2.5 py-1 font-bold">
        Agenda{" "}
        <span className="font-normal text-muted-foreground">
          {s.slotMinutes ? `${total} of ${s.slotMinutes} min` : `${total} min`}
        </span>
      </h4>
      {/* The total against the slot (#240): an overrun shows before it happens. */}
      {s.slotMinutes !== null && total > s.slotMinutes && (
        <p className="mx-2.5 rounded-md bg-warn-soft px-2.5 py-1.5 text-sm text-warn-ink">
          {total - s.slotMinutes} min over the slot: shorten a part, or book longer.
        </p>
      )}
      {!editing && (
        <ol className="flex flex-col gap-1">
          {s.agenda.map((a, i) => {
            const state = i === s.current ? "now" : i < s.current ? "past" : "next";
            const row = cn(
              "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left",
              state === "now" && "bg-accent font-semibold",
              state === "past" && "text-muted-foreground",
            );
            const inner = (
              <>
                <AgendaNumber n={i + 1} state={state} />
                <span className="flex flex-1 flex-wrap items-baseline gap-x-2">
                  {a.title}
                  {state === "past" && <span className="sr-only"> (done)</span>}
                  {/* Who it's for (#307): when to bring stakeholders in, or ask them to leave. */}
                  <span
                    className={cn(
                      "rounded px-1.5 py-0.5 text-[11px] font-medium",
                      // A border and the card's own fill, so it stands out on the running or
                      // hovered row too.
                      audienceOf(a) === "stakeholders"
                        ? "border border-primary/50 bg-card text-primary"
                        : "border border-border bg-card text-ink-2",
                    )}
                  >
                    {AUDIENCE_NAMES[audienceOf(a)]}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">{a.minutes} min</span>
              </>
            );
            // The Review's suggested time (#240), from who's showing work and stakeholders: for
            // the lead, before the session starts (changing the agenda then would stop it), and
            // only once someone has finished work to show.
            const suggest =
              a.id === "review" &&
              s.lead &&
              !present &&
              s.current < 0 &&
              s.presenters > 0 &&
              a.minutes !== s.suggestedReview
                ? s.suggestedReview
                : null;
            return (
              <li key={a.id} aria-current={state === "now" ? "step" : undefined}>
                {canRun && state !== "now" ? (
                  <button
                    type="button"
                    className={cn(row, "hover:bg-muted disabled:opacity-50")}
                    disabled={busy}
                    onClick={() => onChange({ current: i })}
                    aria-label={`Start ${a.title}, ${AUDIENCE_NAMES[audienceOf(a)].toLowerCase()}`}
                  >
                    {inner}
                  </button>
                ) : (
                  <div className={row}>{inner}</div>
                )}
                {suggest !== null && (
                  <p className="flex flex-wrap items-center gap-x-2 px-2.5 text-xs text-muted-foreground">
                    Suggested {suggest} min: {s.presenters}{" "}
                    {s.presenters === 1 ? "person" : "people"} with work to show
                    {s.stakeholders ? ", stakeholders coming" : ""}.
                    {
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11 px-2 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void onChange({
                            // Refused if a lead started the session since this showed.
                            ifNotStarted: true,
                            agenda: s.agenda.map((x) =>
                              x.id === a.id ? { ...x, minutes: suggest } : x,
                            ),
                          })
                        }
                      >
                        Use {suggest} min
                      </Button>
                    }
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {editing && (
        <ol className="flex flex-col gap-2 px-1">
          {draft.map((a, i) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <Label className="sr-only" htmlFor={`ag-t-${a.id}`}>
                Item {i + 1}
              </Label>
              <Input
                id={`ag-t-${a.id}`}
                // In a row of controls: the red border at the limit only (#504 review).
                noCount
                className="min-w-0 flex-[1_1_140px]"
                value={a.title}
                maxLength={100}
                onChange={(e) =>
                  setDraft(draft.map((x) => (x.id === a.id ? { ...x, title: e.target.value } : x)))
                }
              />
              <Label className="sr-only" htmlFor={`ag-m-${a.id}`}>
                Minutes for item {i + 1}
              </Label>
              <Input
                id={`ag-m-${a.id}`}
                className="w-20"
                type="number"
                min={1}
                max={240}
                value={a.minutes}
                onChange={(e) =>
                  setDraft(
                    draft.map((x) =>
                      x.id === a.id ? { ...x, minutes: Number(e.target.value) } : x,
                    ),
                  )
                }
              />
              <Label className="sr-only" htmlFor={`ag-a-${a.id}`}>
                Who item {i + 1} is for
              </Label>
              <select
                id={`ag-a-${a.id}`}
                className={SELECT}
                value={audienceOf(a)}
                onChange={(e) =>
                  setDraft(
                    draft.map((x) =>
                      x.id === a.id
                        ? { ...x, audience: e.target.value as "team" | "stakeholders" }
                        : x,
                    ),
                  )
                }
              >
                <option value="team">{AUDIENCE_NAMES.team}</option>
                <option value="stakeholders">{AUDIENCE_NAMES.stakeholders}</option>
              </select>
              <Button
                variant="ghost"
                onClick={() => {
                  setDraft(draft.filter((x) => x.id !== a.id));
                  const { [a.id]: _, ...rest } = stepText;
                  setStepText(rest);
                }}
              >
                Remove<span className="sr-only"> {a.title}</span>
              </Button>
              <div className="flex w-full flex-col gap-1">
                <Label htmlFor={`ag-s-${a.id}`} className="text-xs text-muted-foreground">
                  Steps of {a.title || `item ${i + 1}`}, one per line
                </Label>
                <textarea
                  id={`ag-s-${a.id}`}
                  rows={Math.min(8, Math.max(2, a.steps.length + 1))}
                  className="rounded-md border border-input bg-card px-2.5 py-2 text-sm"
                  value={stepText[a.id] ?? a.steps.map((st) => st.text).join("\n")}
                  onChange={(e) => setStepText({ ...stepText, [a.id]: e.target.value })}
                />
              </div>
            </li>
          ))}
        </ol>
      )}
      {/* The running part's steps; before it starts, the first part's. */}
      {!editing && (item ?? s.agenda[0]) && (
        <Steps
          part={(item ?? s.agenda[0]) as AgendaItem}
          done={s.stepsDone}
          lead={s.lead}
          busy={busy}
          group={group}
          onChange={onChange}
        />
      )}
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-2 border-t border-muted px-2.5 pt-2.5 pb-1 text-ink-2">
        {/* Only the item is announced; the clock ticking every second is not. */}
        <span aria-live="polite">{item ? `Now: ${item.title}` : "Not started"}</span>
        {item && left !== null && (
          <span
            role="timer"
            className={cn(
              "font-bold tabular-nums",
              left < 0 && "text-destructive",
              present && "text-4xl",
            )}
          >
            {leftText(left)}
          </span>
        )}
      </div>
      {canRun && (
        <div className="flex flex-wrap gap-2 px-1 pt-2">
          {!editing && s.current >= 0 && s.current < s.agenda.length - 1 && (
            <Button disabled={busy} onClick={() => onChange({ current: s.current + 1 })}>
              Next: {s.agenda[s.current + 1]?.title}
            </Button>
          )}
          {!editing && s.current >= 0 && (
            <Button variant="outline" disabled={busy} onClick={() => onChange({ current: -1 })}>
              Stop
            </Button>
          )}
          {editing ? (
            <>
              <Button
                variant="outline"
                onClick={() =>
                  setDraft([
                    ...draft,
                    { id: `item-${Date.now()}`, title: "New item", minutes: 10, steps: [] },
                  ])
                }
              >
                Add item
              </Button>
              {/* A built-in part taken out, with its steps (#357), e.g. refinement in the session. */}
              {missingParts(draft).map((p) => (
                <Button
                  key={p.id}
                  variant="outline"
                  onClick={() => {
                    setDraft([...draft, partBack(p, draft, s.stepsDone)]);
                    // Steps typed for it before it was removed are gone with it (review).
                    const { [p.id]: _, ...rest } = stepText;
                    setStepText(rest);
                  }}
                >
                  Add {p.title}
                </Button>
              ))}
              <Button
                disabled={busy}
                onClick={async () => {
                  // IDs across the whole agenda, and ticks, are kept apart from new steps.
                  const taken = new Set<string>(s.stepsDone);
                  for (const p of draft) for (const st of p.steps) taken.add(st.id);
                  const agenda = draft.map((a) => {
                    if (stepText[a.id] === undefined) return a;
                    const own = new Set(a.steps.map((st) => st.id));
                    const others = new Set([...taken].filter((id) => !own.has(id)));
                    const steps = stepsFrom(stepText[a.id] ?? "", a.id, a.steps, others);
                    for (const st of steps) taken.add(st.id);
                    return { ...a, steps };
                  });
                  if (
                    await onChange({
                      agenda,
                      current: -1,
                      ...(asDefault && { saveAsTeamDefault: true }),
                    })
                  ) {
                    setEditing(false);
                    setStepText({});
                    setAsDefault(false);
                  }
                }}
              >
                Save agenda
              </Button>
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={asDefault}
                  onChange={(e) => setAsDefault(e.target.checked)}
                />
                Also make it the team's agenda for new sessions
              </label>
              <Button
                variant="ghost"
                onClick={() => {
                  // Nothing cancelled carries over to the next edit.
                  setEditing(false);
                  setStepText({});
                  setAsDefault(false);
                }}
              >
                Cancel
              </Button>
            </>
          ) : present ? null : (
            <Button
              variant="outline"
              onClick={() => {
                // Start from the agenda as saved now; later saves elsewhere don't reset it.
                setDraft(s.agenda);
                setStepText({});
                setAsDefault(false);
                setEditing(true);
              }}
            >
              Edit agenda
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** When it's held (leads can change it) and how the last export went. */
function Header({
  s,
  busy,
  status,
  present,
  onChange,
}: {
  s: SessionState;
  busy: boolean;
  status: string;
  present: boolean;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const id = useId();
  const [when, setWhen] = useState(toLocalInput(s.scheduledAt));
  useEffect(() => setWhen(toLocalInput(s.scheduledAt)), [s.scheduledAt]);
  // The slot booked, as typed (#240); blank: not said.
  const saved = s.slotMinutes === null ? "" : String(s.slotMinutes);
  const [slot, setSlot] = useState(saved);
  const [slotBad, setSlotBad] = useState(false);
  const [slotHint, setSlotHint] = useState("");
  useEffect(() => setSlot(saved), [saved]);
  // The slot as last saved, for putting back after a failed save (another lead may have
  // saved a newer one meanwhile).
  const latest = useRef(saved);
  latest.current = saved;
  const message = [
    status || (s.exportedAt ? `Notes last exported ${exportedText(s.exportedAt)}.` : ""),
    s.lead && !s.canWrite ? "Exporting needs OpenRituals to have write access to GitLab." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="flex flex-wrap items-end gap-3">
      {s.lead && !present && (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-when`} className="text-xs text-muted-foreground">
            When
          </Label>
          <Input
            id={`${id}-when`}
            type="datetime-local"
            className="w-auto"
            value={when}
            disabled={busy}
            onChange={(e) => setWhen(e.target.value)}
            onBlur={() => {
              const next = when ? new Date(when).toISOString() : null;
              if (next !== s.scheduledAt) void onChange({ scheduledAt: next });
            }}
          />
        </div>
      )}
      {s.lead && !present && (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${id}-slot`} className="text-xs text-muted-foreground">
            Slot (minutes)
          </Label>
          <Input
            id={`${id}-slot`}
            type="number"
            inputMode="numeric"
            min={5}
            max={480}
            className="w-24"
            value={slot}
            disabled={busy}
            onChange={(e) => {
              setSlot(e.target.value);
              // Text that isn't a number reads as "": never take it for a cleared slot.
              setSlotBad(e.target.validity.badInput);
            }}
            onBlur={() => {
              // Checked as typed, before rounding: 4.6 isn't a 5-minute slot.
              const raw = slot.trim() === "" ? null : Number(slot);
              if (slotBad || (raw !== null && (Number.isNaN(raw) || raw < 5 || raw > 480))) {
                setSlot(saved);
                setSlotBad(false);
                setSlotHint("A slot is 5 to 480 minutes; kept as it was.");
                return;
              }
              setSlotHint("");
              const n = raw === null ? null : Math.round(raw);
              if (n !== s.slotMinutes) {
                void onChange({ slotMinutes: n }).then((ok) => {
                  if (!ok) setSlot(latest.current);
                });
              }
            }}
            aria-describedby={slotHint ? `${id}-slot-hint` : undefined}
          />
          {slotHint && (
            <span id={`${id}-slot-hint`} className="text-xs text-warn-ink">
              {slotHint}
            </span>
          )}
        </div>
      )}
      {s.lead && !present && (
        // The whole label is the target: 44 px tall and wider than that.
        <label className="flex min-h-11 min-w-11 cursor-pointer items-center gap-2 px-1 text-sm">
          <input
            type="checkbox"
            className="size-5"
            checked={s.stakeholders}
            disabled={busy}
            onChange={(e) => void onChange({ stakeholders: e.target.checked })}
          />
          Stakeholders are coming
        </label>
      )}
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {message}
      </p>
    </div>
  );
}

export const OUTCOME_LOOK: Record<SessionTicket["outcome"], string> = {
  done: "bg-ok-soft text-ok-ink",
  partly: "bg-amber-soft text-amber-ink",
  not_started: "bg-muted text-ink-2",
};

export function Tag({ late, children }: { late?: boolean; children: string }) {
  return (
    <span
      className={cn(
        "ml-1.5 rounded px-1.5 py-0.5 text-xs whitespace-nowrap",
        late ? "bg-warn-soft text-warn-ink" : "bg-muted text-ink-2",
      )}
    >
      {children}
    </span>
  );
}

function Delivery({
  s,
  milestones,
  busy,
  present,
  onChange,
  onApply,
  onClose,
  only,
}: {
  s: SessionState;
  milestones: Milestone[];
  busy: boolean;
  present: boolean;
  onChange: (body: unknown) => Promise<boolean>;
  onApply: () => void;
  /** Closes the sprint's milestone in GitLab (#448); only where decisions are carried out. */
  onClose?: () => void;
  /**
   * One step's part (#417): deciding (the numbers and the next sprint; the tickets are by
   * person, #456), or carrying the decisions out.
   */
  only: "decide" | "apply";
}) {
  const id = useId();
  // Where unfinished tickets can move (#471): open sprints after this one, not this one.
  const here = milestones.find((m) => m.id === s.milestone.id) ?? {
    id: s.milestone.id,
    startDate: null,
    dueDate: null,
  };
  const targets = moveTargets(milestones, here);
  // Moves still to carry out, and nowhere open to move them (#472 review): say so, don't fail.
  const doneHere = new Set(
    s.tickets.filter((t) => t.inMilestone && t.state === "closed").map((t) => t.ref),
  );
  const movesLeft = Object.entries(s.decisions).some(
    ([ref, d]) =>
      d === "move" &&
      (s.unfinished.includes(ref) || (doneHere.has(ref) && s.sendBack.includes(ref))),
  );
  const noTarget = movesLeft && !targets.some((m) => m.id === s.nextMilestone);
  const d = s.delivery;
  const moving = Object.values(s.decisions).filter((x) => x === "move").length;
  const pending = pendingDecisions(s);
  const editable = s.lead && !present;
  // Still open in the sprint: closing waits for them (#448).
  const openLeft = s.tickets.filter((t) => t.inMilestone && t.state === "open").length;
  const tiles = [
    { v: `${d.delivered} / ${d.planned}`, l: "committed tickets done" },
    { v: `${days(d.plannedSpent)} d`, l: `logged of ${days(d.plannedEstimate)} d estimated` },
    { v: String(moving), l: "moving to the next sprint" },
    // Nothing is, where the due date is the day it was finished (#533).
    ...(s.dueDateMeans === "plan" ? [{ v: String(d.pastDue), l: "went past due" }] : []),
  ];
  // Committed tickets first, then ones added during the sprint, then ones taken out.
  const rows = [
    ...s.tickets.filter((t) => t.planned && t.inMilestone),
    ...s.tickets.filter((t) => !t.planned && t.inMilestone),
    ...s.tickets.filter((t) => t.planned && !t.inMilestone),
  ];
  return (
    <section aria-labelledby="delivery-h" className={cn(CARD, "flex flex-col gap-4 p-5")}>
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h4 id="delivery-h" className="text-xl font-bold">
          {only === "apply" ? "Carry out the decisions" : "Planned vs delivered"}
        </h4>
        {only !== "apply" && (
          <span className="text-muted-foreground">
            built from GitLab;{" "}
            {d.basis === "plan"
              ? "committed is the plan written to GitLab"
              : "committed is the milestone's tickets (no plan was written)"}
          </span>
        )}
      </div>
      {only === "apply" && (
        <p className="text-ink-2">
          {pending
            ? `${pending} decision${pending === 1 ? "" : "s"} to carry out in GitLab: moved tickets go to the next sprint, others back to the backlog or closed.`
            : "Nothing left to carry out in GitLab."}
          {s.tickets.some((t) => t.inMilestone && t.state === "open" && !s.decisions[t.ref]) &&
            " Some unfinished tickets have no decision yet: see Each person's work."}
        </p>
      )}
      {only !== "apply" && (
        <>
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-2 min-[864px]:grid-cols-4">
            {tiles.map((t) => (
              <li
                key={t.l}
                className="flex flex-col gap-0.5 rounded-[10px] border border-border p-3"
              >
                <strong className="text-[26px] leading-tight font-bold">{t.v}</strong>
                <span className="text-ink-2">{t.l}</span>
              </li>
            ))}
          </ul>
          {/* Every recommendation at once (#417), for tickets not decided otherwise yet. */}
          {editable &&
            only === "decide" &&
            (() => {
              const take = Object.fromEntries(
                rows
                  .filter((t) => t.inMilestone && t.state === "open" && !s.decisions[t.ref])
                  .flatMap((t) => {
                    const r = s.review.recommendations[t.ref];
                    return r ? [[t.ref, r.decision]] : [];
                  }),
              );
              const n = Object.keys(take).length;
              return n > 0 ? (
                <div>
                  <Button
                    variant="outline"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => void onChange({ decisions: take })}
                  >
                    Use {n === 1 ? "the recommendation" : `all ${n} recommendations`} for undecided
                    tickets
                  </Button>
                </div>
              ) : null;
            })()}
        </>
      )}
      {editable && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-next`}>Next sprint (for "move")</Label>
            <select
              id={`${id}-next`}
              className={SELECT}
              disabled={busy}
              // One no longer offered (closed since) reads as not chosen.
              value={
                s.nextMilestone && targets.some((m) => m.id === s.nextMilestone)
                  ? s.nextMilestone
                  : ""
              }
              onChange={(e) => onChange({ nextMilestone: e.target.value || null })}
            >
              <option value="">Choose…</option>
              {targets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
          </div>
          {only !== "decide" && (
            <Button disabled={busy || !pending || !s.canWrite || noTarget} onClick={onApply}>
              Carry out {pending} decision{pending === 1 ? "" : "s"} in GitLab
            </Button>
          )}
          {only !== "decide" && noTarget && (
            <p className="basis-full text-sm text-warn-ink">
              Pick the next sprint (an open one after {s.milestone.title}) to move tickets to, then
              carry the decisions out.
            </p>
          )}
          {/* Then the sprint itself (#448), once nothing's left open in it. */}
          {only === "apply" && onClose && (
            <Button
              variant="outline"
              disabled={busy || !s.canWrite || openLeft > 0}
              onClick={onClose}
            >
              Close {s.milestone.title} in GitLab
            </Button>
          )}
          {only === "apply" && onClose && openLeft > 0 && (
            <span className="basis-full text-sm text-ink-2">
              {openLeft === 1 ? "1 ticket is" : `${openLeft} tickets are`} still open in{" "}
              {s.milestone.title}: carry out the decisions first, then close it.
            </span>
          )}
        </div>
      )}
    </section>
  );
}

/** "Move to Sprint 3" once the next sprint is chosen; reopening noted for done tickets. */
export function decisionLabel(
  d: Decision,
  t: SessionTicket,
  s: Pick<SessionState, "nextMilestone">,
  milestones: Milestone[],
) {
  // Only an open one (#472 review): a next sprint closed since isn't where it goes.
  const next = milestones.find((m) => m.id === s.nextMilestone && m.state === "active")?.title;
  const name = d === "move" && next ? `Move to ${next}` : DECISION_NAMES[d];
  return t.state === "closed" && d !== "close" ? `Reopen: ${name.toLowerCase()}` : name;
}

/** The goal banner takes the outcome's colour: green met, amber partly, orange not met. */
const GOAL_LOOK: Record<GoalOutcome | "none", string> = {
  met: "border-ok bg-ok-soft text-ok-ink",
  partly: "border-amber-line bg-amber-faint text-amber-ink",
  not_met: "border-warn bg-warn-soft text-warn-ink",
  none: "border-border bg-muted text-foreground",
};

/** The sprint goal and how it went (leads pick the outcome). */
function Goal({
  s,
  busy,
  editable,
  onChange,
}: {
  s: SessionState;
  busy: boolean;
  editable: boolean;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const id = useId();
  const [note, setNote] = useState(s.goalNote);
  useEffect(() => setNote(s.goalNote), [s.goalNote]);
  if (!s.goal) {
    return (
      <p className="rounded-[10px] bg-muted px-3.5 py-3 text-muted-foreground">
        No sprint goal: set it in Planning. Until a plan is saved, a "Goal:" line in the milestone's
        description in GitLab counts too.
      </p>
    );
  }
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-[10px] border px-3.5 py-3",
        GOAL_LOOK[s.goalOutcome ?? "none"],
      )}
    >
      <p>
        <strong>Sprint goal{s.goalOutcome ? `: ${GOAL_OUTCOME_NAMES[s.goalOutcome]}` : ""}.</strong>{" "}
        {s.goal}
        {s.goalNote && !editable ? `${/[.!?]$/.test(s.goal) ? "" : "."} ${s.goalNote}` : ""}
      </p>
      {editable && (
        <div className="flex flex-wrap items-end gap-3 text-foreground">
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-outcome`}>Goal</Label>
            <select
              id={`${id}-outcome`}
              className={SELECT}
              disabled={busy}
              value={s.goalOutcome ?? ""}
              onChange={(e) =>
                onChange({ goalOutcome: (e.target.value || null) as GoalOutcome | null })
              }
            >
              <option value="">Not judged yet</option>
              {GOAL_OUTCOMES.map((o) => (
                <option key={o} value={o}>
                  {GOAL_OUTCOME_NAMES[o][0]?.toUpperCase()}
                  {GOAL_OUTCOME_NAMES[o].slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
            <Label htmlFor={`${id}-note`}>What happened</Label>
            <Input
              id={`${id}-note`}
              className="bg-card"
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => {
                // The server trims: compare trimmed, and show what was saved.
                const next = note.trim();
                setNote(next);
                if (next !== s.goalNote) void onChange({ goalNote: next });
              }}
            />
          </div>
        </div>
      )}
      {s.goalParts.length > 0 && (
        <GoalPartsReview s={s} busy={busy} editable={editable} onChange={onChange} />
      )}
    </div>
  );
}

/**
 * The goal's parts at the Review (#480): each met or not, with what's left of it, about the work.
 * The parts suggest the goal's outcome; the lead takes it with Use it, or keeps their own.
 */
function GoalPartsReview({
  s,
  busy,
  editable,
  onChange,
}: {
  s: SessionState;
  busy: boolean;
  editable: boolean;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const id = useId();
  const suggested = outcomeFromParts(s.goalParts);
  return (
    <div className="flex flex-col gap-2 text-foreground">
      <p id={`${id}-help`} className="text-sm text-ink-2">
        {editable
          ? "Each part of the goal: met or not, and what's left of the work. Why it happened is for the retro."
          : "The goal's parts:"}
      </p>
      <ul className="flex flex-col gap-2">
        {s.goalParts.map((p, i) => (
          <GoalPartRow
            key={p.text}
            part={p}
            n={i + 1}
            editable={editable}
            describedBy={`${id}-help`}
            onChange={onChange}
          />
        ))}
      </ul>
      {editable && suggested && suggested !== s.goalOutcome && (
        <p className="flex flex-wrap items-center gap-2 text-sm">
          The parts say the goal was {GOAL_OUTCOME_NAMES[suggested]}.
          <Button
            size="sm"
            variant="outline"
            className="min-h-11"
            disabled={busy}
            onClick={() => void onChange({ goalOutcome: suggested })}
          >
            Use it
          </Button>
        </p>
      )}
    </div>
  );
}

function GoalPartRow({
  part,
  n,
  editable,
  describedBy,
  onChange,
}: {
  part: GoalPartOutcome;
  n: number;
  editable: boolean;
  describedBy: string;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const id = useId();
  const [left, setLeft] = useState(part.left);
  useEffect(() => setLeft(part.left), [part.left]);
  if (!editable) {
    return (
      <li className="rounded-lg bg-card px-3 py-2">
        <span className="font-semibold">{part.text}</span>
        {": "}
        {part.outcome ? GOAL_OUTCOME_NAMES[part.outcome] : "not judged yet"}
        {part.left && <span className="block text-ink-2">What's left: {part.left}</span>}
      </li>
    );
  }
  return (
    <li className="flex flex-wrap items-end gap-3 rounded-lg bg-card px-3 py-2">
      <span className="basis-full font-semibold">{part.text}</span>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-o`}>
          Part {n}
          <span className="sr-only">: {part.text}</span>
        </Label>
        <select
          id={`${id}-o`}
          className={SELECT}
          // Not disabled while What's left saves (#480 review): a pick is sent either way.
          value={part.outcome ?? ""}
          onChange={(e) =>
            void onChange({
              goalPart: {
                text: part.text,
                outcome: (e.target.value || null) as GoalOutcome | null,
              },
            })
          }
        >
          <option value="">Not judged yet</option>
          {GOAL_OUTCOMES.map((o) => (
            <option key={o} value={o}>
              {GOAL_OUTCOME_NAMES[o][0]?.toUpperCase()}
              {GOAL_OUTCOME_NAMES[o].slice(1)}
            </option>
          ))}
        </select>
      </div>
      <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-1">
        <Label htmlFor={`${id}-l`}>
          What's left<span className="sr-only"> of {part.text}</span>
        </Label>
        <Input
          id={`${id}-l`}
          className="bg-card"
          maxLength={300}
          value={left}
          aria-describedby={describedBy}
          placeholder={part.outcome === "met" ? "Nothing" : "E.g. a retest on the deployment"}
          onChange={(e) => setLeft(e.target.value)}
          onBlur={() => {
            const next = left.trim();
            setLeft(next);
            if (next !== part.left) void onChange({ goalPart: { text: part.text, left: next } });
          }}
        />
      </div>
    </li>
  );
}

function Notes({
  s,
  busy,
  onSave,
}: {
  s: SessionState;
  busy: boolean;
  onSave: (notes: string) => Promise<boolean>;
}) {
  const [notes, setNotes] = useState(s.notes);
  useEffect(() => setNotes(s.notes), [s.notes]);
  const id = useId();
  return (
    <section aria-labelledby="notes-h" className={cn(CARD, "flex flex-col gap-2.5 px-5 py-4")}>
      <h4 id="notes-h" className="font-bold">
        Decisions and notes
      </h4>
      {s.lead ? (
        <>
          <Label htmlFor={`${id}-notes`} className="sr-only">
            Session notes
          </Label>
          <Textarea
            id={`${id}-notes`}
            rows={4}
            maxLength={10000}
            className="min-h-24"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <div>
            <Button
              variant="outline"
              disabled={busy || notes === s.notes}
              onClick={() => onSave(notes)}
            >
              Save notes
            </Button>
          </div>
        </>
      ) : (
        <p className="whitespace-pre-wrap">{s.notes || "No notes yet."}</p>
      )}
    </section>
  );
}
