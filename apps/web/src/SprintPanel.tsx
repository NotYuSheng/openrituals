import {
  DEFAULT_STATUS_LABELS,
  type MilestonesResponse,
  MilestonesResponseSchema,
  type SprintResponse,
  SprintResponseSchema,
  type StatusLabels,
  type SyncInfo,
  TeamSettingsSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";
import { CapacitySection } from "./Capacity.js";
import { toMermaid } from "./mermaid.js";
import { PlanView } from "./Plan.js";
import {
  CopyMermaid,
  FilterChips,
  GroupByControl,
  localToday,
  Roadmap,
  RoadmapList,
  Tray,
} from "./Roadmap.js";
import { buildRoadmap, type Filter, type GroupBy } from "./roadmapLayout.js";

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
    <div
      style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, color: "#59606B" }}
    >
      <span>Synced from GitLab {syncedAgo(sync.syncedAt)}</span>
      <button
        type="button"
        onClick={onRefresh}
        disabled={busy}
        style={{ minHeight: 44, padding: "0 14px" }}
      >
        {busy ? "Refreshing…" : "Refresh"}
      </button>
      {sync.stale && (
        <span role="status" style={{ color: "#8A3A0B" }}>
          Showing the last good copy. {sync.warning}
        </span>
      )}
    </div>
  );
}

export function SprintPanel({ group, view: fixed }: { group: string; view?: "roadmap" | "plan" }) {
  /** Request counters: a response is only applied if no newer request was made since. */
  const milestonesSeq = useRef(0);
  const sprintSeq = useRef(0);
  const [milestones, setMilestones] = useState<Load<MilestonesResponse>>({ kind: "idle" });
  const [milestone, setMilestone] = useState("");
  const [sprint, setSprint] = useState<Load<SprintResponse>>({ kind: "idle" });
  const [refreshing, setRefreshing] = useState(false);
  const [statusLabels, setStatusLabels] = useState<StatusLabels>(DEFAULT_STATUS_LABELS);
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
    if (!group) return;
    let live = true;
    setStatusLabels(DEFAULT_STATUS_LABELS);
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) =>
      TeamSettingsSchema.parse((v as { settings: unknown }).settings),
    )
      .then((s) => live && setStatusLabels(s.statusLabels))
      .catch(() => undefined); // keep the defaults
    return () => {
      live = false;
    };
  }, [group]);

  const loadMilestones = useCallback((g: string) => {
    if (!g) return;
    const seq = ++milestonesSeq.current;
    setMilestones({ kind: "loading" });
    fetchParsed(`/api/v1/milestones?group=${encodeURIComponent(g)}`, (v) =>
      MilestonesResponseSchema.parse(v),
    )
      .then((value) => {
        if (seq !== milestonesSeq.current) return;
        setMilestones({ kind: "ok", value });
        const first = value.milestones.find((m) => m.state === "active") ?? value.milestones[0];
        setMilestone((current) =>
          value.milestones.some((m) => m.id === current) ? current : (first?.id ?? ""),
        );
      })
      .catch((err: Error) => {
        if (seq === milestonesSeq.current) setMilestones({ kind: "error", message: err.message });
      });
  }, []);

  const loadSprint = useCallback(
    (refresh = false) => {
      if (!group || !milestone) return;
      const seq = ++sprintSeq.current;
      if (refresh) setRefreshing(true);
      else setSprint({ kind: "loading" });
      const q = new URLSearchParams({ group, milestone, ...(refresh && { refresh: "true" }) });
      // `milestone` holds the milestone's global ID, which is unique even across parent groups.
      fetchParsed(`/api/v1/sprint?${q}`, (v) => SprintResponseSchema.parse(v))
        .then((value) => {
          if (seq === sprintSeq.current) setSprint({ kind: "ok", value });
        })
        .catch((err: Error) => {
          if (seq === sprintSeq.current) setSprint({ kind: "error", message: err.message });
        })
        .finally(() => {
          if (seq === sprintSeq.current) setRefreshing(false);
        });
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
    loadMilestones(group);
  }, [group, loadMilestones]);
  useEffect(() => loadSprint(), [loadSprint]);

  return (
    <section aria-labelledby="sprint-h" style={{ marginTop: 32 }}>
      <h2 id="sprint-h" style={{ fontSize: 20 }}>
        {fixed ? (fixed === "plan" ? "Planning" : "Roadmap") : "Sprint"}
      </h2>
      {group && !fixed && (
        <div className="rm-segmented" role="radiogroup" aria-label="View">
          {(["roadmap", "plan"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={view === v}
              className={view === v ? "is-on" : ""}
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
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
            {milestones.kind === "ok" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <label htmlFor="milestone-select">Milestone</label>
                <select
                  id="milestone-select"
                  value={milestone}
                  onChange={(e) => setMilestone(e.target.value)}
                  style={{ minHeight: 40 }}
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
          </div>

          {!group && <p>Choose a GitLab group above.</p>}
          {milestones.kind === "loading" && <p>Loading milestones…</p>}
          {milestones.kind === "error" && <p role="alert">{milestones.message}</p>}
          {milestones.kind === "ok" && milestones.value.sync.stale && (
            <p role="status" style={{ color: "#8A3A0B" }}>
              Milestones may be out of date. {milestones.value.sync.warning}
            </p>
          )}
          {milestones.kind === "ok" && milestones.value.milestones.length === 0 && (
            <p>This group has no milestones yet.</p>
          )}

          {sprint.kind === "loading" && <p>Loading the sprint from GitLab…</p>}
          {sprint.kind === "error" && <p role="alert">{sprint.message}</p>}
          {sprint.kind === "ok" && (
            <>
              <SyncLine
                sync={sprint.value.sync}
                onRefresh={() => loadSprint(true)}
                busy={refreshing}
              />
              {sprint.value.sprint.truncated && (
                <p role="status" style={{ color: "#8A3A0B" }}>
                  This milestone has more tickets than OpenRituals loads (5,000); totals are
                  incomplete.
                </p>
              )}
              <p>
                {sprint.value.sprint.milestone.startDate ?? "?"} →{" "}
                {sprint.value.sprint.milestone.dueDate ?? "?"} · {sprint.value.sprint.items.length}{" "}
                tickets
              </p>
              <RoadmapSection sprint={sprint.value.sprint} statusLabels={statusLabels} />
              <CapacitySection
                group={group}
                milestone={sprint.value.sprint.milestone.id}
                syncedAt={sprint.value.sync.syncedAt}
              />
            </>
          )}
        </>
      )}
    </section>
  );
}

const GROUP_BYS: GroupBy[] = ["person", "project", "status"];
const FILTER_IDS: Filter[] = ["all", "overdue", "need_dates", "no_status", "not_started"];

/** Reads ?by= and ?filter= so a view can be shared as a link. */
export function readViewParams(search: string): { groupBy: GroupBy; filter: Filter } {
  const q = new URLSearchParams(search);
  const by = q.get("by") as GroupBy | null;
  const filter = q.get("filter") as Filter | null;
  return {
    groupBy: by && GROUP_BYS.includes(by) ? by : "person",
    filter: filter && FILTER_IDS.includes(filter) ? filter : "all",
  };
}

export function writeViewParams(
  search: string,
  view: { groupBy: GroupBy; filter: Filter },
): string {
  const q = new URLSearchParams(search);
  if (view.groupBy === "person") q.delete("by");
  else q.set("by", view.groupBy);
  if (view.filter === "all") q.delete("filter");
  else q.set("filter", view.filter);
  const out = q.toString();
  return out ? `?${out}` : "";
}

function RoadmapSection({
  sprint,
  statusLabels,
}: {
  sprint: Parameters<typeof Roadmap>[0]["sprint"];
  statusLabels: StatusLabels;
}) {
  const [view, setView] = useState(() => readViewParams(window.location.search));
  const update = (next: Partial<typeof view>) => {
    const merged = { ...view, ...next };
    setView(merged);
    const search = writeViewParams(window.location.search, merged);
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${search}${window.location.hash}`,
    );
  };
  const today = localToday();
  const layout = buildRoadmap(sprint, today, { ...view, statusLabels });
  return (
    <>
      <div className="rm-controls">
        <FilterChips
          counts={layout.counts}
          filter={view.filter}
          onChange={(filter) => update({ filter })}
        />
        <GroupByControl value={view.groupBy} onChange={(groupBy) => update({ groupBy })} />
      </div>
      <Roadmap
        sprint={sprint}
        today={today}
        groupBy={view.groupBy}
        filter={view.filter}
        layout={layout}
      />
      <RoadmapList layout={layout} milestoneTitle={sprint.milestone.title} filter={view.filter} />
      <CopyMermaid
        text={toMermaid(
          sprint,
          today,
          layout.lanes.flatMap((l) => l.bars.map((b) => b.item)),
          statusLabels,
        )}
        filtered={view.filter !== "all"}
      />
      <Tray items={layout.tray} />
    </>
  );
}
