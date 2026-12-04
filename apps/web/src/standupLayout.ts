import {
  type AvailabilityResponse,
  dayAvailability,
  type StandupMark,
  timeOffType,
} from "@openrituals/shared";

/** Each mark in words and a symbol, so the record never relies on colour. */
export const MARK: Record<StandupMark, { symbol: string; label: string }> = {
  posted: { symbol: "✓", label: "Posted" },
  not_working: { symbol: "○", label: "Not working" },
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
  // The most basic reason first: a day they never work, then a holiday, then time off.
  if (d.usual === 0) return "not one of your working days";
  if (holiday) return `a public holiday (${holiday.name})`;
  const kinds = [
    ...new Set(timeOff.map((t) => timeOffType(data.types, t.kind).name.toLowerCase())),
  ];
  return kinds.join(" and ") || "time off";
}

/**
 * The sprint running today: an active milestone whose dates cover today, else the active one
 * due soonest from today, else any active one. (GitLab lists milestones latest due first, so
 * next sprint would otherwise win.)
 */
export function currentSprint<
  M extends { state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], today: string): M | null {
  const active = milestones.filter((m) => m.state === "active");
  const running = active.find(
    (m) => m.startDate && m.dueDate && m.startDate <= today && today <= m.dueDate,
  );
  if (running) return running;
  const upcoming = active
    .filter((m) => m.dueDate && m.dueDate >= today)
    .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
  return upcoming[0] ?? active[0] ?? null;
}

export const dayLabel = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    timeZone: "UTC",
  });
