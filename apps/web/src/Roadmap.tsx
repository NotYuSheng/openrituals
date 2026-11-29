import type { Person, Sprint } from "@openrituals/shared";
import type { CSSProperties } from "react";
import {
  type Bar,
  buildRoadmap,
  type Counts,
  type Filter,
  type GroupBy,
  type Roadmap as RoadmapLayout,
  STATUS_LABEL,
  shortDate,
  type TrayItem,
} from "./roadmapLayout.js";

/** Today in the viewer's time zone, as YYYY-MM-DD. */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const DOW = ["S", "M", "T", "W", "T", "F", "S"];

function Avatar({ person }: { person: Person | null }) {
  return (
    <span className="rm-avatar" aria-hidden="true">
      {person?.avatarUrl ? <img src={person.avatarUrl} alt="" /> : person?.name?.[0] || "?"}
    </span>
  );
}

function barMeta(bar: Bar): { text: string; late: boolean } {
  const { item } = bar;
  const range = `${item.startDate ? shortDate(item.startDate) : "no start date"} → ${shortDate(item.dueDate as string)}`;
  const outside =
    bar.offRange === "before"
      ? " · before this chart"
      : bar.offRange === "after"
        ? " · after this chart"
        : "";
  if (bar.status === "done") return { text: `${range} · done${outside}`, late: false };
  if (bar.overdueDays > 0) {
    return {
      text: `${range} · ${bar.overdueDays} day${bar.overdueDays === 1 ? "" : "s"} overdue${outside}`,
      late: true,
    };
  }
  return { text: `${range}${outside}`, late: false };
}

export function Roadmap({
  sprint,
  today = localToday(),
  groupBy = "person",
  filter = "all",
  layout,
}: {
  sprint: Sprint;
  today?: string;
  groupBy?: GroupBy;
  filter?: Filter;
  /** Precomputed layout, when the caller already built one. */
  layout?: RoadmapLayout;
}) {
  const r = layout ?? buildRoadmap(sprint, today, { groupBy, filter });
  const grid = { "--days": r.days.length } as CSSProperties;
  const months = r.days
    .map((d, i) => ({ ...d, col: i + 1 }))
    .filter((d) => d.monthStart)
    .map((d, i, all) => ({
      label: new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-GB", {
        month: "long",
        timeZone: "UTC",
      }),
      start: d.col,
      end: all[i + 1]?.col ?? r.days.length + 1,
    }));
  const flagLeft = (col: number, edge: "start" | "end") =>
    `calc(var(--label) + (100% - var(--label)) * ${(edge === "start" ? col - 1 : col) / r.days.length})`;

  return (
    <section className="rm" aria-label={`Roadmap for ${sprint.milestone.title}`}>
      <div className="rm-grid" style={grid}>
        <div className="rm-bg rm-days" aria-hidden="true">
          {r.days.map((d, i) => (
            <div
              key={d.date}
              className={[
                d.weekend ? "rm-weekend" : "",
                r.todayCol === i + 1 ? "rm-today" : "",
                r.sprintEndCol === i + 1 ? "rm-end" : "",
              ].join(" ")}
            />
          ))}
        </div>

        <div className="rm-head">
          <div className="rm-label">Ticket</div>
          <div className="rm-days" style={{ flex: 1 }} aria-hidden="true">
            {months.map((m) => (
              <div
                key={m.start}
                className="rm-month"
                style={{ gridColumn: `${m.start} / ${m.end}` }}
              >
                {m.label}
              </div>
            ))}
            {r.days.map((d) => (
              <div
                key={d.date}
                className={`rm-day${d.weekend ? " is-weekend" : ""}${d.today ? " is-today" : ""}`}
              >
                <div>{DOW[new Date(`${d.date}T00:00:00Z`).getUTCDay()]}</div>
                <div style={{ fontWeight: 600 }}>{Number(d.date.slice(8))}</div>
              </div>
            ))}
          </div>
          {r.todayCol !== null && (
            <span
              className="rm-flag"
              style={{ left: flagLeft(r.todayCol, "start"), background: "var(--accent)" }}
            >
              TODAY
            </span>
          )}
          {r.sprintEndCol !== null && (
            <span
              className="rm-flag"
              style={{
                left: flagLeft(r.sprintEndCol, "end"),
                background: "var(--ink)",
                transform: "translateX(-100%)",
                borderRadius: "0 0 0 6px",
              }}
            >
              SPRINT END
            </span>
          )}
        </div>

        {r.lanes.length === 0 && (
          <p className="rm-empty">
            {filter === "all"
              ? "No tickets with dates in this milestone yet."
              : "No tickets on the timeline match this filter."}
          </p>
        )}
        {filter === "need_dates" && r.unplacedCount > 0 && (
          <p className="rm-empty" style={{ position: "relative" }}>
            {r.unplacedCount} more ticket{r.unplacedCount === 1 ? " has" : "s have"} no due date and{" "}
            {r.unplacedCount === 1 ? "is" : "are"} listed under "Missing planning details" below.
          </p>
        )}

        {r.lanes.map((lane) => (
          <section key={lane.key || "unassigned"} aria-label={lane.title}>
            <h3 className="rm-lane-head" style={{ margin: 0, fontSize: 14 }}>
              {lane.person !== undefined && <Avatar person={lane.person} />}
              {lane.title}
              {lane.person && <small>@{lane.person.username}</small>}
              <small>
                · {lane.bars.length} ticket{lane.bars.length === 1 ? "" : "s"}
              </small>
            </h3>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, position: "relative" }}>
              {lane.bars.map((bar) => {
                const meta = barMeta(bar);
                return (
                  <li key={bar.item.ref} className="rm-row">
                    <div className="rm-label">
                      <div>
                        <a className="rm-ref" href={bar.item.webUrl}>
                          {bar.item.ref}
                        </a>
                        <span className={`rm-chip st-${bar.status}`}>
                          {STATUS_LABEL[bar.status]}
                        </span>
                      </div>
                      <span className="rm-title" title={bar.item.title}>
                        {bar.item.title}
                      </span>
                      <span className={`rm-meta${meta.late ? " is-late" : ""}`}>{meta.text}</span>
                    </div>
                    <div className="rm-track" aria-hidden="true">
                      {bar.tail && (
                        <div
                          className="rm-tail"
                          style={{ gridColumn: `${bar.tail.startCol} / ${bar.tail.endCol}` }}
                        />
                      )}
                      <div
                        className={[
                          "rm-bar",
                          `st-${bar.status}`,
                          bar.startEstimated ? "is-estimated-start" : "",
                          bar.clippedStart ? "is-clipped-start" : "",
                          bar.clippedEnd ? "is-clipped-end" : "",
                          bar.offRange ? `is-off-${bar.offRange}` : "",
                        ].join(" ")}
                        style={{ gridColumn: `${bar.startCol} / ${bar.endCol}` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}

        <div className="rm-legend" style={{ position: "relative", background: "var(--surface)" }}>
          <span>
            <i className="rm-swatch st-in_progress" />
            In progress
          </span>
          <span>
            <i className="rm-swatch st-review" />
            In review
          </span>
          <span>
            <i className="rm-swatch st-not_started" />
            Not started
          </span>
          <span>
            <i className="rm-swatch st-done" />
            Done
          </span>
          <span>
            <i className="rm-swatch tail" />
            Past due date → today
          </span>
          <span>
            <i className="rm-swatch st-review" style={{ borderLeft: "3px dotted var(--ink)" }} />
            No start date (estimated start)
          </span>
        </div>
      </div>
    </section>
  );
}

const FILTERS: { id: Exclude<Filter, "all">; label: (n: number) => string }[] = [
  { id: "overdue", label: (n) => `${n} overdue` },
  { id: "need_dates", label: (n) => `${n} need dates` },
  { id: "no_status", label: (n) => `${n} without a status label` },
  { id: "not_started", label: (n) => `${n} past start, not started` },
];

export function FilterChips({
  counts,
  filter,
  onChange,
}: {
  counts: Counts;
  filter: Filter;
  onChange: (f: Filter) => void;
}) {
  return (
    <div className="rm-chips" role="group" aria-label="Filter the roadmap">
      {FILTERS.map((f) => {
        const on = filter === f.id;
        return (
          <button
            key={f.id}
            type="button"
            aria-pressed={on}
            className={`rm-chip-btn${on ? " is-on" : ""}${f.id === "overdue" && counts.overdue > 0 ? " is-late" : ""}`}
            onClick={() => onChange(on ? "all" : f.id)}
          >
            {f.label(counts[f.id])}
          </button>
        );
      })}
    </div>
  );
}

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "person", label: "Person" },
  { id: "project", label: "Project" },
  { id: "status", label: "Status" },
];

export function GroupByControl({
  value,
  onChange,
}: {
  value: GroupBy;
  onChange: (g: GroupBy) => void;
}) {
  return (
    <div className="rm-segmented" role="radiogroup" aria-label="Group by">
      {GROUPS.map((g) => (
        <button
          key={g.id}
          type="button"
          role="radio"
          aria-checked={value === g.id}
          className={value === g.id ? "is-on" : ""}
          onClick={() => onChange(g.id)}
        >
          {g.label}
        </button>
      ))}
    </div>
  );
}

export function Tray({ items }: { items: TrayItem[] }) {
  if (items.length === 0) return null;
  return (
    <section className="rm-tray" aria-labelledby="tray-h">
      <h3 id="tray-h">Missing planning details</h3>
      <p className="rm-meta">
        These tickets are on the milestone but have no start date, due date or assignee. Tickets
        with no due date can't be placed on the timeline.
      </p>
      <ul>
        {items.map(({ item, missing }) => (
          <li key={item.ref} className="rm-tray-card">
            <a className="rm-ref" href={item.webUrl}>
              {item.ref}
            </a>
            <span className="rm-title">{item.title}</span>
            <span className="rm-meta">
              {item.assignees.map((a) => a.name).join(", ") || "Unassigned"}
            </span>
            <span className="rm-meta is-late">Missing: {missing.join(", ")}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
