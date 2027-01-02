import {
  type AvailabilityResponse,
  addDays,
  asksForHelp,
  dayAvailability,
  daysBetween,
  hasBlockers,
  holidayDates,
  type Lateness,
  latenessOf,
  mentionsIn,
  patternsOf,
  type Standup,
  type StandupFeed,
  type StandupMark,
  timeOffType,
  weekdayIndex,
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
  const d = dayAvailability(date, patternsOf(person), timeOff, holidayDates(data.holidays));
  if (d.available > 0) return null;
  // The most basic reason first: a day they never work, then a holiday, then time off.
  if (d.usual === 0) return "not one of your working days";
  if (d.holiday)
    return `a day off for everyone (${[...new Set(data.holidays.filter((h) => h.date === date).map((h) => h.name))].join(", ")})`;
  const kinds = [
    ...new Set(timeOff.map((t) => timeOffType(data.types, t.kind).name.toLowerCase())),
  ];
  // A half day for everyone and the other half off (#599).
  if (d.halfHoliday) kinds.push("half a day off for everyone");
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
  // Started and not yet due (no due date: still running); of those, the latest to start, so a
  // sprint wins over a quarter or release milestone that also covers today (#311).
  const running = active
    .filter((m) => m.startDate && m.startDate <= today && (!m.dueDate || today <= m.dueDate))
    .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""));
  if (running[0]) return running[0];
  const upcoming = active
    .filter((m) => m.dueDate && m.dueDate >= today)
    .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
  return upcoming[0] ?? active[0] ?? null;
}

/**
 * The sprint a past day was in (#452): the sprint-length milestone (six weeks at most, as for
 * Health) whose dates cover it, open or closed (a sprint closed at its review still owns its
 * days); of several, the latest to start. None covers it (between sprints): null, so no
 * quarter or release milestone gets a report.
 */
export function sprintOn<
  M extends { state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], day: string): M | null {
  return (
    milestones
      .filter(
        (m) =>
          m.startDate &&
          m.dueDate &&
          m.startDate <= day &&
          day <= m.dueDate &&
          m.dueDate <= addDays(m.startDate, 42),
      )
      .sort((a, b) => (b.startDate ?? "").localeCompare(a.startDate ?? ""))[0] ?? null
  );
}

/**
 * The sprint a page opens on (#311): the one running today; between sprints, the open one that
 * ended in the last week; else the soonest upcoming active one; else the first milestone.
 */
export function openingSprint<
  M extends { state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], today: string): M | null {
  const active = milestones.filter((m) => m.state === "active");
  const running = currentSprint(milestones, today);
  if (running?.startDate && running.startDate <= today) return running;
  // Between sprints: the one that just ended (within a week) and is still open, whose review and
  // retro are coming, rather than one that hasn't started and has nothing to show yet.
  const weekAgo = addDays(today, -7);
  const ended = active
    .filter((m) => m.dueDate && m.dueDate < today && m.dueDate >= weekAgo)
    .sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? ""));
  return ended[0] ?? running ?? milestones[0] ?? null;
}

/**
 * The sprint Health opens on (#446): the oldest one past its due date and still open in GitLab
 * (not closed yet, so its health still matters); with none, the one a page opens on. Only a
 * sprint (up to six weeks long, never a quarter or release, #311) that ended in the last four
 * weeks: an old milestone nobody closed doesn't take over (#447 review).
 */
export function oldestOpenSprint<
  M extends { state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], today: string): M | null {
  const since = addDays(today, -28);
  const overdue = milestones
    .filter(
      (m) =>
        m.state === "active" &&
        m.startDate &&
        m.dueDate &&
        m.dueDate < today &&
        m.dueDate >= since &&
        m.dueDate <= addDays(m.startDate, 42),
    )
    .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""));
  return overdue[0] ?? openingSprint(milestones, today);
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
  /**
   * Your issues in a useful order (#404): lower first, then the second value (a due date,
   * "~" when none, so those go last). Without it, the sprint's order.
   */
  rank?: (i: T & { assignees: readonly { username: string }[] }) => [number, string];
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
    ...(opts.rank
      ? [...opts.items.filter((i) => mine(i))].sort((a, b) => {
          const [ra, da] = (opts.rank as NonNullable<typeof opts.rank>)(a);
          const [rb, db] = (opts.rank as NonNullable<typeof opts.rank>)(b);
          return ra - rb || da.localeCompare(db);
        })
      : opts.items.filter((i) => mine(i))),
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
        // Amber, red or a blocker (#564).
        asksForHelp(e) && mentionsIn(e.blockers, [username]).length > 0,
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
  T extends {
    ref?: string;
    state: string;
    dueDate: string | null;
    assignees: readonly { username: string }[];
  },
>(
  items: readonly T[],
  username: string | null | undefined,
  today: string,
  /** Tickets waiting on others (#273): their dates aren't theirs to keep, so not overdue. */
  waiting: ReadonlySet<string> = new Set(),
): T[] {
  if (!username) return [];
  return items.filter(
    (i) =>
      i.state === "open" &&
      i.dueDate !== null &&
      i.dueDate < today &&
      !(i.ref && waiting.has(i.ref)) &&
      i.assignees.some((a) => a.username === username),
  );
}

/** How long a waiting ticket has been quiet (#273), for its row; empty when not known. */
export function quietText(days: number | null): string {
  if (days === null) return "";
  if (days === 0) return "Changed today";
  if (days === 1) return "Changed yesterday";
  return `No change in ${days} days`;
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

/**
 * Who's off, grouped by why (#257): each reason once (any case), in the order first met,
 * capitalised. Null when no reason is known (another day than today): just "Off".
 */
export function offByReason(
  rows: readonly RosterRow[],
): { reason: string | null; rows: RosterRow[] }[] {
  const out: { reason: string | null; rows: RosterRow[] }[] = [];
  for (const r of rows) {
    const known = r.summary.trim() && r.summary.toLowerCase() !== "off";
    const reason = known ? r.summary.charAt(0).toUpperCase() + r.summary.slice(1) : null;
    const group = out.find((g) => (g.reason ?? "").toLowerCase() === (reason ?? "").toLowerCase());
    if (group) group.rows.push(r);
    else out.push({ reason, rows: [r] });
  }
  return out;
}

/** A person in Team today's roster (#199). */
export interface RosterRow {
  gitlabUserId: number;
  username: string;
  name: string;
  /** Their GitLab picture (#212). */
  avatarUrl: string | null;
  entry: Standup | null;
  mark: StandupMark | null;
  late: Lateness;
  /** One line: what would help, what got done, when they last posted, or why they're off. */
  summary: string;
  /** Their update names a blocker (#564). */
  blocked?: boolean;
  /** New to you (the update or a reply since you last opened it), or the update edited since. */
  fresh: Newness;
}

/** The first line of some text, without Markdown's marks, for a one-line summary. */
export const firstLine = (text: string) =>
  (text.split("\n").find((l) => l.trim()) ?? "")
    .replace(/^\s*(?:[-*+]|\d+\.|#{1,6})\s+/, "")
    // Paired emphasis and code marks only: an underscore inside a name (@alex_b) stays.
    .replace(/(\*\*|~~|\*|`)(\S(?:.*?\S)?)\1/g, "$2")
    // Underscores mark emphasis only at word edges, as in Markdown.
    .replace(/(?<!\w)(__|_)(\S(?:.*?\S)?)\1(?!\w)/g, "$2")
    .trim();

/**
 * Team today as a roster (#199): grouped by what's needed (asking for help, posted, not
 * posted yet, off), red before amber, each person once, with a one-line summary.
 */
/** The roster's word for a day that isn't someone's standup day (#317). */
export const NOT_A_STANDUP_DAY = "Not a standup day";

export function rosterGroups(
  feed: StandupFeed,
  day: string,
  offReasonFor: (gitlabUserId: number) => string | null,
): { help: RosterRow[]; posted: RosterRow[]; notPosted: RosterRow[]; off: RosterRow[] } {
  const col = feed.days.indexOf(day);
  const me = feed.me.gitlabUserId;
  const out = {
    help: [] as RosterRow[],
    posted: [] as RosterRow[],
    notPosted: [] as RosterRow[],
    off: [] as RosterRow[],
  };
  const weekday = weekdayIndex(day);
  for (const p of feed.people) {
    const entry =
      feed.entries.find((e) => e.gitlabUserId === p.gitlabUserId && e.date === day) ?? null;
    // Someone who posts no standups (no standup days) isn't listed, unless they posted (#317).
    if (!entry && !p.standupDays.some(Boolean)) continue;
    // Not one of their standup days: off, whether or not the record has the day (#317). Their
    // standup days as set now, as the server's record judges every day it shows.
    const notTheirDay = !p.standupDays[weekday];
    // A day the record leaves out is one nobody works (only today is kept regardless).
    const nobodyWorks = col < 0;
    const mark = col >= 0 ? (p.marks[col] ?? null) : null;
    const late = col >= 0 ? (p.late[col] ?? null) : null;
    const viewedAt = viewedAtOf(feed, p.gitlabUserId, day);
    const mine = p.gitlabUserId === me;
    const updateNews =
      entry && !entry.notWorking
        ? newnessOf(
            { createdAt: entry.postedAt ?? entry.updatedAt, editedAt: entry.editedAt },
            viewedAt,
            mine,
          )
        : null;
    const replyNew =
      Boolean(entry && !entry.notWorking) &&
      feed.responses.some(
        (r) =>
          r.owner === p.gitlabUserId &&
          r.date === day &&
          r.kind === "reply" &&
          newnessOf(r, viewedAt, r.author === me) === "new",
      );
    // A new update or reply is New; only an edit since is Edited.
    const fresh: Newness = updateNews === "new" || replyNew ? "new" : updateNews;
    const base = {
      gitlabUserId: p.gitlabUserId,
      username: p.username,
      name: p.name,
      avatarUrl: p.avatarUrl,
      entry,
      mark,
      late,
      fresh,
    };
    if (entry && !entry.notWorking) {
      // A blocker puts them at the top too, whatever their due-dates level (#564).
      const blocked = hasBlockers(entry.blockers);
      const row = {
        ...base,
        blocked,
        // What would help or the blocker, unless it only says "None" (#564 review).
        summary: firstLine(blocked ? entry.blockers : entry.done || entry.next),
      };
      (asksForHelp(entry) ? out.help : out.posted).push(row);
    } else if (
      entry?.notWorking ||
      mark === "off" ||
      mark === "not_working" ||
      notTheirDay ||
      nobodyWorks
    ) {
      out.off.push({
        ...base,
        summary: entry?.notWorking
          ? "Not working"
          : (offReasonFor(p.gitlabUserId) ??
            (notTheirDay ? NOT_A_STANDUP_DAY : nobodyWorks ? "Not a working day" : "Off")),
      });
    } else {
      const last = feed.entries
        .filter((e) => e.gitlabUserId === p.gitlabUserId && e.date < day && !e.notWorking)
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      out.notPosted.push({
        ...base,
        summary: last ? `Last posted ${dayLabel(last.date)}` : "No recent update",
      });
    }
  }
  // Red, then amber, then blocked on green or no level (#564).
  const rank = (r: RosterRow) => (r.entry?.rag === "red" ? 0 : r.entry?.rag === "amber" ? 1 : 2);
  out.help.sort((a, b) => rank(a) - rank(b));
  return out;
}

/**
 * Your own update, still due past the team's deadline (#261): when it was due, for Today's
 * reminder; null when it isn't late (or there's no deadline).
 */
export function lateReminder(input: {
  due: boolean;
  today: string;
  postBy: string | null;
  timeZone: string | null;
  from: string | null;
  now: Date;
}): { postBy: string; timeZone: string } | null {
  const { due, today, postBy, timeZone, from, now } = input;
  if (!due || !postBy || !timeZone) return null;
  const late = latenessOf({
    date: today,
    mark: "due",
    postedAt: null,
    postBy,
    timeZone,
    from,
    now,
  });
  return late === "late" ? { postBy, timeZone } : null;
}

/** Your overdue tickets (#265), most overdue first, each with how many days it's overdue. */
export function overdueRows<T extends { dueDate: string | null }>(
  items: readonly T[],
  today: string,
): (T & { daysOver: number })[] {
  return items
    .flatMap((i) => (i.dueDate ? [{ ...i, daysOver: daysBetween(i.dueDate, today) }] : []))
    .sort((a, b) => b.daysOver - a.daysOver);
}

export const overdueText = (days: number) =>
  days === 1 ? "1 day overdue" : `${days} days overdue`;

/** The parts of the session a prep item can prepare, in the session's order (#235). */
export const PREP_PARTS = [
  ["review", "For the Sprint Review"],
  ["retro", "For the Retro"],
  ["refine", "For Backlog refinement"],
  ["plan", "For Sprint Planning"],
  [null, "For the whole session"],
] as const;

/** The checklist by part (#265): what's still to do, and what's done, with counts. */
export function prepGroups<I extends { part?: string | null; done: boolean }>(
  items: readonly I[],
): { title: string; todo: I[]; done: I[]; total: number }[] {
  return PREP_PARTS.map(([part, title]) => {
    const all = items.filter((i) => (i.part ?? null) === part);
    return {
      title,
      todo: all.filter((i) => !i.done),
      done: all.filter((i) => i.done),
      total: all.length,
    };
  }).filter((g) => g.total > 0);
}

/**
 * Where each ticket at risk opens (#400): its address in the sprint when there, else built from
 * its reference and the GitLab address, so a ticket the sprint list lacks still links; null only
 * when neither is known.
 */
export function atRiskLinks(
  refs: readonly string[],
  items: readonly { ref: string; webUrl: string | null }[],
  gitlabUrl: string | null,
): { ref: string; url: string | null }[] {
  return refs.map((ref) => {
    const known = items.find((i) => i.ref === ref)?.webUrl;
    if (known) return { ref, url: known };
    // "group/project#12" (or !12 for a merge request), as GitLab writes them.
    const m = /^(.+?)([#!])(\d+)$/.exec(ref);
    if (!m || !gitlabUrl || !m[1]?.includes("/")) return { ref, url: null };
    const kind = m[2] === "!" ? "merge_requests" : "issues";
    return { ref, url: `${gitlabUrl.replace(/\/+$/, "")}/${m[1]}/-/${kind}/${m[3]}` };
  });
}

/**
 * A far day's feed (#452), ending that day, read as past: nobody is still due on it, and
 * today is still today.
 */
export function pastFeed(f: StandupFeed, today: string): StandupFeed {
  return {
    ...f,
    today,
    people: f.people.map((p) => ({
      ...p,
      marks: p.marks.map((m) => (m === "due" ? "missed" : m)),
    })),
  };
}
