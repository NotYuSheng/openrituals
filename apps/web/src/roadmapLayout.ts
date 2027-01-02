import {
  DEFAULT_STATUS_LABELS,
  type DueDateMeans,
  isStarted,
  labelledStatuses,
  MAX_RANGE_DAYS,
  type Person,
  plannedDue,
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
  /** The days it spans: see `spanOf`. */
  from: string;
  to: string;
  /**
   * Open where the due date means finished (#533), so `to` isn't a date it's due: running (drawn
   * up to today) or ahead (its start is still to come). Null: from start to due, or to finish.
   */
  ongoing: "running" | "ahead" | null;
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

/** A ticket that belongs in a row but has no date to draw it by. */
export interface Undated {
  item: SprintItem;
  status: Status;
  /** All it lacks, the date that would draw it among them. */
  missing: TrayItem["missing"];
}

export interface Lane {
  key: string;
  title: string;
  /** Set when grouping by person (null = unassigned). */
  person?: Person | null;
  bars: Bar[];
  /** Open ones with no bar for want of a date (#625): listed after those with one. */
  undated: Undated[];
  /** With no bars (#573): why there's nothing to draw. */
  note?: string;
}

/** Which tickets the Roadmap shows (#573): GitLab's open ones, closed ones, or both. */
export type TicketState = "open" | "closed" | "all";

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
  /**
   * Where the due date means finished (#533): open tickets nobody has started, with no start date.
   * Not on the timeline yet, and not a gap.
   */
  notStartedYet: TrayItem[];
  /** Tickets missing a start date, due date or assignee. */
  tray: TrayItem[];
  counts: Counts;
  /** What the team's due dates mean (#533). */
  dueDateMeans: DueDateMeans;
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

/**
 * Open and missing a date the team expects: a start or due date; or, where the due date means
 * finished (#533), a start date once it's being worked on.
 */
const needsDates = (i: SprintItem, means: DueDateMeans, map: StatusLabels) =>
  i.state === "open" &&
  (means === "finished" ? !i.startDate && isStarted(i, map) : !i.startDate || !i.dueDate);

/** The day a closed ticket was finished: its due date, else the day it was closed, here. */
const finishedOn = (i: SprintItem): string | null => {
  if (i.dueDate || !i.closedAt) return i.dueDate;
  const d = new Date(i.closedAt);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * The days a ticket spans on the timeline, or null when it can't be placed. Planned: start (else
 * the sprint's, else the due date) to due. Where the due date means finished (#533): start to
 * today while open (its start alone while that's ahead), and start to finish once closed.
 */
export function spanOf(
  i: SprintItem,
  sprintStart: string | null,
  today: string,
  means: DueDateMeans = "plan",
): Pick<Bar, "from" | "to" | "ongoing"> | null {
  if (means === "finished" && i.state === "open") {
    if (!i.startDate) return null;
    return i.startDate > today
      ? { from: i.startDate, to: i.startDate, ongoing: "ahead" }
      : { from: i.startDate, to: today, ongoing: "running" };
  }
  const to = means === "finished" ? finishedOn(i) : i.dueDate;
  if (!to) return null;
  // A closing day before the start (GitLab keeps its own dates in order): the closing day alone.
  if (i.startDate) {
    const late = means === "finished" && i.startDate > to;
    return { from: late ? to : i.startDate, to, ongoing: null };
  }
  return { from: sprintStart && sprintStart <= to ? sprintStart : to, to, ongoing: null };
}

/** Open past its due date; a waiting ticket (#273) never is: its date waits on someone else. */
export const isOverdue = (
  i: SprintItem,
  today: string,
  map: StatusLabels = DEFAULT_STATUS_LABELS,
  /** Where the due date means finished (#533), nothing is overdue. */
  means: DueDateMeans = "plan",
) => {
  const due = plannedDue(i, means);
  return i.state === "open" && due !== null && due < today && statusOf(i, map) !== "waiting";
};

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

/** GitLab usernames ignore case. */
export const sameUser = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Who can be picked for a roadmap of their own (#585): the team, and anyone with a ticket. */
export function roadmapPeople(
  items: readonly SprintItem[],
  people: readonly Person[],
  notPeople: readonly string[] = [],
): Person[] {
  const hidden = hiddenSet(notPeople);
  const by = new Map<string, Person>();
  for (const { username, name, avatarUrl } of [...people, ...items.flatMap((i) => i.assignees)]) {
    const key = username.toLowerCase();
    if (!hidden.has(key) && !by.has(key)) by.set(key, { username, name, avatarUrl });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** One person's tickets (#585), shared ones too: theirs first, so they're on this person's row. */
export const ticketsOf = (items: readonly SprintItem[], username: string): SprintItem[] =>
  items.flatMap((i) => {
    const me = i.assignees.find((a) => sameUser(a.username, username));
    return me
      ? [{ ...i, assignees: [{ ...me, username }, ...i.assignees.filter((a) => a !== me)] }]
      : [];
  });

/** Open tickets missing a start date, due date or assignee. Closed work isn't a planning gap. */
export function trayItems(
  items: SprintItem[],
  hidden: ReadonlySet<string> = new Set(),
  means: DueDateMeans = "plan",
  map: StatusLabels = DEFAULT_STATUS_LABELS,
): TrayItem[] {
  // Nobody has started it: no date to miss yet (#533).
  const startNotDue = (i: SprintItem) => means === "finished" && !isStarted(i, map);
  return items
    .filter((item) => item.state === "open")
    .map((item) => ({
      item,
      missing: [
        ...(item.startDate || startNotDue(item) ? [] : (["start date"] as const)),
        ...(item.dueDate || means === "finished" ? [] : (["due date"] as const)),
        ...(personOf(item, hidden) ? [] : (["assignee"] as const)),
      ],
    }))
    .filter((t) => t.missing.length > 0);
}

/**
 * Closed tickets with no due date (#436), a start date or not: never on the timeline, and not a planning gap, so
 * listed apart when closed tickets are shown.
 */
export function closedUndated(
  items: readonly SprintItem[],
  means: DueDateMeans = "plan",
): TrayItem[] {
  // Where the due date means finished (#533), the closing day stands in for a missing one.
  return items
    .filter(
      (item) =>
        item.state === "closed" && !(means === "finished" ? finishedOn(item) : item.dueDate),
    )
    .map((item) => ({ item, missing: [] }));
}

function matches(
  filter: Filter,
  i: SprintItem,
  today: string,
  map: StatusLabels,
  means: DueDateMeans,
): boolean {
  switch (filter) {
    case "overdue":
      return isOverdue(i, today, map, means);
    case "need_dates":
      return needsDates(i, means, map);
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
    /** What the team's due dates mean (#533): a plan, or the day it was finished. */
    dueDateMeans?: DueDateMeans;
  } = {},
): Roadmap {
  const hidden = hiddenSet(options.notPeople);
  const map = options.statusLabels ?? DEFAULT_STATUS_LABELS;
  const groupBy = options.groupBy ?? "person";
  const filter = options.filter ?? "all";
  // The date range uses every placed ticket so filtering doesn't make the chart jump.
  const means = options.dueDateMeans ?? "plan";
  const span = (i: SprintItem) => spanOf(i, sprint.milestone.startDate, today, means);
  const allPlaced = sprint.items.filter((i) => span(i) !== null);
  const unplaced = sprint.items.filter((i) => i.state === "open" && span(i) === null);
  const waitsToStart = (i: SprintItem) => means === "finished" && !isStarted(i, map);
  // In the rows without a bar (#625); one nobody has started isn't due there yet.
  const allUndated = unplaced.filter((i) => !waitsToStart(i));
  // Chips count what their filter shows in the rows, with a bar or without.
  const inRows = [...allPlaced, ...allUndated];
  const counts: Counts = {
    overdue: inRows.filter((i) => isOverdue(i, today, map, means)).length,
    need_dates: inRows.filter((i) => needsDates(i, means, map)).length,
    no_status: inRows.filter((i) => hasNoStatus(i, map)).length,
    not_started: inRows.filter((i) => isNotStarted(i, today, map)).length,
  };
  const tray = trayItems(sprint.items, hidden, means, map);
  const placed = allPlaced.filter((i) => matches(filter, i, today, map, means));
  // One with no assignee is in the tray already.
  const inTray = new Set(tray.map((t) => t.item.ref));
  const notStartedYet = unplaced
    .filter((i) => waitsToStart(i) && !inTray.has(i.ref))
    .map((item) => ({ item, missing: [] }));

  // Anchor: the milestone and today. Bars widen the range, but never so far that the
  // anchor drops out: an outlier gets clipped instead of moving the whole chart.
  const dated = allPlaced.flatMap((i) => {
    const s = span(i);
    return s ? [s.from, s.to] : [];
  });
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
    const s = span(item);
    if (!s) continue;
    const startEstimated = !item.startDate;
    const rawStart = col(s.from);
    const rawEnd = col(s.to) + 1;
    const status = statusOf(item, map);
    const overdueDays =
      means === "plan" && status !== "done" && status !== "waiting" && s.to < today
        ? daysBetween(s.to, today)
        : 0;
    const offRange = rawEnd <= 1 ? "before" : rawStart > n ? "after" : null;
    // Today past the range: the tail runs to the right edge.
    const tailEnd = todayCol !== null ? todayCol + 1 : today > to ? n + 1 : null;
    const bar: Bar = {
      item,
      status,
      ...s,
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

  for (const item of allUndated) {
    if (!matches(filter, item, today, map, means)) continue;
    const status = statusOf(item, map);
    laneFor(item, groupBy, status, lanes, hidden).undated.push({
      item,
      status,
      missing: tray.find((t) => t.item.ref === item.ref)?.missing ?? [],
    });
  }

  for (const lane of lanes.values()) {
    lane.undated.sort((a, b) => a.item.ref.localeCompare(b.item.ref));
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
    notStartedYet,
    tray,
    counts,
    dueDateMeans: means,
  };
}

/** How many tickets a row has, with a bar or without. */
export const inLane = (l: Pick<Lane, "bars" | "undated">) => l.bars.length + l.undated.length;

const tickets = (n: number) => `${n} ticket${n === 1 ? "" : "s"}`;

/**
 * Why someone's row is empty (#573): their tickets with no dates, on a teammate's row (a ticket
 * with several assignees is drawn once, on the first one's), not shown, or none.
 */
function emptyNote(
  items: readonly SprintItem[],
  state: TicketState,
  drawn: ReadonlySet<string>,
): string {
  if (items.length === 0) return "No tickets in this sprint.";
  const shown = items.filter((i) => state === "all" || i.state === state);
  const shared = shown.filter((i) => drawn.has(i.ref)).length;
  const undated = shown.length - shared;
  const other = items.length - shown.length;
  return [
    shown.length === 0 ? "Nothing to draw here." : "",
    undated ? `${tickets(undated)} with no dates to draw, listed below.` : "",
    shared ? `${tickets(shared)} shared with a teammate, on their row.` : "",
    other ? `${tickets(other)} ${state === "open" ? "completed" : "incomplete"}, not shown.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The lanes to show (#573): only tickets in the state chosen, and, by person with no filter on,
 * a row for everyone on the team, so nobody (nor their time off) disappears for want of a bar.
 */
export function shownLanes(
  full: Pick<Roadmap, "lanes">,
  options: {
    items: readonly SprintItem[];
    state: TicketState;
    groupBy: GroupBy;
    filter: Filter;
    people: readonly Person[];
    notPeople?: readonly string[];
  },
): Lane[] {
  const { items, state, groupBy, filter, people } = options;
  const lanes = full.lanes
    .map((l) => ({
      ...l,
      bars: state === "all" ? l.bars : l.bars.filter((b) => b.item.state === state),
      // All open.
      undated: state === "closed" ? [] : l.undated,
    }))
    .filter((l) => inLane(l) > 0);
  if (groupBy !== "person" || filter !== "all") return lanes;
  const hidden = hiddenSet(options.notPeople);
  const drawn = new Set(lanes.flatMap((l) => [...l.bars, ...l.undated].map((b) => b.item.ref)));
  const have = new Set(lanes.map((l) => l.key.toLowerCase()));
  const empty = people
    .filter(
      (p) => !hidden.has(p.username.toLowerCase()) && !have.has(`@${p.username}`.toLowerCase()),
    )
    .map(
      (p): Lane => ({
        key: `@${p.username}`,
        title: p.name,
        person: { username: p.username, name: p.name, avatarUrl: p.avatarUrl },
        bars: [],
        undated: [],
        note: emptyNote(
          items.filter((i) => i.assignees.some((a) => a.username === p.username)),
          state,
          drawn,
        ),
      }),
    );
  return [...lanes, ...empty].sort(
    (a, b) => laneOrder(a, groupBy) - laneOrder(b, groupBy) || a.title.localeCompare(b.title),
  );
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
  let lane: Omit<Lane, "bars" | "undated">;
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
  const created: Lane = { ...lane, bars: [], undated: [] };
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
