import type { Person, Sprint, SprintItem } from "@openrituals/shared";

/** Status as the roadmap draws it. Until status mapping is configurable (#23), labels decide. */
export type Status = "done" | "review" | "in_progress" | "not_started";

export function statusOf(item: SprintItem): Status {
  if (item.state === "closed") return "done";
  const labels = item.labels.map((l) => l.toLowerCase());
  if (labels.includes("status::review")) return "review";
  if (labels.includes("status::in progress")) return "in_progress";
  return "not_started";
}

export interface Day {
  date: string; // YYYY-MM-DD
  weekend: boolean;
  today: boolean;
  /** First day of a month in the range, for the month header. */
  monthStart: boolean;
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

export interface Lane {
  person: Person | null; // null = unassigned
  bars: Bar[];
}

export interface Roadmap {
  days: Day[];
  todayCol: number | null;
  sprintEndCol: number | null;
  lanes: Lane[];
  /** Tickets with no due date can't be placed (shown in the tray, #11). */
  unplaced: SprintItem[];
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
export function buildRoadmap(sprint: Sprint, today: string): Roadmap {
  const placed = sprint.items.filter((i) => i.dueDate);
  const unplaced = sprint.items.filter((i) => !i.dueDate);

  /** Where a bar starts: its start date, else the sprint start, else its due date. */
  const barStart = (i: SprintItem) => {
    const due = i.dueDate as string;
    if (i.startDate) return i.startDate;
    const ms = sprint.milestone.startDate;
    return ms && ms <= due ? ms : due;
  };

  // Anchor: the milestone and today. Bars widen the range, but never so far that the
  // anchor drops out: an outlier gets clipped instead of moving the whole chart.
  const dated = placed.flatMap((i) => [barStart(i), i.dueDate as string]);
  const anchorFrom = minDate([sprint.milestone.startDate ?? minDate(dated, today), today]);
  const anchorTo = maxDate([sprint.milestone.dueDate ?? maxDate(dated, today), today]);
  let from = minDate([anchorFrom, ...dated]);
  let to = maxDate([anchorTo, ...dated]);
  const MAX_DAYS = 120;
  if (daysBetween(from, to) + 1 > MAX_DAYS) {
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

  const days: Day[] = [];
  for (let ms = toUtc(from); ms <= toUtc(to); ms += DAY_MS) {
    const date = fromUtc(ms);
    const dow = new Date(ms).getUTCDay();
    days.push({
      date,
      weekend: dow === 0 || dow === 6,
      today: date === today,
      monthStart: days.length === 0 || date.endsWith("-01"),
    });
  }
  const n = days.length;
  const col = (iso: string) => daysBetween(from, iso) + 1; // may fall outside 1..n
  const clamp = (c: number) => Math.min(Math.max(c, 1), n + 1);

  const todayCol = today >= from && today <= to ? col(today) : null;
  const sprintEndCol =
    sprint.milestone.dueDate && sprint.milestone.dueDate <= to
      ? col(sprint.milestone.dueDate)
      : null;

  const lanes = new Map<string, Lane>();
  for (const item of placed) {
    const due = item.dueDate as string;
    const startEstimated = !item.startDate;
    const rawStart = col(barStart(item));
    const rawEnd = col(due) + 1;
    const status = statusOf(item);
    const overdueDays = status !== "done" && due < today ? daysBetween(due, today) : 0;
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
    const person = item.assignees[0] ?? null;
    const key = person?.username ?? "";
    const lane = lanes.get(key) ?? { person, bars: [] };
    lane.bars.push(bar);
    lanes.set(key, lane);
  }

  for (const lane of lanes.values()) {
    lane.bars.sort(
      (a, b) =>
        a.startCol - b.startCol || a.endCol - b.endCol || a.item.ref.localeCompare(b.item.ref),
    );
  }
  const ordered = [...lanes.values()].sort((a, b) => {
    if (!a.person) return 1;
    if (!b.person) return -1;
    return a.person.name.localeCompare(b.person.name);
  });

  return { days, todayCol, sprintEndCol, lanes: ordered, unplaced };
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
  not_started: "Not started",
};
