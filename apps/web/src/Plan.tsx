import {
  CommitResultSchema,
  type DueDateMeans,
  isSpike,
  type Milestone,
  MilestonesResponseSchema,
  PLACES,
  type Place,
  type PlanItemInput,
  type PlanLoad,
  type PlanningResponse,
  PlanningResponseSchema,
  type PlanSort,
  type PlanTicket,
  planChanges,
  planChecks,
  planNeedsDates,
  sortLabelChange,
} from "@openrituals/shared";
import { Ellipsis } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit } from "@/components/ui/char-limit";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { GoalCoach, useAssist } from "./Assist.js";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import { cleanParts, GoalPartsEditor, hasPart, LastGoal } from "./GoalParts.js";
import { GuideLink } from "./GuideLink.js";
import { NewSprintButton } from "./NewSprint.js";
import { pageHref, useUrlRequest } from "./nav.js";
import { localToday } from "./Roadmap.js";
import { useCatchUp } from "./sync.js";

/** The milestone to plan: the next one to start, else the one running now. */
export function nextSprint<
  M extends { state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], today: string): M | null {
  const active = milestones.filter((m) => m.state === "active");
  const upcoming = active
    .filter((m) => m.startDate && m.startDate > today)
    .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""));
  return (
    upcoming[0] ??
    active.find((m) => m.startDate && m.dueDate && m.startDate <= today && today <= m.dueDate) ??
    active[0] ??
    null
  );
}

/** Moves an item up (-1) or down (+1) in the list. */
export function move<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (to < 0 || to >= list.length) return [...list];
  const out = [...list];
  [out[index], out[to]] = [out[to] as T, out[index] as T];
  return out;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayMonth = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

/** "16–18 Dec", "24 Dec" or "30 Dec–2 Jan". */
export function rangeText(start: string, end: string) {
  if (start === end) return dayMonth(start);
  if (start.slice(0, 7) === end.slice(0, 7))
    return `${Number(start.slice(8, 10))}–${dayMonth(end)}`;
  return `${dayMonth(start)}–${dayMonth(end)}`;
}

/** "9 working days · exam 16–18 Dec", "7 working days · 3 days a week · leave 24 Dec". */
export function availabilityText(p: Pick<PlanLoad, "availableDays" | "daysPerWeek" | "timeOff">) {
  if (p.availableDays === null) return "no sprint dates";
  const parts = [`${p.availableDays} working day${p.availableDays === 1 ? "" : "s"}`];
  if (p.daysPerWeek < 5) parts.push(`${p.daysPerWeek} day${p.daysPerWeek === 1 ? "" : "s"} a week`);
  for (const t of p.timeOff) {
    const half = t.portion === "am" ? " (morning)" : t.portion === "pm" ? " (afternoon)" : "";
    parts.push(`${t.name.toLowerCase()} ${rangeText(t.startDate, t.endDate)}${half}`);
  }
  return parts.join(" · ");
}

/** Rounded up to a tenth, ignoring float noise (9.3 − 9 is 0.3, not 0.4). */
const upToTenth = (x: number) => Math.ceil(Math.round(x * 1000) / 100) / 10;

/** "7 of 9 d committed (78%) · under the 80% line", or how much to move out when over. */
export function loadText(
  p: Pick<PlanLoad, "availableDays" | "plannedDays" | "load">,
  limit: number,
) {
  if (p.availableDays === null || p.load === null) return `${p.plannedDays} d committed`;
  if (p.load >= 999) return `${p.plannedDays} d committed, no working days`;
  const head = `${p.plannedDays} of ${p.availableDays} d committed (${pct(p.load)})`;
  if (p.load <= limit) return `${head} · under the ${pct(limit)} line`;
  if (p.load > 1) {
    const out = upToTenth(p.plannedDays - p.availableDays);
    return `${head} · over capacity: move ${out} d out`;
  }
  const out = upToTenth(p.plannedDays - p.availableDays * limit);
  return `${head} · over the ${pct(limit)} line: move ${out} d out`;
}

/** "Mon 14 Dec – Fri 8 Jan · 4 weeks · 18 working days after public holidays". */
export function sprintText(
  m: Pick<Milestone, "startDate" | "dueDate">,
  workingDays: number | null,
) {
  if (!m.startDate || !m.dueDate) return "No dates on this milestone";
  const day = (d: string) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const span =
    (Date.parse(`${m.dueDate}T12:00:00Z`) - Date.parse(`${m.startDate}T12:00:00Z`)) / 86_400_000 +
    1;
  const weeks = Math.round(span / 7);
  const parts = [
    `${day(m.startDate)} – ${day(m.dueDate)}`,
    `${weeks} week${weeks === 1 ? "" : "s"}`,
  ];
  if (workingDays !== null) parts.push(`${workingDays} working days after public holidays`);
  return parts.join(" · ");
}

/** Sprint → Plan (#26): goal, capacity, tickets, assignees and dates, order, write to GitLab. */
export function PlanView({ group }: { group: string }) {
  const today = localToday();
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  const [milestone, setMilestone] = useState("");
  const [data, setData] = useState<PlanningResponse | null>(null);
  const [goal, setGoal] = useState("");
  // The goal's parts (#480), as edited; saved trimmed, none empty.
  const [goalParts, setGoalParts] = useState<string[]>([]);
  // The goal field, to bring into view when a suggestion fills it, and what it says (#396).
  const goalRef = useRef<HTMLTextAreaElement>(null);
  const [goalNote, setGoalNote] = useState("");
  const assist = useAssist(group);
  const [items, setItems] = useState<PlanItemInput[]>([]);
  // Issues moved between Unsorted, Backlog and Blocked (#335), saved with the plan.
  const [sorting, setSorting] = useState<PlanSort[]>([]);
  const [overArea, setOverArea] = useState<Place | null>(null);
  // The ticket last taken out, with where it was, to put back as it was (#319).
  const [removed, setRemoved] = useState<{ item: PlanItemInput; index: number } | null>(null);
  const [overBacklog, setOverBacklog] = useState(false);
  const undoRef = useRef<HTMLButtonElement>(null);
  const [lead, setLead] = useState(false);
  // A failure to list milestones replaces the view; a failure to load one plan doesn't.
  const [error, setError] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  // The preview of GitLab changes shows once the lead asks to review them.
  const [reviewing, setReviewing] = useState(false);
  const [results, setResults] = useState<
    { ref: string; ok: boolean; error: string | null }[] | null
  >(null);
  const seq = useRef(0);
  const g = encodeURIComponent(group);

  // A link can ask for a sprint (?milestone=, e.g. from a draft in the Inbox): open it.
  const [wanted, done] = useUrlRequest("milestone", "planning");
  useEffect(() => {
    if (!wanted || !milestones) return;
    if (milestones.some((m) => m.id === wanted)) setMilestone(wanted);
    done();
  }, [wanted, done, milestones]);

  useEffect(() => {
    let live = true;
    // Another team: a catch-up still reading the last one's is dropped.
    listSeq.current++;
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        if (!live) return;
        setMilestones(v.milestones);
        setMilestone(nextSprint(v.milestones, today)?.id ?? "");
      })
      .catch((err: Error) => live && setError(err.message));
    fetchParsed(`/api/v1/team-settings?group=${g}`, (v) =>
      Boolean((v as { editable?: boolean }).editable),
    )
      .then((e) => live && setLead(e))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [g, today]);

  // Catching up with GitLab (#486): the sprints, the one being planned kept, and the plan as
  // it's being edited left alone.
  const listSeq = useRef(0);
  useCatchUp(() => {
    const failed = Boolean(error) && !milestones;
    const n = ++listSeq.current;
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        // A sprint made meanwhile, or another team: this answer is older (#486 review).
        if (n !== listSeq.current) return;
        setMilestones(v.milestones);
        // The first read had failed: open as it would have.
        if (failed) {
          setError(null);
          setMilestone(nextSprint(v.milestones, today)?.id ?? "");
        }
      })
      .catch(() => undefined);
  });

  const accept = useCallback((v: PlanningResponse) => {
    setData(v);
    setGoal(v.goal);
    setGoalParts(v.goalParts);
    setItems(v.items);
    setSorting(v.sorting);
  }, []);

  useEffect(() => {
    if (!milestone) return;
    const n = ++seq.current;
    setData(null);
    setReviewing(false);
    setResults(null);
    setStatus("");
    // A note about another sprint's goal isn't this one's (#396).
    setGoalNote("");
    setPlanError(null);
    const q = new URLSearchParams({ group, milestone, today });
    fetchParsed(`/api/v1/plans?${q}`, (v) => PlanningResponseSchema.parse(v))
      .then((v) => n === seq.current && accept(v))
      .catch((err: Error) => n === seq.current && setPlanError(err.message));
  }, [group, milestone, today, accept]);

  if (error) return <p role="alert">{error}</p>;
  if (!milestones) return <p>Loading milestones…</p>;
  if (!milestones.length) {
    // A new team (#175): its first sprint can be made here.
    return (
      <div className="flex flex-col items-start gap-3 py-6">
        <p>This group has no sprints (milestones) to plan yet.</p>
        {lead && (
          <NewSprintButton
            group={group}
            milestones={milestones}
            onCreated={(m) => {
              listSeq.current++;
              setMilestones([m]);
              setMilestone(m.id);
            }}
          />
        )}
      </div>
    );
  }

  const q = new URLSearchParams({ group, milestone, today });
  const tickets = new Map((data?.candidates ?? []).map((t) => [t.ref, t]));
  // Live: the same checks and preview the server makes, as you edit.
  const checks =
    data &&
    planChecks({
      items,
      tickets,
      people: data.checks.people,
      limit: data.checks.limit,
      hoursPerDay: data.hoursPerDay,
      spikeCapDays: data.checks.spikeCapDays,
      dueDateMeans: data.checks.dueDateMeans,
    });
  const sortLabels = data?.sortLabels ?? null;
  const changes = data ? planChanges(items, tickets, sorting, sortLabels) : [];
  const dirty =
    data !== null &&
    (goal !== data.goal ||
      JSON.stringify(cleanParts(goalParts)) !== JSON.stringify(data.goalParts) ||
      JSON.stringify(items) !== JSON.stringify(data.items) ||
      JSON.stringify(sorting) !== JSON.stringify(data.sorting));

  const save = async () => {
    // Said by the goal only when the goal is what changed (#396).
    const goalChanged =
      goal !== data?.goal ||
      JSON.stringify(cleanParts(goalParts)) !== JSON.stringify(data?.goalParts);
    setBusy(true);
    setStatus("");
    try {
      accept(
        PlanningResponseSchema.parse(
          await send("PUT", `/api/v1/plans?${q}`, {
            goal,
            goalParts: cleanParts(goalParts),
            items,
            sorting,
          }),
        ),
      );
      setStatus("Plan saved. Nothing has been written to GitLab yet.");
      setGoalNote(goalChanged ? "Saved with the plan." : "");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const write = async () => {
    setBusy(true);
    setStatus("");
    try {
      const r = CommitResultSchema.parse(
        await send(
          "POST",
          `/api/v1/plans/commit?${q}`,
          checks?.ok ? {} : { overrideReason: reason },
        ),
      );
      setResults(r.results);
      setStatus(
        r.committed
          ? "Written to GitLab."
          : r.results.every((x) => x.ok)
            ? "Written to GitLab, but the plan changed meanwhile, so it stays a draft."
            : "Some changes couldn't be written; see below.",
      );
    } catch (err) {
      setStatus((err as Error).message);
      setBusy(false);
      return;
    }
    // Reload apart from the write, so a failed reload never hides that the write worked.
    const n = ++seq.current;
    try {
      const v = await fetchParsed(`/api/v1/plans?${q}`, (x) => PlanningResponseSchema.parse(x));
      if (n === seq.current) accept(v);
    } catch {
      if (n === seq.current) {
        setPlanError("Written, but the plan couldn't be reloaded; refresh the page");
      }
    } finally {
      setBusy(false);
    }
  };

  const update = (ref: string, patch: Partial<PlanItemInput>) =>
    setItems(items.map((i) => (i.ref === ref ? { ...i, ...patch } : i)));
  /** Takes a ticket out of the plan by its ref (#319), keeping it to undo; found or not. */
  const takeOut = (ref: string) => {
    const index = items.findIndex((i) => i.ref === ref);
    const item = items[index];
    if (!item) return;
    setItems(items.filter((i) => i.ref !== ref));
    setRemoved({ item, index });
    // Focus somewhere that stays: the undo (#319).
    requestAnimationFrame(() => undoRef.current?.focus());
  };
  const undoTakeOut = () => {
    if (!removed) return;
    const next = items.filter((i) => i.ref !== removed.item.ref);
    next.splice(Math.min(removed.index, next.length), 0, removed.item);
    setItems(next);
    setRemoved(null);
  };
  /**
   * A drop on someone's column (#319): a ticket shared by several moves only from the column it
   * was dragged from, and nothing changes if they already have it.
   */
  const dropOn = (data: string, username: string | null) => {
    const [ref = "", from = ""] = data.split("\n");
    const item = items.find((i) => i.ref === ref);
    if (!item) return assign(ref, username);
    const next = droppedAssignees(item.assignees, from, username);
    if (next) update(ref, { assignees: next });
  };
  /** Plans a ticket for someone (or nobody), adding it to the plan if needed. */
  const assign = (ref: string, username: string | null) => {
    const assignees = username ? [username] : [];
    if (items.some((i) => i.ref === ref)) return update(ref, { assignees });
    const t = tickets.get(ref);
    if (!t) return;
    setItems([
      ...items,
      { ref, assignees, startDate: t.startDate, dueDate: t.dueDate, dropFirst: false },
    ]);
  };

  const planned = new Set(items.map((i) => i.ref));
  /** Where a ticket is now (#335): as sorted here, else where its labels put it. */
  const placeNow = (t: PlanTicket): Place => sorting.find((x) => x.ref === t.ref)?.to ?? t.place;
  /** Sorts a ticket (#335), taking it out of the plan if it was in it. */
  const setSort = (ref: string, to: Place) => {
    const t = tickets.get(ref);
    if (!t || !sortLabels) return;
    // A move GitLab's labels can't show (no blocked label, say) isn't made, so none looks done.
    const change = sortLabelChange(t.labels, to, sortLabels);
    if (t.place !== to && !change.add.length && !change.remove.length) {
      setStatus(`${ref} can't be moved there: no label says so. Check Settings → Sprints.`);
      return;
    }
    if (planned.has(ref)) takeOut(ref);
    const next = sorting.filter((x) => x.ref !== ref);
    if (t.place !== to) next.push({ ref, to });
    setSorting(next);
  };
  /** A sorting area as a drop target (#335). */
  const dropArea = (to: Place) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!lead) return;
      e.preventDefault();
      e.stopPropagation();
      setOverArea(to);
      // Inside the Backlog, but not it: its own highlight goes.
      setOverBacklog(false);
    },
    onDragLeave: (e: React.DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverArea(null);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setOverArea(null);
      setOverBacklog(false);
      const [ref = ""] = e.dataTransfer.getData("text/plain").split("\n");
      if (lead && ref) setSort(ref, to);
    },
  });
  // Ready first (#239): marked ready in refinement, then estimated but not marked, then the
  // ones with no estimate (folded away). With sorting (#335), only what's in the backlog;
  // unsorted and blocked issues have their own areas.
  const open = (data?.candidates ?? []).filter((t) => !planned.has(t.ref));
  const unsorted = sortLabels ? open.filter((t) => placeNow(t) === "unsorted") : [];
  const blocked = sortLabels ? open.filter((t) => placeNow(t) === "blocked") : [];
  const inBacklog = sortLabels ? open.filter((t) => placeNow(t) === "backlog") : open;
  const ready = inBacklog.filter((t) => t.ready);
  const notReady = inBacklog.filter((t) => !t.ready && t.remaining > 0);
  const unrefined = inBacklog.filter((t) => !t.ready && !t.remaining);
  const days = (sec: number) => Math.round((sec / 3600 / (data?.hoursPerDay ?? 8)) * 10) / 10;
  const backlogCard = (t: PlanTicket) => (
    <BacklogCard
      key={t.ref}
      t={t}
      est={t.remaining ? `${days(t.remaining)} d` : "no estimate"}
      people={people}
      lead={lead}
      place={placeNow(t)}
      onMove={sortLabels ? (to) => setSort(t.ref, to) : undefined}
      onAssign={(u) => {
        assign(t.ref, u);
        requestAnimationFrame(() => document.getElementById(colHeadId(u))?.focus());
      }}
    />
  );
  const nameOf = (u: string) => data?.checks.people.find((p) => p.username === u)?.name ?? u;
  // Steps done so far, for the progress row.
  const steps = checks
    ? [
        { label: "Goal", done: goal.trim() !== "" },
        { label: "Pick tickets", done: items.length > 0 },
        {
          label: checks.dueDateMeans === "finished" ? "Assign" : "Assign & dates",
          done: items.length > 0 && !checks.undated.length && !checks.unassigned.length,
        },
        { label: "Drop order", done: items.length > 0 && checks.noDropFirst.length === 0 },
        { label: "Write to GitLab", done: data?.status === "committed" && changes.length === 0 },
      ]
    : [];
  const current = steps.findIndex((x) => !x.done);
  const people = data?.checks.people ?? [];
  const cards = [
    ...people.map((p) => ({ key: p.username, person: p as PlanLoad | null })),
    { key: "", person: null },
  ];

  return (
    <section aria-labelledby="plan-h" className="flex flex-col gap-4 py-6">
      <div
        className="flex min-w-0 flex-col gap-1 [&_label]:text-sm [&_input]:h-11 [&_input]:w-full [&_input]:min-w-0 [&_input]:rounded-md [&_input]:border [&_input]:border-input [&_input]:bg-card [&_input]:px-2 [&_input]:text-sm [&_select]:h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-3"
        style={{ maxWidth: 320 }}
      >
        <label htmlFor="plan-milestone">Milestone to plan</label>
        <select
          id="plan-milestone"
          value={milestone}
          onChange={(e) => setMilestone(e.target.value)}
          style={{ minHeight: 44 }}
        >
          {milestones.map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}
              {m.startDate ? ` (${m.startDate} → ${m.dueDate ?? "?"})` : ""}
            </option>
          ))}
        </select>
      </div>
      {lead && milestones && (
        <div>
          <NewSprintButton
            group={group}
            milestones={milestones}
            onCreated={(m) => {
              listSeq.current++;
              setMilestones([m, ...milestones.filter((x) => x.id !== m.id)]);
              setMilestone(m.id);
            }}
          />
        </div>
      )}
      <h3 id="plan-h" className="text-2xl font-bold">
        {data ? `Plan ${data.milestone.title}` : "Plan a sprint"}
      </h3>
      <GuideLink ritual="planning" />
      {planError && <p role="alert">{planError}</p>}
      {!data && !planError && <p>Loading the plan…</p>}
      {data && checks && (
        <>
          <p className="text-sm text-muted-foreground">
            {sprintText(data.milestone, data.workingDays)}
          </p>
          <ol className="flex flex-wrap gap-2" aria-label="Steps">
            {steps.map((x, i) => (
              <li
                key={x.label}
                className={cn(
                  "inline-flex min-h-9 items-center gap-2 rounded-full border py-1 pr-3 pl-1 text-sm",
                  x.done
                    ? "border-border bg-card text-ink-2"
                    : i === current
                      ? "border-primary bg-accent font-semibold text-accent-foreground"
                      : "border-dashed border-line-strong text-muted-foreground",
                )}
                aria-current={i === current ? "step" : undefined}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-grid size-[26px] place-items-center rounded-full text-[13px]",
                    x.done
                      ? "bg-ok text-background"
                      : i === current
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-ink-2",
                  )}
                >
                  {x.done ? "✓" : i + 1}
                </span>
                {x.label}
                {x.done && <span className="sr-only"> (done)</span>}
              </li>
            ))}
          </ol>
          {data.status === "committed" && (
            <p className="rounded-lg bg-primary-soft px-3 py-2.5 text-sm text-accent-foreground">
              Written to GitLab {data.committedAt?.slice(0, 10)}
              {data.overrideReason ? `, going ahead because: ${data.overrideReason}` : ""}. Changes
              from here are a new draft.
            </p>
          )}
          {!lead && (
            <p className="text-sm text-muted-foreground">
              Only Maintainers and Owners can change the plan.
            </p>
          )}
          {/* The last sprint is closed at its Review (#415); only what's left there is said. */}
          {data.lastSprint &&
            data.lastSprint.undecided.length + data.lastSprint.pending.length > 0 && (
              <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn-ink">
                {data.lastSprint.undecided.length + data.lastSprint.pending.length === 1
                  ? "1 ticket"
                  : `${data.lastSprint.undecided.length + data.lastSprint.pending.length} tickets`}{" "}
                in {data.lastSprint.milestone.title}{" "}
                {data.lastSprint.undecided.length && data.lastSprint.pending.length
                  ? "still need a decision, or one carried out in GitLab"
                  : data.lastSprint.undecided.length
                    ? "still open with no decision"
                    : "decided but not carried out in GitLab yet"}
                .{" "}
                <a
                  href={pageHref("review", group, { milestone: data.lastSprint.milestone.id })}
                  className="inline-flex min-h-11 items-center font-semibold text-warn-ink underline"
                >
                  Close {data.lastSprint.milestone.title} at its Review
                </a>
              </p>
            )}
          {/* How the last sprint's goal went, part by part (#480): the new one starts from it. */}
          {data.lastSprint && (
            <LastGoal
              last={data.lastSprint}
              parts={cleanParts(goalParts)}
              canEdit={lead}
              onCarry={(part) => {
                // Kept as they are, empty boxes being written in too (#480 review).
                setGoalParts((was) => (hasPart(was, part) ? was : [...was, part]));
                setGoalNote(`Added "${part}" to this sprint's parts. Save the plan to keep it.`);
              }}
            />
          )}
          <div className="flex max-w-[720px] flex-col gap-1 [&_label]:font-semibold">
            <label htmlFor="plan-goal">Sprint goal</label>
            {/* Wraps and grows with its sentence (#396); Enter saves, Shift+Enter a new line. */}
            <textarea
              id="plan-goal"
              ref={goalRef}
              rows={2}
              maxLength={1000}
              value={goal}
              disabled={!lead}
              // While it saves: the answer replaces the goal, so nothing typed then is lost.
              readOnly={busy}
              placeholder="What this sprint is for, in a sentence"
              aria-describedby={`plan-goal-help plan-goal-note plan-goal-count`}
              className="field-sizing-content min-h-16 w-full resize-y rounded-md border border-input bg-card px-3 py-2 leading-snug"
              onChange={(e) => {
                setGoal(e.target.value);
                setGoalNote("");
              }}
              onKeyDown={(e) => {
                // Not the Enter that confirms an input method's text (Safari sends keyCode 229).
                if (
                  e.key !== "Enter" ||
                  e.shiftKey ||
                  e.nativeEvent.isComposing ||
                  e.nativeEvent.keyCode === 229
                ) {
                  return;
                }
                e.preventDefault();
                if (busy) return;
                if (dirty) void save();
                else setGoalNote("Nothing new to save.");
              }}
              data-full={goal.length >= 1000 || undefined}
            />
            <CharLimit id="plan-goal-count" length={goal.length} max={1000} />
            <p id="plan-goal-note" aria-live="polite" className="text-sm font-medium text-ink-2">
              {goalNote}
            </p>
            {/* For teams new to it (#225): what makes a good one, in a line. */}
            <p id="plan-goal-help" className="text-sm text-muted-foreground">
              One objective the team can meet this sprint: an outcome, not a list of tickets ("Our
              focus is …, and we'll know when …"). Tickets can be traded and it still holds.
            </p>
            <GoalPartsEditor
              parts={goalParts}
              disabled={!lead || busy}
              onChange={(p) => {
                setGoalParts(p);
                setGoalNote("");
              }}
            />
          </div>
          {assist?.available && assist.planning && (
            <GoalCoach
              // Answers belong to a sprint: a new one starts afresh.
              key={milestone}
              group={group}
              milestone={milestone}
              today={today}
              goal={goal}
              items={items.map((i) => ({ ref: i.ref, assignees: i.assignees }))}
              canEdit={lead}
              model={assist.model}
              onUse={(g) => {
                // Filled in where it's seen (#396): the field is above the suggestions.
                setGoal(g);
                setGoalNote(
                  g === goal
                    ? "That's the goal already."
                    : "Filled in from the suggestion. Press Enter or Save plan to keep it.",
                );
                goalRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
                goalRef.current?.focus({ preventScroll: true });
              }}
            />
          )}

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(260px,320px)_1fr]">
            <div className="flex flex-col gap-4">
              {sortLabels && (
                // Open issues nobody has sorted yet (#335): into the backlog on purpose.
                <section
                  aria-labelledby="plan-unsorted-h"
                  className={cn(
                    "rounded-xl border border-border bg-card p-3",
                    overArea === "unsorted" &&
                      "border-dashed border-primary ring-2 ring-primary/40",
                  )}
                  {...dropArea("unsorted")}
                >
                  <h4 id="plan-unsorted-h" className="mb-1 font-bold">
                    Unsorted{" "}
                    <span className="text-sm font-normal text-muted-foreground">
                      ({unsorted.length})
                    </span>
                  </h4>
                  <p className="mb-2 text-sm text-muted-foreground">
                    Open issues nobody has sorted yet. Drag one into the backlog (or Blocked), or
                    straight onto someone.
                  </p>
                  {unsorted.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Everything is sorted.</p>
                  ) : (
                    <ul className="flex flex-col gap-2">{unsorted.map(backlogCard)}</ul>
                  )}
                </section>
              )}
              <section
                className={cn(
                  "rounded-xl border border-border bg-card p-3 [&_h4]:mb-2 [&_h4]:font-bold",
                  overBacklog && "border-dashed border-primary ring-2 ring-primary/40",
                )}
                aria-labelledby="plan-ready-h"
                // A planned ticket dragged back here leaves the plan (#319), with an undo.
                onDragOver={(e) => {
                  if (!lead) return;
                  e.preventDefault();
                  setOverBacklog(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    setOverBacklog(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setOverBacklog(false);
                  const [ref = ""] = e.dataTransfer.getData("text/plain").split("\n");
                  if (!lead || !ref) return;
                  // With sorting (#335), dropped here is in the backlog; otherwise out of the plan.
                  if (sortLabels) setSort(ref, "backlog");
                  else if (planned.has(ref)) takeOut(ref);
                }}
              >
                {sortLabels && <h3 className="mb-2 text-base font-bold">Backlog</h3>}
                <h4 id="plan-ready-h">
                  Ready{" "}
                  <span className="text-sm text-muted-foreground">marked ready in refinement</span>
                </h4>
                {overBacklog && (
                  <p className="mb-2 text-sm font-semibold text-primary">
                    {sortLabels ? "Drop here to put it in the backlog" : "Drop here to take it out"}
                  </p>
                )}
                {removed && (
                  <p aria-live="polite" className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                    Took {removed.item.ref} out of the plan.
                    <Button
                      ref={undoRef}
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={undoTakeOut}
                    >
                      Undo
                    </Button>
                  </p>
                )}
                {data.backlogTruncated && (
                  <p className="text-sm text-muted-foreground">
                    The backlog has more open tickets than are listed; planned ones always show.
                  </p>
                )}
                {ready.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    {notReady.length || unrefined.length
                      ? "None marked ready yet: mark them in the sprint session's backlog refinement."
                      : unsorted.length || blocked.length
                        ? "Nothing in the backlog yet: sort some issues into it."
                        : "Nothing left to plan."}
                  </p>
                )}
                <ul className="mt-2 flex flex-col gap-2">
                  {ready.map((t) => (
                    <BacklogCard
                      key={t.ref}
                      t={t}
                      est={t.remaining ? `${days(t.remaining)} d` : "no estimate"}
                      people={people}
                      lead={lead}
                      place={placeNow(t)}
                      onMove={sortLabels ? (to) => setSort(t.ref, to) : undefined}
                      onAssign={(u) => {
                        assign(t.ref, u);
                        // The card leaves the backlog: focus goes where it went (#333).
                        requestAnimationFrame(() => document.getElementById(colHeadId(u))?.focus());
                      }}
                    />
                  ))}
                </ul>
                {notReady.length > 0 && (
                  <>
                    <h5 className="mt-4 mb-1 font-semibold" id="plan-notready-h">
                      Not ready{" "}
                      <span className="text-sm font-normal text-muted-foreground">
                        estimated, not marked ready
                      </span>
                    </h5>
                    <ul className="flex flex-col gap-2" aria-labelledby="plan-notready-h">
                      {notReady.map((t) => (
                        <BacklogCard
                          key={t.ref}
                          t={t}
                          est={`${days(t.remaining)} d`}
                          people={people}
                          lead={lead}
                          place={placeNow(t)}
                          onMove={sortLabels ? (to) => setSort(t.ref, to) : undefined}
                          onAssign={(u) => {
                            assign(t.ref, u);
                            // The card leaves the backlog: focus goes where it went (#333).
                            requestAnimationFrame(() =>
                              document.getElementById(colHeadId(u))?.focus(),
                            );
                          }}
                        />
                      ))}
                    </ul>
                  </>
                )}
                {lead && (
                  <p className="text-sm text-muted-foreground">
                    Drag a ticket onto a person to assign it.
                  </p>
                )}
                {unrefined.length > 0 && (
                  <details className="mt-3 [&_summary]:flex [&_summary]:min-h-11 [&_summary]:cursor-pointer [&_summary]:items-center">
                    <summary className="group">
                      <span
                        aria-hidden="true"
                        className="mr-1.5 inline-block transition-transform [[open]>summary_&]:rotate-90"
                      >
                        ▸
                      </span>
                      Not ready, no estimate ({unrefined.length})
                    </summary>
                    <ul className="mt-2 flex flex-col gap-2">
                      {unrefined.map((t) => (
                        <BacklogCard
                          key={t.ref}
                          t={t}
                          est="no estimate"
                          people={people}
                          lead={lead}
                          place={placeNow(t)}
                          onMove={sortLabels ? (to) => setSort(t.ref, to) : undefined}
                          onAssign={(u) => {
                            assign(t.ref, u);
                            // The card leaves the backlog: focus goes where it went (#333).
                            requestAnimationFrame(() =>
                              document.getElementById(colHeadId(u))?.focus(),
                            );
                          }}
                        />
                      ))}
                    </ul>
                  </details>
                )}
                {sortLabels && (
                  // Parked: can't move until something outside changes (#335).
                  <section
                    aria-labelledby="plan-blocked-h"
                    className={cn(
                      "mt-3 rounded-lg border border-dashed border-warn p-2.5",
                      overArea === "blocked" && "border-primary ring-2 ring-primary/40",
                    )}
                    {...dropArea("blocked")}
                  >
                    <h4 id="plan-blocked-h" className="mb-1 font-bold">
                      Blocked{" "}
                      <span className="text-sm font-normal text-muted-foreground">
                        ({blocked.length})
                      </span>
                    </h4>
                    {blocked.length === 0 ? (
                      <p className="text-sm text-muted-foreground">
                        Drop an issue here to mark it blocked
                        {sortLabels.blocked ? ` (${sortLabels.blocked})` : ""}.
                      </p>
                    ) : (
                      <ul className="flex flex-col gap-2">{blocked.map(backlogCard)}</ul>
                    )}
                  </section>
                )}
              </section>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(280px,1fr))] gap-4">
              {cards.map(({ key, person }) => {
                const inTeam = (u: string) => people.some((p) => p.username === u);
                // Tickets with nobody in the team on them go in the last column, so none is lost.
                const mine = items.filter((i) =>
                  person ? i.assignees.includes(person.username) : !i.assignees.some(inTeam),
                );
                if (!person && mine.length === 0) return null;
                const load = person && checks.people.find((x) => x.username === person.username);
                return (
                  <section
                    key={key || "nobody"}
                    className="rounded-xl border border-border bg-card p-3"
                    aria-label={person ? person.name : "Not assigned to anyone in the team"}
                    onDragOver={(e) => lead && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const data = e.dataTransfer.getData("text/plain");
                      if (lead && data) dropOn(data, person?.username ?? null);
                    }}
                  >
                    <div className="flex items-center gap-2.5">
                      <Avatar
                        name={person?.name ?? "?"}
                        url={person?.avatarUrl ?? null}
                        size={36}
                      />
                      <div>
                        {/* Where focus goes after the menu moves a ticket here (#319). */}
                        <strong id={colHeadId(person?.username ?? null)} tabIndex={-1}>
                          {person ? person.name : "Not assigned to anyone in the team"}
                        </strong>
                        {person && (
                          <span className="block text-[13px] text-muted-foreground">
                            {availabilityText(person)}
                          </span>
                        )}
                      </div>
                    </div>
                    {load && (
                      <>
                        <LoadBar load={load.load} limit={checks.limit} />
                        <p
                          className={cn(
                            "mt-1 mb-2 text-[13px]",
                            load.over ? "font-bold text-warn-ink" : "text-muted-foreground",
                          )}
                        >
                          {loadText(load, checks.limit)}
                        </p>
                      </>
                    )}
                    <ul className="mt-2 flex flex-col gap-2">
                      {mine.map((item) => {
                        const t = tickets.get(item.ref);
                        const lastOfMine =
                          person &&
                          items.filter((i) => i.assignees.includes(person.username)).at(-1)?.ref ===
                            item.ref;
                        return (
                          <PlannedCard
                            key={item.ref}
                            item={item}
                            ticket={t}
                            est={t?.remaining ? `${days(t.remaining)} d` : "no estimate"}
                            spikeCap={data.checks.spikeCapDays}
                            overCap={checks.spikesOverCap.includes(item.ref)}
                            dueDateMeans={checks.dueDateMeans}
                            suggestDropFirst={Boolean(lastOfMine)}
                            people={people}
                            lead={lead}
                            onChange={(patch) => update(item.ref, patch)}
                            from={person?.username ?? ""}
                            onAssign={(u) => {
                              assign(item.ref, u);
                              requestAnimationFrame(() =>
                                document.getElementById(colHeadId(u))?.focus(),
                              );
                            }}
                            onRemove={() => takeOut(item.ref)}
                          />
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          </div>

          <section
            className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 [&_h4]:text-[15px] [&_h4]:font-bold [&_legend]:text-[15px] [&_legend]:font-bold"
            aria-labelledby="plan-order-h"
          >
            <h4 id="plan-order-h">Drop order</h4>
            <p className="text-sm text-muted-foreground">
              Most important first. If the sprint runs short, tickets marked "drop first" go, then
              the last ones here.
            </p>
            {items.length === 0 && (
              <p className="text-sm text-muted-foreground">Plan some tickets first.</p>
            )}
            <ol className="flex flex-col">
              {items.map((item, index) => (
                <PlanRow
                  key={item.ref}
                  item={item}
                  ticket={tickets.get(item.ref)}
                  people={data.checks.people}
                  first={index === 0}
                  last={index === items.length - 1}
                  lead={lead}
                  onMove={(by) => setItems(move(items, index, by))}
                />
              ))}
            </ol>
          </section>

          <section
            className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 [&_h4]:text-[15px] [&_h4]:font-bold [&_legend]:text-[15px] [&_legend]:font-bold"
            aria-labelledby="plan-write-h"
          >
            <h4 id="plan-write-h">Before closing planning</h4>
            <ul className="mb-3 flex flex-col">
              <Check ok={goal.trim() !== ""} text="Sprint goal set" />
              <Check
                ok={checks.noAvailability.length === 0}
                text={
                  checks.noAvailability.length === 0
                    ? "Availability entered for everyone"
                    : `No working pattern entered for ${checks.noAvailability.map(nameOf).join(", ")}`
                }
              />
              {checks.people.some((p) => p.over) ? (
                checks.people
                  .filter((p) => p.over)
                  .map((p) => (
                    <Check
                      key={p.username}
                      ok={false}
                      text={
                        (p.load ?? 0) > 1
                          ? `${p.name} over capacity`
                          : `${p.name} over the ${pct(checks.limit)} line`
                      }
                    />
                  ))
              ) : (
                <Check ok text={`Everyone under the ${pct(checks.limit)} line`} />
              )}
              <Check
                ok={checks.undated.length === 0}
                text={
                  checks.dueDateMeans === "finished"
                    ? checks.undated.length === 0
                      ? "Every started ticket has a start date"
                      : `${checks.undated.length} started ticket${checks.undated.length === 1 ? "" : "s"} without a start date`
                    : checks.undated.length === 0
                      ? "Every planned ticket has dates"
                      : `${checks.undated.length} ticket${checks.undated.length === 1 ? "" : "s"} without dates`
                }
              />
              {checks.noDropFirst.map((u) => (
                <Check key={u} ok={false} text={`${nameOf(u)} has no "drop first" ticket yet`} />
              ))}
              {checks.spikesOverCap.length > 0 && (
                <Check
                  ok={false}
                  text={`Spikes over the ${checks.spikeCapDays} d cap: ${checks.spikesOverCap.join(", ")}`}
                />
              )}
              {checks.unassigned.length > 0 && (
                <Check ok={false} text={`Unassigned: ${checks.unassigned.join(", ")}`} />
              )}
              {checks.unestimated.length > 0 && (
                <Check ok={false} text={`No estimate: ${checks.unestimated.join(", ")}`} />
              )}
            </ul>
            {lead && !checks.ok && (
              <div className="flex flex-col gap-1 [&_label]:text-sm [&_label]:font-semibold [&_textarea]:min-h-16 [&_textarea]:rounded-md [&_textarea]:border [&_textarea]:border-input [&_textarea]:bg-card [&_textarea]:p-2 [&_textarea]:text-sm">
                <label htmlFor="plan-reason">Why go ahead anyway? (needed to write)</label>
                <textarea
                  id="plan-reason"
                  rows={2}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  aria-describedby="plan-reason-count"
                  data-full={reason.length >= 500 || undefined}
                />
                <CharLimit id="plan-reason-count" length={reason.length} max={500} />
              </div>
            )}
            {reviewing && (
              <>
                <h5 className="mt-3 mb-1.5 text-sm font-bold">What would change in GitLab</h5>
                {changes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nothing: GitLab already matches the plan.
                  </p>
                ) : (
                  <div className="relative overflow-x-auto rounded-xl border border-border bg-card">
                    <table className="w-full border-collapse text-sm [&_td]:border-b [&_td]:border-line-soft [&_td]:px-3 [&_td]:py-2.5 [&_td]:text-left [&_td]:align-top [&_th]:border-b [&_th]:border-line-soft [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:align-top [&_thead_th]:text-xs [&_thead_th]:font-semibold [&_thead_th]:text-muted-foreground">
                      <thead>
                        <tr>
                          <th scope="col">Ticket</th>
                          <th scope="col">Change</th>
                          <th scope="col">From</th>
                          <th scope="col">To</th>
                        </tr>
                      </thead>
                      <tbody>
                        {changes.map((c) => (
                          <tr key={`${c.ref}:${c.kind}`}>
                            <th scope="row">
                              {c.ref}
                              <span className="block font-normal text-muted-foreground">
                                {c.title}
                              </span>
                            </th>
                            <td>{CHANGE_NAME[c.kind]}</td>
                            <td>{c.from}</td>
                            <td>{c.to}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
            {lead && (
              // On phones the write row stays on screen above the tab bar, buttons full width.
              <div className="flex flex-wrap items-center gap-3 max-sm:sticky max-sm:bottom-[76px] max-sm:z-[2] max-sm:-mx-4 max-sm:border-t max-sm:border-border max-sm:bg-card max-sm:px-4 max-sm:py-2.5 max-sm:[&_button]:flex-1 [&_button]:min-h-11 [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button]:px-5 [&_button]:font-semibold [&_button:disabled]:opacity-50">
                <button type="button" onClick={save} disabled={busy || !dirty}>
                  Save plan
                </button>
                {!reviewing ? (
                  <button
                    type="button"
                    className="!border-primary !bg-primary !text-primary-foreground"
                    onClick={() => setReviewing(true)}
                    disabled={busy || changes.length === 0}
                  >
                    Review {changes.length} change{changes.length === 1 ? "" : "s"}, then write to
                    GitLab
                  </button>
                ) : (
                  <button
                    type="button"
                    className="!border-primary !bg-primary !text-primary-foreground"
                    onClick={write}
                    disabled={
                      busy ||
                      dirty ||
                      !data.canWrite ||
                      changes.length === 0 ||
                      (!checks.ok && !reason.trim())
                    }
                  >
                    Write {changes.length} change{changes.length === 1 ? "" : "s"} to GitLab
                  </button>
                )}
                <span aria-live="polite" className="text-sm text-muted-foreground">
                  {status}
                  {dirty && !status && reviewing ? "Save the plan before writing it." : ""}
                  {!data.canWrite
                    ? " Writing needs OpenRituals to have write access to GitLab."
                    : ""}
                </span>
              </div>
            )}
            {results && (
              <ul className="list-disc pl-5 text-sm">
                {results.map((r) => (
                  <li key={r.ref}>
                    {r.ref}: {r.ok ? "written" : `not written (${r.error})`}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}

const CHANGE_NAME = {
  add: "Add to sprint",
  remove: "Take out of sprint",
  assignee: "Assignee",
  dates: "Dates",
  label: "Sorted (labels)",
} as const;

/** Planned work against available days, with a mark at the limit. */
function LoadBar({ load, limit }: { load: number | null; limit: number }) {
  if (load === null)
    return <span className="relative block h-3 rounded-md bg-muted" aria-hidden="true" />;
  // The bar shows up to 150%; the limit mark sits at its share of that.
  const scale = 1.5;
  return (
    <span className="relative block h-3 rounded-md bg-muted" aria-hidden="true">
      <span
        className={cn(
          "block h-full rounded-md",
          load > limit
            ? "bg-[repeating-linear-gradient(135deg,var(--over-a)_0_6px,var(--over-b)_6px_12px)]"
            : "bg-primary",
        )}
        style={{ width: `${Math.min(100, (load / scale) * 100)}%` }}
      />
      <span
        className="absolute -top-[3px] -bottom-[3px] w-0.5 bg-foreground"
        style={{ left: `${(limit / scale) * 100}%` }}
      />
    </span>
  );
}

function Check({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className={cn("flex gap-2 py-1", ok ? "text-ok" : "font-semibold text-warn-ink")}>
      <span aria-hidden="true">{ok ? "✓" : "!"}</span>
      <span className="sr-only">{ok ? "Done: " : "To fix: "}</span>
      {text}
    </li>
  );
}

/**
 * A planned ticket's assignees once dropped on someone's column (#319), or null for no change.
 * A ticket shared by several moves only the share of the column it was dragged from; dropping
 * it where it already is changes nothing. Dropped on nobody's column, a shared ticket stays.
 */
export function droppedAssignees(
  assignees: readonly string[],
  from: string,
  to: string | null,
): string[] | null {
  if (to !== null && assignees.includes(to)) return null;
  if (assignees.length <= 1) return to ? [to] : [];
  if (to === null) return null;
  const rest = assignees.filter((u) => u !== from);
  return [...rest, to];
}

/**
 * A ticket reference that fits (#324): the group path shortens with an ellipsis, the `#123` always
 * shows; the whole reference is read out and shown on hover.
 */
function RefLabel({ value, className }: { value: string; className?: string }) {
  const cut = value.lastIndexOf("#");
  const path = cut > 0 ? value.slice(0, cut) : value;
  const number = cut > 0 ? value.slice(cut) : "";
  return (
    <span className={cn("flex min-w-0", className)} title={value}>
      <span className="sr-only">{value}</span>
      <span aria-hidden="true" className="truncate">
        {path}
      </span>
      <span aria-hidden="true" className="shrink-0">
        {number}
      </span>
    </span>
  );
}

/** How the sorting areas are named (#335). */
const PLACE_LABEL: Record<Place, string> = {
  unsorted: "Unsorted",
  backlog: "Backlog",
  blocked: "Blocked",
};

/** The id of a person's column name, to move focus to (#319). */
const colHeadId = (username: string | null) => `plan-col-${username ?? "nobody"}`;

/** A backlog ticket: drag it onto a person, or pick one from its menu. */
function BacklogCard({
  t,
  est,
  people,
  lead,
  onAssign,
  place,
  onMove,
}: {
  t: PlanTicket;
  est: string;
  people: readonly { username: string; name: string }[];
  lead: boolean;
  onAssign: (username: string | null) => void;
  /** Where it is (#335), and moving it between Unsorted, Backlog and Blocked when sorting. */
  place: Place;
  onMove: ((to: Place) => void) | undefined;
}) {
  return (
    <li
      className={cn(
        "flex flex-col gap-1 rounded-[10px] border border-input bg-card p-2.5 text-sm",
        lead && "cursor-grab",
      )}
      draggable={lead}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", t.ref)}
    >
      <div className="flex items-center gap-2 text-[13px]">
        <span className="flex min-w-0 text-sm text-muted-foreground">
          <RefLabel value={t.ref} />
          <span className="shrink-0 whitespace-nowrap">&nbsp;· {t.type}</span>
        </span>
        <span className="ml-auto shrink-0 font-semibold whitespace-nowrap">{est}</span>
        {/* Drag it onto someone, or plan it from here without dragging (#333). */}
        {lead && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="-my-2 size-11 shrink-0">
                <Ellipsis aria-hidden="true" />
                <span className="sr-only">Plan {t.ref}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Plan for</DropdownMenuLabel>
              {people.map((p) => (
                <DropdownMenuItem
                  key={p.username}
                  className="min-h-11"
                  onSelect={() => onAssign(p.username)}
                >
                  {p.name}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem className="min-h-11" onSelect={() => onAssign(null)}>
                Nobody yet
              </DropdownMenuItem>
              {onMove && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Move to</DropdownMenuLabel>
                  {PLACES.filter((x) => x !== place).map((x) => (
                    <DropdownMenuItem key={x} className="min-h-11" onSelect={() => onMove(x)}>
                      {PLACE_LABEL[x]}
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <a
        href={t.webUrl}
        target="_blank"
        rel="noreferrer noopener"
        className="flex min-h-11 items-center text-primary underline underline-offset-2"
      >
        {t.title}
      </a>
      <div className="flex flex-wrap gap-1">
        {t.ready ? (
          <span className="rounded-full bg-ok-soft px-2 py-0.5 text-xs font-semibold text-ok-ink">
            Ready
          </span>
        ) : (
          <span className="rounded-full bg-warn-soft px-2 py-0.5 text-xs font-semibold text-warn-ink">
            Not ready
          </span>
        )}
        {t.carryOver && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-ink-2">
            Carry-over
          </span>
        )}
        {t.inSprint && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-ink-2">
            In this sprint
          </span>
        )}
      </div>
    </li>
  );
}

/**
 * A planned ticket in someone's column: badges, dates, drop-first mark. A lead drags it to
 * someone else or back to the backlog (#319); its menu does the same without dragging.
 */
function PlannedCard({
  item,
  ticket,
  est,
  spikeCap,
  overCap,
  dueDateMeans,
  suggestDropFirst,
  people,
  lead,
  onChange,
  onAssign,
  onRemove,
  from,
}: {
  item: PlanItemInput;
  ticket: PlanTicket | undefined;
  est: string;
  spikeCap: number | null;
  overCap: boolean;
  /** Where it means finished (#533), a plan sets no due date. */
  dueDateMeans: DueDateMeans;
  suggestDropFirst: boolean;
  people: readonly { username: string; name: string }[];
  lead: boolean;
  onChange: (patch: Partial<PlanItemInput>) => void;
  onAssign: (username: string | null) => void;
  onRemove: () => void;
  /** The column it's shown in, so dragging a shared ticket moves only this person's share. */
  from: string;
}) {
  const id = useId();
  const undated = planNeedsDates(item, ticket, dueDateMeans);
  // One already there (set in GitLab) still shows, so it can be seen and cleared.
  const showDue = dueDateMeans === "plan" || item.dueDate !== null;
  // Not draggable while the pointer is over a field inside, so dates can be clicked into and
  // selected (#319; Firefox won't otherwise).
  const [grab, setGrab] = useState(true);
  const outside = item.assignees.some((u) => !people.some((p) => p.username === u));
  return (
    <li
      className={cn(
        "flex flex-col gap-1 rounded-[10px] bg-card p-2.5 text-sm",
        undated ? "border-[1.5px] border-dashed border-warn bg-warn-soft" : "border border-input",
        lead && "cursor-grab",
      )}
      draggable={lead && grab}
      // Decided before the press, as browsers need: over a field, it's for typing.
      onPointerOver={(e) => setGrab(!(e.target as HTMLElement).closest("input, select, textarea"))}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", `${item.ref}\n${from}`)}
    >
      <div className="flex items-center justify-between gap-2 text-[13px]">
        {/* The estimate never wraps; a long reference shortens its path instead (#324). */}
        <RefLabel value={item.ref} className="font-bold" />
        <span className="ml-auto shrink-0 font-semibold whitespace-nowrap">{est}</span>
        {lead && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-11 shrink-0">
                <Ellipsis aria-hidden="true" />
                <span className="sr-only">Change {item.ref}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Plan for</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={
                  item.assignees.length === 1
                    ? (item.assignees[0] ?? "")
                    : item.assignees.length
                      ? "-"
                      : ""
                }
                onValueChange={(v) => v !== "-" && onAssign(v || null)}
              >
                {people.map((p) => (
                  <DropdownMenuRadioItem key={p.username} value={p.username} className="min-h-11">
                    {p.name}
                  </DropdownMenuRadioItem>
                ))}
                <DropdownMenuRadioItem value="" className="min-h-11">
                  Nobody yet
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={item.dropFirst}
                onCheckedChange={(v) => onChange({ dropFirst: v === true })}
                className="min-h-11"
              >
                Drop first{!item.dropFirst && suggestDropFirst ? " (suggested)" : ""}
              </DropdownMenuCheckboxItem>
              <DropdownMenuItem onSelect={onRemove} className="min-h-11">
                Take out of the plan
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {ticket?.webUrl ? (
        <a
          href={ticket.webUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="flex min-h-11 items-center text-primary underline underline-offset-2"
        >
          {ticket.title}
        </a>
      ) : (
        <span>{ticket?.title}</span>
      )}
      {(item.assignees.length > 1 || outside) && (
        <span className="text-[13px] text-muted-foreground">
          {item.assignees.length > 1 ? "With" : "Assigned to"}{" "}
          {item.assignees
            .map((u) => people.find((p) => p.username === u)?.name ?? `${u} (outside the group)`)
            .join(" and ")}
        </span>
      )}
      <div className="flex flex-wrap gap-1">
        {item.dropFirst && (
          <span className="rounded-full bg-foreground px-2 py-0.5 text-xs font-semibold text-background">
            Drop first
          </span>
        )}
        {!item.dropFirst && suggestDropFirst && lead && (
          <span className="rounded-full border border-dashed border-foreground px-2 py-0.5 text-xs font-semibold">
            Suggested: drop first
          </span>
        )}
        {undated && (
          <span className="rounded-full bg-warn-soft px-2 py-0.5 text-xs font-semibold text-warn-ink">
            {dueDateMeans === "finished" ? "Needs a start date" : "Needs dates"}
          </span>
        )}
        {ticket?.carryOver && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-ink-2">
            Carry-over
          </span>
        )}
        {ticket && isSpike(ticket) && spikeCap !== null && (
          <span
            className={cn(
              "rounded-full px-2 py-0.5 text-xs font-semibold",
              overCap ? "bg-warn-soft text-warn-ink" : "bg-muted text-ink-2",
            )}
          >
            Spike · {spikeCap} d cap{overCap ? ": over" : ""}
          </span>
        )}
        {ticket && !isSpike(ticket) && (
          <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-accent-foreground">
            {ticket.type}
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <div className="flex min-w-0 flex-col gap-1 [&_label]:text-sm [&_input]:h-11 [&_input]:w-full [&_input]:min-w-0 [&_input]:rounded-md [&_input]:border [&_input]:border-input [&_input]:bg-card [&_input]:px-2 [&_input]:text-sm [&_select]:h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-3">
          <label htmlFor={`${id}-start`}>Start</label>
          <input
            id={`${id}-start`}
            type="date"
            disabled={!lead}
            value={item.startDate ?? ""}
            onChange={(e) => onChange({ startDate: e.target.value || null })}
          />
        </div>
        {showDue && (
          <div className="flex min-w-0 flex-col gap-1 [&_label]:text-sm [&_input]:h-11 [&_input]:w-full [&_input]:min-w-0 [&_input]:rounded-md [&_input]:border [&_input]:border-input [&_input]:bg-card [&_input]:px-2 [&_input]:text-sm [&_select]:h-11 [&_select]:rounded-md [&_select]:border [&_select]:border-input [&_select]:bg-card [&_select]:px-3">
            <label htmlFor={`${id}-due`}>{dueDateMeans === "finished" ? "Finished" : "Due"}</label>
            <input
              id={`${id}-due`}
              type="date"
              disabled={!lead}
              value={item.dueDate ?? ""}
              onChange={(e) => onChange({ dueDate: e.target.value || null })}
            />
          </div>
        )}
      </div>
    </li>
  );
}

/** A row in the drop order: move it up or down; several assignees can be kept here. */
function PlanRow({
  item,
  ticket,
  people,
  first,
  last,
  lead,
  onMove,
}: {
  item: PlanItemInput;
  ticket: PlanTicket | undefined;
  people: readonly { username: string; name: string }[];
  first: boolean;
  last: boolean;
  lead: boolean;
  onMove: (by: -1 | 1) => void;
}) {
  const names = item.assignees
    .map((u) => people.find((p) => p.username === u)?.name ?? `${u} (outside the group)`)
    .join(" and ");
  return (
    <li className="border-b border-line-soft py-2">
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <strong>{item.ref}</strong> <span>{ticket?.title}</span>
        <span className="text-sm text-muted-foreground"> · {names || "nobody"}</span>
        {item.dropFirst && (
          <span className="rounded-full bg-foreground px-2 py-0.5 text-xs font-semibold text-background">
            Drop first
          </span>
        )}
        {lead && (
          <span className="ml-auto inline-flex gap-1 [&_button]:inline-flex [&_button]:size-11 [&_button]:items-center [&_button]:justify-center [&_button]:rounded-md [&_button]:border [&_button]:border-input [&_button]:bg-card [&_button:disabled]:opacity-40">
            <button
              type="button"
              disabled={first}
              onClick={() => onMove(-1)}
              aria-label={`Move ${item.ref} up`}
            >
              ↑
            </button>
            <button
              type="button"
              disabled={last}
              onClick={() => onMove(1)}
              aria-label={`Move ${item.ref} down`}
            >
              ↓
            </button>
          </span>
        )}
      </div>
    </li>
  );
}
