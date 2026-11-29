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
  /** The start date was missing, so the bar starts at the sprint start. */
  startEstimated: boolean;
  /** Bar continues past the visible range on either side. */
  clippedStart: boolean;
  clippedEnd: boolean;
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

/**
 * Lays a sprint out on a day grid. Pure, so it can be tested without a browser.
 * The range is the milestone's dates, widened to include today and every placed bar,
 * capped at 120 days so a stray date can't produce a huge grid.
 */
export function buildRoadmap(sprint: Sprint, today: string): Roadmap {
  const placed = sprint.items.filter((i) => i.dueDate);
  const unplaced = sprint.items.filter((i) => !i.dueDate);

  const candidates = [
    sprint.milestone.startDate,
    sprint.milestone.dueDate,
    today,
    ...placed.flatMap((i) => [i.startDate, i.dueDate]),
  ].filter((d): d is string => Boolean(d));
  let from = sprint.milestone.startDate ?? candidates.reduce((a, b) => (a < b ? a : b), today);
  let to = sprint.milestone.dueDate ?? candidates.reduce((a, b) => (a > b ? a : b), today);
  if (today < from) from = today;
  if (today > to) to = today;
  for (const i of placed) {
    if (i.startDate && i.startDate < from) from = i.startDate;
    if (i.dueDate && i.dueDate > to) to = i.dueDate;
  }
  if (daysBetween(from, to) > 119) to = fromUtc(toUtc(from) + 119 * DAY_MS);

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
    const start =
      item.startDate ??
      (sprint.milestone.startDate && sprint.milestone.startDate <= due
        ? sprint.milestone.startDate
        : due);
    const rawStart = col(start);
    const rawEnd = col(due) + 1;
    const status = statusOf(item);
    const overdueDays = status !== "done" && due < today ? daysBetween(due, today) : 0;
    const bar: Bar = {
      item,
      status,
      startCol: clamp(rawStart),
      endCol: clamp(rawEnd),
      startEstimated,
      clippedStart: rawStart < 1,
      clippedEnd: rawEnd > n + 1,
      tail:
        overdueDays > 0 && todayCol !== null
          ? { startCol: clamp(rawEnd), endCol: clamp(todayCol + 1) }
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
