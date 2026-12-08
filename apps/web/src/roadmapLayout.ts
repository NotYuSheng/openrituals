import {
  DEFAULT_STATUS_LABELS,
  labelledStatuses,
  MAX_RANGE_DAYS,
  type Person,
  type Sprint,
  type SprintItem,
  type StatusLabels,
  type TicketStatus,
  ticketStatus,
} from "@openrituals/shared";

/** Status as the roadmap draws it: from labels, as the team maps them (#23). */
export type Status = TicketStatus;

export function statusOf(item: SprintItem, map: StatusLabels = DEFAULT_STATUS_LABELS): Status {
  return ticketStatus(item, map).status;
}

export interface Day {
  date: string; // YYYY-MM-DD
  weekend: boolean;
  today: boolean;
  /** First day of a month in the range, for the month header. */
  monthStart: boolean;
  /** The month the column is labelled with (YYYY-MM): a week's is the month its 1st starts. */
  month: string;
}

export interface Bar {
  item: SprintItem;
  status: Status;
  /** 1-based grid columns: the bar spans [startCol, endCol). */
  startCol: number;
  endCol: number;
  /** The start date was missing: the bar starts at the sprint start (or on the due date). */
  startEstimated: boolean;
  /** Bar continues past the visible range on either side. */
  clippedStart: boolean;
  clippedEnd: boolean;
  /** The whole bar is outside the range: drawn as a one-day marker at that edge. */
  offRange: "before" | "after" | null;
  /** Open and past due: a tail from the day after the due date up to today. */
  tail: { startCol: number; endCol: number } | null;
  overdueDays: number;
}

export type GroupBy = "person" | "project" | "status";

/**
 * What the Roadmap shows (#140): fit (the sprint and today, widened for tickets, capped),
 * the sprint only, the next 2/4/8 weeks from this Monday, or chosen dates.
 */
export type RoadmapRange =
  | { kind: "fit" }
  | { kind: "sprint" }
  | { kind: "weeks"; weeks: 2 | 4 | 8 }
  | { kind: "custom"; from: string; to: string };

/**
 * Longest window the Roadmap draws, in days: as long as one availability request can cover,
 * so time off always shows.
 */
export const MAX_WINDOW_DAYS = MAX_RANGE_DAYS;
/** Past this many days, the header labels weeks rather than every day. */
export const DAILY_HEADER_DAYS = 120;

/** The first and last day a range shows; null for fit (worked out from the tickets). */
export function rangeWindow(
  range: RoadmapRange,
  sprint: Pick<Sprint, "milestone">,
  today: string,
): { from: string; to: string } | null {
  if (range.kind === "fit") return null;
  if (range.kind === "sprint") {
    const { startDate, dueDate } = sprint.milestone;
    return startDate && dueDate && startDate <= dueDate ? { from: startDate, to: dueDate } : null;
  }
  if (range.kind === "weeks") {
    const monday = shift(today, -((new Date(toUtc(today)).getUTCDay() + 6) % 7));
    return { from: monday, to: shift(monday, range.weeks * 7 - 1) };
  }
  // In order first, then capped, so a reversed pair can't ask for centuries of days.
  const [from, to] = range.from <= range.to ? [range.from, range.to] : [range.to, range.from];
  return daysBetween(from, to) + 1 > MAX_WINDOW_DAYS
    ? { from, to: shift(from, MAX_WINDOW_DAYS - 1) }
    : { from, to };
}

/** A window of the same length from this week's Monday ("Today"). */
export function windowAtToday(w: { from: string; to: string }, today: string): RoadmapRange {
  const len = daysBetween(w.from, w.to) + 1;
  const monday = shift(today, -((new Date(toUtc(today)).getUTCDay() + 6) % 7));
  return { kind: "custom", from: monday, to: shift(monday, len - 1) };
}

/** A real YYYY-MM-DD date (2026-02-31 isn't, though Date.parse rolls it over). */
export const isRealDay = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** The window moved by its own length (‹ ›): as chosen dates. */
export function shiftWindow(w: { from: string; to: string }, dir: -1 | 1): RoadmapRange {
  const len = daysBetween(w.from, w.to) + 1;
  return { kind: "custom", from: shift(w.from, dir * len), to: shift(w.to, dir * len) };
}
export type Filter = "all" | "overdue" | "need_dates" | "no_status" | "not_started";

export interface Lane {
  key: string;
  title: string;
  /** Set when grouping by person (null = unassigned). */
  person?: Person | null;
  bars: Bar[];
}

/** What a ticket is missing for planning: shown in the tray (#11). */
export interface TrayItem {
  item: SprintItem;
  missing: ("start date" | "due date" | "assignee")[];
}

export interface Counts {
  overdue: number;
  need_dates: number;
  no_status: number;
  not_started: number;
}

/** What one column is (#140): a day, or a week (Monday to Sunday). */
export type ColumnUnit = "day" | "week";
/** The person's choice: Auto (days up to DAILY_HEADER_DAYS, then weeks), days or weeks. */
export type ColumnChoice = "auto" | "days" | "weeks";

export interface Roadmap {
  /** One per column: a day, or a week's Monday. */
  days: Day[];
  unit: ColumnUnit;
  /** A date's column (1-based; may fall outside 1..n). */
  colOf: (date: string) => number;
  /** The last day shown (a week column runs to its Sunday). */
  lastDay: string;
  /** Where today's line sits, in columns from the left (fractional inside a week); null: not shown. */
  todayAt: number | null;
  /** Where the sprint-end line sits (the end of its due day), in columns; null: not shown. */
  sprintEndAt: number | null;
  todayCol: number | null;
  sprintEndCol: number | null;
  lanes: Lane[];
  /** Open tickets with no due date: not on the timeline, listed in the tray. */
  unplacedCount: number;
  /** Tickets missing a start date, due date or assignee. */
  tray: TrayItem[];
  counts: Counts;
}

/** Open ticket with no status label (as the team maps them) at all. */
export const hasNoStatus = (i: SprintItem, map: StatusLabels = DEFAULT_STATUS_LABELS) =>
  i.state === "open" && labelledStatuses(i, map).length === 0;

/** Open, due to have started (start date today or earlier), and with no status yet. */
export const isNotStarted = (
  i: SprintItem,
  today: string,
  map: StatusLabels = DEFAULT_STATUS_LABELS,
) =>
  i.state === "open" &&
  Boolean(i.startDate && i.startDate <= today) &&
  statusOf(i, map) === "not_started";

/** Open and missing a start or due date. */
const needsDates = (i: SprintItem) => i.state === "open" && (!i.startDate || !i.dueDate);

/** Open past its due date; a waiting ticket (#273) never is: its date waits on someone else. */
export const isOverdue = (
  i: SprintItem,
  today: string,
  map: StatusLabels = DEFAULT_STATUS_LABELS,
) =>
  i.state === "open" && Boolean(i.dueDate && i.dueDate < today) && statusOf(i, map) !== "waiting";

/**
 * A ticket's person: its first assignee who isn't an account the team says isn't a person
 * (#132), or null. The Roadmap's lanes, the tray and the Mermaid copy all use it.
 */
export function personOf(
  item: SprintItem,
  hidden: ReadonlySet<string> = new Set(),
): SprintItem["assignees"][number] | null {
  return item.assignees.find((a) => !hidden.has(a.username.toLowerCase())) ?? null;
}

/** Usernames that aren't people, as personOf takes them. */
export const hiddenSet = (notPeople: readonly string[] = []) =>
  new Set(notPeople.map((u) => u.toLowerCase()));

/** Open tickets missing a start date, due date or assignee. Closed work isn't a planning gap. */
export function trayItems(
  items: SprintItem[],
  hidden: ReadonlySet<string> = new Set(),
): TrayItem[] {
  return items
    .filter((item) => item.state === "open")
    .map((item) => ({
      item,
      missing: [
        ...(item.startDate ? [] : (["start date"] as const)),
        ...(item.dueDate ? [] : (["due date"] as const)),
        ...(personOf(item, hidden) ? [] : (["assignee"] as const)),
      ],
    }))
    .filter((t) => t.missing.length > 0);
}

/**
 * Closed tickets with no due date (#436), a start date or not: never on the timeline, and not a planning gap, so
 * listed apart when closed tickets are shown.
 */
export function closedUndated(items: readonly SprintItem[]): TrayItem[] {
  return items
    .filter((item) => item.state === "closed" && !item.dueDate)
    .map((item) => ({ item, missing: [] }));
}

function matches(filter: Filter, i: SprintItem, today: string, map: StatusLabels): boolean {
  switch (filter) {
    case "overdue":
      return isOverdue(i, today, map);
    case "need_dates":
      return needsDates(i);
    case "no_status":
      return hasNoStatus(i, map);
    case "not_started":
      return isNotStarted(i, today, map);
    default:
      return true;
  }
}

const DAY_MS = 86_400_000;
const toUtc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
const shift = (iso: string, days: number) => fromUtc(toUtc(iso) + days * DAY_MS);
const minDate = (ds: string[], fallback = "9999-12-31") =>
  ds.reduce((a, b) => (b < a ? b : a), fallback);
const maxDate = (ds: string[], fallback = "0000-01-01") =>
  ds.reduce((a, b) => (b > a ? b : a), fallback);

/**
 * Lays a sprint out on a day grid. Pure, so it can be tested without a browser.
 * The range is anchored on the milestone and today, widened for bars outside it, and capped at
 * 120 days. A far-off date gets clipped or drawn as an edge marker; it never moves the anchor
 * out of view.
 */
export function buildRoadmap(
  sprint: Sprint,
  today: string,
  options: {
    groupBy?: GroupBy;
    filter?: Filter;
    statusLabels?: StatusLabels;
    /** Usernames the team says aren't people (#132): never a person's lane. */
    notPeople?: readonly string[];
    /** The days to show (#140); without, fit to the sprint, today and the tickets. */
    window?: { from: string; to: string } | null;
    /** Day or week columns (#140); auto: days up to DAILY_HEADER_DAYS, then weeks. */
    columns?: ColumnChoice;
  } = {},
): Roadmap {
  const hidden = hiddenSet(options.notPeople);
  const map = options.statusLabels ?? DEFAULT_STATUS_LABELS;
  const groupBy = options.groupBy ?? "person";
  const filter = options.filter ?? "all";
  // The date range uses every placed ticket so filtering doesn't make the chart jump.
  const allPlaced = sprint.items.filter((i) => i.dueDate);
  // Chips count what their filter can show on the timeline. "Need dates" also counts
  // tickets with no due date: those are listed in the tray, which the view points to.
  const counts: Counts = {
    overdue: allPlaced.filter((i) => isOverdue(i, today, map)).length,
    need_dates: sprint.items.filter(needsDates).length,
    no_status: allPlaced.filter((i) => hasNoStatus(i, map)).length,
    not_started: allPlaced.filter((i) => isNotStarted(i, today, map)).length,
  };
  const tray = trayItems(sprint.items, hidden);
  const placed = allPlaced.filter((i) => matches(filter, i, today, map));
  const unplacedCount = sprint.items.filter((i) => !i.dueDate && i.state === "open").length;

  /** Where a bar starts: its start date, else the sprint start, else its due date. */
  const barStart = (i: SprintItem) => {
    const due = i.dueDate as string;
    if (i.startDate) return i.startDate;
    const ms = sprint.milestone.startDate;
    return ms && ms <= due ? ms : due;
  };

  // Anchor: the milestone and today. Bars widen the range, but never so far that the
  // anchor drops out: an outlier gets clipped instead of moving the whole chart.
  const dated = allPlaced.flatMap((i) => [barStart(i), i.dueDate as string]);
  const anchorFrom = minDate([sprint.milestone.startDate ?? minDate(dated, today), today]);
  const anchorTo = maxDate([sprint.milestone.dueDate ?? maxDate(dated, today), today]);
  let from = options.window?.from ?? minDate([anchorFrom, ...dated]);
  let to = options.window?.to ?? maxDate([anchorTo, ...dated]);
  const MAX_DAYS = 120;
  if (!options.window && daysBetween(from, to) + 1 > MAX_DAYS) {
    const anchorDays = daysBetween(anchorFrom, anchorTo) + 1;
    if (anchorDays >= MAX_DAYS) {
      // Very long milestone: keep the window around today.
      from = shift(today, -Math.floor(MAX_DAYS / 2));
      to = shift(from, MAX_DAYS - 1);
    } else {
      const spare = MAX_DAYS - anchorDays;
      const wantBefore = daysBetween(from, anchorFrom);
      const wantAfter = daysBetween(anchorTo, to);
      let before = Math.min(wantBefore, Math.ceil(spare / 2));
      let after = Math.min(wantAfter, spare - before);
      before = Math.min(wantBefore, spare - after);
      after = Math.min(wantAfter, spare - before);
      from = shift(anchorFrom, -before);
      to = shift(anchorTo, after);
    }
  }

  const choice = options.columns ?? "auto";
  const unit: ColumnUnit =
    choice === "weeks" || (choice === "auto" && daysBetween(from, to) + 1 > DAILY_HEADER_DAYS)
      ? "week"
      : "day";
  if (unit === "week") {
    // Whole weeks, Monday to Sunday.
    from = shift(from, -((new Date(toUtc(from)).getUTCDay() + 6) % 7));
    to = shift(to, (7 - new Date(toUtc(to)).getUTCDay()) % 7);
  }
  const step = unit === "week" ? 7 : 1;
  const days: Day[] = [];
  for (let ms = toUtc(from); ms <= toUtc(to); ms += step * DAY_MS) {
    const date = fromUtc(ms);
    const dow = new Date(ms).getUTCDay();
    const last = fromUtc(ms + (step - 1) * DAY_MS);
    days.push({
      date,
      weekend: unit === "day" && (dow === 0 || dow === 6),
      today: date <= today && today <= last,
      // The column holding a month's 1st starts it (weeks: the 1st falls in it).
      monthStart:
        days.length === 0 ||
        date.endsWith("-01") ||
        (unit === "week" && last.slice(0, 7) !== date.slice(0, 7)),
      month: last.slice(0, 7) !== date.slice(0, 7) ? last.slice(0, 7) : date.slice(0, 7),
    });
  }
  const n = days.length;
  const col = (iso: string) => Math.floor(daysBetween(from, iso) / step) + 1; // may fall outside 1..n
  const clamp = (c: number) => Math.min(Math.max(c, 1), n + 1);

  const todayCol = today >= from && today <= to ? col(today) : null;
  const due = sprint.milestone.dueDate;
  const sprintEndCol = due && due >= from && due <= to ? col(due) : null;

  const lanes = new Map<string, Lane>();
  for (const item of placed) {
    const due = item.dueDate as string;
    const startEstimated = !item.startDate;
    const rawStart = col(barStart(item));
    const rawEnd = col(due) + 1;
    const status = statusOf(item, map);
    const overdueDays =
      status !== "done" && status !== "waiting" && due < today ? daysBetween(due, today) : 0;
    const offRange = rawEnd <= 1 ? "before" : rawStart > n ? "after" : null;
    // Today past the range: the tail runs to the right edge.
    const tailEnd = todayCol !== null ? todayCol + 1 : today > to ? n + 1 : null;
    const bar: Bar = {
      item,
      status,
      startCol: offRange === "before" ? 1 : offRange === "after" ? n : clamp(rawStart),
      endCol: offRange === "before" ? 2 : offRange === "after" ? n + 1 : clamp(rawEnd),
      startEstimated,
      clippedStart: rawStart < 1,
      clippedEnd: rawEnd > n + 1,
      offRange,
      tail:
        overdueDays > 0 && tailEnd !== null && clamp(rawEnd) < tailEnd
          ? { startCol: clamp(rawEnd), endCol: tailEnd }
          : null,
      overdueDays,
    };
    const lane = laneFor(item, groupBy, status, lanes, hidden);
    lane.bars.push(bar);
  }

  for (const lane of lanes.values()) {
    lane.bars.sort(
      (a, b) =>
        a.startCol - b.startCol || a.endCol - b.endCol || a.item.ref.localeCompare(b.item.ref),
    );
  }
  const ordered = [...lanes.values()].sort(
    (a, b) => laneOrder(a, groupBy) - laneOrder(b, groupBy) || a.title.localeCompare(b.title),
  );

  const at = (iso: string) => daysBetween(from, iso) / step;
  return {
    days,
    unit,
    colOf: col,
    lastDay: to,
    todayAt: todayCol !== null ? at(today) : null,
    sprintEndAt: sprintEndCol !== null && due ? (daysBetween(from, due) + 1) / step : null,
    todayCol,
    sprintEndCol,
    lanes: ordered,
    unplacedCount,
    tray,
    counts,
  };
}

const STATUS_ORDER: Status[] = [
  "blocked",
  "waiting",
  "in_progress",
  "review",
  "not_started",
  "done",
];

function laneFor(
  item: SprintItem,
  groupBy: GroupBy,
  status: Status,
  lanes: Map<string, Lane>,
  hidden: ReadonlySet<string> = new Set(),
): Lane {
  let key: string;
  let lane: Omit<Lane, "bars">;
  if (groupBy === "project") {
    key = item.projectPath;
    lane = { key, title: item.projectPath };
  } else if (groupBy === "status") {
    key = status;
    lane = { key, title: STATUS_LABEL[status] };
  } else {
    // The first assignee who's a person; a ticket held only by an integration account is
    // Unassigned as far as people go.
    const person = personOf(item, hidden);
    key = person ? `@${person.username}` : "";
    lane = { key, title: person?.name ?? "Unassigned", person };
  }
  const existing = lanes.get(key);
  if (existing) return existing;
  const created = { ...lane, bars: [] };
  lanes.set(key, created);
  return created;
}

/** Unassigned last; statuses in workflow order. */
function laneOrder(lane: Lane, groupBy: GroupBy): number {
  if (groupBy === "status") return STATUS_ORDER.indexOf(lane.key as Status);
  if (groupBy === "person" && lane.key === "") return 1;
  return 0;
}

/** "18 Nov" */
export const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export const STATUS_LABEL: Record<Status, string> = {
  done: "Done",
  review: "In review",
  in_progress: "In progress",
  blocked: "Blocked",
  waiting: "Waiting",
  not_started: "Not started",
};
