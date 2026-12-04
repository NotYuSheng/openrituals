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

/** Ticket chips shown before "Show more" (a sprint can hold hundreds). */
export const TICKET_CHOICES_SHOWN = 8;

/**
 * Which tickets and merge requests the standup offers to pick, in order: the ones already
 * picked, then yours (assigned issues, your merge requests), then everyone else's when asked.
 * A filter matches the reference or the title; the list stops at `limit` unless expanded.
 * Nobody's tickets count as yours when your username isn't known (never everyone's).
 */
export function ticketChoices<T extends { ref: string; title: string }>(opts: {
  items: readonly (T & { assignees: readonly { username: string }[] })[];
  mergeRequests: readonly T[];
  picked: readonly string[];
  myUsername: string | null | undefined;
  showAll: boolean;
  query: string;
  expanded: boolean;
  limit?: number;
}): { shown: T[]; more: number; total: number } {
  const mine = (i: { assignees: readonly { username: string }[] }) =>
    Boolean(opts.myUsername && i.assignees.some((a) => a.username === opts.myUsername));
  const picked = new Set(opts.picked);
  const rank = (c: T) => (picked.has(c.ref) ? 0 : 1);
  const pool: T[] = [
    ...opts.items.filter((i) => picked.has(i.ref) || mine(i)),
    ...opts.mergeRequests,
    ...(opts.showAll ? opts.items.filter((i) => !picked.has(i.ref) && !mine(i)) : []),
  ];
  const seen = new Set<string>();
  const q = opts.query.trim().toLowerCase();
  const matching = pool
    .filter((c) => !seen.has(c.ref) && seen.add(c.ref))
    .filter((c) => !q || c.ref.toLowerCase().includes(q) || c.title.toLowerCase().includes(q))
    // Stable: picked first, the rest in the order above.
    .map((c, i) => ({ c, i }))
    .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
    .map(({ c }) => c);
  const limit = opts.limit ?? TICKET_CHOICES_SHOWN;
  // Picked ones always show, even past the limit.
  const keep = Math.max(limit, matching.filter((c) => picked.has(c.ref)).length);
  const shown = opts.expanded ? matching : matching.slice(0, keep);
  return { shown, more: matching.length - shown.length, total: matching.length };
}
