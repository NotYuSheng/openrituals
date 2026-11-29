import type { Person, Sprint } from "@openrituals/shared";
import type { CSSProperties } from "react";
import { type Bar, buildRoadmap, STATUS_LABEL, shortDate } from "./roadmapLayout.js";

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

export function Roadmap({ sprint, today = localToday() }: { sprint: Sprint; today?: string }) {
  const r = buildRoadmap(sprint, today);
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
          <p className="rm-empty">No tickets with dates in this milestone yet.</p>
        )}

        {r.lanes.map((lane) => (
          <section
            key={lane.person?.username ?? "unassigned"}
            aria-label={lane.person?.name ?? "Unassigned"}
          >
            <h3 className="rm-lane-head" style={{ margin: 0, fontSize: 14 }}>
              <Avatar person={lane.person} />
              {lane.person?.name ?? "Unassigned"}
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
