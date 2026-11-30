import {
  type AvailabilityResponse,
  dayAvailability,
  type StandupMark,
  TIME_OFF_LABELS,
} from "@openrituals/shared";

/** Each mark in words and a symbol, so the record never relies on colour. */
export const MARK: Record<StandupMark, { symbol: string; label: string }> = {
  posted: { symbol: "✓", label: "Posted" },
  not_working: { symbol: "–", label: "Not working" },
  off: { symbol: "–", label: "Off" },
  missed: { symbol: "✗", label: "Missed" },
  due: { symbol: "…", label: "Not posted yet" },
  upcoming: { symbol: "", label: "Upcoming" },
};

/**
 * Why someone isn't working on a date, or null when they are: their time off, a public
 * holiday, or their working pattern.
 */
export function offReason(
  data: AvailabilityResponse,
  gitlabUserId: number,
  date: string,
): string | null {
  const person = data.people.find((p) => p.gitlabUserId === gitlabUserId);
  if (!person) return null;
  const timeOff = data.timeOff.filter(
    (t) => t.gitlabUserId === gitlabUserId && t.startDate <= date && t.endDate >= date,
  );
  const holiday = data.holidays.find((h) => h.date === date);
  const d = dayAvailability(date, person.pattern, timeOff, new Set(holiday ? [date] : []));
  if (d.available > 0) return null;
  if (holiday) return `a public holiday (${holiday.name})`;
  const first = timeOff[0];
  if (first) return TIME_OFF_LABELS[first.kind].toLowerCase();
  return "not one of your working days";
}

export const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    timeZone: "UTC",
  });
