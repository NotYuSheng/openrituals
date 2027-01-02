import {
  type AvailabilityResponse,
  dayAvailability,
  eachDay,
  type HealthResponse,
  holidayDates,
  patternsOf,
  type RagLevel,
  toDays,
  weekdayIndex,
} from "@openrituals/shared";

export const LEVEL_LABEL: Record<RagLevel, string> = {
  green: "Green",
  amber: "Amber",
  red: "Red",
};

const WEEKDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const fmt = (d: number) => String(Math.round(d * 10) / 10);
export const days = (d: number) => `${fmt(d)} ${fmt(d) === "1" ? "day" : "days"}`;

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

export interface StripDay {
  date: string;
  weekday: string;
  /** 1, 0.5 or 0 days available. */
  available: number;
  holiday: boolean;
  /** A half day for everyone (#599). */
  halfHoliday?: boolean;
  /** Not a working day in their pattern. */
  usualOff: boolean;
}

/** One person's days from `from` to `to`: what each day gives them, for the days-left strip. */
export function dayStrip(
  data: AvailabilityResponse,
  gitlabUserId: number,
  from: string,
  to: string,
): StripDay[] {
  const person = data.people.find((p) => p.gitlabUserId === gitlabUserId);
  if (!person || from > to) return [];
  const timeOff = data.timeOff.filter((t) => t.gitlabUserId === gitlabUserId);
  const holidays = holidayDates(data.holidays);
  return eachDay(from, to).map((date) => {
    const d = dayAvailability(date, patternsOf(person), timeOff, holidays);
    return {
      date,
      weekday: WEEKDAY[weekdayIndex(date)] as string,
      available: d.available,
      holiday: d.holiday,
      halfHoliday: d.halfHoliday !== null,
      usualOff: d.usual === 0,
    };
  });
}

/** The strip in words, for screen readers: "4 days left: Mon 23, Tue 24 (half), Thu 26". */
export function stripLabel(strip: StripDay[]): string {
  const working = strip.filter((d) => d.available > 0);
  const total = working.reduce((t, d) => t + d.available, 0);
  if (!working.length) return "No days left in the sprint";
  const list = working
    .map((d) => `${d.weekday} ${Number(d.date.slice(8))}${d.available < 1 ? " (half)" : ""}`)
    .join(", ");
  return `${days(total)} left: ${list}`;
}

/**
 * A plain-text summary to paste into a standup thread: the team's computed RAG and reasons,
 * each person's reported and computed RAG, and the tickets that need attention.
 */
/**
 * Whether Capacity and Health list someone (#326): their days count, or they have work, or
 * they've reported a status, or it's you (so you can report yours). Anyone else whose days
 * aren't counted (#313) is left out.
 */
export const listedPerson = (
  p: { counted: boolean; items: number; gitlabUserId: number | null; reported?: unknown },
  me?: number | null,
) =>
  p.counted ||
  p.items > 0 ||
  (p.reported !== undefined && p.reported !== null) ||
  (me !== undefined && me !== null && p.gitlabUserId === me);

export function healthSummary(h: HealthResponse): string {
  const lines: string[] = [];
  lines.push(`${h.milestone.title} health, ${shortDate(h.today)}: ${LEVEL_LABEL[h.team.level]}`);
  for (const r of h.team.reasons) lines.push(`- ${r.message}`);

  const people = h.people.filter((p) => p.inGroup && listedPerson(p));
  if (people.length) {
    lines.push("", "People");
    for (const p of people) {
      const reported = p.reported ? `reported ${LEVEL_LABEL[p.reported.level]}, ` : "";
      const why = p.reasons.length ? ` (${p.reasons.map((r) => r.message).join("; ")})` : "";
      // The overloaded reason already gives the numbers; otherwise add them.
      const work =
        p.daysLeft === null || p.reasons.some((r) => r.rule === "overloaded")
          ? ""
          : `; ${days(toDays(p.remaining))} of work, ${days(p.daysLeft)} left`;
      lines.push(`- ${p.name}: ${reported}computed ${LEVEL_LABEL[p.level]}${why}${work}`);
    }
  }

  if (h.tickets.length) {
    lines.push("", "Needs attention");
    for (const t of h.tickets) {
      const who = t.assignees.map((a) => a.name).join(", ") || "unassigned";
      const why = t.reasons.map((r) => r.message).join("; ");
      lines.push(`- ${t.ref} ${t.title} (${who}): ${why}. ${t.fix}`);
    }
  }
  return lines.join("\n");
}
