import {
  ACTION_REVIEWS,
  type ActionReview,
  type AssistStatus,
  AvailabilityResponseSchema,
  actionFrom,
  addDays,
  CalendarResponseSchema,
  COLUMN_NAMES,
  cardPlain,
  cardTitle,
  factCard,
  type Milestone,
  MilestonesResponseSchema,
  NextRitualsSchema,
  phaseName,
  phaseWhen,
  RETRO_COLUMNS,
  type Retro,
  type RetroAction,
  type RetroCard,
  type RetroCardRefine,
  RetroCardRefineSchema,
  type RetroColumn,
  type RetroFact,
  type RetroGroups,
  RetroGroupsSchema,
  RetroListSchema,
  type RetroPhase,
  type RetroState,
  RetroStateSchema,
  type RetroTopic,
  retroPhases,
  StandupReferencesSchema,
  shortRef,
  TeamSettingsSchema,
  withoutEmptyParts,
} from "@openrituals/shared";
import {
  Check,
  ChevronRight,
  CornerDownRight,
  Pencil,
  Plus,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { CharLimit, NEAR_LIMIT } from "@/components/ui/char-limit";
import { cn } from "@/lib/utils";
import { SentToModel, useAssist } from "./Assist.js";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import { GitLabUrlContext, GuideLink } from "./GuideLink.js";
import { IconAction } from "./IconAction.js";
import { WhatPeopleSaid } from "./LastActionAnswers.js";
import { Markdown, WritePreview } from "./Markdown.js";
import { NextRitualLine } from "./NextRitual.js";
import { pageHref, SETTINGS_CHANGED, useUrlRequest } from "./nav.js";
import { RetroHelp } from "./RetroHelp.js";
import { dayText, earlyMoveQuestion, RetroSteps, StepGuide } from "./RetroSteps.js";
import { RetroTimer } from "./RetroTimer.js";
import { localToday } from "./Roadmap.js";
import { CARD_PLACEHOLDER, COLUMN_LOOK } from "./retroLook.js";
import { SayStepWhen } from "./SayStepWhen.js";
import { refContext } from "./StandupRefs.js";
import { openingSprint } from "./standupLayout.js";
import { useCatchUp } from "./sync.js";

export { clockText } from "./RetroTimer.js";
// Tested here, where they were first written.
export { actionFrom, cardPlain, cardTitle };

/** Group heads with the cards grouped under them, most votes first once they're counted. */
export function grouped(cards: readonly RetroCard[], column: RetroColumn) {
  const heads = cards.filter((c) => c.column === column && !c.groupedUnder);
  const total = (c: RetroCard) =>
    (c.votes ?? 0) +
    cards.filter((x) => x.groupedUnder === c.id).reduce((t, x) => t + (x.votes ?? 0), 0);
  const counted = cards.some((c) => c.votes !== null);
  const list = heads.map((head) => ({
    head,
    children: cards.filter((c) => c.groupedUnder === head.id),
    votes: counted ? total(head) : null,
  }));
  return counted ? list.sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0)) : list;
}

/** Rituals → Retro (#27). */
export function RetroSection({ group }: { group: string }) {
  const [retros, setRetros] = useState<Retro[] | null>(null);
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // Chosen by the person (or a link): the page never moves away from it by itself.
  const [picked, setPicked] = useState(false);
  // The sprint the next retro closes, as the team's cadence says (#351); undefined until known.
  const [retroSprint, setRetroSprint] = useState<string | null | undefined>(undefined);
  const [lead, setLead] = useState(false);
  // Unknown (null) until the team's settings are read: never taken as off (#398).
  const [actionIssues, setActionIssues] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const g = encodeURIComponent(group);
  // A link can ask for a retro (?retro=, e.g. from a draft in the Inbox): open it.
  const [wanted, done] = useUrlRequest("retro", "retro");
  useEffect(() => {
    if (!wanted || !retros) return;
    if (retros.some((r) => r.id === wanted)) {
      setOpen(wanted);
      setPicked(true);
    }
    done();
  }, [wanted, done, retros]);
  // Or for a sprint (?milestone=, from the Calendar, #361): its retro if open, else it's the
  // sprint offered for a new one.
  const [wantedSprint, sprintDone] = useUrlRequest("milestone", "retro");
  const [askedSprint, setAskedSprint] = useState<string | null>(null);
  useEffect(() => {
    if (!wantedSprint || !retros) return;
    const found = retros.find((r) => r.milestone.id === wantedSprint);
    if (found) {
      setOpen(found.id);
      setPicked(true);
    } else setAskedSprint(wantedSprint);
    sprintDone();
  }, [wantedSprint, sprintDone, retros]);

  const load = useCallback(() => {
    fetchParsed(`/api/v1/retros?group=${g}`, (v) => RetroListSchema.parse(v))
      .then((v) => {
        setRetros(v.retros);
      })
      .catch((err: Error) => setError(err.message));
  }, [g]);

  useEffect(() => {
    load();
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => setMilestones(v.milestones))
      .catch(() => setMilestones([]));
    const readSettings = () =>
      fetchParsed(
        `/api/v1/team-settings?group=${g}`,
        (v) => v as { editable?: boolean; settings?: unknown },
      )
        .then((v) => {
          setLead(Boolean(v.editable));
          // Whether committed actions also become GitLab issues (#398).
          const parsed = TeamSettingsSchema.safeParse(v.settings);
          setActionIssues(parsed.success ? parsed.data.cadence.retroActionIssues : null);
        })
        .catch(() => undefined);
    void readSettings();
    // Changed in Settings while this page stays open: read again.
    window.addEventListener(SETTINGS_CHANGED, readSettings);
    const q = new URLSearchParams({ group, today: localToday() });
    fetchParsed(`/api/v1/rituals/next?${q}`, (v) => NextRitualsSchema.parse(v))
      .then((v) => setRetroSprint(v.retro?.milestone.id ?? null))
      .catch(() => setRetroSprint(null));
    return () => window.removeEventListener(SETTINGS_CHANGED, readSettings);
  }, [g, group, load]);

  // Catching up with GitLab (#486): the sprints, for their names and states. The retro open
  // stays open (#486 review): a catch-up never moves you to another one mid-meeting.
  useCatchUp(() => {
    if (!milestones) return;
    const asked = g;
    fetchParsed(`/api/v1/milestones?group=${asked}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        if (gNow.current !== asked) return;
        if (open) setPicked(true);
        setMilestones(v.milestones);
      })
      .catch(() => undefined);
  });
  const gNow = useRef(g);
  gNow.current = g;

  // The sprint being closed (#351): as the cadence says, else as other pages choose it.
  const closing =
    askedSprint ??
    retroSprint ??
    (milestones ? (openingSprint(milestones, localToday())?.id ?? null) : null);
  // Opened from "In the session" (#402): the session's retro (the closing sprint's), whatever
  // was picked before.
  const [stepAsked] = useUrlRequest("step", "retro");
  useEffect(() => {
    if (stepAsked === "session") setPicked(false);
  }, [stepAsked]);
  // The newest retro at once; then, unless the person chose one, the closing sprint's.
  useEffect(() => {
    if (!retros) return;
    if (picked) return;
    setOpen((current) => {
      const best = retroToOpen(retros, closing, milestones);
      // Until the closing sprint is known, keep whatever is open.
      if (retroSprint === undefined && milestones === null) return current ?? best;
      return best ?? current;
    });
  }, [retros, closing, picked, retroSprint, milestones]);

  const start = async (milestone: string) => {
    try {
      const s = RetroStateSchema.parse(
        await send("POST", `/api/v1/retros?group=${g}`, { milestone }),
      );
      setOpen(s.retro.id);
      setPicked(true);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (error) return <p role="alert">{error}</p>;
  if (!retros) return <p>Loading retros…</p>;
  return (
    <section aria-labelledby="retro-h">
      <h3 id="retro-h" className="mt-6 text-2xl font-bold">
        Retro
      </h3>
      <GuideLink ritual="retro" />
      <NextRitualLine group={group} kind="retro" version={retros.map((r) => r.id).join()} />
      <div className="my-3 flex flex-wrap items-center gap-3 [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_button]:text-sm">
        {retros.length > 0 && (
          <label className="inline-flex items-center gap-2 [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2 [&_select]:text-sm">
            <span>Retro</span>
            <select
              value={open ?? ""}
              onChange={(e) => {
                setOpen(e.target.value);
                setPicked(true);
              }}
            >
              {retros.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.milestone.title} · {phaseName(r.phase, r.voting)}
                </option>
              ))}
            </select>
          </label>
        )}
        {lead && (
          <StartRetro
            milestones={milestones ?? []}
            retros={retros}
            closing={closing}
            onStart={start}
          />
        )}
      </div>
      {retros.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No retros yet.
          {lead ? " Start one for a sprint." : " A Maintainer or Owner can start one."}
        </p>
      )}
      {open && (
        <Board
          key={open}
          group={group}
          id={open}
          onOpen={(other) => {
            setOpen(other);
            setPicked(true);
          }}
          milestones={milestones}
          actionIssues={actionIssues}
          closing={closing}
        />
      )}
    </section>
  );
}

function StartRetro({
  milestones,
  retros,
  closing,
  onStart,
}: {
  milestones: Milestone[];
  retros: Retro[];
  /** The sprint being closed (#351), offered first. */
  closing: string | null;
  onStart: (milestone: string) => void;
}) {
  const id = useId();
  const fresh = startable(milestones, retros, closing);
  const [pick, setPick] = useState("");
  // A milestone that got its retro drops out of the list; don't keep sending it.
  const chosen = fresh.some((m) => m.id === pick) ? pick : (fresh[0]?.id ?? "");
  if (!fresh.length) return null;
  return (
    <span className="inline-flex items-center gap-2 [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2 [&_select]:text-sm">
      <label htmlFor={id}>New retro for</label>
      <select id={id} value={chosen} onChange={(e) => setPick(e.target.value)}>
        {fresh.map((m) => (
          <option key={m.id} value={m.id}>
            {m.title}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="min-h-11 rounded-md border border-input bg-card !px-3.5 font-semibold text-ink-2"
        onClick={() => onStart(chosen)}
      >
        Start
      </button>
    </span>
  );
}

function Board({
  group,
  id,
  milestones,
  actionIssues,
  closing,
  onOpen,
}: {
  group: string;
  id: string;
  /** Opens another retro on this page (#457): the earlier one this one waits for. */
  onOpen: (id: string) => void;
  /** The team's sprints, for this retro's day (#376). */
  milestones: Milestone[] | null;
  /** Committed actions also become GitLab issues (#398); null until known. */
  actionIssues: boolean | null;
  /** The sprint the session closes (#402): only its retro is offered to start. */
  closing: string | null;
}) {
  const [s, setS] = useState<RetroState | null>(null);
  // Opened from "In the session" (#402): offer to start the session's part while it's writing.
  const [sessionAsked, doneSessionAsk] = useUrlRequest("step", "retro");
  const offerHolds = Boolean(
    s &&
      s.retro.milestone.id === closing &&
      s.retro.order === "write_first" &&
      s.retro.phase === "write",
  );
  useEffect(() => {
    if (!s) return;
    // A free retro (#413): the sidebar's link opens the step it names, and that's all.
    // Only the session's retro (the closing sprint's) answers it: another retro open for a
    // moment leaves it for the one the page switches to.
    if (s.retro.steps === "free" && sessionAsked) {
      if (s.retro.milestone.id !== closing) return;
      const phases = retroPhases(s.retro.order, s.retro.voting);
      const when = sessionAsked === "write" ? "before" : "session";
      const first = phases.find((p) => p !== "done" && phaseWhen(p, s.retro.order) === when);
      if (first) setView(first);
      doneSessionAsk();
      return;
    }
    // A lead retro shows its own step: "write" asks nothing; "session" offers to start it.
    if (sessionAsked === "write" || (sessionAsked === "session" && !offerHolds)) doneSessionAsk();
  }, [sessionAsked, s, offerHolds, doneSessionAsk, closing]);
  // The step open in a free retro (#413), whatever step anyone else has open; null until
  // chosen, then the one for today.
  const [view, setView] = useState<RetroPhase | null>(null);
  const [error, setError] = useState<string | null>(null);
  // This retro's own day (#376), from the Calendar: held, scheduled or by the cadence.
  const [due, setDue] = useState<string | null>(null);
  const sprintId = s?.retro.milestone.id;
  const sprintDue = milestones?.find((m) => m.id === sprintId)?.dueDate ?? null;
  useEffect(() => {
    if (!sprintId || !sprintDue) return;
    let live = true;
    const q = new URLSearchParams({
      group,
      from: addDays(sprintDue, -31),
      // The Calendar answers up to 62 days: the retro falls within a month of its sprint's end.
      to: addDays(sprintDue, 30),
      today: localToday(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    fetchParsed(`/api/v1/calendar?${q}`, (v) => CalendarResponseSchema.parse(v))
      .then((cal) => {
        const ev = cal.events.find((e) => e.ritual === "retro" && e.milestone === sprintId);
        if (live) setDue(ev?.start ?? null);
      })
      .catch(() => undefined); // only for the wording: without it, no date is named
    return () => {
      live = false;
    };
  }, [group, sprintId, sprintDue]);
  const [now, setNow] = useState(Date.now());
  // A change in flight: votes are relative to the state shown, so one at a time.
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const g = encodeURIComponent(group);
  const base = `/api/v1/retros/${id}`;
  // The group's projects and people (#343), so card references and @mentions link.
  const [projects, setProjects] = useState<string[]>([]);
  const [people, setPeople] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    const day = new Date().toISOString().slice(0, 10);
    fetchParsed(`/api/v1/standups/references?group=${g}`, (v) => StandupReferencesSchema.parse(v))
      .then((r) => live && setProjects(r.projects))
      .catch(() => undefined); // links are a nicety
    fetchParsed(`/api/v1/availability?group=${g}&from=${day}&to=${day}`, (v) =>
      AvailabilityResponseSchema.parse(v),
    )
      .then((a) => live && setPeople(a.people.map((p) => p.username)))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [g]);

  const reload = useCallback(() => {
    const n = ++seq.current;
    fetchParsed(`${base}?group=${g}`, (v) => RetroStateSchema.parse(v))
      .then((v) => n === seq.current && setS(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [base, g]);

  // Live: the server says when the retro changed; read it again then.
  useEffect(() => {
    reload();
    const events = new EventSource(`${base}/events?group=${g}`);
    events.addEventListener("changed", () => reload());
    return () => events.close();
  }, [base, g, reload]);
  // Waiting for an earlier retro (#457): it being committed opens this one, so listen to it
  // too, and read this one again when it changes (#465 review).
  const waitsOn = s?.waitsFor?.id ?? null;
  useEffect(() => {
    if (!waitsOn) return;
    const events = new EventSource(
      `/api/v1/retros/${encodeURIComponent(waitsOn)}/events?group=${g}`,
    );
    events.addEventListener("changed", () => reload());
    return () => events.close();
  }, [waitsOn, g, reload]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** A change through the API; its answer is the new state. */
  const act = async (method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) => {
    setError(null);
    setBusy(true);
    try {
      const n = ++seq.current;
      const v = RetroStateSchema.parse(await send(method, `${base}${path}?group=${g}`, body));
      if (n === seq.current) setS(v);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!s) return error ? <p role="alert">{error}</p> : <p>Loading the retro…</p>;
  // The earlier sprint's retro is still to be run (#457): this one waits, and says where to go.
  if (s.waitsFor) {
    const before = s.waitsFor;
    return (
      <section
        aria-labelledby="retro-waits-h"
        className="flex flex-col gap-2 rounded-xl border-2 border-primary bg-accent px-4 py-3 text-accent-foreground"
      >
        <h4 id="retro-waits-h" className="text-lg font-bold">
          {before.milestone.title}'s retro comes first
        </h4>
        <p>
          {s.retro.milestone.title}'s retro opens for cards once {before.milestone.title}'s is
          committed, or {before.milestone.title} is closed in GitLab. Until then, write in{" "}
          {before.milestone.title}'s.
        </p>
        <div>
          <Button className="min-h-11" onClick={() => onOpen(before.id)}>
            Open {before.milestone.title}'s retro
          </Button>
        </div>
      </section>
    );
  }
  const today = localToday();
  // Opened from "In the session" (#402): offered only for the session's retro while it's still
  // on Write; otherwise the request is spent, so it never comes back for another retro.
  const free = s.retro.steps === "free";
  const sessionOffer =
    !free &&
    sessionAsked === "session" &&
    s.retro.milestone.id === closing &&
    s.retro.order === "write_first" &&
    s.retro.phase === "write";
  // The step shown (#413): in a free retro the one opened here, else the one for today (the
  // session's first step from the retro's day, before it the first step before the session);
  // in a lead retro, or once committed, the retro's own.
  const phases = retroPhases(s.retro.order, s.retro.voting);
  const firstOf = (when: "before" | "session") =>
    phases.find((p) => p !== "done" && phaseWhen(p, s.retro.order) === when) ?? null;
  const forToday = (due && today >= due ? firstOf("session") : null) ?? phases[0] ?? "write";
  const seen: RetroPhase =
    !free || s.retro.phase === "done"
      ? s.retro.phase
      : // Voting ended: its step shows the totals.
        (view ?? forToday) === "vote" && s.retro.phase === "actions"
        ? "actions"
        : (view ?? forToday);
  // Others' cards still hidden (#394): a lead reveals them, together.
  const hiding =
    (s.retro.phase === "write" || s.retro.phase === "last_actions") &&
    s.retro.cardsWhileWriting !== "shown";
  // The retro as the open step shows it.
  const v: RetroState = seen === s.retro.phase ? s : { ...s, retro: { ...s.retro, phase: seen } };
  // Before its day, the lead says so before the retro moves into the session (#376).
  const go = (phase: RetroPhase) => {
    const ask = earlyMoveQuestion({
      from: s.retro.phase,
      to: phase,
      order: s.retro.order,
      voting: s.retro.voting,
      due,
      today,
    });
    if (ask && !window.confirm(ask)) return Promise.resolve(false);
    return act("PATCH", "", { phase });
  };

  return (
    <RetroGroup.Provider value={{ group, projects, people }}>
      <div className="flex flex-col gap-3 [&_a]:text-primary [&_a]:underline">
        {/* Opened from "In the session" (#402): start the session's part. */}
        {sessionOffer && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary bg-accent px-4 py-3 text-sm text-accent-foreground">
            <Users aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 font-medium">
              {s.lead
                ? "This retro is still on Write. When the session starts, move it on to Last actions, together."
                : "This retro is still on Write. The lead moves it on to Last actions when the session starts."}
            </span>
            {s.lead && (
              <Button
                className="min-h-11"
                disabled={busy}
                onClick={async () => {
                  if (await go("last_actions")) doneSessionAsk();
                }}
              >
                Start the session: move to Last actions
              </Button>
            )}
            <Button variant="outline" className="min-h-11" onClick={doneSessionAsk}>
              Dismiss
            </Button>
          </div>
        )}
        {/* Which group's link the sidebar marks (#426). */}
        <SayStepWhen page="retro" when={phaseWhen(seen, s.retro.order)} />
        {/* The steps in order (#289); a lead moves by pressing one. */}
        <RetroSteps
          phase={seen}
          lead={s.lead}
          busy={busy}
          onGo={free && s.retro.phase !== "done" ? setView : go}
          voting={s.retro.voting}
          order={s.retro.order}
          free={free && s.retro.phase !== "done"}
        />
        {/* Only in the session's steps: before it, nobody needs to reveal anything yet. */}
        {free &&
          s.lead &&
          s.retro.phase !== "done" &&
          phaseWhen(seen, s.retro.order) === "session" && (
            <Together s={s} seen={seen} hiding={hiding} busy={busy} act={act} />
          )}
        <StepGuide
          phase={seen}
          voting={s.retro.voting}
          order={s.retro.order}
          due={due}
          today={today}
          othersShown={s.retro.cardsWhileWriting === "shown"}
          free={free}
        />
        {/* Outside the toolbar, so its round icon buttons keep their own look. */}
        <RetroTimer
          retro={s.retro}
          phase={seen}
          lead={s.lead}
          busy={busy}
          now={now}
          onChange={(body) => act("PATCH", "", body)}
        />
        <div className="flex flex-wrap items-center gap-3 [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_button]:text-sm">
          {s.lead && (
            <span className="flex flex-wrap gap-2">
              <label className="inline-flex min-h-11 items-center gap-2 px-1 text-sm [&_input]:size-5">
                <input
                  type="checkbox"
                  checked={s.retro.hideAuthors}
                  disabled={busy}
                  onChange={(e) => {
                    const hide = e.target.checked;
                    if (
                      !hide &&
                      !window.confirm(
                        "Show authors? Everyone will see names on cards written from now on. Cards written while authors were hidden stay anonymous.",
                      )
                    )
                      return;
                    void act("PATCH", "", { hideAuthors: hide });
                  }}
                />
                Hide authors
              </label>
              {/* This retro's own (#394): from the team's setting when it opened. */}
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  checked={s.retro.cardsWhileWriting === "shown"}
                  disabled={busy}
                  onChange={(e) => {
                    const show = e.target.checked;
                    if (
                      show &&
                      !window.confirm(
                        "Show everyone's cards while writing? Cards already written, which their writers expected to stay hidden until voting, will show too.",
                      )
                    )
                      return;
                    void act("PATCH", "", { cardsWhileWriting: show ? "shown" : "hidden" });
                  }}
                />
                Show cards while writing
              </label>
            </span>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {!s.retro.hideAuthors && (
          <p
            className="rounded-lg bg-accent px-3 py-2 text-sm text-accent-foreground"
            role="status"
          >
            Authors are shown: cards written while they're shown carry their author's name.
            {s.cards.some((c) => !c.mine && !c.hidden && !c.author && !c.fact) &&
              " Cards written while authors were hidden stay anonymous."}
          </p>
        )}

        {seen === "last_actions" && <LastActions s={v} act={act} busy={busy} />}
        {/* In a free retro Write stays mounted, so a card being typed survives a look at
            another step (#413). */}
        {(seen === "write" || (free && s.retro.phase !== "done")) && (
          <div className={seen === "write" ? "contents" : "hidden"}>
            <Write
              s={seen === "write" ? v : { ...s, retro: { ...s.retro, phase: "write" } }}
              act={act}
              group={group}
              revealed={free && !hiding}
            />
          </div>
        )}
        {(seen === "vote" || seen === "actions" || seen === "done") &&
          (free && hiding ? (
            <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">
              Everyone's cards are hidden while they're written.{" "}
              {s.lead
                ? "Reveal them, above, once the team is together."
                : "The lead reveals them once the team is together."}
            </p>
          ) : (
            <Columns s={v} act={act} busy={busy} group={group} />
          ))}
        {(seen === "actions" ||
          seen === "done" ||
          // Deciding together (#398): actions are agreed and committed at Decide.
          (seen === "vote" && s.retro.voting === "decide")) &&
          !(free && hiding) && (
            <Actions
              s={v}
              group={group}
              act={act}
              busy={busy}
              issues={actionIssues}
              // A free dot-vote retro commits once voting has ended (#413).
              commitWaits={
                free && s.retro.voting === "dots" && s.retro.phase !== "actions"
                  ? "End voting first, above, so the totals show before committing."
                  : null
              }
            />
          )}
      </div>
    </RetroGroup.Provider>
  );
}

/** A change; true when it went through (callers keep typed text otherwise). */
type Act = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<boolean>;

/**
 * What a free retro (#413) still does together, for a lead: reveal everyone's cards when they're
 * hidden while written, and end the dot vote so the totals show. Committing is in Actions.
 */
function Together({
  s,
  seen,
  hiding,
  busy,
  act,
}: {
  s: RetroState;
  seen: RetroPhase;
  hiding: boolean;
  busy: boolean;
  act: Act;
}) {
  const dots = s.retro.voting === "dots" && !hiding && (seen === "vote" || seen === "actions");
  const ended = s.retro.phase === "actions";
  if (!hiding && !dots) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary bg-accent px-4 py-3 text-sm text-accent-foreground">
      <Users aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 font-medium">
        {hiding
          ? `Everyone's cards are hidden while they're written (${s.writers === 1 ? "1 person has" : `${s.writers} people have`} written). Reveal them when the team is together.`
          : ended
            ? "Voting has ended; the totals show. Reopen it if someone hadn't finished."
            : "Everyone votes; end voting to show the totals to all at once."}
      </span>
      <Button
        className="min-h-11"
        disabled={busy}
        onClick={() => {
          if (hiding) {
            if (
              !window.confirm(
                "Reveal everyone's cards? Writing goes on, but cards show as they're written.",
              )
            )
              return;
            void act("PATCH", "", { phase: "vote" });
          } else if (ended) {
            void act("PATCH", "", { phase: "vote" });
          } else {
            if (!window.confirm("End voting and show the totals?")) return;
            void act("PATCH", "", { phase: "actions" });
          }
        }}
      >
        {hiding ? "Reveal the cards" : ended ? "Reopen voting" : "End voting"}
      </Button>
    </div>
  );
}

/** What a lead can say of each of last retro's actions (#368), as buttons and as words. */
const REVIEW_LOOK: Record<ActionReview, { button: string; said: string; on: string }> = {
  done: { button: "✓ Done", said: "✓ Done", on: "!border-ok-ink !bg-ok-soft !text-ok-ink" },
  forward: {
    button: "→ Bring forward",
    said: "→ Brought forward to this retro's actions",
    on: "!border-primary !bg-accent !text-accent-foreground",
  },
  dropped: { button: "✗ Drop", said: "✗ Dropped", on: "!border-foreground !bg-muted" },
};

/**
 * Last retro's actions (#368), as cards with whose each is: the team says whether each was
 * done, and a lead records it, bringing forward what wasn't (it joins this retro's actions).
 */
function LastActions({ s, act, busy }: { s: RetroState; act: Act; busy: boolean }) {
  const reviewed = s.lastActions.filter((a) => a.review).length;
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 [&_h4]:text-[15px] [&_h4]:font-bold"
      aria-labelledby="ra-last-h"
    >
      <h4 id="ra-last-h">Actions from the last retro</h4>
      {s.lastActions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          None: this is the team's first retro, or it agreed no actions.
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            What people said before the retro is on each one. Talk about it, then bring forward what
            isn't done and still matters, and drop what doesn't. {reviewed} of{" "}
            {s.lastActions.length} gone through.
          </p>
          <ul className="grid gap-3 min-[720px]:grid-cols-2">
            {s.lastActions.map((a) => (
              <LastAction key={a.id} a={a} s={s} act={act} busy={busy} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function LastAction({
  a,
  s,
  act,
  busy,
}: {
  a: RetroAction;
  s: RetroState;
  act: Act;
  busy: boolean;
}) {
  const person = a.owner ? s.people.find((p) => p.username === a.owner) : undefined;
  const who = a.owner ? (person?.name ?? a.owner) : "The team";
  const issueState =
    a.issue?.state === "closed"
      ? "closed"
      : a.issue?.state === "open"
        ? overdue(a.dueDate, today())
          ? "overdue"
          : "still open"
        : null;
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3 text-sm">
      {/* The card it came from is the title (#370), its column in the heading too so it's
          heard with it; the action, what was agreed, under it. Without a card's title, the
          action is the title. */}
      <h5 className="flex flex-col gap-1">
        {a.from && (
          <span
            className={cn(
              "text-xs font-semibold uppercase tracking-wide",
              COLUMN_LOOK[a.from.column].ink,
            )}
          >
            {COLUMN_NAMES[a.from.column]}
            <span className="sr-only">: </span>
          </span>
        )}
        <span className="text-[15px] font-bold leading-snug">{a.from?.title || a.text}</span>
      </h5>
      {a.from?.title && (
        <p className="text-ink-2">
          <span className="font-semibold">Action:</span> {a.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {a.owner ? (
          <Avatar name={who} url={person?.avatarUrl ?? null} size={28} />
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-ink-2"
          >
            <Users className="size-4" />
          </span>
        )}
        <strong className="font-semibold">{who}</strong>
        {a.dueDate && <span className="text-muted-foreground">· {dueText(a.dueDate)}</span>}
        {a.issue && (
          <span className="text-muted-foreground">
            ·{" "}
            <a href={a.issue.url} target="_blank" rel="noreferrer noopener">
              {a.issue.ref}
            </a>
            {issueState && ` ${issueState}`}
          </span>
        )}
        {a.carriedOverFrom && (
          <span className="text-muted-foreground">· carried over from {a.carriedOverFrom}</span>
        )}
      </div>
      <WhatPeopleSaid answers={a.answers} />
      {s.lead ? (
        <div className="flex flex-wrap gap-1.5 [&_button]:min-h-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_button]:text-sm">
          {ACTION_REVIEWS.map((r) => {
            const on = a.review === r;
            return (
              <button
                key={r}
                type="button"
                aria-pressed={on}
                disabled={busy}
                aria-label={`${REVIEW_LOOK[r].button.slice(2)}: ${a.text}`}
                className={cn(on && REVIEW_LOOK[r].on)}
                onClick={() => act("PUT", `/last-actions/${a.id}`, { review: on ? null : r })}
              >
                {REVIEW_LOOK[r].button}
              </button>
            );
          })}
        </div>
      ) : (
        <p className={cn("text-sm", a.review ? "font-semibold" : "text-muted-foreground")}>
          {a.review ? REVIEW_LOOK[a.review].said : "Not gone through yet"}
        </p>
      )}
      {s.lead && a.review === "forward" && (
        <p className="text-xs text-muted-foreground">Added to this retro's actions.</p>
      )}
    </li>
  );
}

function Write({
  s,
  act,
  group,
  revealed = false,
}: {
  s: RetroState;
  act: Act;
  group: string;
  /** A free retro's cards revealed already (#413), wherever it is. */
  revealed?: boolean;
}) {
  // A card started from a fact (#284), handed to its column's form.
  const [seeds, setSeeds] = useState<Partial<Record<RetroColumn, { text: string; n: number }>>>({});
  const startCard = (column: RetroColumn, text: string) =>
    setSeeds((x) => ({ ...x, [column]: { text, n: (x[column]?.n ?? 0) + 1 } }));
  // Older APIs give only the texts.
  const facts: RetroFact[] = s.factDetails.length
    ? s.factDetails
    : s.facts.map((text) => ({ text, tickets: [], more: 0 }));
  const assist = useAssist(group);
  return (
    <>
      <RetroHelp
        group={group}
        retro={s.retro.id}
        assist={assist}
        onAdd={(column, text) =>
          act("POST", "/cards", { column, text, named: !s.retro.hideAuthors })
        }
      />
      <p className="text-sm text-muted-foreground">
        A good card says <strong>What</strong> happened, <strong>So what</strong> (what it meant)
        and <strong>Now what</strong> (what to do next), one point per card.{" "}
        {s.retro.hideAuthors ? "Cards are anonymous." : "New cards show their author."}{" "}
        {s.retro.cardsWhileWriting === "shown" || revealed
          ? "Everyone's cards show as they're written"
          : s.retro.steps === "free"
            ? "Others' cards show once the lead reveals them, in the session"
            : "Others' cards appear when voting starts"}
        ; {s.writers} {s.writers === 1 ? "person has" : "people have"} added some so far.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 md:grid-cols-1 min-[864px]:grid-cols-3">
        {RETRO_COLUMNS.map((col) => (
          <section
            key={col}
            className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
            aria-labelledby={`col-${col}`}
          >
            <ColumnHead id={`col-${col}`} col={col} />
            <NewCard
              column={col}
              group={group}
              assist={assist}
              seed={seeds[col]}
              onAdd={(text, fact) =>
                act("POST", "/cards", {
                  column: col,
                  text,
                  named: !s.retro.hideAuthors,
                  ...(fact && { fact: true }),
                })
              }
            />
            <ul className="mt-2 grid gap-2">
              {s.cards
                .filter((c) => c.column === col)
                .map((c) =>
                  c.mine ? (
                    <MyCard
                      key={c.id}
                      card={c}
                      act={act}
                      kept={
                        Boolean(c.decision || c.groupedUnder) ||
                        s.cards.some((x) => x.groupedUnder === c.id)
                      }
                    />
                  ) : !c.hidden ? (
                    // Shown while writing (#394), or revealed already (#413).
                    <li
                      key={c.id}
                      className="flex flex-col gap-1 rounded-lg border border-border bg-background p-2.5 text-sm"
                    >
                      <CardText text={c.text} />
                      {c.author && (
                        <Person name={c.author} avatarUrl={c.authorAvatarUrl} size={20} />
                      )}
                    </li>
                  ) : (
                    <li
                      key={c.id}
                      className="rounded-lg border border-border bg-[repeating-linear-gradient(135deg,var(--background)_0_6px,var(--card)_6px_12px)] p-2.5 text-sm text-muted-foreground italic"
                    >
                      Someone's card
                    </li>
                  ),
                )}
            </ul>
          </section>
        ))}
      </div>
      {s.sprintData
        ? // Nothing in the sprint yet (no tickets, nothing said): nothing to show.
          (s.sprintData.everyone.summary.planned > 0 ||
            s.sprintData.everyone.summary.carrying > 0 ||
            s.sprintData.everyone.topics.length > 0) && (
            <SprintData
              data={s.sprintData}
              sprint={s.retro.milestone.title}
              group={group}
              onStart={startCard}
            />
          )
        : facts.length > 0 && (
            <section
              className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 [&_h4]:text-[15px] [&_h4]:font-bold"
              aria-labelledby="facts-h"
            >
              <h4 id="facts-h">From this sprint's data</h4>
              <ul className="flex flex-col divide-y divide-border">
                {facts.map((f, i) => (
                  <FactRow
                    key={f.text}
                    fact={f}
                    index={i}
                    group={group}
                    onStart={(column) =>
                      startCard(
                        column,
                        factCard(f, (r) => shortRef(r, group)),
                      )
                    }
                  />
                ))}
              </ul>
            </section>
          )}
    </>
  );
}

function NewCard({
  column,
  group,
  assist,
  seed,
  onAdd,
}: {
  column: RetroColumn;
  group: string;
  /** Text to start from (a fact's card, #284); a new `n` puts it in the box and focuses it. */
  seed?: { text: string; n: number } | undefined;
  /** The team's assistance: Refine shows when it's on for retros (#277). */
  assist: AssistStatus | null;
  /** `fact`: added as started from a fact, with nothing of the person's own written in. */
  onAdd: (text: string, fact: boolean) => Promise<boolean>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  // Where the cursor goes once a seed's text is in the box: ready to write So what.
  const caret = useRef<number | null>(null);
  // The text a fact started, to tell a card left as it was from one the person wrote in.
  const seeded = useRef<string | null>(null);
  // Bumped to bring the Write tab back before the caret goes in (#343).
  const [toWrite, setToWrite] = useState(0);
  const placeCaret = () => {
    const el = box.current;
    if (caret.current === null || !el) return;
    const at = caret.current;
    caret.current = null;
    setToWrite((n) => n + 1);
    // Once the Write panel is shown again.
    requestAnimationFrame(() => {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.focus();
      el.setSelectionRange(at, at);
    });
  };
  useEffect(() => {
    if (!seed) return;
    // Never lose a draft without asking: one point per card, so it replaces rather than adds.
    if (
      text.trim() &&
      text !== seed.text &&
      !window.confirm("Replace what you've written in this column's box with a card from the fact?")
    ) {
      return;
    }
    startOver();
    seeded.current = seed.text;
    const at = seed.text.indexOf("So what: ");
    caret.current = at >= 0 ? at + 9 : seed.text.length;
    // The same text again: nothing re-renders, so focus now.
    if (text === seed.text) placeCaret();
    else setText(seed.text);
  }, [seed?.n]);
  useEffect(() => {
    if (box.current?.value === text) placeCaret();
  }, [text]);
  const [refined, setRefined] = useState<RetroCardRefine | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Each edit or add starts over: an answer for older words is dropped when it comes (#277).
  const asked = useRef(0);
  const canRefine = Boolean(assist?.available && assist.retros);
  const startOver = () => {
    asked.current++;
    setRefined(null);
    setError(null);
    setBusy(false);
  };
  const refine = async () => {
    const n = ++asked.current;
    setBusy(true);
    setError(null);
    try {
      const v = RetroCardRefineSchema.parse(
        await send("POST", `/api/v1/assist/retro/card?group=${encodeURIComponent(group)}`, {
          column,
          text: text.trim(),
        }),
      );
      if (n === asked.current) setRefined(v);
    } catch (err) {
      if (n === asked.current) setError((err as Error).message);
    } finally {
      if (n === asked.current) setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex flex-wrap items-end justify-end gap-1 [&_textarea]:min-h-11 [&_textarea]:rounded-md [&_textarea]:border [&_textarea]:border-input [&_textarea]:bg-card [&_textarea]:px-2 [&_textarea]:py-1.5 [&_textarea]:text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const unchanged = seeded.current !== null && text.trim() === seeded.current.trim();
          // An empty So what or Now what isn't added as a bare label (#286).
          const card = withoutEmptyParts(text);
          if (!card) return;
          if (await onAdd(card, unchanged)) {
            seeded.current = null;
            setText("");
            startOver();
          }
        }}
      >
        <label htmlFor={id} className="sr-only">
          New {COLUMN_NAMES[column]} card
        </label>
        <CardWriter
          value={text}
          label={`New ${COLUMN_NAMES[column]} card`}
          writeSignal={toWrite}
          // The sized flex item, so the box wraps under the icons in a narrow column.
          className="basis-40"
        >
          <textarea
            id={id}
            ref={box}
            // Room for the three-line placeholder and a three-line card (#291), kept while typing:
            // a firm minimum (taller where three columns sit side by side and lines wrap), and
            // the box grows past it with its text where the browser can.
            rows={4}
            maxLength={500}
            placeholder={CARD_PLACEHOLDER[column]}
            className="field-sizing-content !min-h-24 placeholder:text-muted-foreground min-[640px]:max-[767px]:!min-h-32"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              // A suggestion is for the words it was made from.
              startOver();
            }}
            aria-describedby={`${id}-count`}
            data-full={text.length >= 500 || undefined}
          />
          <CharLimit id={`${id}-count`} length={text.length} max={500} />
        </CardWriter>
        {canRefine && (
          <IconAction
            icon={Sparkles}
            label={busy ? "Refining…" : "Refine with assistance"}
            disabled={busy || !text.trim()}
            onClick={() => void refine()}
          />
        )}
        <IconAction icon={Plus} label="Add card" type="submit" disabled={!text.trim()} />
      </form>
      <p aria-live="polite" className="sr-only">
        {busy ? "Asking the model…" : refined ? "A clearer card is ready below." : ""}
      </p>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {refined && (
        <section
          aria-label="Suggested card"
          className="flex flex-col gap-2 rounded-lg border border-border bg-muted/50 p-2.5 text-sm"
        >
          <p className="font-semibold">Suggested (not added until you add it)</p>
          <CardText text={refined.text} />
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-11"
              onClick={() => {
                setText(refined.text);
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
          <SentToModel sent={refined.sent} model={assist?.model ?? null} />
        </section>
      )}
    </div>
  );
}

/** Long text for a dialog, cut at `n` without splitting a character in two. */
function shortText(text: string, n = 80): string {
  if (text.length <= n) return text;
  const cut = text.slice(0, n - 1);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}…`;
}

function MyCard({
  card,
  act,
  kept = false,
}: {
  card: RetroCard;
  act: Act;
  /** The team has decided on it, or grouped it or others with it: it stays (#431 review). */
  kept?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(card.text);
  return (
    <li className="rounded-lg border border-primary/40 bg-card p-2.5 text-sm">
      {editing ? (
        <form
          className="flex flex-wrap items-end gap-1.5 [&_textarea]:min-h-11 [&_textarea]:rounded-md [&_textarea]:border [&_textarea]:border-input [&_textarea]:bg-card [&_textarea]:px-2 [&_textarea]:py-1.5 [&_textarea]:text-sm [&_input]:min-h-11 [&_input]:min-w-0 [&_input]:rounded-md [&_input]:border [&_input]:border-input [&_input]:bg-card [&_input]:px-2 [&_input]:text-sm [&_input]:flex-1 [&>button]:min-h-11 [&>button]:min-w-11 [&>button]:rounded-md [&>button]:border [&>button]:border-input [&>button]:bg-card [&>button]:px-3 [&>button]:text-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act("PATCH", `/cards/${card.id}`, { text })) setEditing(false);
          }}
        >
          <label className="sr-only" htmlFor={`edit-${card.id}`}>
            Edit card
          </label>
          <CardWriter value={text} label="Edit card" className="basis-40">
            <textarea
              id={`edit-${card.id}`}
              rows={text.includes("\n") ? 4 : 2}
              maxLength={500}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-describedby={`edit-${card.id}-count`}
              data-full={text.length >= 500 || undefined}
            />
            <CharLimit id={`edit-${card.id}-count`} length={text.length} max={500} />
          </CardWriter>
          <button type="submit">Save</button>
        </form>
      ) : (
        <>
          <CardFace card={card} withAuthor={false} />
          <span className="mt-1.5 flex flex-wrap items-center gap-1.5 [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_button]:text-sm [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2 [&_select]:text-sm">
            <button type="button" onClick={() => setEditing(true)}>
              Edit
            </button>
            {!kept && (
              <button
                type="button"
                onClick={() => {
                  // Asked first (#430): there's no way back.
                  if (
                    !window.confirm(
                      `Remove this card? "${shortText(cardPlain(card.text))}" can't be brought back.`,
                    )
                  )
                    return;
                  void act("DELETE", `/cards/${card.id}`);
                }}
              >
                Remove
              </button>
            )}
          </span>
        </>
      )}
    </li>
  );
}

function Columns({
  s,
  act,
  busy,
  group,
}: {
  s: RetroState;
  act: Act;
  busy: boolean;
  group: string;
}) {
  // The team decides each card (#345), or votes with dots.
  const deciding = s.retro.voting === "decide";
  const voting = s.retro.phase === "vote" && !deciding;
  // A free retro (#413) groups until it's committed, after voting ends too.
  const grouping =
    s.retro.phase === "vote" || (s.retro.steps === "free" && s.retro.phase === "actions");
  const decideNow = deciding && (s.retro.phase === "vote" || s.retro.phase === "actions");
  // Last retro's actions brought forward (#458), and any dropped here: on the board, by the
  // column of the card each came from.
  // Dropped here only: one dropped at Last actions was decided there (#466 review).
  const carried = s.lastActions.filter((a) => a.review === "forward" || a.decided);
  // Once decided, agreed cards first (not while deciding, so cards don't jump about).
  const RANK = { agree: 0, undefined: 1, null: 1, disagree: 2 } as Record<string, number>;
  const order = (list: ReturnType<typeof grouped>) =>
    deciding && s.retro.phase !== "vote"
      ? [...list].sort(
          (a, b) => (RANK[String(a.head.decision)] ?? 1) - (RANK[String(b.head.decision)] ?? 1),
        )
      : list;
  return (
    <>
      {voting && (
        <p className="text-sm text-muted-foreground">
          {s.votesLeft} of 3 votes left. Totals show when voting ends.
        </p>
      )}
      {deciding && s.retro.phase === "vote" && (
        <p className="text-sm text-muted-foreground">
          {s.lead
            ? "Present each card, and each action brought forward; press Commit or Drop for what the team decides (press again to clear)."
            : "The facilitator records what the team decides on each card."}{" "}
          {s.cards.filter((c) => !c.groupedUnder && c.decision).length +
            carried.filter((a) => a.decided).length}{" "}
          of {s.cards.filter((c) => !c.groupedUnder).length + carried.length} decided.
        </p>
      )}
      {s.lead && grouping && <GroupSuggestions s={s} group={group} act={act} busy={busy} />}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 md:grid-cols-1 min-[864px]:grid-cols-3">
        {RETRO_COLUMNS.map((col) => (
          <section
            key={col}
            // min-w-0: a long card or its menu wraps instead of widening the page (#372).
            className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-card p-3"
            aria-labelledby={`vcol-${col}`}
          >
            <ColumnHead id={`vcol-${col}`} col={col} />
            <ul className="mt-2 grid gap-2">
              {order(grouped(s.cards, col)).map(({ head, children, votes }) => (
                <li
                  key={head.id}
                  className="rounded-lg border border-border bg-background p-2.5 text-sm"
                >
                  <RefinableCard
                    card={head}
                    act={act}
                    // At Decide, deciding together (#398): a lead (or its author) refines it.
                    canEdit={decideNow && s.retro.phase === "vote" && (s.lead || head.mine)}
                  />
                  {/* Agreeing made it an action, from its Now what (#409); its owner (#476). */}
                  {deciding && s.retro.phase === "vote" && head.decision === "agree" && (
                    <CardAction s={s} card={head} act={act} />
                  )}
                  {children.length > 0 && (
                    // Grouped under it: smaller cards, set in (#382).
                    <ul className="mt-2 flex flex-col gap-2 border-l-2 border-border pl-3 text-[13px]">
                      {children.map((c) => (
                        <li key={c.id}>
                          <RefinableCard
                            card={c}
                            act={act}
                            small
                            canEdit={decideNow && s.retro.phase === "vote" && (s.lead || c.mine)}
                          />
                          {s.lead && grouping && (
                            <button
                              type="button"
                              className="!min-h-11 !border-0 !bg-transparent !p-0 text-sm text-primary underline"
                              onClick={() => act("PATCH", `/cards/${c.id}`, { groupedUnder: null })}
                            >
                              Ungroup
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {/* The card's footer (#458): grouping on the left, the decision (or votes)
                      on the right, one line where it fits. */}
                  {(votes !== null || deciding || voting || (s.lead && grouping)) && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2 [&_select]:text-sm">
                      <span className="flex min-w-0 flex-[1_1_140px] items-center">
                        {s.lead && grouping && (
                          <GroupWith
                            card={head}
                            options={s.cards.filter((c) => !c.groupedUnder && c.id !== head.id)}
                            act={act}
                          />
                        )}
                      </span>
                      <span className="ml-auto flex items-center gap-1.5 [&>button]:min-h-11 [&>button]:min-w-11 [&>button]:rounded-md [&>button]:border [&>button]:border-input [&>button]:bg-card [&>button]:px-3 [&>button]:text-sm">
                        {votes !== null && !deciding && (
                          <strong>
                            {votes} vote{votes === 1 ? "" : "s"}
                          </strong>
                        )}
                        {deciding && (
                          <Decision
                            what={cardPlain(head.text)}
                            decision={head.decision ?? null}
                            lead={s.lead && decideNow}
                            busy={busy}
                            onDecide={(decision) => act("PATCH", `/cards/${head.id}`, { decision })}
                          />
                        )}
                        {voting && (
                          <>
                            <button
                              type="button"
                              aria-label={`Remove a vote from: ${cardPlain(head.text)}`}
                              disabled={busy || head.myVotes === 0}
                              onClick={() =>
                                act("PUT", `/cards/${head.id}/votes`, { votes: head.myVotes - 1 })
                              }
                            >
                              −
                            </button>
                            <span aria-label="Your votes">{head.myVotes}</span>
                            <button
                              type="button"
                              aria-label={`Vote for: ${cardPlain(head.text)}`}
                              disabled={busy || s.votesLeft === 0}
                              onClick={() =>
                                act("PUT", `/cards/${head.id}/votes`, { votes: head.myVotes + 1 })
                              }
                            >
                              +
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                  )}
                </li>
              ))}
              {/* Brought forward from the last retro (#458): decided here, like a card. */}
              {decideNow &&
                carried
                  .filter((a) => (a.from?.column ?? "change") === col)
                  .map((a) => <BroughtForward key={a.id} a={a} s={s} act={act} busy={busy} />)}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

/**
 * The assistant's suggested groups (#372): cards that say the same thing, checked once when a
 * lead opens the Decide step. Each is grouped with one press, or dismissed; nothing by itself.
 */
function GroupSuggestions({
  s,
  group,
  act,
  busy,
}: {
  s: RetroState;
  group: string;
  act: Act;
  busy: boolean;
}) {
  const assist = useAssist(group);
  const on = Boolean(assist?.available && assist.retros);
  const [result, setResult] = useState<RetroGroups | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const asked = useRef<string | null>(null);
  // Each check is numbered: an answer for an earlier one (another retro) is dropped.
  const seq = useRef(0);
  const retroId = s.retro.id;
  const check = useCallback(
    async (fresh: boolean) => {
      const n = ++seq.current;
      setAsking(true);
      setError(null);
      setResult(null);
      try {
        const q = new URLSearchParams({ group, retro: retroId, fresh: String(fresh) });
        const v = RetroGroupsSchema.parse(await send("POST", `/api/v1/assist/retro/groups?${q}`));
        if (n !== seq.current) return;
        setResult(v);
        setDismissed(new Set());
      } catch (err) {
        if (n === seq.current) setError((err as Error).message);
      } finally {
        if (n === seq.current) setAsking(false);
      }
    },
    [group, retroId],
  );
  // Once per retro, on opening the step (the server keeps the same cards' answer a while).
  useEffect(() => {
    if (on && asked.current !== retroId) {
      asked.current = retroId;
      void check(false);
    }
  }, [on, retroId, check]);
  if (!on) return null;
  const byId = new Map(s.cards.map((c) => [c.id, c]));
  const hasUnder = (id: string) => s.cards.some((x) => x.groupedUnder === id);
  // Only what can still be done: grouped since, by hand or here, drops out.
  const live = (result?.groups ?? [])
    .filter((g) => !dismissed.has(g.head))
    .map((g) => ({
      ...g,
      cards: g.cards.filter((id) => {
        const c = byId.get(id);
        return c && !c.groupedUnder && !hasUnder(id);
      }),
    }))
    .filter((g) => {
      const head = byId.get(g.head);
      return head && !head.groupedUnder && g.cards.length > 0;
    });
  const groupThese = async (g: (typeof live)[number]) => {
    for (const id of g.cards) {
      if (!(await act("PATCH", `/cards/${id}`, { groupedUnder: g.head }))) break;
    }
  };
  const line = (id: string, lead: boolean) => {
    const c = byId.get(id);
    if (!c) return null;
    return (
      <li key={id} className="flex flex-wrap items-baseline gap-x-2">
        <span className={cn("text-xs font-semibold", COLUMN_LOOK[c.column].ink)}>
          {COLUMN_NAMES[c.column]}
        </span>
        <span className={cn("min-w-0 flex-1 break-words", lead && "font-semibold")}>
          {cardPlain(c.text).slice(0, 160)}
        </span>
      </li>
    );
  };
  return (
    <section
      aria-labelledby="rg-h"
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="rg-h" className="flex items-center gap-2 text-[15px] font-bold">
          <Sparkles className="size-4" aria-hidden="true" />
          Suggested groups
        </h4>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={asking || busy}
          onClick={() => void check(true)}
        >
          {asking ? "Checking…" : "Check again"}
        </Button>
      </div>
      <p aria-live="polite" className="text-muted-foreground">
        {asking
          ? "The assistant is reading the cards for ones that say the same thing…"
          : error
            ? ""
            : result
              ? live.length
                ? `${live.length} ${live.length === 1 ? "group" : "groups"} of cards that say the same thing. Group them, or dismiss what doesn't fit; nothing is grouped until you press.`
                : result.groups.some((g) => dismissed.has(g.head))
                  ? "Every suggestion is grouped or dismissed."
                  : "No cards left that say the same thing."
              : ""}
      </p>
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
      {live.length > 0 && (
        <ul className="grid gap-2">
          {live.map((g) => (
            <li key={g.head} className="flex flex-col gap-2 rounded-lg border border-border p-3">
              {g.why && <p className="font-medium">{g.why}</p>}
              <ul className="flex flex-col gap-1">
                {line(g.head, true)}
                {g.cards.map((id) => line(id, false))}
              </ul>
              {g.cards.some((id) => byId.get(id)?.decision) && (
                <p className="text-warn-ink">
                  Grouping clears what the team decided on the cards that go under the first one,
                  and their actions if no owner, due date or wording was set.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => void groupThese(g)}
                  aria-label={`Group these ${g.cards.length + 1} cards: ${g.why || cardPlain(byId.get(g.head)?.text ?? "")}`}
                >
                  Group these
                </Button>
                <Button
                  variant="outline"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => setDismissed((d) => new Set(d).add(g.head))}
                  aria-label={`Dismiss: ${g.why || cardPlain(byId.get(g.head)?.text ?? "")}`}
                >
                  Dismiss
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {result?.sent && <SentToModel sent={result.sent} model={assist?.model ?? null} />}
    </section>
  );
}

function GroupWith({ card, options, act }: { card: RetroCard; options: RetroCard[]; act: Act }) {
  const id = useId();
  if (!options.length) return null;
  return (
    <>
      <label htmlFor={id} className="sr-only">
        Group "{cardPlain(card.text)}" with
      </label>
      <select
        id={id}
        value=""
        // As wide as the card at most: its options are card texts (#372, a phone overflowed).
        className="w-full max-w-full min-w-0 sm:w-64"
        onChange={(e) =>
          e.target.value && act("PATCH", `/cards/${card.id}`, { groupedUnder: e.target.value })
        }
      >
        <option value="">Group with…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {cardPlain(o.text).slice(0, 60)}
          </option>
        ))}
      </select>
    </>
  );
}

function Actions({
  s,
  group,
  act,
  busy,
  issues,
  commitWaits = null,
}: {
  s: RetroState;
  group: string;
  act: Act;
  busy: boolean;
  /** Committed actions also become GitLab issues (#398); null until the settings are read. */
  issues: boolean | null;
  /** Why committing waits, when it does (#413). */
  commitWaits?: string | null;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [owner, setOwner] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [project, setProject] = useState(`${group}/`);
  // Deciding together (#398): agreed at Decide and committed in one press.
  const deciding = s.retro.voting === "decide";
  const proposing = s.retro.phase === "actions" || (deciding && s.retro.phase === "vote");
  const proposed = s.actions.filter((a) => a.status === "proposed");
  const done = s.retro.phase === "done";
  // Asked first (#430): a dropped action doesn't come back.
  const dropAction = (a: { id: string; text: string; carriedFrom?: string | null }) => {
    const ask = a.carriedFrom
      ? `Drop the action "${shortText(a.text)}"? It goes back to last retro's actions, undecided.`
      : `Drop the action "${shortText(a.text)}"? It won't come back at the next retro.`;
    if (!window.confirm(ask)) return;
    void act("DELETE", `/actions/${a.id}`);
  };
  // At Decide (#411) this is where the team commits: every action is listed, nothing to fill
  // in. An agreed card's is its writer's; others are the team's.
  const decideNow = deciding && s.retro.phase === "vote";
  const onCard = (a: RetroState["actions"][number]) =>
    decideNow &&
    a.status === "proposed" &&
    s.cards.some((c) => c.id === a.cardId && c.decision === "agree" && !c.groupedUnder);
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 [&_h4]:text-[15px] [&_h4]:font-bold"
      aria-labelledby={`${id}-h`}
    >
      {/* Commit is a lead's: everyone else sees the team's actions. */}
      <h4 id={`${id}-h`}>{decideNow && s.lead ? "Commit" : "Actions"}</h4>
      {done && (
        <p className="flex items-start gap-2 rounded-lg border border-ok-ink bg-ok-soft px-3 py-2 font-semibold text-ok-ink">
          <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            Retro complete:{" "}
            {s.actions.filter((a) => a.status === "approved").length === 1
              ? "1 action"
              : `${s.actions.filter((a) => a.status === "approved").length} actions`}{" "}
            committed. The next retro checks how each went.{" "}
            <a href={pageHref("session", group)} className="text-ok-ink underline">
              On to the sprint session
            </a>
          </span>
        </p>
      )}
      {decideNow ? (
        issues && (
          <p className="text-sm text-muted-foreground">
            Committing files each as a GitLab issue, labelled retro.
          </p>
        )
      ) : (
        <p className="text-sm text-muted-foreground">
          Each action has an owner and a due date, and comes back at the next retro
          {issues ? "; committing also files it as a GitLab issue, labelled retro." : "."}
        </p>
      )}
      {/* At Decide (#458) each action is on the board, on its card or brought forward there:
          this says what committing keeps, and lists only actions with no place on the board. */}
      {decideNow && <p className="text-sm">{commitSays(s)}</p>}
      {!decideNow && s.actions.length === 0 && (
        <p className="text-sm text-muted-foreground">No actions yet.</p>
      )}
      <ul className="grid gap-3 empty:hidden">
        {(decideNow ? s.actions.filter((a) => !onCard(a) && !a.carriedFrom) : s.actions).map(
          (a) => (
            <li key={a.id} className="rounded-xl border border-border bg-card px-4 py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <strong>{a.text}</strong>
                {a.carriedFrom && (
                  <span className="rounded bg-muted px-1.5 text-xs text-ink-2">
                    Brought forward from the last retro
                  </span>
                )}
                {s.lead && a.status === "proposed" && !decideNow ? (
                  <ActionFields
                    people={s.people}
                    owner={a.owner}
                    dueDate={a.dueDate}
                    label={a.text}
                    saved
                    onChange={(change) => act("PATCH", `/actions/${a.id}`, change)}
                  />
                ) : (
                  // Whose, as on last retro's action cards (#382).
                  <span className="flex flex-wrap items-center gap-x-2 text-sm">
                    <Person
                      name={a.owner ? (nameOf(s.people, a.owner) ?? a.owner) : null}
                      avatarUrl={s.people.find((p) => p.username === a.owner)?.avatarUrl ?? null}
                      // As the owner picker says it, not yet agreed as the team's; at Decide no
                      // owner is picked (#411), so it's the team's.
                      nobody={a.status === "approved" || decideNow ? "The team" : "No owner"}
                    />
                    {a.dueDate && (
                      <span className="text-muted-foreground">{dueText(a.dueDate)}</span>
                    )}
                  </span>
                )}
                {a.issue ? (
                  <a href={a.issue.url} target="_blank" rel="noreferrer noopener">
                    {a.issue.ref}
                  </a>
                ) : onCard(a) ? (
                  <span className="text-sm text-muted-foreground">on its card</span>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    {a.status === "approved" ? "committed" : "proposed"}
                  </span>
                )}
                {s.lead && a.status === "proposed" && !onCard(a) && (deciding || !issues) && (
                  <button
                    type="button"
                    className="min-h-11 rounded-md border border-input bg-card px-3 text-sm"
                    onClick={() => dropAction(a)}
                  >
                    Drop<span className="sr-only">: {a.text}</span>
                  </button>
                )}
                {s.lead && a.status === "proposed" && !deciding && issues && (
                  <span className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="min-h-11 rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground"
                      disabled={busy || !s.canWrite}
                      onClick={() =>
                        act("POST", `/actions/${a.id}/approve`, { project: project.trim() })
                      }
                    >
                      Approve: create the issue
                    </button>
                    <button
                      type="button"
                      className="min-h-11 rounded-md border border-input bg-card px-3 text-sm"
                      onClick={() => dropAction(a)}
                    >
                      Drop
                    </button>
                  </span>
                )}
              </div>
            </li>
          ),
        )}
      </ul>
      {s.lead && proposed.length > 0 && issues && (
        <div className="flex flex-col gap-1" style={{ maxWidth: 360 }}>
          <label htmlFor={`${id}-project`}>Create issues in project</label>
          <input
            id={`${id}-project`}
            className="min-h-11 rounded-md border border-input bg-card px-2"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          />
          {!s.canWrite && (
            <span className="text-sm text-muted-foreground">
              Creating issues needs OpenRituals to have write access to GitLab.
            </span>
          )}
        </div>
      )}
      {/* One press (#398): every proposed action kept (filed when the team files them), done. */}
      {s.lead && proposing && commitWaits && (
        <p className="text-sm text-muted-foreground">{commitWaits}</p>
      )}
      {s.lead && proposing && (deciding || !issues) && !commitWaits && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            className="min-h-11"
            disabled={busy || issues === null || (issues && proposed.length > 0 && !s.canWrite)}
            onClick={() => {
              const n = proposed.length;
              if (
                !window.confirm(
                  n
                    ? `Commit to ${n === 1 ? "this action" : `these ${n} actions`} and finish the retro?`
                    : "Finish the retro with no actions?",
                )
              )
                return;
              void act("POST", "/commit", issues ? { project: project.trim() } : {});
            }}
          >
            {proposed.length
              ? `Commit to ${proposed.length === 1 ? "this action" : `these ${proposed.length} actions`} and finish`
              : "Finish the retro"}
          </Button>
          <span className="text-sm text-muted-foreground">
            Then the retro is complete; the next one checks how each went.
          </span>
        </div>
      )}
      {/* Deciding together, every action comes from a card or the last retro (#458). */}
      {proposing && !deciding && (
        <form
          className="flex flex-wrap items-end gap-1.5 [&_label]:basis-full [&_label]:font-semibold [&_input]:min-h-11 [&_input]:min-w-0 [&_input]:rounded-md [&_input]:border [&_input]:border-input [&_input]:bg-card [&_input]:px-2 [&_input]:text-sm [&_input:not([type=date])]:flex-[1_1_240px] [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2 [&_select]:text-sm [&_button]:min-h-11 [&_button]:min-w-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_button]:text-sm"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            if (await act("POST", "/actions", { text: text.trim(), owner, dueDate })) {
              setText("");
              setOwner(null);
              setDueDate(null);
            }
          }}
        >
          <label htmlFor={`${id}-new`}>Propose an action</label>
          {/* The field and its count together, in the row (#504 review). */}
          <span className="flex min-w-0 flex-col">
            <input
              id={`${id}-new`}
              maxLength={250}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-describedby={`${id}-new-count`}
              data-full={text.length >= 250 || undefined}
            />
            {text.length >= 250 * NEAR_LIMIT && (
              <CharLimit id={`${id}-new-count`} length={text.length} max={250} />
            )}
          </span>
          <ActionFields
            people={s.people}
            owner={owner}
            dueDate={dueDate}
            label="the new action"
            onChange={(change) => {
              if (change.owner !== undefined) setOwner(change.owner);
              if (change.dueDate !== undefined) setDueDate(change.dueDate);
              return Promise.resolve(true);
            }}
          />
          <button type="submit">Propose</button>
        </form>
      )}
    </section>
  );
}

/**
 * What committing keeps, at Decide (#458): the committed cards' actions and those brought
 * forward, each counted, e.g. "Committing keeps 3 actions: 2 from cards, 1 brought forward."
 */
export function commitSays(s: Pick<RetroState, "actions" | "cards">): string {
  const proposed = s.actions.filter((a) => a.status === "proposed");
  if (!proposed.length) {
    return "Nothing committed yet: press Commit on the cards and brought-forward actions the team backs.";
  }
  const carried = proposed.filter((a) => a.carriedFrom).length;
  const fromCards = proposed.filter((a) =>
    s.cards.some((c) => c.id === a.cardId && c.decision === "agree" && !c.groupedUnder),
  ).length;
  const other = proposed.length - carried - fromCards;
  const parts = [
    fromCards && `${fromCards} from ${fromCards === 1 ? "a card" : "cards"}`,
    carried && `${carried} brought forward`,
    other && `${other} other`,
  ].filter(Boolean);
  const n = proposed.length === 1 ? "1 action" : `${proposed.length} actions`;
  return `Committing keeps ${n}: ${parts.join(", ")}.`;
}

const nameOf = (people: RetroState["people"], username: string | null) =>
  username ? (people.find((p) => p.username === username)?.name ?? username) : null;

/** Today's date in this browser, YYYY-MM-DD. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** "by 14 Dec" for a YYYY-MM-DD date. */
export function dueText(date: string) {
  return `by ${dayText(date, false)}`;
}

/** Past its due date (and still open). */
export const overdue = (dueDate: string | null, onDay: string) =>
  dueDate !== null && dueDate < onDay;

/** Owner and due date of an action, as two labelled fields. */
function ActionFields({
  people,
  owner,
  dueDate,
  label,
  saved,
  onChange,
}: {
  people: RetroState["people"];
  owner: string | null;
  dueDate: string | null;
  label: string;
  /** Changes go to the server: the date is sent when the field is left, not per keystroke. */
  saved?: boolean;
  onChange: (change: { owner?: string | null; dueDate?: string | null }) => Promise<boolean>;
}) {
  const id = useId();
  const [due, setDue] = useState(dueDate ?? "");
  // Follow changes from elsewhere (another lead, a reload).
  useEffect(() => setDue(dueDate ?? ""), [dueDate]);
  // An owner who has left the team still shows, rather than "No owner".
  const options =
    owner && !people.some((p) => p.username === owner)
      ? [...people, { username: owner, name: `${owner} (not in the team)` }]
      : people;
  return (
    <span className="inline-flex flex-wrap gap-1.5 [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2 [&_select]:text-sm [&_input]:min-h-11 [&_input]:min-w-0 [&_input]:rounded-md [&_input]:border [&_input]:border-input [&_input]:bg-card [&_input]:px-2 [&_input]:text-sm">
      <label htmlFor={`${id}-owner`} className="sr-only">
        Owner of {label}
      </label>
      <select
        id={`${id}-owner`}
        value={owner ?? ""}
        onChange={(e) => void onChange({ owner: e.target.value || null })}
      >
        <option value="">No owner</option>
        {options.map((p) => (
          <option key={p.username} value={p.username}>
            {p.name}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-due`} className="sr-only">
        Due date of {label}
      </label>
      <input
        id={`${id}-due`}
        type="date"
        value={due}
        onChange={(e) => {
          setDue(e.target.value);
          if (!saved) void onChange({ dueDate: e.target.value || null });
        }}
        onBlur={(e) => {
          if (!saved) return;
          // A half-typed date reads as empty: put the saved one back rather than clear it.
          if (e.target.validity.badInput) return setDue(dueDate ?? "");
          const next = e.target.value || null;
          if (next !== dueDate) void onChange({ dueDate: next });
        }}
      />
    </span>
  );
}

/** A column's name in its colour, with what it's for. */
function ColumnHead({ id, col }: { id: string; col: RetroColumn }) {
  return (
    <h4 className="flex items-baseline gap-2">
      <span id={id} className={`text-[15px] font-bold ${COLUMN_LOOK[col].ink}`}>
        {COLUMN_NAMES[col]}
      </span>
      <span className="text-xs font-normal text-muted-foreground">{COLUMN_LOOK[col].hint}</span>
    </h4>
  );
}

/**
 * The sprint's data for the retro (#459): a few numbers, then only what stands out, each a
 * question folded over the tickets or standups behind it, for the team or just your own. Start
 * a card from one: What is filled in, in the column picked.
 */
function SprintData({
  data,
  sprint,
  group,
  onStart,
}: {
  data: NonNullable<RetroState["sprintData"]>;
  sprint: string;
  group: string;
  onStart: (column: RetroColumn, text: string) => void;
}) {
  const id = useId();
  const [mine, setMine] = useState(false);
  const d = mine ? data.mine : data.everyone;
  const { summary: n } = d;
  const tiles: { value: string; label: string }[] = [
    { value: `${n.finished} of ${n.planned}`, label: "planned tickets finished" },
    ...(n.added !== null ? [{ value: String(n.added), label: "added after it started" }] : []),
    {
      value: String(n.carrying),
      label: n.carrying === 1 ? "ticket carrying over" : "tickets carrying over",
    },
    ...(n.estimatedDays !== null
      ? [{ value: `${n.loggedDays} of ${n.estimatedDays}`, label: "days logged of estimated" }]
      : []),
  ];
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">
          <h4 id={`${id}-h`} className="text-lg font-bold">
            What happened in {sprint}
          </h4>
          <p className="text-sm text-muted-foreground">
            Look back at the sprint for ideas, then write a card about what stands out to you.
            {d.topics.length > 0 && " Open a question below to start a card from it."}
          </p>
        </div>
        <div
          role="group"
          aria-label="Whose data"
          className="inline-flex overflow-hidden rounded-md border border-input bg-card text-sm"
        >
          {([false, true] as const).map((m) => (
            <button
              key={String(m)}
              type="button"
              aria-pressed={mine === m}
              className={cn(
                "min-h-11 px-3 font-semibold first:border-r first:border-input",
                mine === m ? "bg-primary text-primary-foreground" : "hover:bg-muted",
              )}
              onClick={() => setMine(m)}
            >
              {m ? "Mine" : "The team"}
            </button>
          ))}
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="flex flex-col rounded-lg bg-muted/60 px-3 py-2">
            <dt className="order-2 text-xs text-ink-2">{t.label}</dt>
            <dd className="order-1 text-xl font-bold tabular-nums">{t.value}</dd>
          </div>
        ))}
      </dl>
      {d.topics.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {mine
            ? "Nothing stands out in your tickets and standups."
            : `Nothing stands out: no ticket far over its estimate${n.added === 0 ? ", nothing added" : ""}, no rough days or blockers in standups.`}
        </p>
      ) : (
        <>
          <h5 className="text-[15px] font-bold">Questions to think about</h5>
          <ul className="flex flex-col gap-2">
            {d.topics.map((t) => (
              <Topic key={t.kind} topic={t} group={group} onStart={onStart} />
            ))}
          </ul>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        {mine
          ? `From your tickets in ${sprint} and your standups.`
          : `From ${sprint}'s tickets in GitLab and the team's standups.`}
      </p>
    </section>
  );
}

/** One thing worth talking about (#459): its question, folded over what's behind it. */
function Topic({
  topic,
  group,
  onStart,
}: {
  topic: RetroTopic;
  group: string;
  onStart: (column: RetroColumn, text: string) => void;
}) {
  const id = useId();
  // Each of these is something to change, by default; the person picks otherwise.
  const [column, setColumn] = useState<RetroColumn>("change");
  const refs = topic.items.flatMap((i) => (i.ref ? [i.ref] : []));
  return (
    <li className="rounded-lg border border-border">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 transition-transform group-open:rotate-90"
          />
          <span className="min-w-0 flex-1 font-semibold">{topic.question}</span>
          {/* Health's "more work than days" has no tickets of its own to count (#590 review). */}
          {topic.total > 0 && (
            <span className="shrink-0 rounded-full bg-muted px-2 text-xs font-semibold text-ink-2">
              {topic.total}
            </span>
          )}
        </summary>
        <div className="flex flex-col gap-2 border-t border-border px-3 py-2 text-sm">
          <p className="text-ink-2">{topic.fact}.</p>
          <ul className="flex flex-col gap-1">
            {topic.items.map((i) => (
              <li
                key={`${i.ref ?? ""}${i.date ?? ""}${i.person?.username ?? ""}${i.note}`}
                className="flex flex-wrap items-baseline gap-x-2"
              >
                {i.ref && i.url ? (
                  <a
                    href={i.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex min-h-11 items-center font-mono text-xs text-primary"
                  >
                    {shortRef(i.ref, group)}
                    <span className="sr-only"> (opens GitLab in a new tab)</span>
                  </a>
                ) : (
                  <span className="inline-flex min-h-9 items-center gap-1.5">
                    {i.person && <Avatar name={i.person.name} url={i.person.avatarUrl} size={20} />}
                    {i.date && (
                      <span className="text-xs text-muted-foreground">{dayText(i.date)}</span>
                    )}
                  </span>
                )}
                <span className="min-w-0 flex-1">{i.title}</span>
                <span className="text-xs text-ink-2">{i.note}</span>
              </li>
            ))}
          </ul>
          <span className="flex flex-wrap items-center gap-2 [&_button]:min-h-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2">
            <label htmlFor={id} className="sr-only">
              Column for a card about: {topic.question}
            </label>
            <select
              id={id}
              value={column}
              onChange={(e) => setColumn(e.target.value as RetroColumn)}
            >
              {RETRO_COLUMNS.map((c) => (
                <option key={c} value={c}>
                  {COLUMN_NAMES[c]}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                onStart(
                  column,
                  factCard(
                    {
                      text: topic.fact,
                      tickets: refs.map((ref) => ({ ref, title: "", url: "", note: "" })),
                      // Only so many are listed: "and N more" for the rest (#467 review).
                      more: refs.length ? topic.total - topic.items.length : 0,
                    },
                    (r) => shortRef(r, group),
                  ),
                )
              }
            >
              Start a card<span className="sr-only">: {topic.question}</span>
            </button>
          </span>
        </div>
      </details>
    </li>
  );
}

/** A fact from the sprint's data (#284): what it says, the tickets behind it, and a card from it. */
function FactRow({
  fact,
  index,
  group,
  onStart,
}: {
  fact: RetroFact;
  index: number;
  group: string;
  onStart: (column: RetroColumn) => void;
}) {
  const id = useId();
  const [column, setColumn] = useState<RetroColumn>("change");
  return (
    <li className="flex flex-col gap-1.5 py-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{fact.text}</span>
        <span className="flex flex-wrap items-center gap-2 [&_button]:min-h-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_select]:min-h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-2">
          <label htmlFor={id} className="sr-only">
            Column for a card about fact {index + 1}
          </label>
          <select id={id} value={column} onChange={(e) => setColumn(e.target.value as RetroColumn)}>
            {RETRO_COLUMNS.map((c) => (
              <option key={c} value={c}>
                {COLUMN_NAMES[c]}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => onStart(column)}>
            Start a card<span className="sr-only">: {fact.text}</span>
          </button>
        </span>
      </div>
      {fact.tickets.length > 0 && (
        <ul className="flex flex-col gap-0.5 pl-3">
          {fact.tickets.map((t) => (
            <li key={t.ref} className="flex flex-wrap items-baseline gap-x-2">
              <a
                href={t.url}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex min-h-11 items-center font-mono text-xs text-primary"
              >
                {shortRef(t.ref, group)}
                <span className="sr-only"> (opens GitLab in a new tab)</span>
              </a>
              <span className="min-w-0 flex-1 text-ink-2">{t.title}</span>
              <span className="text-xs text-muted-foreground">{t.note}</span>
            </li>
          ))}
          {fact.more > 0 && (
            <li className="text-xs text-muted-foreground">
              and {fact.more} more {fact.more === 1 ? "ticket" : "tickets"}
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

/** The team, for the cards' Markdown links (#343): its projects and people, so short ones link. */
const RetroGroup = createContext<{ group: string; projects: string[]; people: string[] }>({
  group: "",
  projects: [],
  people: [],
});

/**
 * A card's text as Markdown (#343): bold, lists, links, #tickets and @people, line breaks kept.
 * The What / So what / Now what labels show bold whether or not they were written so.
 */
export function cardMarkdown(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      // Inside a fenced block, or indented as code: as written.
      if (/^\s{0,3}(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced || /^( {4}|\t)/.test(line)) return line;
      // At the start, after a list mark or a quote mark too.
      return line.replace(
        /^(\s{0,3}(?:[-*+]\s+|\d+[.)]\s+|>\s*)?)(What|So what|Now what):/i,
        (_m, lead: string, label: string) => `${lead}**${label}:**`,
      );
    })
    .join("\n");
}

/** The cards' links, from the team (#343). */
function useCardContext() {
  const { group, projects, people } = useContext(RetroGroup);
  const gitlabUrl = useContext(GitLabUrlContext);
  return { ...refContext({ choices: [], projects, groupPath: group, people }, []), gitlabUrl };
}

function CardText({ text }: { text: string }) {
  return (
    <Markdown
      text={cardMarkdown(text)}
      ctx={useCardContext()}
      // Cards stay dense (#509 review): the tighter gap and line height of a board.
      className="gap-1 [&_li]:leading-normal [&_p]:leading-normal"
    />
  );
}

/** A card's face, and (#398) its words refined in place at Decide by a lead or its author. */
function RefinableCard({
  card,
  act,
  canEdit,
  small = false,
}: {
  card: RetroCard;
  act: Act;
  canEdit: boolean;
  small?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(card.text);
  const id = useId();
  // No longer editable (the retro moved on): the editor closes.
  useEffect(() => {
    if (!canEdit) setEditing(false);
  }, [canEdit]);
  if (!editing || !canEdit) {
    return (
      // Editing is an icon at the card's corner (#458), not a row of its own.
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <CardFace card={card} small={small} />
        </div>
        {canEdit && (
          <span className="-mt-1.5 -mr-1.5 shrink-0 [&_button]:!border-0 [&_button]:!bg-transparent">
            <IconAction
              icon={Pencil}
              label={`Edit: ${cardPlain(card.text).slice(0, 60)}`}
              // Short on screen: the card's words in it ran off a phone (#466 review).
              hint="Edit"
              onClick={() => {
                setText(card.text);
                setEditing(true);
              }}
            />
          </span>
        )}
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-1.5 [&_textarea]:min-h-24 [&_textarea]:rounded-md [&_textarea]:border [&_textarea]:border-input [&_textarea]:bg-card [&_textarea]:px-2 [&_textarea]:py-1.5 [&_textarea]:text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        if (text.trim() && (await act("PATCH", `/cards/${card.id}`, { text: text.trim() }))) {
          setEditing(false);
        }
      }}
    >
      <label className="sr-only" htmlFor={id}>
        Refine the card
      </label>
      <CardWriter value={text} label="Refine the card">
        <textarea
          id={id}
          rows={4}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-describedby={`${id}-count`}
          data-full={text.length >= 500 || undefined}
        />
        <CharLimit id={`${id}-count`} length={text.length} max={500} />
      </CardWriter>
      <span className="flex flex-wrap gap-2 [&_button]:min-h-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-3 [&_button]:text-sm">
        <button type="submit">Save</button>
        <button type="button" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </span>
    </form>
  );
}

/**
 * An action brought forward from the last retro (#458), on the board at Decide: the card it came
 * from, the action, whose it is, and Commit (it stays this retro's action) or Drop (marked
 * dropped in the last retro's actions).
 */
function BroughtForward({
  a,
  s,
  act,
  busy,
}: {
  a: RetroAction;
  s: RetroState;
  act: Act;
  busy: boolean;
}) {
  const owner = a.owner ? s.people.find((p) => p.username === a.owner) : undefined;
  // Undecided until the team says, here (#466 review): being brought forward isn't committing.
  const decision = a.decided ?? null;
  // The card it came from, without its What / So what / Now what label.
  const title = a.from ? cardTitle(a.from.title).title || null : null;
  return (
    <li className="rounded-lg border border-dashed border-primary/60 bg-background p-2.5 text-sm">
      <span className="mb-1 inline-flex items-center gap-1 rounded bg-accent px-1.5 text-[11px] font-semibold text-accent-foreground">
        <CornerDownRight aria-hidden="true" className="size-3" />
        Brought forward
      </span>
      <div className="text-[15px] leading-snug font-bold">{title || a.text}</div>
      {title && (
        <p className="text-ink-2">
          <span className="font-semibold">Action:</span> {a.text}
        </p>
      )}
      <span className="mt-1 flex flex-wrap items-center gap-x-2 text-xs">
        <Person
          name={a.owner ? (owner?.name ?? a.owner) : null}
          avatarUrl={owner?.avatarUrl ?? null}
          size={20}
        />
        {a.dueDate && <span className="text-ink-2">{dueText(a.dueDate)}</span>}
        {a.issue && (
          <a href={a.issue.url} target="_blank" rel="noreferrer noopener">
            {a.issue.ref}
          </a>
        )}
      </span>
      <div className="mt-2.5 flex items-center justify-end border-t border-border pt-2.5">
        <Decision
          what={a.text}
          decision={decision}
          lead={s.lead}
          busy={busy}
          onDecide={(d) =>
            act("PUT", `/last-actions/${a.id}`, {
              // Cleared, it stays brought forward: it was, until the team says otherwise.
              review: d === "disagree" ? "dropped" : "forward",
              decision: d,
            })
          }
        />
      </div>
    </li>
  );
}

/** On an agreed card (#398, #409): its action, made when the team agreed, and whose it is. */
function CardAction({ s, card, act }: { s: RetroState; card: RetroCard; act: Act }) {
  // The one its Now what made, if it has several (#476 review); else the first.
  const from = actionFrom(card.text);
  const all = s.actions.filter((a) => a.cardId === card.id);
  const action = all.find((a) => a.text === from) ?? all[0];
  if (!action) return null;
  // The card's Now what is the action (#476): said again only when the action's words differ.
  const differs = action.text !== from;
  return (
    <div className="mt-1.5 flex flex-col gap-1 text-sm">
      {differs && (
        <p>
          <span className="font-semibold">Action:</span> {action.text}
        </p>
      )}
      {/* Whoever wrote the card owns it (#411); an anonymous card's is the team's. */}
      <span className="flex flex-wrap items-center gap-x-2">
        <span className="text-ink-2">Owner:</span>
        <Person
          name={action.owner ? (nameOf(s.people, action.owner) ?? action.owner) : null}
          avatarUrl={s.people.find((p) => p.username === action.owner)?.avatarUrl ?? null}
        />
        {action.dueDate && <span className="text-ink-2">{dueText(action.dueDate)}</span>}
      </span>
    </div>
  );
}

/** Someone, as on Planning and last retro's action cards (#368, #382): picture and name. */
function Person({
  name,
  avatarUrl,
  size = 24,
  nobody = "The team",
}: {
  name: string | null;
  avatarUrl: string | null;
  size?: number;
  /** What no one is called here. */
  nobody?: string;
}) {
  return (
    <span className="flex items-center gap-1.5">
      {name ? (
        <Avatar name={name} url={avatarUrl} size={size} />
      ) : (
        <span
          aria-hidden="true"
          className="inline-flex shrink-0 items-center justify-center rounded-full bg-muted text-ink-2"
          style={{ width: size, height: size }}
        >
          <Users className="size-3.5" />
        </span>
      )}
      <span className="font-semibold">{name ?? nobody}</span>
    </span>
  );
}

/**
 * A retro card's face (#382), like last retro's action cards: a bold title, the rest under it,
 * and its author's picture and name when authors are shown.
 */
function CardFace({
  card,
  small = false,
  withAuthor = true,
}: {
  card: RetroCard;
  small?: boolean;
  /** False on your own cards: they're yours. */
  withAuthor?: boolean;
}) {
  const { title, rest } = cardTitle(card.text);
  return (
    <div className="flex flex-col gap-1">
      {title && (
        <div className={cn("font-bold leading-snug", small ? "text-sm" : "text-[15px]")}>
          <CardText text={title} />
        </div>
      )}
      {rest && (
        <div className="text-ink-2">
          <CardText text={rest} />
        </div>
      )}
      {card.fact && (
        <span className="inline-block w-fit rounded bg-muted px-1.5 text-[11px] font-semibold text-muted-foreground">
          fact
        </span>
      )}
      {withAuthor && card.author && (
        <span className={cn("mt-0.5 text-xs", small && "text-[11px]")}>
          <Person name={card.author} avatarUrl={card.authorAvatarUrl} size={small ? 20 : 24} />
        </span>
      )}
    </div>
  );
}

/** Write and Preview over a card's box (#343), as for standups. */
function CardWriter({
  value,
  label,
  children,
  writeSignal,
  className,
}: {
  value: string;
  label: string;
  children: ReactNode;
  writeSignal?: number;
  className?: string;
}) {
  const ctx = useCardContext();
  return (
    // The box fills the card (#363): inside the tabs it isn't a flex item of the form any more.
    <div className={cn("min-w-0 flex-1 [&_textarea]:w-full", className)}>
      <WritePreview
        value={cardMarkdown(value)}
        label={label}
        ctx={ctx}
        {...(writeSignal !== undefined && { writeSignal })}
      >
        {children}
      </WritePreview>
    </div>
  );
}

/** What the team decided, in words (#458): whether it acts on the card, not an opinion of it. */
const DECIDED = {
  agree: { button: "Commit", said: "Committed", aria: "Commit to" },
  disagree: { button: "Drop", said: "Dropped", aria: "Drop" },
} as const;

/**
 * The team's decision on a card (#345), or on an action brought forward (#458): a lead presses
 * Commit or Drop, one control of two halves (again to clear); everyone else sees it. Told apart
 * by word and mark, not colour alone.
 */
function Decision({
  what,
  decision,
  lead,
  busy,
  onDecide,
}: {
  /** What's decided, for screen readers. */
  what: string;
  decision: "agree" | "disagree" | null;
  lead: boolean;
  busy: boolean;
  onDecide: (decision: "agree" | "disagree" | null) => void;
}) {
  if (!lead) {
    if (!decision) {
      return <span className="text-xs text-muted-foreground">Not decided yet</span>;
    }
    return (
      <strong
        className={cn(
          "inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs",
          decision === "agree" ? "bg-ok-soft text-ok-ink" : "bg-muted text-ink-2",
        )}
      >
        {decision === "agree" ? <Check aria-hidden="true" className="size-3.5" /> : "✗"}
        {DECIDED[decision].said}
      </strong>
    );
  }
  return (
    <div
      role="group"
      aria-label={`Decide: ${what}`}
      className="inline-flex overflow-hidden rounded-md border border-input bg-card"
    >
      {(["agree", "disagree"] as const).map((d) => {
        const on = decision === d;
        return (
          <button
            key={d}
            type="button"
            aria-pressed={on}
            disabled={busy}
            aria-label={`${DECIDED[d].aria}: ${what}`}
            className={cn(
              "inline-flex min-h-11 min-w-11 items-center gap-1.5 px-3 text-sm font-semibold first:border-r first:border-input",
              on
                ? d === "agree"
                  ? "bg-ok-soft text-ok-ink"
                  : "bg-foreground text-background"
                : "text-foreground hover:bg-muted",
            )}
            onClick={() => onDecide(on ? null : d)}
          >
            {d === "agree" ? (
              <Check aria-hidden="true" className="size-4" />
            ) : (
              <X aria-hidden="true" className="size-4" />
            )}
            {DECIDED[d].button}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The retro a page opens on (#351): the oldest not finished whose sprint is still open (#457),
 * as the API's `waitsFor` has it (a sprint that ended over two weeks ago doesn't count), so the
 * day the next sprint starts nobody lands on the new one while the last one is still to be run;
 * else the closing sprint's, else the newest.
 */
export function retroToOpen(
  retros: readonly Pick<Retro, "id" | "milestone" | "phase">[],
  closing: string | null,
  /** The team's sprints, with their state and due dates, when known. */
  milestones: readonly Pick<Milestone, "id" | "dueDate" | "state">[] | null = null,
  today: string = localToday(),
): string | null {
  const stale = new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const open = (milestones ?? []).filter(
    (m) => m.state === "active" && !(m.dueDate && m.dueDate < stale),
  );
  const due = (r: Pick<Retro, "milestone">) =>
    open.find((m) => m.id === r.milestone.id)?.dueDate ?? "9999";
  const unfinished = retros
    .filter((r) => r.phase !== "done" && open.some((m) => m.id === r.milestone.id))
    .sort((a, b) => due(a).localeCompare(due(b)));
  return (
    unfinished[0]?.id ?? retros.find((r) => r.milestone.id === closing)?.id ?? retros[0]?.id ?? null
  );
}

/** Milestones without a retro yet, the closing sprint first (#351). */
export function startable(
  milestones: readonly Milestone[],
  retros: readonly Pick<Retro, "milestone">[],
  closing: string | null,
): Milestone[] {
  const fresh = milestones.filter((m) => !retros.some((r) => r.milestone.id === m.id));
  const first = fresh.find((m) => m.id === closing);
  return first ? [first, ...fresh.filter((m) => m !== first)] : fresh;
}
