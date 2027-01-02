import {
  type DueDateMeans,
  type HolidayOff,
  holidayDates,
  holidayRuns,
  holidayTitle,
  type Person,
  type Sprint,
  type TimeOffType,
} from "@openrituals/shared";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { copyText } from "./copy.js";
import {
  type Bar,
  buildRoadmap,
  type Counts,
  type Filter,
  type GroupBy,
  inLane,
  type Roadmap as RoadmapLayout,
  STATUS_LABEL,
  type Status,
  shortDate,
  type TicketState,
  type TrayItem,
  type Undated,
} from "./roadmapLayout.js";
import { eventDates } from "./TeamEvents.js";
import { labelStyle, TypeSwatch } from "./timeOffLook.js";

/**
 * Sprint → Roadmap (#11, rebuilt on the kit in #78): swimlanes of tickets on a day grid,
 * as in the Roadmap draft. Layout maths stay in roadmapLayout.ts.
 */

/** Today in the viewer's time zone, as YYYY-MM-DD. */
export function localToday(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const DOW = ["S", "M", "T", "W", "T", "F", "S"];
const LABEL_W = 300;
const MIN_W = 960;
/** The narrowest day column whose date can be read next to its neighbours'. */
const DATE_W = 15;

/**
 * Bar and chip colours from the draft; each status also differs in lightness, line or mark. Bars
 * are flat blocks over the days they span (#585), with a strong left edge in the status's colour:
 * rounded ones read as buttons.
 */
const BAR: Record<Status, string> = {
  review: "border border-l-4 border-primary bg-primary-soft text-accent-foreground",
  in_progress: "border border-l-4 border-primary bg-primary text-primary-foreground",
  not_started: "border border-l-4 border-dashed border-line-stronger bg-card text-ink-2",
  blocked: "border border-l-4 border-warn bg-warn-soft text-warn-ink",
  // Darker than Blocked's fill (#273), so the two differ in lightness, not only hue.
  waiting:
    "border border-l-4 border-dotted [border-left-style:solid] border-amber-ink bg-amber-fill text-amber-ink",
  done: "border border-l-4 border-ok-mark bg-ok-soft text-ok-ink",
};
/** Done and Blocked are both pale: a mark tells them apart without colour. */
const MARK: Partial<Record<Status, typeof Check>> = { done: Check, blocked: TriangleAlert };

function BarMark({ status, className }: { status: Status; className?: string }) {
  const Mark = MARK[status];
  return Mark ? (
    <Mark aria-hidden="true" strokeWidth={3} className={cn("size-3 shrink-0", className)} />
  ) : null;
}

const CHIP: Record<Status, string> = {
  review: "bg-primary-soft text-accent-foreground",
  in_progress: "bg-primary text-primary-foreground",
  not_started: "border border-dashed border-line-stronger bg-muted text-ink-2",
  blocked: "bg-warn-soft text-warn-ink",
  waiting: "bg-amber-soft text-amber-ink",
  done: "bg-ok-soft text-ok-ink",
};

const TAIL =
  "bg-[repeating-linear-gradient(135deg,var(--warn-hatch)_0_6px,var(--warn-soft)_6px_12px)] border border-warn-line";

/** Time off drawn on a lane: 1-based grid columns [startCol, endCol). */
export interface LaneOff {
  id: string;
  startCol: number;
  endCol: number;
  /** 1-based row in the lane header: overlapping entries stack. */
  row: number;
  label: string;
  /** For screen readers: "2026-12-02" or "2026-12-02 to 2026-12-04". */
  dates: string;
  /** Its type, drawn in the type's look as on Availability (#150). */
  type: TimeOffType;
}

/** A public holiday on the chart (#599), and what's off. */
export interface ChartHoliday {
  date: string;
  name: string;
  off: HolidayOff;
}

const HOLIDAY_FILL = "bg-amber-soft";

/** "Thu 24 Dec: Christmas Eve (afternoon off)", each named in words on any screen. */
export function HolidayLine({
  holidays,
  shaded = false,
  className,
}: {
  /** The chart shades them: the line is its key too. */
  shaded?: boolean;
  holidays: readonly ChartHoliday[];
  className?: string;
}) {
  if (!holidays.length) return null;
  return (
    <p className={cn("flex flex-wrap items-center gap-x-3 gap-y-1", className)}>
      <span className="flex items-center gap-1.5 font-semibold">
        {shaded && (
          <i
            aria-hidden="true"
            className={cn(
              "inline-block h-4 w-4 rounded-[3px] border border-amber-line",
              HOLIDAY_FILL,
            )}
          />
        )}
        Off for everyone
      </span>
      {holidayRuns(holidays).map((h) => (
        <span key={`${h.date}:${h.name}`}>
          {eventDates(h.date, h.to)}: {holidayTitle(h)}
        </span>
      ))}
    </p>
  );
}

/** A lane's capacity line ("10 d available · ~15 d estimated · 2 d logged"). */
export interface LaneCapacity {
  text: string;
  over: boolean;
}

function LaneAvatar({ person }: { person: Person | null }) {
  return <Avatar name={person?.name || "?"} url={person?.avatarUrl ?? null} size={28} />;
}

function barMeta(bar: Bar): { text: string; late: boolean } {
  const { item } = bar;
  const started = item.startDate ? shortDate(item.startDate) : "no start date";
  // Still going (#533): up to today, with no date it's due; its start alone while that's ahead.
  const range =
    bar.ongoing === "ahead"
      ? `starts ${started}`
      : `${started} → ${bar.ongoing ? "today" : shortDate(bar.to)}`;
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

/** What a bar says inside it: time logged, else the estimate. */
export function barText(bar: Bar, hoursPerDay = 8): string {
  const d = (s: number) => Math.round((s / 3600 / hoursPerDay) * 10) / 10;
  if (bar.item.timeSpent > 0) return `${d(bar.item.timeSpent)} d logged`;
  if (bar.item.timeEstimate > 0) return `${d(bar.item.timeEstimate)} d`;
  return "";
}

/**
 * An estimated start: dots in the ink on a band of the page's ground, so they show on any
 * status's fill, in either theme (review).
 */
const ESTIMATED_START = {
  borderLeftWidth: 3,
  borderLeftStyle: "dotted",
  borderLeftColor: "var(--foreground)",
  boxShadow: "inset 3px 0 0 var(--background)",
} as const;

/** A lane's name: for a person, a button that opens their days (#575). */
function LaneName({
  lane,
  onPerson,
}: {
  lane: RoadmapLayout["lanes"][number];
  onPerson?: ((p: Person) => void) | undefined;
}) {
  const person = lane.person;
  const name = (
    <>
      {person !== undefined && <LaneAvatar person={person} />}
      <span className="font-bold">{lane.title}</span>
    </>
  );
  if (!person || !onPerson) return name;
  return (
    <button
      type="button"
      title="Day by day"
      onClick={() => onPerson(person)}
      className="group flex min-h-11 items-center gap-2 rounded-md text-left"
    >
      <LaneAvatar person={person} />
      <span className="font-bold text-primary underline underline-offset-2 group-hover:no-underline">
        {lane.title}
        <span className="sr-only">, day by day</span>
      </span>
    </button>
  );
}

function StatusChip({ status }: { status: Status }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded px-1.5 py-px text-[11px] font-semibold whitespace-nowrap",
        CHIP[status],
      )}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

/** "start date, due date or assignee" */
const orList = (xs: readonly string[]) =>
  xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : (xs[0] ?? "");

/** Where a ticket's bar would be (#625): what it lacks, and where to set it. */
function MissingDate({ missing }: { missing: Undated["missing"] }) {
  return (
    <span className="rounded-[3px] border border-dashed border-input bg-card px-2 py-1 text-xs text-ink-2">
      <span className="font-semibold text-warn-ink">No {orList(missing)}</span>: set{" "}
      {missing.length > 1 ? "them" : "it"} in GitLab to draw it
    </span>
  );
}

const cols = (n: number) => ({ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` });

export function Roadmap({
  sprint,
  today = localToday(),
  groupBy = "person",
  filter = "all",
  state = "all",
  layout,
  offByLane,
  capacityByLane,
  holidays = [],
  onPerson,
  hiddenClosed = 0,
  only = null,
}: {
  /** Whose roadmap it is, when it's one person's (#585). */
  only?: Person | null;
  /** Opens someone's days (#575). */
  onPerson?: (p: Person) => void;
  sprint: Sprint;
  today?: string;
  groupBy?: GroupBy;
  filter?: Filter;
  /** Which tickets the layout shows (#573). */
  state?: TicketState;
  /** Precomputed layout, when the caller already built one. */
  /** Built by the caller with the team's status labels and people (buildRoadmap). */
  layout: RoadmapLayout;
  /** Time off per lane key (person lanes), drawn on the lane's header row. */
  offByLane?: ReadonlyMap<string, LaneOff[]> | undefined;
  /** Public holidays on the chart (#599). */
  holidays?: readonly ChartHoliday[];
  /** Capacity line per lane key (person lanes). */
  capacityByLane?: ReadonlyMap<string, LaneCapacity> | undefined;
  /** Closed tickets left off the chart by the toggle. */
  hiddenClosed?: number;
}) {
  const r = layout;
  const n = r.days.length;
  const halves = holidayDates(holidays);
  const offOn = {
    has: (d: string) => halves.has(d) || halves.half(d) !== null,
    half: halves.half,
  };
  // Week columns (#140) are labelled by their Monday; so are day columns too narrow on this
  // screen for every day's date (#587).
  const box = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(MIN_W);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(MIN_W, el.clientWidth));
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const dayW = (width - LABEL_W) / n;
  const weekly = r.unit === "week";
  const sparse = r.unit === "day" && dayW < DATE_W;
  const months = r.days
    .map((d, i) => ({ ...d, col: i + 1 }))
    .filter((d) => d.monthStart)
    .map((d, i, all) => ({
      label: new Date(`${d.month}-01T00:00:00Z`).toLocaleDateString("en-GB", {
        month: "long",
        timeZone: "UTC",
      }),
      start: d.col,
      end: all[i + 1]?.col ?? n + 1,
    }));
  // Where a column edge sits across the whole width, label column included.
  const edge = (col: number) => `calc(${LABEL_W}px + (100% - ${LABEL_W}px) * ${col / n})`;

  const todayShare = r.todayCol === null ? 0 : (r.todayAt ?? r.todayCol - 1) / n;
  const crowded =
    r.sprintEndCol !== null && Math.abs(todayShare - (r.sprintEndAt ?? r.sprintEndCol) / n) < 0.12;

  const todayTag = r.todayCol !== null && weekly && !crowded;

  return (
    <section
      ref={box}
      aria-label={`Roadmap for ${sprint.milestone.title}`}
      className="hidden overflow-x-auto rounded-xl border border-border bg-card sm:block"
    >
      <div className="relative min-w-[960px]">
        {/* Day columns behind everything: weekends, today, sprint end. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 grid"
          style={{ left: LABEL_W, ...cols(n) }}
        >
          {r.days.map((d, i) => (
            <div
              key={d.date}
              className={cn(
                // Weekends shade the days; a long range (weekly labels) is clearer without.
                d.weekend && !weekly && "bg-surface-sunk",
                r.unit === "day" && r.todayCol === i + 1 && "border-l-2 border-primary",
                r.unit === "day" && r.sprintEndCol === i + 1 && "border-r-2 border-foreground",
              )}
            >
              {/* A public holiday, over the half of the column that's off (#599). */}
              {!weekly && offOn.has(d.date) && (
                <div
                  className={cn(
                    "h-full",
                    HOLIDAY_FILL,
                    offOn.half(d.date) && "w-1/2",
                    offOn.half(d.date) === "pm" && "ml-auto",
                  )}
                />
              )}
            </div>
          ))}
        </div>
        {/* Weeks: today and the sprint end fall inside a column, so their lines are drawn at
            their day, not at a column edge. */}
        {r.unit === "week" && r.todayAt !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary"
            style={{ left: edge(r.todayAt) }}
          />
        )}
        {r.unit === "week" && r.sprintEndAt !== null && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 w-0.5 bg-foreground"
            style={{ left: edge(r.sprintEndAt) }}
          />
        )}

        <div className="relative flex border-b border-border">
          <div
            className="flex shrink-0 items-end px-4 py-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
            style={{ width: LABEL_W }}
          >
            Ticket
          </div>
          <div className="grid flex-1" style={cols(n)} aria-hidden="true">
            {months.map((m, i) => (
              <div
                key={m.start}
                className={cn(
                  "row-start-1 px-1.5 pb-0.5 text-xs font-semibold",
                  // The tags have a strip of their own, so they never cover a month (#585).
                  todayTag || r.sprintEndCol !== null ? "pt-6" : "pt-2",
                  i > 0 && "border-l border-border",
                )}
                style={{ gridColumn: `${m.start} / ${m.end}` }}
              >
                {m.label}
              </div>
            ))}
            {r.days.map((d, i) => {
              const dow = new Date(`${d.date}T00:00:00Z`).getUTCDay();
              if (weekly) {
                return (
                  <div
                    key={d.date}
                    className={cn(
                      "row-start-2 py-1 text-center text-[11px] leading-tight font-semibold whitespace-nowrap",
                      d.today ? "text-primary" : "text-ink-2",
                    )}
                    style={{ gridColumn: i + 1 }}
                    title={`Week of ${d.date}`}
                  >
                    {Number(d.date.slice(8))}
                  </div>
                );
              }
              if (sparse) {
                // Today's own date shows too; a Monday it would cover doesn't.
                const fromToday = r.todayCol === null ? n : Math.abs(i + 1 - r.todayCol);
                if (d.today) {
                  return (
                    <div
                      key={d.date}
                      className={cn(
                        "z-10 row-start-2 w-max min-w-full rounded-t-[3px] bg-primary px-0.5 py-1 text-center text-[11px] leading-tight font-bold text-primary-foreground",
                        i === n - 1 ? "justify-self-end" : "justify-self-center",
                      )}
                      style={{ gridColumn: i + 1 }}
                    >
                      {Number(d.date.slice(8))}
                    </div>
                  );
                }
                return dow === 1 && fromToday * dayW >= 26 ? (
                  <div
                    key={d.date}
                    className={cn(
                      "row-start-2 py-1 text-[11px] leading-tight font-semibold whitespace-nowrap text-ink-2",
                      // No room to its right: kept inside the chart.
                      (n - i) * dayW < 16 && "justify-self-end",
                    )}
                    style={{ gridColumn: `${i + 1} / span ${Math.min(7, n - i)}` }}
                  >
                    {Number(d.date.slice(8))}
                  </div>
                ) : null;
              }
              return (
                <div
                  key={d.date}
                  className={cn(
                    "row-start-2 py-1 text-center text-[11px] leading-tight",
                    // As wide as its number where the column is narrower, over its neighbours.
                    d.today && "z-10 w-max min-w-full",
                    d.today && (i === n - 1 ? "justify-self-end" : "justify-self-center"),
                    d.today
                      ? // Marked on its date, as calendars do (#585).
                        "rounded-t-[3px] bg-primary font-bold text-primary-foreground"
                      : d.weekend
                        ? "text-muted-foreground"
                        : "text-ink-2",
                  )}
                  style={{ gridColumn: i + 1 }}
                >
                  <div>{DOW[dow]}</div>
                  <div className="font-semibold">{Number(d.date.slice(8))}</div>
                </div>
              );
            })}
          </div>
          {/* Without a header cell of its own, today gets a tag, unless the sprint's end is too
              close for both: its line stays, and the legend names it. */}
          {todayTag && r.todayCol !== null && (
            <span
              className={cn(
                "absolute top-0 bg-primary px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-primary-foreground",
                todayShare > 0.95 ? "-translate-x-full" : "-translate-x-1/2",
              )}
              style={{ left: edge(r.todayAt ?? r.todayCol - 1) }}
            >
              Today
            </span>
          )}
          {r.sprintEndCol !== null && (
            <span
              className="absolute top-0 -translate-x-full bg-foreground px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-background"
              style={{ left: edge(r.sprintEndAt ?? r.sprintEndCol) }}
            >
              Sprint end
            </span>
          )}
        </div>

        <EmptyNotes
          layout={r}
          filter={filter}
          state={state}
          hiddenClosed={hiddenClosed}
          only={only}
        />

        {r.lanes.map((lane) => {
          const off = offByLane?.get(lane.key) ?? [];
          const cap = capacityByLane?.get(lane.key);
          return (
            <section key={lane.key || "unassigned"} aria-label={lane.title} className="relative">
              <div className="flex border-b border-line-soft bg-background/70">
                <h3
                  className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-4 py-2 text-sm"
                  style={{ width: LABEL_W }}
                >
                  <LaneName lane={lane} onPerson={onPerson} />
                  {lane.person && (
                    <span className="font-normal text-muted-foreground">
                      @{lane.person.username}
                    </span>
                  )}
                  <span className="basis-full text-xs font-normal">
                    {cap ? (
                      <span
                        className={
                          cap.over ? "font-semibold text-warn-ink" : "text-muted-foreground"
                        }
                      >
                        {cap.text}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">
                        {inLane(lane)} ticket{inLane(lane) === 1 ? "" : "s"}
                      </span>
                    )}
                  </span>
                </h3>
                <div className="grid flex-1 items-center py-1.5" style={cols(n)}>
                  {off.map((o) => (
                    <div
                      key={o.id}
                      title={`${o.label}: ${o.dates}`}
                      className={cn(
                        "my-px flex h-7 items-center gap-1 overflow-hidden rounded-[3px] px-1 text-[11px] font-semibold whitespace-nowrap",
                      )}
                      style={{
                        gridColumn: `${o.startCol} / ${o.endCol}`,
                        gridRow: o.row,
                        // The type's fill behind the words; its pattern and mark in the swatch.
                        ...labelStyle(o.type),
                      }}
                    >
                      {/* A one-column bar is too narrow for the swatch: its fill and label suffice. */}
                      {o.endCol - o.startCol > 1 && <TypeSwatch type={o.type} />}
                      {o.label}
                      <span className="sr-only">, {o.dates}</span>
                    </div>
                  ))}
                </div>
              </div>
              {lane.note && (
                <p className="relative border-b border-line-soft bg-card px-4 py-2 text-sm text-muted-foreground">
                  {lane.note}
                </p>
              )}
              <ul>
                {lane.bars.map((bar) => {
                  const meta = barMeta(bar);
                  const text = barText(bar);
                  // Room for the mark alone, if that.
                  const slim = dayW * (bar.endCol - bar.startCol) < 32;
                  return (
                    <li key={bar.item.ref} className="flex border-b border-line-soft">
                      <div
                        className="flex shrink-0 flex-col gap-0.5 px-4 py-2"
                        style={{ width: LABEL_W }}
                      >
                        {/* Reference, status and title are one link: a 44 px target. */}
                        <a
                          href={bar.item.webUrl}
                          className="group flex min-h-11 min-w-0 flex-col justify-center gap-0.5 text-foreground no-underline"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              title={bar.item.ref}
                              className="min-w-0 truncate font-mono text-xs text-primary group-hover:underline"
                            >
                              {bar.item.ref}
                            </span>
                            <span
                              className={cn(
                                "shrink-0 rounded px-1.5 py-px text-[11px] font-semibold whitespace-nowrap",
                                CHIP[bar.status],
                              )}
                            >
                              {STATUS_LABEL[bar.status]}
                            </span>
                          </span>
                          <span className="truncate" title={bar.item.title}>
                            {bar.item.title}
                          </span>
                        </a>
                        <span
                          className={cn(
                            "text-xs",
                            meta.late ? "font-semibold text-warn-ink" : "text-muted-foreground",
                          )}
                        >
                          {meta.text}
                        </span>
                      </div>
                      <div
                        className="relative grid flex-1 items-center"
                        style={cols(n)}
                        aria-hidden="true"
                      >
                        {bar.tail && (
                          <div
                            className={cn("row-start-1 h-7 rounded-r-[3px]", TAIL)}
                            style={{ gridColumn: `${bar.tail.startCol} / ${bar.tail.endCol}` }}
                          />
                        )}
                        <div
                          className={cn(
                            "row-start-1 flex h-7 items-center gap-1 overflow-hidden rounded-[3px] px-1.5 text-xs font-semibold whitespace-nowrap",
                            BAR[bar.status],
                            slim && MARK[bar.status] && "justify-center px-0",
                            bar.clippedStart && "rounded-l-none",
                            bar.clippedEnd && "rounded-r-none",
                            bar.tail && "rounded-r-none",
                          )}
                          style={{
                            gridColumn: `${bar.startCol} / ${bar.endCol}`,
                            // Estimated start: a dotted left edge only, the rest as its status.
                            ...(bar.startEstimated && ESTIMATED_START),
                          }}
                        >
                          {!bar.offRange && <BarMark status={bar.status} />}
                          {bar.offRange === "before"
                            ? "◂"
                            : bar.offRange === "after"
                              ? "▸"
                              : slim && MARK[bar.status]
                                ? ""
                                : text}
                        </div>
                      </div>
                    </li>
                  );
                })}
                {lane.undated.map(({ item, status, missing }) => (
                  <li key={item.ref} className="flex border-b border-line-soft">
                    <div
                      className="flex shrink-0 flex-col gap-0.5 px-4 py-2"
                      style={{ width: LABEL_W }}
                    >
                      <a
                        href={item.webUrl}
                        className="group flex min-h-11 min-w-0 flex-col justify-center gap-0.5 text-foreground no-underline"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            title={item.ref}
                            className="min-w-0 truncate font-mono text-xs text-primary group-hover:underline"
                          >
                            {item.ref}
                          </span>
                          <StatusChip status={status} />
                        </span>
                        <span className="truncate" title={item.title}>
                          {item.title}
                        </span>
                      </a>
                    </div>
                    <div className="relative flex min-w-0 flex-1 items-center px-2">
                      <MissingDate missing={missing} />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}

        <div className="relative flex flex-wrap gap-4 bg-card px-4 py-3 text-xs text-ink-2">
          <HolidayLine holidays={holidays} shaded={!weekly} className="basis-full" />
          {(["in_progress", "review", "not_started", "blocked", "waiting", "done"] as const).map(
            (s) => (
              <span key={s} className="flex items-center gap-1.5">
                <i
                  className={cn(
                    "inline-flex h-4 w-7 items-center justify-center rounded-[3px]",
                    BAR[s],
                  )}
                >
                  <BarMark status={s} />
                </i>
                {STATUS_LABEL[s]}
              </span>
            ),
          )}
          {layout.dueDateMeans === "plan" && (
            <span className="flex items-center gap-1.5">
              <i className={cn("inline-block h-4 w-7 rounded-[3px]", TAIL)} />
              Past due date → today
            </span>
          )}
          {/* Time off in each type's look (#150): the types on the chart. */}
          {offByLane &&
            [
              ...new Map(
                [...offByLane.values()]
                  .flat()
                  // By look: removed types all share the plain stand-in, listed once.
                  .flatMap((x) => [
                    [
                      `${x.type.name}|${x.type.mark}|${x.type.colour}|${x.type.pattern}`,
                      x.type,
                    ] as const,
                  ]),
              ).values(),
            ].map((t) => (
              <span key={`${t.name}|${t.mark}`} className="flex items-center gap-1.5">
                <TypeSwatch type={t} />
                {t.name === "Time off" ? "Time off" : `Time off: ${t.name}`}
              </span>
            ))}
          <span className="flex items-center gap-1.5">
            <i
              className={cn("inline-block h-4 w-7 rounded-[3px]", BAR.review)}
              style={ESTIMATED_START}
            />
            No start date (estimated start)
          </span>
          {r.todayCol !== null && (
            <span className="flex items-center gap-1.5">
              <i className="inline-block h-4 w-0.5 bg-primary" />
              Today
            </span>
          )}
          {r.sprintEndCol !== null && (
            <span className="flex items-center gap-1.5">
              <i className="inline-block h-4 w-0.5 bg-foreground" />
              Sprint end
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

const FILTERS: { id: Exclude<Filter, "all">; label: (n: number) => string }[] = [
  { id: "overdue", label: (n) => `${n} overdue` },
  { id: "need_dates", label: (n) => `${n} need dates` },
  { id: "no_status", label: (n) => `${n} have no status label` },
  { id: "not_started", label: (n) => `${n} past start, not started` },
];

export function FilterChips({
  counts,
  filter,
  onChange,
  dueDateMeans = "plan",
}: {
  counts: Counts;
  filter: Filter;
  /** Where it means finished (#533), nothing is overdue and only a start date can be missing. */
  dueDateMeans?: DueDateMeans;
  onChange: (f: Filter) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter the roadmap">
      {FILTERS.filter((f) => f.id !== "overdue" || dueDateMeans === "plan" || filter === f.id).map(
        (f) => {
          const on = filter === f.id;
          // Each count above 0 is something to act on (#571): it stands out; 0 steps back.
          const n = counts[f.id];
          const late = n > 0;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? "all" : f.id)}
              className={cn(
                "inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-semibold",
                on
                  ? "border-2 border-primary bg-accent text-accent-foreground"
                  : late
                    ? "border-2 border-warn bg-warn-soft text-warn-ink hover:bg-warn-soft/70"
                    : "border-border bg-card font-normal text-muted-foreground",
              )}
            >
              {late ? (
                <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
              ) : (
                <Check className="size-4 shrink-0" aria-hidden="true" />
              )}
              {f.id === "need_dates" && dueDateMeans === "finished"
                ? // Only work that's begun (#585): one nobody has started has no date to miss.
                  `${counts.need_dates} started without a start date`
                : f.label(counts[f.id])}
            </button>
          );
        },
      )}
    </div>
  );
}

const GROUPS: { id: GroupBy; label: string }[] = [
  { id: "person", label: "Person" },
  { id: "project", label: "Project" },
  { id: "status", label: "Status" },
];
const STATES: { id: TicketState; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Incomplete" },
  { id: "closed", label: "Completed" },
];

/** Whose roadmap (#585): everyone's, or one person's on its own. */
export function PersonControl({
  people,
  value,
  onChange,
}: {
  people: readonly Person[];
  /** A username; empty for everyone. */
  value: string;
  onChange: (username: string) => void;
}) {
  const repeated = (p: Person) => people.some((o) => o !== p && o.name === p.name);
  return (
    <select
      aria-label="Person"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "h-11 max-w-full rounded-md border px-3 text-sm",
        value
          ? "border-primary bg-accent font-semibold text-accent-foreground"
          : "border-input bg-card text-ink-2",
      )}
    >
      <option value="">Everyone</option>
      {people.map((p) => (
        <option key={p.username} value={p.username}>
          {repeated(p) ? `${p.name} (@${p.username})` : p.name}
        </option>
      ))}
    </select>
  );
}

export function GroupByControl(props: { value: GroupBy; onChange: (g: GroupBy) => void }) {
  return <Segments label="Group by" choices={GROUPS} {...props} />;
}

/** Which tickets show (#573): the whole sprint to start with, or its incomplete or completed ones. */
export function StateControl(props: { value: TicketState; onChange: (s: TicketState) => void }) {
  return <Segments label="Tickets" choices={STATES} {...props} />;
}

function Segments<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: readonly { id: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div
      className="inline-flex overflow-hidden rounded-md border border-input"
      role="radiogroup"
      aria-label={label}
    >
      {choices.map((g, i) => (
        <button
          key={g.id}
          type="button"
          role="radio"
          aria-checked={value === g.id}
          // One stop for Tab; the arrows choose, as radio buttons do (#574 review).
          tabIndex={value === g.id ? 0 : -1}
          onClick={() => onChange(g.id)}
          onKeyDown={(e) => {
            const step =
              e.key === "ArrowRight" || e.key === "ArrowDown"
                ? 1
                : e.key === "ArrowLeft" || e.key === "ArrowUp"
                  ? -1
                  : 0;
            if (!step) return;
            e.preventDefault();
            const to = (i + step + choices.length) % choices.length;
            const next = choices[to];
            if (next) onChange(next.id);
            (e.currentTarget.parentElement?.children[to] as HTMLElement | undefined)?.focus();
          }}
          className={cn(
            "min-h-11 min-w-11 px-3 text-sm focus-visible:relative focus-visible:z-10",
            i > 0 && "border-l border-input",
            value === g.id
              ? "bg-accent font-semibold text-accent-foreground"
              : "bg-card text-ink-2",
          )}
        >
          {g.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Tickets missing planning details: on the timeline, but lacking a start date or an assignee. Those
 * with no date to draw them by are in the rows, which say so (#625). Apart from them, closed tickets with
 * no due date (#436), which are no planning gap, when closed tickets are shown.
 */
export function Tray({
  items,
  closed = [],
  dueDateMeans = "plan",
}: {
  items: TrayItem[];
  dueDateMeans?: DueDateMeans;
  /** Closed tickets with no due date (#436), when closed tickets are shown. */
  closed?: TrayItem[];
}) {
  // Where the due date means finished (#533), a started ticket is placed by its start date alone.
  const finished = dueDateMeans === "finished";
  const needed = finished ? "start date" : "due date";
  return (
    <>
      <TrayGroup
        id="tray-more-h"
        title={finished ? "Missing an assignee" : "Missing a start date or assignee"}
        hint={
          finished
            ? "GitLab doesn't say who has them."
            : "On the timeline, but GitLab doesn't say when they start or who has them."
        }
        items={items.filter((t) => !t.missing.includes(needed))}
      />
      <TrayGroup
        id="tray-closed-h"
        title="Closed, with no due date"
        hint="Done, but never given a due date, so they can't be placed on the timeline."
        items={closed}
      />
    </>
  );
}

function TrayGroup({
  id,
  title,
  hint,
  items,
}: {
  id: string;
  title: string;
  hint: string;
  items: TrayItem[];
}) {
  if (items.length === 0) return null;
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 id={id} className="text-base font-bold">
          {title}
        </h3>
        <span className="text-muted-foreground">{hint}</span>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
        {items.map(({ item, missing }) => (
          <li
            key={item.ref}
            className="flex flex-col gap-1 rounded-lg border border-dashed border-input bg-surface-faint p-3"
          >
            <span className="ml-auto text-xs text-muted-foreground">
              {item.assignees.map((a) => a.name).join(", ") || "Unassigned"}
            </span>
            {/* Reference and title are one link: a 44 px target. */}
            <a
              href={item.webUrl}
              className="group flex min-h-11 flex-col justify-center gap-0.5 text-foreground no-underline"
            >
              <span className="font-mono text-xs break-all text-primary group-hover:underline">
                {item.ref}
              </span>
              <span className="font-medium">{item.title}</span>
            </a>
            {missing.length > 0 ? (
              <span className="text-xs text-warn-ink">Missing: {missing.join(", ")}</span>
            ) : (
              <span className="text-xs text-muted-foreground">
                {item.state === "closed" ? "Closed" : "Not started"}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Copies the sprint as a Mermaid gantt block; falls back to a selectable text box. */
export function CopyMermaid({ text, filtered }: { text: string; filtered: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "manual">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    // Over plain HTTP too (#527 review).
    if (await copyText(text)) {
      setState("copied");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState("idle"), 2500);
    } else {
      setState("manual");
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant="outline" onClick={copy}>
        {state === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {state === "copied" ? "Copied" : filtered ? "Copy this view as Mermaid" : "Copy as Mermaid"}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {state === "copied" ? "Paste it into a GitLab milestone description." : ""}
      </span>
      {state === "manual" && (
        <label className="flex flex-col gap-1 text-sm">
          Copy this into a GitLab milestone description:
          <textarea
            readOnly
            rows={8}
            value={text}
            onFocus={(e) => e.currentTarget.select()}
            className="rounded-md border border-input p-2 font-mono text-xs"
          />
        </label>
      )}
    </div>
  );
}

/** Phone layout (#15): a list per lane, each ticket with a mini timeline. */
export function RoadmapList({
  layout,
  milestoneTitle,
  filter = "all",
  state = "all",
  offByLane,
  onPerson,
  hiddenClosed = 0,
  only = null,
  holidays = [],
}: {
  holidays?: readonly ChartHoliday[];
  /** Whose roadmap it is, when it's one person's (#585). */
  only?: Person | null;
  onPerson?: (p: Person) => void;
  layout: RoadmapLayout;
  milestoneTitle: string;
  filter?: Filter;
  state?: TicketState;
  /** Time off per lane key (person lanes), said under the name. */
  offByLane?: ReadonlyMap<string, LaneOff[]> | undefined;
  hiddenClosed?: number;
}) {
  const n = layout.days.length;
  const pct = (col: number) => `${((col - 1) / n) * 100}%`;
  const todayLeft = layout.todayCol !== null ? pct(layout.todayCol) : null;
  return (
    <section aria-label={`Roadmap for ${milestoneTitle}`} className="flex flex-col gap-2 sm:hidden">
      <HolidayLine holidays={holidays} className="text-sm text-ink-2" />
      <EmptyNotes
        layout={layout}
        filter={filter}
        state={state}
        hiddenClosed={hiddenClosed}
        only={only}
      />
      {layout.lanes.map((lane) => (
        <section key={lane.key || "~unassigned"} aria-label={lane.title}>
          <h3 className="mt-4 mb-2 flex items-center gap-2 text-[15px] font-bold">
            <LaneName lane={lane} onPerson={onPerson} />
            <span className="ml-auto text-sm font-normal text-muted-foreground">
              {inLane(lane)} ticket{inLane(lane) === 1 ? "" : "s"}
            </span>
          </h3>
          {(offByLane?.get(lane.key) ?? []).map((o) => (
            <p key={o.id} className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <span
                className="rounded-md px-1.5 py-0.5 text-xs font-semibold"
                style={labelStyle(o.type)}
              >
                {o.label}
              </span>
              {o.dates.split(" to ").map(shortDate).join(" – ")}
            </p>
          ))}
          {lane.note && <p className="text-sm text-muted-foreground">{lane.note}</p>}
          <ul className="flex flex-col gap-2">
            {lane.bars.map((bar) => {
              const meta = barMeta(bar);
              return (
                <li
                  key={bar.item.ref}
                  className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3 py-2.5"
                >
                  {/* One link, a 44 px target; on touch there's no tooltip, so the
                      reference wraps rather than being cut short. */}
                  <a
                    href={bar.item.webUrl}
                    className="flex min-h-11 min-w-0 flex-col justify-center gap-1 text-foreground no-underline"
                  >
                    <span className="flex min-w-0 items-start gap-2">
                      <span className="min-w-0 font-mono text-xs break-all text-primary">
                        {bar.item.ref}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 rounded px-1.5 py-px text-[11px] font-semibold whitespace-nowrap",
                          CHIP[bar.status],
                        )}
                      >
                        {STATUS_LABEL[bar.status]}
                      </span>
                    </span>
                    <span>{bar.item.title}</span>
                  </a>
                  <span
                    className={cn(
                      "text-xs",
                      meta.late ? "font-semibold text-warn-ink" : "text-muted-foreground",
                    )}
                  >
                    {meta.text}
                  </span>
                  <span
                    aria-hidden="true"
                    className="relative mt-1 block h-3 rounded-[3px] bg-muted"
                  >
                    {bar.tail && (
                      <span
                        className={cn("absolute inset-y-0 rounded-r-[3px]", TAIL)}
                        style={{
                          left: pct(bar.tail.startCol),
                          width: `${((bar.tail.endCol - bar.tail.startCol) / n) * 100}%`,
                        }}
                      />
                    )}
                    <span
                      className={cn(
                        "absolute inset-y-0 flex items-center justify-center overflow-hidden rounded-[3px]",
                        BAR[bar.status],
                      )}
                      style={{
                        left: pct(bar.startCol),
                        width: `${((bar.endCol - bar.startCol) / n) * 100}%`,
                      }}
                    >
                      <BarMark status={bar.status} className="size-2.5" />
                    </span>
                    {todayLeft && (
                      <span
                        className="absolute -inset-y-1 w-0.5 bg-primary"
                        style={{ left: todayLeft }}
                      />
                    )}
                  </span>
                </li>
              );
            })}
            {lane.undated.map(({ item, status, missing }) => (
              <li
                key={item.ref}
                className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card px-3 py-2.5"
              >
                <a
                  href={item.webUrl}
                  className="flex min-h-11 min-w-0 flex-col justify-center gap-1 text-foreground no-underline"
                >
                  <span className="flex min-w-0 items-start gap-2">
                    <span className="min-w-0 font-mono text-xs break-all text-primary">
                      {item.ref}
                    </span>
                    <StatusChip status={status} />
                  </span>
                  <span>{item.title}</span>
                </a>
                <MissingDate missing={missing} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}

/** Empty-state notes, shared by the chart and the phone list. */
function EmptyNotes({
  layout,
  filter,
  state,
  hiddenClosed,
  only,
}: {
  only: Person | null;
  layout: RoadmapLayout;
  filter: Filter;
  state: TicketState;
  hiddenClosed: number;
}) {
  const theirs = only ? ` for ${only.name}` : "";
  return (
    <>
      {/* Rows for people with nothing to draw (#573) don't count. */}
      {layout.lanes.every((l) => inLane(l) === 0) && (
        <p className="relative px-4 py-3 text-muted-foreground">
          {hiddenClosed > 0
            ? `Nothing incomplete to draw here. ${hiddenClosed} completed ticket${hiddenClosed === 1 ? " is" : "s are"} not shown; choose Completed or All.`
            : state === "closed"
              ? `Nothing completed to draw${theirs} in this milestone yet.`
              : filter === "all"
                ? `No tickets with dates${theirs} in this milestone yet.`
                : "No tickets on the timeline match this filter."}
        </p>
      )}
    </>
  );
}
