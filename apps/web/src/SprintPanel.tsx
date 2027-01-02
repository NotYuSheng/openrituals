import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  type CapacityResponse,
  DEFAULT_TEAM_SETTINGS,
  type DueDateMeans,
  holidaysNamed,
  MAX_RANGE_DAYS,
  type Milestone,
  type MilestonesResponse,
  MilestonesResponseSchema,
  type Person,
  type SprintResponse,
  SprintResponseSchema,
  type StageRules,
  type SyncInfo,
  TeamSettingsSchema,
  timeOffType,
} from "@openrituals/shared";
import { ChevronLeft, ChevronRight, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fetchParsed } from "./api.js";
import { CapacitySection } from "./Capacity.js";
import { toMermaid } from "./mermaid.js";
import { NewSprintButton } from "./NewSprint.js";
import { useUrlRequest } from "./nav.js";
import { PersonDaysDialog, StillToCome } from "./PersonDays.js";
import { PlanView } from "./Plan.js";
import { stillToCome } from "./personDaysLayout.js";
import {
  type ChartHoliday,
  CopyMermaid,
  FilterChips,
  GroupByControl,
  type LaneCapacity,
  type LaneOff,
  localToday,
  PersonControl,
  Roadmap,
  RoadmapList,
  StateControl,
  Tray,
} from "./Roadmap.js";
import {
  buildRoadmap,
  type ColumnChoice,
  closedUndated,
  type Filter,
  type GroupBy,
  isRealDay,
  type Roadmap as Layout,
  type RoadmapRange,
  rangeWindow,
  roadmapPeople,
  sameUser,
  shiftWindow,
  shownLanes,
  type TicketState,
  ticketsOf,
  windowAtToday,
} from "./roadmapLayout.js";
import { StatusFixes } from "./StageTags.js";
import { openingSprint } from "./standupLayout.js";
import { useCatchUp } from "./sync.js";
import { useFresh } from "./useFresh.js";

/** Until the team's settings are here (or if they can't be read), no ticket is held to them. */
const UNKNOWN_RULES: StageRules = {
  ...DEFAULT_TEAM_SETTINGS,
  planning: { ...DEFAULT_TEAM_SETTINGS.planning, checkStatuses: false },
};

type Load<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; value: T }
  | { kind: "error"; message: string };

/** "just now", "3 min ago", "2 h ago". Re-rendered every 30 s by the caller. */
export function syncedAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

function SyncLine({
  sync,
  onRefresh,
  busy,
}: {
  sync: SyncInfo;
  onRefresh: () => void;
  busy: boolean;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span>Synced from GitLab {syncedAgo(sync.syncedAt)}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRefresh} disabled={busy}>
        <RefreshCw aria-hidden="true" className={busy ? "animate-spin" : ""} />
        {busy ? "Refreshing…" : "Refresh"}
      </Button>
      {sync.stale && (
        <span role="status" className="text-warn-ink">
          Showing the last good copy. {sync.warning}
        </span>
      )}
    </div>
  );
}

/** "11 Nov – 7 Dec · 4 weeks". */
export function sprintSpan(start: string | null, due: string | null): string | null {
  if (!start || !due) return null;
  const d = (x: string) =>
    new Date(`${x}T12:00:00Z`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const days = (Date.parse(`${due}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86_400_000 + 1;
  const weeks = Math.round(days / 7);
  return `${d(start)} – ${d(due)} · ${weeks} week${weeks === 1 ? "" : "s"}`;
}

export function SprintPanel({
  group,
  view: fixed,
  active = true,
}: {
  group: string;
  view?: "roadmap" | "plan";
  /** Whether the page is the one shown: pages stay mounted, and a hidden one reads nothing. */
  active?: boolean;
}) {
  /** Request counters: a response is only applied if no newer request was made since. */
  const milestonesSeq = useRef(0);
  const sprintSeq = useRef(0);
  /** The sprint being read from GitLab now, if one is. */
  const freshSprint = useRef<string | null>(null);
  const [milestones, setMilestones] = useState<Load<MilestonesResponse>>({ kind: "idle" });
  const [milestone, setMilestone] = useState("");
  const [sprint, setSprint] = useState<Load<SprintResponse>>({ kind: "idle" });
  const [refreshing, setRefreshing] = useState(false);
  const [rules, setRules] = useState<StageRules>(UNKNOWN_RULES);
  const rulesOf = useRef("");
  /** Accounts that aren't people (#132): never a person's lane. */
  const [notPeople, setNotPeople] = useState<readonly string[]>([]);
  /** What the team's due dates mean (#533). */
  const [dueDateMeans, setDueDateMeans] = useState<DueDateMeans>("plan");
  // The roadmap of a sprint, or planning one (#26); kept in ?view= so links carry it.
  // A page in the shell fixes the view; standalone it can still be switched.
  const [view, setView] = useState<"roadmap" | "plan">(
    () =>
      fixed ??
      (new URLSearchParams(window.location.search).get("view") === "plan" ? "plan" : "roadmap"),
  );
  const chooseView = (v: "roadmap" | "plan") => {
    setView(v);
    const q = new URLSearchParams(window.location.search);
    if (v === "plan") q.set("view", "plan");
    else q.delete("view");
    window.history.replaceState(null, "", `${window.location.pathname}?${q}`);
  };

  // The team's status labels (#23) decide how tickets are coloured and grouped.
  useEffect(() => {
    if (!group || !active) return;
    let live = true;
    // Read again on coming back, for a change just made in Settings; the same team's stay meanwhile.
    if (rulesOf.current !== group) {
      setRules(UNKNOWN_RULES);
      setNotPeople([]);
      setDueDateMeans("plan");
    }
    rulesOf.current = group;
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) =>
      TeamSettingsSchema.parse((v as { settings: unknown }).settings),
    )
      .then((s) => {
        if (!live) return;
        setRules(s);
        setNotPeople(s.members.notPeople);
        setDueDateMeans(s.planning.dueDateMeans);
      })
      .catch(() => undefined); // keep the defaults
    return () => {
      live = false;
    };
  }, [group, active]);

  // A link can ask for a sprint (?milestone=, e.g. from the session's review, #236): opened
  // once, then taken out of the address so the person's own choice sticks.
  const [wanted, wantedDone] = useUrlRequest("milestone", "roadmap");
  useEffect(() => {
    if (!wanted || milestones.kind !== "ok") return;
    if (milestones.value.milestones.some((m) => m.id === wanted)) setMilestone(wanted);
    wantedDone();
  }, [wanted, wantedDone, milestones]);

  const loadMilestones = useCallback(async (g: string, quiet = false, refresh = false) => {
    if (!g) return;
    const seq = ++milestonesSeq.current;
    if (!quiet) setMilestones({ kind: "loading" });
    const q = new URLSearchParams({ group: g, ...(refresh && { refresh: "true" }) });
    await fetchParsed(`/api/v1/milestones?${q}`, (v) => MilestonesResponseSchema.parse(v), {
      live: quiet,
    })
      .then((value) => {
        if (seq !== milestonesSeq.current) return;
        setMilestones({ kind: "ok", value });
        const first = openingSprint(value.milestones, localToday());
        setMilestone((current) =>
          value.milestones.some((m) => m.id === current) ? current : (first?.id ?? ""),
        );
      })
      .catch((err: Error) => {
        // A catch-up that fails keeps the last list (#486).
        if (seq === milestonesSeq.current && !quiet)
          setMilestones({ kind: "error", message: err.message });
      });
  }, []);

  const loadSprint = useCallback(
    async (fresh = false, quiet = false): Promise<string | null> => {
      if (!group || !milestone) return null;
      // While GitLab is being read, so does anything after it: it mustn't win with the kept copy.
      const refresh = fresh || freshSprint.current === milestone;
      const seq = ++sprintSeq.current;
      let at: string | null = null;
      if (refresh) freshSprint.current = milestone;
      if (refresh && !quiet) setRefreshing(true);
      else if (!quiet) setSprint({ kind: "loading" });
      const q = new URLSearchParams({ group, milestone, ...(refresh && { refresh: "true" }) });
      // `milestone` holds the milestone's global ID, which is unique even across parent groups.
      await fetchParsed(`/api/v1/sprint?${q}`, (v) => SprintResponseSchema.parse(v), {
        live: quiet,
      })
        .then((value) => {
          if (seq !== sprintSeq.current) return;
          at = value.sync.syncedAt;
          setSprint({ kind: "ok", value });
        })
        .catch((err: Error) => {
          if (seq === sprintSeq.current && !quiet)
            setSprint({ kind: "error", message: err.message });
        })
        .finally(() => {
          if (seq !== sprintSeq.current) return;
          freshSprint.current = null;
          setRefreshing(false);
        });
      return at;
    },
    [group, milestone],
  );

  useEffect(() => {
    // Drop anything still loading for the previous group.
    sprintSeq.current++;
    milestonesSeq.current++;
    setMilestone("");
    setSprint({ kind: "idle" });
    setMilestones({ kind: "idle" });
    void loadMilestones(group);
  }, [group, loadMilestones]);
  useEffect(() => void loadSprint(), [loadSprint]);
  // Catching up with GitLab (#486): quietly, the sprint chosen kept.
  useCatchUp(() => {
    // Not over a read or a Refresh still going (#486 review): it would drop its answer.
    if (milestones.kind !== "ok" || sprint.kind !== "ok" || refreshing) return;
    void loadMilestones(group, true);
    void loadSprint(false, true);
  });
  // As GitLab has it now (#582), once the kept copy shows and on coming back.
  const showing =
    sprint.kind === "ok" &&
    milestones.kind === "ok" &&
    sprint.value.sprint.milestone.id === milestone;
  useFresh(active && showing ? `${group}\n${milestone}` : null, async () => {
    // A Refresh still going reads it anyway.
    if (refreshing) return null;
    const [at] = await Promise.all([loadSprint(true, true), loadMilestones(group, true, true)]);
    return at;
  });

  return (
    <section aria-labelledby="sprint-h" className="flex flex-col gap-4 py-6">
      <h2 id="sprint-h" className={fixed === "roadmap" ? "sr-only" : "text-xl font-bold"}>
        {fixed ? (fixed === "plan" ? "Planning" : "Roadmap") : "Sprint"}
      </h2>
      {group && !fixed && (
        <div className="ml-auto inline-flex" role="radiogroup" aria-label="View">
          {(["roadmap", "plan"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={view === v}
              className={cn(
                "relative min-h-11 border border-input bg-card px-3 font-medium text-ink-2 first:rounded-l-lg focus-visible:z-20 last:rounded-r-lg not-first:-ml-px",
                view === v &&
                  "relative z-10 border-primary bg-accent font-semibold text-accent-foreground shadow-[inset_0_0_0_1px_var(--primary)]",
              )}
              onClick={() => chooseView(v)}
            >
              {v === "roadmap" ? "Roadmap" : "Plan"}
            </button>
          ))}
        </div>
      )}
      {!group && view === "plan" && <p>Choose a GitLab group above.</p>}
      {/* Keyed by group: a plan never carries state from another group. */}
      {group && view === "plan" && <PlanView key={group} group={group} />}
      {view === "roadmap" && (
        <RoadmapPage
          active={active}
          group={group}
          milestones={milestones}
          milestone={milestone}
          setMilestone={setMilestone}
          sprint={sprint}
          refreshing={refreshing}
          onRefresh={() => void loadSprint(true)}
          rules={rules}
          notPeople={notPeople}
          dueDateMeans={dueDateMeans}
          onSprintCreated={(m) => {
            // Shown at once (#175): GitLab's list was read again when it was made.
            setMilestones((l) =>
              l.kind === "ok"
                ? {
                    kind: "ok",
                    value: {
                      ...l.value,
                      milestones: [m, ...l.value.milestones.filter((x) => x.id !== m.id)],
                    },
                  }
                : l,
            );
            setMilestone(m.id);
          }}
        />
      )}
    </section>
  );
}

const GROUP_BYS: GroupBy[] = ["person", "project", "status"];
const FILTER_IDS: Filter[] = ["all", "overdue", "need_dates", "no_status", "not_started"];

/** Reads ?by= and ?filter= so a view can be shared as a link. */
/** The range in the URL (#140): ?range=sprint|2w|4w|8w, or ?from=&to=; else fit. */
function readRange(q: URLSearchParams): RoadmapRange {
  const range = q.get("range");
  const from = q.get("from");
  const to = q.get("to");
  if (from && to && isRealDay(from) && isRealDay(to)) return { kind: "custom", from, to };
  if (range === "sprint") return { kind: "sprint" };
  if (range === "2w" || range === "4w" || range === "8w") {
    return { kind: "weeks", weeks: Number(range[0]) as 2 | 4 | 8 };
  }
  return { kind: "fit" };
}

export function readViewParams(search: string): {
  groupBy: GroupBy;
  filter: Filter;
  range: RoadmapRange;
  columns: ColumnChoice;
  state: TicketState;
  /** Whose roadmap (#585), by username; empty for everyone. */
  who: string;
} {
  const q = new URLSearchParams(search);
  const by = q.get("by") as GroupBy | null;
  const filter = q.get("filter") as Filter | null;
  const tickets = q.get("tickets");
  const chosen = filter && FILTER_IDS.includes(filter) ? filter : "all";
  return {
    groupBy: by && GROUP_BYS.includes(by) ? by : "person",
    filter: chosen,
    // What needs action is about incomplete tickets: with such a filter, Completed is empty.
    state:
      tickets === "open" ? "open" : tickets === "closed" && chosen === "all" ? "closed" : "all",
    who: q.get("only") ?? "",
    range: readRange(q),
    columns: q.get("cols") === "days" ? "days" : q.get("cols") === "weeks" ? "weeks" : "auto",
  };
}

export function writeViewParams(
  search: string,
  view: {
    groupBy: GroupBy;
    filter: Filter;
    range?: RoadmapRange;
    columns?: ColumnChoice;
    state?: TicketState;
    who?: string;
  },
): string {
  const q = new URLSearchParams(search);
  if (view.groupBy === "person") q.delete("by");
  else q.set("by", view.groupBy);
  if (view.filter === "all") q.delete("filter");
  else q.set("filter", view.filter);
  if (view.state && view.state !== "all") q.set("tickets", view.state);
  else q.delete("tickets");
  // Not "who" or "person": the roster and links to a standup use those (#586 review).
  if (view.who) q.set("only", view.who);
  else q.delete("only");
  q.delete("range");
  q.delete("cols");
  if (view.columns && view.columns !== "auto") q.set("cols", view.columns);
  q.delete("from");
  q.delete("to");
  const r = view.range ?? { kind: "fit" };
  if (r.kind === "sprint") q.set("range", "sprint");
  if (r.kind === "weeks") q.set("range", `${r.weeks}w`);
  if (r.kind === "custom") {
    q.set("from", r.from);
    q.set("to", r.to);
  }
  const out = q.toString();
  return out ? `?${out}` : "";
}

const VIEW_PARAMS = ["by", "filter", "tickets", "only", "range", "cols", "from", "to"];

type RoadmapView = ReturnType<typeof readViewParams>;

/**
 * Coming back to the Roadmap (#587): an address that asks for a view wins; without one, the view
 * still on screen goes back in the address, so a copied link opens it. Under another team, not
 * the person: they're the first team's.
 */
export function viewOnReturn(
  search: string,
  view: RoadmapView,
  sameTeam = true,
): { view: RoadmapView; search: string } {
  const q = new URLSearchParams(search);
  if (VIEW_PARAMS.some((p) => q.has(p))) return { view: readViewParams(search), search };
  const kept = sameTeam ? view : { ...view, who: "" };
  return { view: kept, search: writeViewParams(search, kept) };
}

/**
 * The Roadmap's view, in step with the address. Held by the page, not the chart, which goes away
 * while a sprint loads.
 */
function useRoadmapView(active: boolean, group: string) {
  const [view, setView] = useState(() => readViewParams(window.location.search));
  const show = useCallback((next: RoadmapView, search: string) => {
    setView(next);
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${search}${window.location.hash}`,
    );
  }, []);
  const was = useRef({ active, group });
  useEffect(() => {
    const before = was.current;
    was.current = { active, group };
    // Back and Forward can change the team too; the first one chosen isn't a change.
    const sameTeam = !before.group || before.group === group;
    if (active && !(before.active && sameTeam)) {
      const now = viewOnReturn(window.location.search, view, sameTeam);
      show(now.view, now.search);
    } else if (!sameTeam) setView({ ...view, who: "" });
  }, [active, group, view, show]);
  const update = (next: Partial<RoadmapView>) => {
    const merged = { ...view, ...next };
    show(merged, writeViewParams(window.location.search, merged));
  };
  return [view, update] as const;
}

const RANGE_CHOICES: { value: string; label: string; range: RoadmapRange }[] = [
  { value: "fit", label: "Fit the sprint and tickets", range: { kind: "fit" } },
  { value: "sprint", label: "The sprint only", range: { kind: "sprint" } },
  { value: "2w", label: "Next 2 weeks", range: { kind: "weeks", weeks: 2 } },
  { value: "4w", label: "Next 4 weeks", range: { kind: "weeks", weeks: 4 } },
  { value: "8w", label: "Next 8 weeks", range: { kind: "weeks", weeks: 8 } },
];

const rangeValue = (r: RoadmapRange) =>
  r.kind === "weeks" ? `${r.weeks}w` : r.kind === "custom" ? "custom" : r.kind;

/** Show: which days the Roadmap draws (#140), with ‹ › to move and Today to come back. */
function RangeControl({
  range,
  shown,
  today,
  sprintDated,
  onChange,
  columns,
  onColumns,
}: {
  columns: ColumnChoice;
  onColumns: (c: ColumnChoice) => void;
  range: RoadmapRange;
  /** The days drawn now: what ‹ › move from, and what the date fields show. */
  shown: { from: string; to: string } | null;
  today: string;
  /** Whether "the sprint only" can be drawn (the milestone has both dates). */
  sprintDated: boolean;
  onChange: (range: RoadmapRange) => void;
}) {
  const id = useId();
  const todayShown = Boolean(shown && shown.from <= today && today <= shown.to);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-range`}>Show</Label>
        <select
          id={`${id}-range`}
          className="h-11 rounded-md border border-input bg-card px-2 text-sm"
          value={rangeValue(range)}
          onChange={(e) => {
            const choice = RANGE_CHOICES.find((c) => c.value === e.target.value);
            if (choice) onChange(choice.range);
            else if (shown) onChange({ kind: "custom", ...shown });
          }}
        >
          {RANGE_CHOICES.map((c) => (
            <option key={c.value} value={c.value} disabled={c.value === "sprint" && !sprintDated}>
              {c.label}
              {c.value === "sprint" && !sprintDated ? " (the milestone has no dates)" : ""}
            </option>
          ))}
          <option value="custom">Chosen dates</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-cols`}>Columns</Label>
        <select
          id={`${id}-cols`}
          className="h-11 rounded-md border border-input bg-card px-2 text-sm"
          value={columns}
          onChange={(e) => onColumns(e.target.value as ColumnChoice)}
        >
          <option value="auto">Auto (weeks past 120 days)</option>
          <option value="days">Days</option>
          <option value="weeks">Weeks</option>
        </select>
      </div>
      {range.kind === "custom" && shown && (
        <>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-from`}>From</Label>
            <Input
              id={`${id}-from`}
              type="date"
              value={shown.from}
              onChange={(e) =>
                isRealDay(e.target.value) &&
                onChange({ ...range, from: e.target.value, to: shown.to })
              }
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${id}-to`}>To</Label>
            <Input
              id={`${id}-to`}
              type="date"
              value={shown.to}
              onChange={(e) =>
                isRealDay(e.target.value) &&
                onChange({ ...range, from: shown.from, to: e.target.value })
              }
            />
          </div>
        </>
      )}
      <Button
        variant="outline"
        size="icon"
        aria-label="Earlier"
        disabled={!shown}
        onClick={() => shown && onChange(shiftWindow(shown, -1))}
      >
        <ChevronLeft />
      </Button>
      <Button
        variant="outline"
        size="icon"
        aria-label="Later"
        disabled={!shown}
        onClick={() => shown && onChange(shiftWindow(shown, 1))}
      >
        <ChevronRight />
      </Button>
      {/* The same length from this week's Monday; off when today is already shown. */}
      <Button
        variant="link"
        disabled={!shown || todayShown}
        onClick={() =>
          shown && onChange(range.kind === "custom" ? windowAtToday(shown, today) : { kind: "fit" })
        }
      >
        Today
      </Button>
    </div>
  );
}

function RoadmapPage({
  active,
  group,
  milestones,
  milestone,
  setMilestone,
  sprint,
  refreshing,
  onRefresh,
  rules,
  notPeople,
  dueDateMeans,
  onSprintCreated,
}: {
  /** Whether the page is the one shown. */
  active: boolean;
  group: string;
  milestones: Load<MilestonesResponse>;
  milestone: string;
  setMilestone: (id: string) => void;
  sprint: Load<SprintResponse>;
  refreshing: boolean;
  onRefresh: () => void;
  rules: StageRules;
  notPeople: readonly string[];
  dueDateMeans: DueDateMeans;
  onSprintCreated: (m: Milestone) => void;
}) {
  const id = useId();
  const [view, update] = useRoadmapView(active, group);
  const [capacity, setCapacity] = useState<CapacityResponse | null>(null);
  const s = sprint.kind === "ok" ? sprint.value.sprint : null;
  const span = s ? sprintSpan(s.milestone.startDate, s.milestone.dueDate) : null;
  const closed = s ? s.items.filter((i) => i.state === "closed").length : 0;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-2xl font-bold">{s?.milestone.title ?? "Roadmap"}</h3>
        {span && (
          <span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-sm">
            {span}
          </span>
        )}
        {s && (
          <span className="rounded-full border border-border bg-card px-2.5 py-0.5 text-sm">
            {closed} of {s.items.length} closed
          </span>
        )}
        <div className="flex flex-wrap items-end gap-2 sm:ml-auto">
          {milestones.kind === "ok" && (
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${id}-m`} className="text-muted-foreground">
                Milestone
              </Label>
              <select
                id={`${id}-m`}
                value={milestone}
                onChange={(e) => setMilestone(e.target.value)}
                className="h-11 rounded-md border border-input bg-card px-3"
              >
                {milestones.value.milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                    {m.state === "closed" ? " (closed)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          {milestones.kind === "ok" && (
            <NewSprintButton
              group={group}
              milestones={milestones.value.milestones}
              onCreated={onSprintCreated}
            />
          )}
          {s?.milestone.webUrl && (
            <Button asChild>
              <a href={s.milestone.webUrl} target="_blank" rel="noreferrer noopener">
                Open milestone in GitLab
                <ExternalLink aria-hidden="true" />
              </a>
            </Button>
          )}
        </div>
      </div>

      {milestones.kind === "loading" && <p>Loading milestones…</p>}
      {milestones.kind === "error" && (
        <p role="alert" className="text-warn-ink">
          {milestones.message}
        </p>
      )}
      {milestones.kind === "ok" && milestones.value.sync.stale && (
        <p role="status" className="text-warn-ink">
          Milestones may be out of date. {milestones.value.sync.warning}
        </p>
      )}
      {milestones.kind === "ok" && milestones.value.milestones.length === 0 && (
        <p>This group has no milestones yet.</p>
      )}
      {sprint.kind === "loading" && <p>Loading the sprint from GitLab…</p>}
      {sprint.kind === "error" && (
        <p role="alert" className="text-warn-ink">
          {sprint.message}
        </p>
      )}
      {sprint.kind === "ok" && (
        <>
          <SyncLine sync={sprint.value.sync} onRefresh={onRefresh} busy={refreshing} />
          {sprint.value.sprint.truncated && (
            <p role="status" className="text-warn-ink">
              This milestone has more tickets than OpenRituals loads (5,000); totals are incomplete.
            </p>
          )}
          <RoadmapSection
            view={view}
            update={update}
            group={group}
            sprint={sprint.value.sprint}
            syncedAt={sprint.value.sync.syncedAt}
            rules={rules}
            notPeople={notPeople}
            dueDateMeans={dueDateMeans}
            capacity={capacity?.milestone.id === sprint.value.sprint.milestone.id ? capacity : null}
          />
          <CapacitySection
            group={group}
            milestone={sprint.value.sprint.milestone.id}
            syncedAt={sprint.value.sync.syncedAt}
            onData={setCapacity}
          />
        </>
      )}
    </div>
  );
}

/** The public holidays on the chart (#599), by date; one in two calendars once. */
export function chartHolidays(
  layout: Pick<Layout, "days" | "lastDay">,
  data: Pick<AvailabilityResponse, "holidays">,
): ChartHoliday[] {
  const first = layout.days[0]?.date;
  const last = layout.lastDay;
  if (!first || !last) return [];
  return holidaysNamed(data.holidays)
    .filter((h) => h.date >= first && h.date <= last)
    .map((h) => ({ date: h.date, name: h.name, off: h.off }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Each person lane's time off as grid columns, from the availability in the chart's range. */
export function laneTimeOff(
  layout: Pick<Layout, "days" | "colOf" | "unit" | "lastDay">,
  data: Pick<AvailabilityResponse, "people" | "timeOff" | "types">,
): Map<string, LaneOff[]> {
  const out = new Map<string, LaneOff[]>();
  const first = layout.days[0]?.date;
  const last = layout.lastDay;
  if (!first || !last) return out;
  // Day or week columns alike (#140).
  const col = (date: string) => layout.colOf(date);
  for (const t of data.timeOff) {
    const person = data.people.find((p) => p.gitlabUserId === t.gitlabUserId);
    if (!person || t.endDate < first || t.startDate > last) continue;
    const from = t.startDate < first ? first : t.startDate;
    const to = t.endDate > last ? last : t.endDate;
    const half = t.portion === "am" ? " (morning)" : t.portion === "pm" ? " (afternoon)" : "";
    const key = `@${person.username}`;
    const lane = out.get(key) ?? [];
    const startCol = col(from);
    const endCol = col(to) + 1;
    // Overlapping entries go on the next row down, so none hides another.
    let row = 1;
    while (lane.some((o) => o.row === row && o.startCol < endCol && startCol < o.endCol)) row++;
    lane.push({
      id: t.id,
      startCol,
      endCol,
      row,
      // A week column can't show which days: say how many.
      label: `${timeOffType(data.types, t.kind).name}${half}${
        layout.unit === "week"
          ? `, ${t.portion === "full" ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1 : 0.5} d`
          : ""
      }`,
      // Its own dates, past the chart's edges too (#573 review).
      dates: t.startDate === t.endDate ? t.startDate : `${t.startDate} to ${t.endDate}`,
      type: timeOffType(data.types, t.kind),
    });
    out.set(key, lane);
  }
  return out;
}

/** "10 d available · ~15 d estimated · 2 d logged" per person lane, from capacity. */
export function laneCapacity(c: Pick<CapacityResponse, "people" | "hoursPerDay">) {
  const out = new Map<string, LaneCapacity>();
  const d = (s: number) => Math.round((s / 3600 / c.hoursPerDay) * 10) / 10;
  for (const p of c.people) {
    const est = d(p.estimate);
    const parts = [
      p.availableDays === null ? null : `${p.availableDays} d available`,
      `~${est} d estimated`,
      p.spent ? `${d(p.spent)} d logged` : null,
    ].filter(Boolean);
    out.set(`@${p.username}`, {
      text: parts.join(" · "),
      over: p.availableDays !== null && est > p.availableDays,
    });
  }
  return out;
}

function RoadmapSection({
  view,
  update,
  group,
  sprint: everyones,
  syncedAt,
  rules,
  notPeople,
  dueDateMeans,
  capacity,
}: {
  view: RoadmapView;
  update: (next: Partial<RoadmapView>) => void;
  group: string;
  sprint: Parameters<typeof Roadmap>[0]["sprint"];
  /** A refresh from GitLab reloads time off too. */
  syncedAt: string;
  rules: StageRules;
  notPeople: readonly string[];
  dueDateMeans: DueDateMeans;
  /** From the capacity table below, loaded once for both. */
  capacity: CapacityResponse | null;
}) {
  const { statusLabels } = rules;
  const [showLeave, setShowLeave] = useState(true);
  // Kept while another range's time off loads, so rows don't come and go (#573).
  const [people, setPeople] = useState<AvailabilityResponse["people"]>([]);
  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const today = localToday();
  const choices = roadmapPeople(everyones.items, people, notPeople);
  // One person's roadmap (#585): all below is theirs. Someone not found (the team still loading, or
  // a link to another team's) is shown by username, never as everyone (#586 review).
  const only: Person | null = view.who
    ? (choices.find((p) => sameUser(p.username, view.who)) ?? {
        username: view.who,
        name: `@${view.who}`,
        avatarUrl: null,
      })
    : null;
  const sprint = only
    ? { ...everyones, items: ticketsOf(everyones.items, only.username) }
    : everyones;
  const options = {
    groupBy: view.groupBy,
    filter: view.filter,
    statusLabels,
    notPeople,
    dueDateMeans,
    columns: view.columns,
  };
  const window_ = rangeWindow(view.range, everyones, today);
  // Fitted to everyone's tickets whoever is chosen, so the days don't move between people.
  const fitted = only && !window_ ? buildRoadmap(everyones, today, options) : null;
  const fittedFrom = fitted?.days[0]?.date;
  const full = buildRoadmap(sprint, today, {
    ...options,
    window: fitted && fittedFrom ? { from: fittedFrom, to: fitted.lastDay } : window_,
  });
  // By GitLab's own state: an open ticket with the Done label is still incomplete.
  const layout: Layout = {
    ...full,
    lanes: shownLanes(full, {
      items: sprint.items,
      state: view.state,
      groupBy: view.groupBy,
      filter: view.filter,
      people: only ? [only] : people,
      notPeople,
    }),
  };
  // Closed ones off the chart, and (#437 review) closed ones with no due date: Completed and All
  // show both, so the empty note points to them for either.
  const hiddenClosed =
    view.state !== "open"
      ? 0
      : full.lanes.reduce((n, l) => n + l.bars.filter((b) => b.item.state === "closed").length, 0) +
        closedUndated(sprint.items, dueDateMeans).length;
  const from = full.days[0]?.date;
  // The last day shown; one availability request covers at most MAX_RANGE_DAYS, so whole
  // weeks past that are asked for only as far as it goes.
  const to =
    from && Date.parse(full.lastDay) - Date.parse(from) >= MAX_RANGE_DAYS * 86_400_000
      ? new Date(Date.parse(`${from}T00:00:00Z`) + (MAX_RANGE_DAYS - 1) * 86_400_000)
          .toISOString()
          .slice(0, 10)
      : full.lastDay;
  // What the person chose (not snapped to whole weeks), for the date fields and ‹ ›.
  const chosen = window_ ?? (from ? { from, to: full.lastDay } : null);

  // Time off for the lanes: an extra, so a failure just leaves it out.
  // syncedAt is a dependency only so a refresh from GitLab reloads it too.
  const offFor = useRef("");
  useEffect(() => {
    let live = true;
    // A re-read of the same days keeps the time off shown (#584 review).
    const days = `${group}\n${from}\n${to}`;
    if (offFor.current !== days) setAvailability(null);
    offFor.current = days;
    if (from && to) {
      fetchParsed(`/api/v1/availability?${new URLSearchParams({ group, from, to })}`, (v) =>
        AvailabilityResponseSchema.parse(v),
      )
        .then((v) => {
          if (!live) return;
          setAvailability(v);
          setPeople(v.people);
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [group, from, to, syncedAt]);

  const person = view.groupBy === "person";
  /** Whose days are open (#575). */
  const [who, setWho] = useState<Person | null>(null);
  // Only the rows shown, so the legend names no one else's time off.
  const shownKeys = new Set(layout.lanes.map((l) => l.key));
  const offByLane =
    person && showLeave && availability
      ? new Map([...laneTimeOff(full, availability)].filter(([key]) => shownKeys.has(key)))
      : undefined;
  // Everyone's days off: shown however the tickets are grouped, and with Time off hidden.
  const holidays = availability ? chartHolidays(full, availability) : [];
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <FilterChips
          counts={full.counts}
          filter={view.filter}
          onChange={(filter) =>
            // They count incomplete tickets: from Completed, choosing one leaves it.
            update({
              filter,
              ...(filter !== "all" && view.state === "closed" && { state: "all" }),
            })
          }
          dueDateMeans={dueDateMeans}
          checking={rules.planning.checkStatuses}
        />
        <div className="flex flex-wrap items-center gap-3 sm:ml-auto sm:justify-end">
          {/* Person | Project | Status never moves when Time off comes and goes: on wider
              screens the toggles sit to its left and Time off keeps its space when hidden; on
              phones, where the row wraps, the buttons come first. */}
          {person ? (
            <Toggle label="Time off" checked={showLeave} onChange={setShowLeave} />
          ) : (
            <div aria-hidden="true" className="invisible max-sm:hidden">
              <Toggle label="Time off" checked={false} onChange={() => undefined} />
            </div>
          )}
          <PersonControl
            people={only && !choices.includes(only) ? [only, ...choices] : choices}
            value={only?.username ?? ""}
            onChange={(who) => update({ who })}
          />
          <StateControl
            value={view.state}
            onChange={(state) => update({ state, ...(state === "closed" && { filter: "all" }) })}
          />
          <div className="max-sm:order-first">
            <GroupByControl value={view.groupBy} onChange={(groupBy) => update({ groupBy })} />
          </div>
        </div>
      </div>
      <RangeControl
        range={view.range}
        shown={chosen}
        today={today}
        sprintDated={Boolean(sprint.milestone.startDate && sprint.milestone.dueDate)}
        onChange={(range) => update({ range })}
        columns={view.columns}
        onColumns={(columns) => update({ columns })}
      />
      <StatusFixes
        group={group}
        milestone={sprint.milestone.id}
        current={sprint.milestone.state === "active"}
        syncedAt={syncedAt}
        items={sprint.items}
        rules={rules}
        only={only}
      />
      <Roadmap
        rules={rules}
        sprint={sprint}
        today={today}
        groupBy={view.groupBy}
        filter={view.filter}
        state={view.state}
        layout={layout}
        hiddenClosed={hiddenClosed}
        offByLane={offByLane}
        holidays={holidays}
        onPerson={setWho}
        only={only}
        capacityByLane={person && capacity ? laneCapacity(capacity) : undefined}
      />
      <RoadmapList
        rules={rules}
        layout={layout}
        milestoneTitle={sprint.milestone.title}
        filter={view.filter}
        state={view.state}
        offByLane={offByLane}
        holidays={holidays}
        onPerson={setWho}
        only={only}
        hiddenClosed={hiddenClosed}
      />
      <div className="flex flex-wrap items-start gap-3">
        <CopyMermaid
          text={toMermaid(
            sprint,
            today,
            // The whole filtered view, closed tickets included: Incomplete only tidies the chart.
            full.lanes.flatMap((l) => l.bars.map((b) => b.item)),
            statusLabels,
            notPeople,
            dueDateMeans,
          )}
          filtered={view.filter !== "all" || only !== null}
        />
      </div>
      {view.state !== "closed" && view.filter === "all" && (
        <StillToCome
          rules={rules}
          only={only}
          groups={stillToCome(sprint.items, statusLabels, notPeople)}
          dueDateMeans={dueDateMeans}
        />
      )}
      {who && (
        <PersonDaysDialog
          group={group}
          sprint={everyones}
          person={who}
          rules={rules}
          dueDateMeans={dueDateMeans}
          onClose={() => setWho(null)}
        />
      )}
      {/* Closed ones only when chosen and with no filter chip: they're no planning gap. */}
      <Tray
        items={view.state === "closed" ? [] : full.tray}
        dueDateMeans={dueDateMeans}
        closed={
          view.state !== "open" && view.filter === "all"
            ? closedUndated(sprint.items, dueDateMeans)
            : []
        }
      />
    </>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="min-h-11 font-normal text-ink-2">
        {label}
      </Label>
    </div>
  );
}
