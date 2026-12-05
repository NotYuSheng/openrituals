import {
  type AvailabilityResponse,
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

/** "Mon", for the record's squares (#182). */
export const weekdayShort = (iso: string) =>
  iso
    ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
        weekday: "short",
        timeZone: "UTC",
      })
    : "";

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

/** How long an ask stays on the person's Today: the last two days of the team's record. */
const ASK_DAYS = 2;

/**
 * Teammates asking you for help (#134): each one's newest standup in the last two working
 * days of the record (so Friday's ask is still there on Monday), when it's amber or red and
 * @mentions you. An ask someone has since moved on from (a newer update) doesn't show.
 */
export function asksFor(feed: StandupFeed, username: string, today: string): Standup[] {
  const days = feed.days.filter((d) => d <= today);
  const since = days[Math.max(0, days.length - ASK_DAYS)] ?? today;
  const me = feed.people.find((p) => p.username === username)?.gitlabUserId;
  const newest = new Map<number, Standup>();
  for (const e of feed.entries) {
    if (e.gitlabUserId === me || e.date < since || e.date > today) continue;
    const seen = newest.get(e.gitlabUserId);
    if (!seen || e.date > seen.date || (e.date === seen.date && e.updatedAt > seen.updatedAt)) {
      newest.set(e.gitlabUserId, e);
    }
  }
  return [...newest.values()]
    .filter(
      (e) =>
        (e.rag === "amber" || e.rag === "red") && mentionsIn(e.blockers, [username]).length > 0,
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
}

/** What's new to you on an update (#182): since you last opened its page. */
export type Newness = "new" | "edited" | null;

/** When you last opened this update's page, if ever. */
export function viewedAtOf(
  feed: { views?: readonly { owner: number; date: string; viewedAt: string }[] },
  owner: number,
  date: string,
): string | null {
  return feed.views?.find((v) => v.owner === owner && v.date === date)?.viewedAt ?? null;
}

/**
 * Whether something is new to you: posted (or edited) by someone else since you last opened
 * the update's page; never opened, it's all new. Your own is never new to you.
 */
export function newnessOf(
  item: { createdAt: string; editedAt: string | null },
  viewedAt: string | null,
  mine: boolean,
): Newness {
  if (mine) return null;
  // Equal counts as new: times are to the millisecond, and one in the same millisecond as the
  // view may have come just after it.
  if (!viewedAt || item.createdAt >= viewedAt) return "new";
  if (item.editedAt && item.editedAt >= viewedAt) return "edited";
  return null;
}

/** How many replies a card in Team today shows: the latest few; the rest are on the page. */
export const REPLIES_SHOWN = 3;

/** What your standup needs today (#189): to be posted, nothing (posted), or not due. */
export type StandupTodo = "due" | "posted" | "not_due";

/**
 * Whether your standup is due today: one of your standup days, a day you work, and not posted
 * yet. Posted: it's done (a line, not the form).
 */
export function standupTodo(input: {
  posted: boolean;
  standupDays: readonly boolean[] | null;
  weekday: number;
  off: boolean;
}): StandupTodo {
  if (input.posted) return "posted";
  if (input.off || !(input.standupDays?.[input.weekday] ?? true)) return "not_due";
  return "due";
}

/**
 * Asks for help that still need you (#189): mentioned in someone's amber or red update and you
 * haven't replied, offered help, or opened it since.
 */
export function openAsks(
  feed: Pick<StandupFeed, "responses" | "views"> & { me: { gitlabUserId: number } },
  asks: readonly Standup[],
): Standup[] {
  const me = feed.me.gitlabUserId;
  return asks.filter(
    (e) =>
      !feed.responses.some(
        (r) =>
          r.owner === e.gitlabUserId &&
          r.date === e.date &&
          r.author === me &&
          (r.kind === "reply" || r.kind === "help"),
      ) && !viewedAtOf(feed, e.gitlabUserId, e.date),
  );
}

/** Your open tickets in the sprint past their due date (#189). */
export function overdueFor<
  T extends { state: string; dueDate: string | null; assignees: readonly { username: string }[] },
>(items: readonly T[], username: string | null | undefined, today: string): T[] {
  if (!username) return [];
  return items.filter(
    (i) =>
      i.state === "open" &&
      i.dueDate !== null &&
      i.dueDate < today &&
      i.assignees.some((a) => a.username === username),
  );
}

/**
 * Unread notifications that aren't on Today's list already (#189): a mention on an ask that's
 * listed, or a late notice for a standup that's listed, isn't counted twice. Returns the ones
 * to show and how many unread are left in all (the server's total, less those).
 */
export function unreadToShow<
  N extends { read: boolean; kind: string; update: { gitlabUserId: number; date: string } },
>(
  fetched: readonly N[],
  total: number,
  asks: readonly { gitlabUserId: number; date: string }[],
  standupDue: boolean,
  today: string,
): { list: N[]; count: number } {
  const unread = fetched.filter((n) => !n.read);
  const list = unread.filter(
    (n) =>
      !(
        (n.kind === "mention" &&
          asks.some((a) => a.gitlabUserId === n.update.gitlabUserId && a.date === n.update.date)) ||
        (n.kind === "late" && n.update.date === today && standupDue)
      ),
  );
  return { list, count: Math.max(0, total - (unread.length - list.length)) };
}
