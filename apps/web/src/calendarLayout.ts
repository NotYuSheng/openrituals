import {
  addDays,
  type CalendarEvent,
  type CalendarKind,
  type TimeOffType,
} from "@openrituals/shared";
import { startOfWeek } from "./availabilityLayout.js";

export const KIND_NAME: Record<CalendarKind, string> = {
  sprint: "Sprint",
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
