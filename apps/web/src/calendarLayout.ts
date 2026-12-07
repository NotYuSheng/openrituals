import {
  addDays,
  type CalendarEvent,
  type CalendarKind,
  type RitualKind,
  type TimeOffType,
} from "@openrituals/shared";
import { startOfWeek } from "./availabilityLayout.js";

export const KIND_NAME: Record<CalendarKind, string> = {
  sprint: "Sprint",
  ritual: "Ritual",
  ticket: "Ticket",
  event: "Team event",
  start: "Starts",
  due: "Due",
  time_off: "Time off",
  holiday: "Holiday",
};

/** Starts, dues and sprints say what they are in their label; the others need the kind. */
export const withKind = (kind: CalendarKind, label: string) =>
  kind === "time_off" || kind === "holiday" || kind === "event"
    ? `${KIND_NAME[kind]}: ${label}`
    : label;

export interface DayEntry {
  id: string;
  kind: CalendarKind;
  label: string;
  url: string | null;
  /** Whose ticket or time off; null for sprints and holidays. */
  person: { username: string; name: string } | null;
  /** Ticket reference, for starts and dues. */
  ref: string | null;
  /** For time off: its type, for the look. */
  timeOffType?: TimeOffType | null;
  /** For a ritual (#361): which one, and what its page opens on (its sprint, its retro). */
  ritual?: RitualKind | null;
  milestone?: string | null;
  retro?: string | null;
}

export interface MonthDay {
  date: string;
  dayOfMonth: number;
  inMonth: boolean;
  isToday: boolean;
  entries: DayEntry[];
}

/** First and last date shown for a month: whole weeks, Monday to Sunday. */
export function monthRange(month: string): { from: string; to: string } {
  const first = `${month}-01`;
  const [y = 0, m = 1] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  return { from: startOfWeek(first), to: addDays(startOfWeek(last), 6) };
}

/** "2026-12" plus or minus months. */
export function shiftMonth(month: string, by: number): string {
  const [y = 0, m = 1] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/**
 * The month as weeks of days, each with what happens that day. A sprint shows on its first
 * and last day ("starts", "ends") rather than every day; time off shows on each day it covers.
 */
export function monthGrid(month: string, events: readonly CalendarEvent[], today: string) {
  const { from, to } = monthRange(month);
  const weeks: MonthDay[][] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (weeks.length === 0 || weeks[weeks.length - 1]?.length === 7) weeks.push([]);
    const entries: DayEntry[] = [];
    for (const e of events) {
      if (e.kind === "sprint") {
        if (e.start === d)
          entries.push({
            id: `${e.id}:s`,
            kind: e.kind,
            label: `${e.title} starts`,
            url: e.url,
            person: null,
            ref: null,
          });
        if (e.end === d)
          entries.push({
            id: `${e.id}:e`,
            kind: e.kind,
            label: `${e.title} ends`,
            url: e.url,
            person: null,
            ref: null,
          });
      } else if (e.start <= d && e.end >= d) {
        entries.push({
          id: e.id,
          kind: e.kind,
          label: e.title,
          url: e.url,
          person: e.person,
          ref: e.ref,
          timeOffType: e.timeOffType ?? null,
          ritual: e.ritual ?? null,
          milestone: e.milestone ?? null,
          retro: e.retro ?? null,
        });
      }
    }
    weeks[weeks.length - 1]?.push({
      date: d,
      dayOfMonth: Number(d.slice(8)),
      inMonth: d.startsWith(month),
      isToday: d === today,
      entries,
    });
  }
  return weeks;
}

export const monthTitle = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

// ---------- Multi-day bars (#136) ----------

/** One event's piece in one week row: columns 1–7, and whether it goes on either side. */
export interface Segment {
  event: CalendarEvent;
  startCol: number;
  /** Inclusive. */
  endCol: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
  lane: number;
}

/** Rows of bars a week shows before "+N more". */
export const VISIBLE_LANES = 3;

/** The kinds a viewer can show or hide, in words. */
export const FILTER_KINDS = [
  { id: "sprint", name: "Sprints", kinds: ["sprint"] },
  { id: "ritual", name: "Rituals", kinds: ["ritual"] },
  { id: "tickets", name: "Tickets", kinds: ["ticket", "start", "due"] },
  { id: "time_off", name: "Time off", kinds: ["time_off"] },
  { id: "event", name: "Events", kinds: ["event"] },
  { id: "holiday", name: "Holidays", kinds: ["holiday"] },
] as const satisfies readonly { id: string; name: string; kinds: readonly CalendarKind[] }[];
export type FilterKind = (typeof FILTER_KINDS)[number]["id"];

/** Whether an event shows with these kinds hidden. */
export const shown = (e: Pick<CalendarEvent, "kind">, hidden: ReadonlySet<FilterKind>) =>
  !FILTER_KINDS.some((f) => hidden.has(f.id) && (f.kinds as readonly string[]).includes(e.kind));

/**
 * A week's events as bars: each clipped to the week, packed into lanes so none overlap
 * (sprints first, then longer ones), and per day how many didn't fit in VISIBLE_LANES.
 */
export function weekSegments(
  week: readonly string[],
  events: readonly CalendarEvent[],
): { segments: Segment[]; more: number[] } {
  const first = week[0] ?? "";
  const last = week[week.length - 1] ?? "";
  const col = (d: string) => week.indexOf(d) + 1;
  const span = (e: CalendarEvent) => Date.parse(e.end) - Date.parse(e.start);
  const inWeek = events
    .filter((e) => e.start <= last && e.end >= first)
    .sort(
      (a, b) =>
        Number(b.kind === "sprint") - Number(a.kind === "sprint") ||
        span(b) - span(a) ||
        a.start.localeCompare(b.start) ||
        a.title.localeCompare(b.title),
    );
  const lanes: boolean[][] = [];
  const segments: Segment[] = [];
  const more = week.map(() => 0);
  const free = (lane: number, from: number, to: number) =>
    (lanes[lane] ?? week.map(() => false)).slice(from - 1, to).every((u) => !u);
  const take = (lane: number, from: number, to: number) => {
    while (lanes.length <= lane) lanes.push(week.map(() => false));
    for (let c = from; c <= to; c++) (lanes[lane] as boolean[])[c - 1] = true;
  };
  for (const e of inWeek) {
    const startCol = e.start < first ? 1 : col(e.start);
    const endCol = e.end > last ? week.length : col(e.end);
    const lane = [...Array(VISIBLE_LANES).keys()].find((l) => free(l, startCol, endCol));
    if (lane !== undefined) {
      take(lane, startCol, endCol);
      segments.push({
        event: e,
        startCol,
        endCol,
        continuesBefore: e.start < first,
        continuesAfter: e.end > last,
        lane,
      });
      continue;
    }
    // No row free for the whole span: shown day by day where a row is free that day, and
    // counted in "+N more" only where none is.
    for (let c = startCol; c <= endCol; c++) {
      const l = [...Array(VISIBLE_LANES).keys()].find((x) => free(x, c, c));
      if (l === undefined) {
        more[c - 1] = (more[c - 1] ?? 0) + 1;
        continue;
      }
      take(l, c, c);
      segments.push({
        event: e,
        startCol: c,
        endCol: c,
        continuesBefore: c > startCol || e.start < first,
        continuesAfter: c < endCol || e.end > last,
        lane: l,
      });
    }
  }
  return { segments, more };
}

/** "Mon 2 Nov", or "Mon 2 – Fri 6 Nov" for a span. */
export function dateRange(start: string, end: string): string {
  const day = (d: string, month: boolean) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      ...(month && { month: "short" }),
      timeZone: "UTC",
    });
  if (start === end) return day(start, true);
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${day(start, !sameMonth)} – ${day(end, true)}`;
}
