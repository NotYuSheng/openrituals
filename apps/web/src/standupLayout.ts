import {
  type AvailabilityResponse,
  addDays,
  dayAvailability,
  mentionsIn,
  type Standup,
  type StandupFeed,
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
 * Which tickets and merge requests the standup offers to pick. The order is stable while you
 * tap (it doesn't follow the live picks): those picked when the form opened (`pinned`), then
 * yours (assigned issues, your merge requests), then everyone else's when asked or when you
 * type a filter. Picked ones always show, filter or not, even past `limit`, and one no longer
 * offered (say, closed since) still shows via `missing` so it can be unpicked. Nobody's tickets
 * count as yours when your username isn't known.
 */
export function ticketChoices<T extends { ref: string; title: string }>(opts: {
  items: readonly (T & { assignees: readonly { username: string }[] })[];
  mergeRequests: readonly T[];
  picked: readonly string[];
  pinned: readonly string[];
  myUsername: string | null | undefined;
  showAll: boolean;
  query: string;
  expanded: boolean;
  missing: (ref: string) => T;
  limit?: number;
}): { shown: T[]; more: number; total: number } {
  const mine = (i: { assignees: readonly { username: string }[] }) =>
    Boolean(opts.myUsername && i.assignees.some((a) => a.username === opts.myUsername));
  const picked = new Set(opts.picked);
  const pinned = new Set(opts.pinned);
  const q = opts.query.trim().toLowerCase();
  const everyone = opts.showAll || q !== "";
  const offered = [...opts.items, ...opts.mergeRequests];
  const pool: T[] = [
    ...offered.filter((c) => pinned.has(c.ref)),
    ...opts.pinned.filter((r) => !offered.some((c) => c.ref === r)).map(opts.missing),
    ...opts.items.filter((i) => mine(i)),
    ...opts.mergeRequests,
    ...(everyone ? opts.items.filter((i) => !mine(i)) : []),
  ];
  // Picked since the form opened but not offered any more: shown so it can be unpicked.
  for (const r of opts.picked) {
    if (!pool.some((c) => c.ref === r) && !offered.some((c) => c.ref === r))
      pool.push(opts.missing(r));
    else if (!pool.some((c) => c.ref === r)) pool.push(offered.find((c) => c.ref === r) as T);
  }
  const seen = new Set<string>();
  const unique = pool.filter((c) => !seen.has(c.ref) && seen.add(c.ref));
  const matching = unique.filter(
    (c) =>
      !q ||
      picked.has(c.ref) ||
      c.ref.toLowerCase().includes(q) ||
      c.title.toLowerCase().includes(q),
  );
  const limit = opts.limit ?? TICKET_CHOICES_SHOWN;
  if (opts.expanded) return { shown: matching, more: 0, total: matching.length };
  // The first `limit`, plus any picked one further down, in their places.
  const shown = matching.filter((c, i) => i < limit || picked.has(c.ref));
  return { shown, more: matching.length - shown.length, total: matching.length };
}

/** How long an ask stays on the person's Today: today's and yesterday's. */
const ASK_DAYS = 2;

/**
 * Amber or red standups that @mention you (#134), newest first: someone asking you for help.
 * Your own never count.
 */
export function asksFor(feed: StandupFeed, username: string, today: string): Standup[] {
  const since = addDays(today, -(ASK_DAYS - 1));
  const me = feed.people.find((p) => p.username === username)?.gitlabUserId;
  return feed.entries.filter(
    (e) =>
      e.gitlabUserId !== me &&
      e.date >= since &&
      (e.rag === "amber" || e.rag === "red") &&
      mentionsIn(e.blockers, [username]).length > 0,
  );
}
