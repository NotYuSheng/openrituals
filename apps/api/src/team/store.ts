import {
  type AgendaItem,
  applyReview,
  type DatedPattern,
  DEFAULT_AGENDA,
  DEFAULT_TIME_OFF_TYPES,
  type Decision,
  EMPTY_REVIEW,
  EVENT_DAY_OFF,
  eachDay,
  type GoalOutcome,
  type Holiday,
  type HolidayCalendar,
  type HolidayOff,
  MAX_PINNED,
  type Notification,
  type NotificationKind,
  type PlanItemInput,
  type PlanSort,
  type Portion,
  patternOn,
  planTypeMerge,
  type RagLevel,
  type RagReported,
  type Review,
  type ReviewChange,
  type Standup,
  type StandupAhead,
  type StandupDraftInput,
  type StandupPart,
  type StandupResponse,
  type TeamEventInput,
  type TeamMessage,
  type ThreadStart,
  type TimeOff,
  type TimeOffType,
  type WorkingPattern,
  withPattern,
} from "@openrituals/shared";
import type { Sql } from "postgres";

/** A team message imported as it was (#323): its own ID, time and reactions. */
export interface ImportedMessage {
  id: string;
  author: number;
  milestone: string | null;
  text: string;
  replyTo: string | null;
  /** Exactly which it answers, within the thread (#623); without, `replyTo`. */
  quotes?: string | null;
  createdAt: string;
  reactions: { author: number; emoji: string; createdAt: string }[];
  /** Pinned for the team (#520); left unpinned once the team has its most. */
  pinned?: { by: number; at: string } | null;
}

/** An assignee's word on an estimate someone else set (#408). */
export interface EstimateConfirmation {
  seconds: number;
  gitlabUserId: number;
  confirmedAt: string;
}

/** A standup imported as it was (#322), with its own posted time. */
export type ImportedStandup = Omit<Standup, "updatedAt" | "editedAt"> & { postedAt: string };

/** importStandup on the connection given (a transaction's, in importBatch). */
async function importStandupOn(sql: Sql, groupId: number, s: ImportedStandup, replace: boolean) {
  const values = sql`
      (${groupId}, ${s.gitlabUserId}, ${s.date}::date, ${s.milestone}, ${s.tickets}::text[],
        ${s.doneTickets ?? null}::text[], ${s.nextTickets ?? null}::text[],
        ${s.noTicket ?? []}::text[],
        ${s.done}, ${s.next}, ${s.blockers}, ${s.notes ?? ""}, ${s.rag}, ${s.notWorking},
        ${s.postedAt}::timestamptz, ${s.postedAt}::timestamptz)`;
  const cols = sql`(group_id, gitlab_user_id, date, milestone_id, tickets, done_tickets,
      next_tickets, no_ticket, done, next, blockers, notes, rag, not_working, posted_at, updated_at)`;
  if (!replace) {
    const rows = await sql`
        insert into standups ${cols} values ${values}
        on conflict (group_id, gitlab_user_id, date) do nothing returning 1`;
    return rows.length ? "imported" : "exists";
  }
  const [row] = await sql<{ inserted: boolean }[]>`
      insert into standups ${cols} values ${values}
      on conflict (group_id, gitlab_user_id, date) do update set
        milestone_id = excluded.milestone_id, tickets = excluded.tickets,
        done_tickets = excluded.done_tickets, next_tickets = excluded.next_tickets,
        no_ticket = excluded.no_ticket,
        done = excluded.done,
        next = excluded.next, blockers = excluded.blockers, notes = excluded.notes,
        rag = excluded.rag, not_working = excluded.not_working, posted_at = excluded.posted_at,
        updated_at = excluded.updated_at, edited_at = null
      returning (xmax = 0) as inserted`;
  return row?.inserted ? "imported" : "replaced";
}

/** importResponse on the connection given. */
async function importResponseOn(sql: Sql, groupId: number, r: Omit<StandupResponse, "editedAt">) {
  const rows = await sql`
      insert into standup_responses (id, group_id, owner_id, date, author_id, kind, text, on_id,
        reply_to, created_at)
      select ${r.id}::uuid, ${groupId}, ${r.owner}, ${r.date}::date, ${r.author}, ${r.kind},
        ${r.text}, ${r.on}::uuid, ${r.replyTo ?? null}::uuid, ${r.createdAt}::timestamptz
      where exists (
        select 1 from standups
        where group_id = ${groupId} and gitlab_user_id = ${r.owner} and date = ${r.date}::date)
      on conflict do nothing
      returning 1`;
  return rows.length > 0;
}

/** A team message as read (#323), its reactions gathered by emoji. */
interface TeamMessageRow {
  id: string;
  author_id: string;
  milestone_id: string | null;
  text: string;
  reply_to: string | null;
  quote_id: string | null;
  created_at: Date;
  edited_at: Date | null;
  pinned_by: string | null;
  pinned_at: Date | null;
  reactions: { emoji: string; authors: (string | number)[] }[] | null;
}
const TEAM_MESSAGE_COLUMNS = `m.id, m.author_id, m.milestone_id, m.text, m.reply_to, m.quote_id,
  m.created_at, m.edited_at, m.pinned_by, m.pinned_at, (select json_agg(json_build_object('emoji', g.emoji, 'authors', g.authors)
    order by g.first) from (select emoji, json_agg(author_id order by created_at) as authors,
    min(created_at) as first from team_message_reactions where message_id = m.id
    group by emoji) g) as reactions`;
const fromTeamMessageRow = (r: TeamMessageRow): TeamMessage => ({
  id: r.id,
  author: Number(r.author_id),
  milestone: r.milestone_id,
  text: r.text,
  replyTo: r.reply_to,
  quotes: r.quote_id,
  reactions: (r.reactions ?? []).map((x) => ({ emoji: x.emoji, authors: x.authors.map(Number) })),
  createdAt: r.created_at.toISOString(),
  editedAt: r.edited_at?.toISOString() ?? null,
  pinned:
    r.pinned_by !== null && r.pinned_at
      ? { by: Number(r.pinned_by), at: r.pinned_at.toISOString() }
      : null,
});

/**
 * "Ready for the session" (#434), kept as a Get ready tick no team item can be named (item IDs
 * start with a letter or digit), with the time it was said.
 */
const readyItem = (kind: ReadyKind) => `:ready:${kind}`;
export type ReadyKind = "retro" | "session";

/** How "from the start" is kept in working_patterns.from_date (#315). */
const PATTERN_START = "0001-01-01";
const utcToday = () => new Date().toISOString().slice(0, 10);
/** Everyone's patterns over time (#315), oldest first, on the connection given. */
async function readPatternChanges(q: Sql, scope: string, userIds: number[]) {
  const out = new Map<number, DatedPattern[]>();
  if (!userIds.length) return out;
  const rows = await q<{ gitlab_user_id: string; from_date: string; days: number[] }[]>`
    select gitlab_user_id, to_char(from_date, 'YYYY-MM-DD') as from_date, days
    from working_patterns
    where scope = ${scope} and gitlab_user_id = any(${userIds}::bigint[])
    order by from_date`;
  for (const r of rows) {
    const id = Number(r.gitlab_user_id);
    const list = out.get(id) ?? [];
    list.push({
      from: r.from_date === PATTERN_START ? null : r.from_date,
      days: r.days as WorkingPattern,
    });
    out.set(id, list);
  }
  return out;
}

/** Each person's pattern in effect on a date (#315). */
const inEffect = (changes: Map<number, DatedPattern[]>, on: string) =>
  new Map([...changes].map(([id, list]) => [id, patternOn(list, on)]));

/** Removing time-off types that time off still uses, with nowhere to move it. */
export class TypesInUseError extends Error {
  constructor(readonly inUse: { id: string; name: string; entries: number }[]) {
    super(
      `Time off still uses ${inUse.map((u) => `${u.name} (${u.entries})`).join(", ")}: choose a type to move it to`,
    );
  }
}

/** Time off naming a type its scope doesn't have (it may have just been removed). */
/** A reaction's reply was deleted before the reaction was saved (#172). */
export class MissingReplyError extends Error {
  constructor(message = "No such reply on that update") {
    super(message);
  }
}

/** A reminder someone set (#518), until it's due. */
export interface StoredReminder {
  id: string;
  gitlabUserId: number;
  groupId: number;
  groupPath: string;
  /** Whose update it's about (for a reply, the update it's on; for a message, its author). */
  owner: { gitlabUserId: number; username: string; name: string };
  date: string;
  responseId: string | null;
  messageId: string | null;
  excerpt: string;
  dueAt: string;
  createdAt: string;
}

/** The sender of notices OpenRituals writes itself. */
export const OPENRITUALS_ACTOR = { gitlabUserId: 0, name: "OpenRituals" };

/** A reminder as the notification it becomes when due (#518). */
export const reminderNotification = (r: StoredReminder): NewNotification => ({
  groupId: r.groupId,
  groupPath: r.groupPath,
  recipient: r.gitlabUserId,
  kind: "reminder",
  actor: OPENRITUALS_ACTOR,
  owner: r.owner,
  date: r.date,
  responseId: r.responseId,
  messageId: r.messageId,
  onReply: r.responseId !== null,
  text: r.excerpt,
});

/** A file attached to a team (#506); its bytes are in the object store under objectKey. */
export interface StoredAttachment {
  id: string;
  groupId: number;
  uploaderId: number;
  name: string;
  contentType: string;
  size: number;
  objectKey: string;
  createdAt: string;
  attachedAt: string | null;
  unlinkedAt: string | null;
  expiresAt: string | null;
  expiredAt: string | null;
}

/** An update written ahead (#214), as stored: whose, for which team, and where they were. */
export interface StoredAhead extends StandupAhead {
  groupId: number;
  groupPath: string;
  gitlabUserId: number;
  timeZone: string | null;
  /** The agent (token) that wrote it, for the audit log when it's posted; null from a browser. */
  agent: string | null;
  tokenId: string | null;
}

/** A team's own LLM connection (#202); the key as stored (sealed), never in the clear here. */
export interface TeamLlm {
  provider: "openai" | "anthropic";
  baseUrl: string;
  apiKeySealed: string | null;
  model: string;
  timeoutSeconds: number;
  updatedAt?: string;
}

/** What deleting an update does to the sprint's reported RAG (#203). */
export interface ReportChange {
  milestoneId: string;
  to: { level: RagLevel; note: string } | null;
}

/** A notification as added (#173): what was new, to push. */
export type AddedNotification = NewNotification & { id: string; createdAt: string };

/** A team's people as last seen (#183). */
export interface Roster {
  groupId: number;
  groupPath: string;
  /** Where its people's patterns and time off live. */
  scope: string;
  members: {
    gitlabUserId: number;
    username: string;
    name: string;
    lead: boolean;
    /** GitLab access level (#298), for roles; absent in rosters kept before it. */
    accessLevel?: number;
  }[];
  /** When it was last seen (set by the store). */
  updatedAt?: string;
}

/** A notification to store (#173). */
export interface NewNotification {
  groupId: number;
  groupPath: string;
  recipient: number;
  kind: NotificationKind;
  actor: { gitlabUserId: number; name: string; avatarUrl?: string | null };
  owner: { gitlabUserId: number; username: string; name: string };
  date: string;
  /** The response it's about; null for a mention in the update itself. */
  responseId: string | null;
  /** The team conversation message it's about (#323); `owner` is then its author. */
  messageId?: string | null;
  onReply: boolean;
  text: string;
}

export type NotificationsWhich =
  | { ids: readonly string[] }
  | { all: true }
  /** Everything created up to this time (#554). */
  | { upTo: string }
  | { update: { groupId: number; owner: number; date: string } };

export class UnknownTypeError extends Error {
  constructor(readonly kind: string) {
    super(`"${kind}" isn't one of the team's time-off types`);
  }
}

/** Time off as validated input (defaults applied), plus who added it. */
export type TimeOffRecord = Omit<TimeOff, "id" | "updatedAt">;

/**
 * Where working patterns and time off are kept. Every call names a scope (the top-level
 * group's lowercase path); data in one scope is invisible from another.
 */
/** A team's Slack app (#543). The token is sealed: only the chat sender opens it. */
export interface StoredSlackApp {
  token: string;
  channel: string;
  workspace: string | null;
}

export interface AvailabilityStore {
  /** Saves (or replaces) a browser's push subscription for a person and team. */
  savePush(p: Omit<StoredPush, "id" | "lastRemindedOn">): Promise<StoredPush>;
  /** A person's subscription for this browser and team. */
  getPush(userId: number, groupId: number, endpoint: string): Promise<StoredPush | null>;
  deletePush(userId: number, groupId: number, endpoint: string): Promise<boolean>;
  /** Every subscription, for the reminder job. */
  allPush(): Promise<StoredPush[]>;
  /**
   * Claims today's reminder for a subscription: true only for the first caller, so two runs
   * (or replicas) can't both send it.
   */
  claimReminder(id: string, day: string): Promise<boolean>;
  /** Gives a claim back (the reminder couldn't be worked out), so the next run tries again. */
  releaseReminder(id: string, previous: string | null): Promise<void>;
  /** Removes a person's subscriptions for one browser, in every team (on sign-out). */
  forgetEndpoint(userId: number, endpoint: string): Promise<void>;
  /** Drops a dead endpoint (the push service said it's gone) for everyone. */
  dropEndpoint(endpoint: string): Promise<void>;
  getSession(groupId: number, milestoneId: string): Promise<StoredSession | null>;
  /** All of a team's sessions, by milestone ID (#361): when each was scheduled and held. */
  listSessions(groupId: number): Promise<Map<string, StoredSession>>;
  /**
   * Creates or changes a team's session for a milestone; fields left out are kept, and
   * decision changes (null clears one) are merged with the saved decisions under the lock,
   * so two leads deciding at once don't undo each other.
   */
  saveSession(
    groupId: number,
    milestoneId: string,
    change: SessionChange,
    by: number,
  ): Promise<StoredSession>;
  getPlan(groupId: number, milestoneId: string): Promise<StoredPlan | null>;
  /** Saves a draft plan (a saved plan goes back to draft until written again). */
  savePlan(
    groupId: number,
    milestoneId: string,
    plan: { goal: string; goalParts?: string[]; items: PlanItemInput[]; sorting?: PlanSort[] },
    by: number,
  ): Promise<StoredPlan>;
  /** Marks the plan written, only if it is still the version that was written. */
  markPlanCommitted(
    groupId: number,
    milestoneId: string,
    by: number,
    overrideReason: string | null,
    version: string,
  ): Promise<StoredPlan | null>;
  /** People's own standup days in a team (#133), by GitLab user ID; absent: the team's. */
  standupDays(groupId: number, ids: readonly number[]): Promise<Map<number, boolean[]>>;
  /** Sets (or, with null, clears) someone's own standup days in a team. */
  setStandupDays(
    groupId: number,
    gitlabUserId: number,
    days: boolean[] | null,
    by: number,
  ): Promise<void>;
  /** The team's chat webhook address, or null. */
  chatWebhook(groupId: number): Promise<string | null>;
  setChatWebhook(groupId: number, url: string | null, by: number): Promise<void>;
  /** The team's Slack app (#543), its token still sealed, or null. */
  slackApp(groupId: number): Promise<StoredSlackApp | null>;
  setSlackApp(groupId: number, app: StoredSlackApp | null, by: number): Promise<void>;
  /** Standups posted in a team from–to, newest first. */
  standups(groupId: number, from: string, to: string): Promise<Standup[]>;
  /** Each person's first standup day in a team (#321): days before it aren't missed. */
  firstStandups(groupId: number): Promise<Map<number, string>>;
  /** Replies, help and seen on a team's standups from–to (#146), oldest first. */
  standupResponses(groupId: number, from: string, to: string): Promise<StandupResponse[]>;
  /**
   * Adds a response; help and seen are once per person, a reaction once per person per emoji
   * per target (null when already there).
   */
  addStandupResponse(
    groupId: number,
    r: Omit<StandupResponse, "id" | "createdAt" | "editedAt">,
  ): Promise<StandupResponse | null>;
  /** Changes someone's own reply (#178); null when it isn't theirs, isn't a reply, or is gone. */
  editStandupReply(
    groupId: number,
    id: string,
    author: number,
    text: string,
  ): Promise<StandupResponse | null>;
  /** Changes what someone's update for a day says (#178); null when there's none. */
  editStandupText(
    groupId: number,
    gitlabUserId: number,
    date: string,
    text: Pick<Standup, "done" | "next" | "blockers" | "notes">,
  ): Promise<Standup | null>;
  /** Removes someone's own response; false when it isn't theirs or doesn't exist. */
  deleteStandupResponse(groupId: number, id: string, author: number): Promise<boolean>;
  /**
   * Removes someone's update for a day with its conversation (replies, help, seen, reactions),
   * the notifications about it (late notices stay) and who has opened it (#203). With `report`,
   * the sprint's reported RAG changes in the same transaction: to `to`, or cleared when null.
   * False when there's none.
   */
  deleteStandup(
    groupId: number,
    gitlabUserId: number,
    date: string,
    report?: ReportChange,
  ): Promise<boolean>;
  /** Keeps a team's people as last seen, for work done on a timer (#183). */
  saveRoster(roster: Roster): Promise<void>;
  /** Every team's people as last seen. */
  rosters(): Promise<Roster[]>;
  /** Claims a team's deadline run for a day; false if it's been done (#183). */
  claimDeadline(groupId: number, date: string): Promise<boolean>;
  /** A team's own LLM connection (#202), or null to use the instance's. */
  teamLlm(groupId: number): Promise<TeamLlm | null>;
  /** Sets or (null) clears a team's LLM connection. */
  setTeamLlm(groupId: number, c: TeamLlm | null, by: number): Promise<void>;
  /** Someone's standup draft for a day (#440), or null. */
  standupDraft(
    groupId: number,
    gitlabUserId: number,
    date: string,
  ): Promise<{ body: StandupDraftInput; savedAt: string } | null>;
  /** Keeps a standup draft (replacing the day's), or (null) removes it (#440). */
  setStandupDraft(
    groupId: number,
    gitlabUserId: number,
    date: string,
    body: StandupDraftInput | null,
    at: string,
  ): Promise<void>;
  /** The prep items someone has ticked for a sprint (#204). */
  prepTicks(groupId: number, milestoneId: string, gitlabUserId: number): Promise<string[]>;
  /**
   * When each person said they're ready for a sprint's retro or session (#434), by GitLab user
   * ID: a retro and the session after it are readied apart.
   */
  readyAt(groupId: number, milestoneId: string, kind: ReadyKind): Promise<Map<number, string>>;
  /** Says someone is ready (at a time), or (null) takes it back (#434). */
  setReady(
    groupId: number,
    milestoneId: string,
    kind: ReadyKind,
    gitlabUserId: number,
    at: string | null,
  ): Promise<void>;
  /** Assignees' confirmations of estimates others set (#408), by ticket. */
  estimateConfirmations(
    groupId: number,
    refs: readonly string[],
  ): Promise<Map<string, EstimateConfirmation>>;
  /** Records an assignee's word on a ticket's estimate (#408), replacing any earlier one. */
  confirmEstimate(groupId: number, c: EstimateConfirmation & { ref: string }): Promise<void>;
  /** Ticks or unticks one prep item. */
  setPrepTick(
    groupId: number,
    milestoneId: string,
    gitlabUserId: number,
    itemId: string,
    done: boolean,
  ): Promise<void>;
  /** Someone's first update written ahead for a team (#214), or null. */
  aheadOf(groupId: number, gitlabUserId: number): Promise<StoredAhead | null>;
  /** Everything someone has written ahead for a team, by day (#253). */
  aheadsOf(groupId: number, gitlabUserId: number): Promise<StoredAhead[]>;
  /** Keeps an update written ahead, replacing theirs for that team and day (#253). */
  saveAhead(a: Omit<StoredAhead, "updatedAt">): Promise<StoredAhead>;
  /** Every update written ahead, for the worker to post on its day. */
  allAhead(): Promise<StoredAhead[]>;
  /**
   * Takes someone's update written ahead for a day out of the store, so it's posted (or
   * deleted) once; null when it isn't there (taken already, or another day).
   */
  takeAhead(groupId: number, gitlabUserId: number, date: string): Promise<StoredAhead | null>;
  /** Gives a claimed run back after it failed, so the next tick tries again. */
  releaseDeadline(groupId: number, date: string): Promise<void>;
  /** Claims a team's chat reminder for a day (#93); false if already claimed. */
  claimChatReminder(groupId: number, date: string): Promise<boolean>;
  /** Gives a claimed chat reminder back, so a failed one is tried again. */
  releaseChatReminder(groupId: number, date: string): Promise<void>;
  /** When someone last opened each update's page in a team, from–to (#182). */
  standupViews(
    groupId: number,
    viewer: number,
    from: string,
    to: string,
  ): Promise<{ owner: number; date: string; viewedAt: string }[]>;
  /** Records that someone opened an update's page now; returns when. */
  viewStandup(
    groupId: number,
    viewer: number,
    owner: number,
    date: string,
    at: string,
  ): Promise<string>;
  /** Adds notifications (#173); one per person per response, an update's mention once a day. */
  addNotifications(list: readonly NewNotification[]): Promise<AddedNotification[]>;
  /** A person's browsers that take pushed notifications for a team (#173). */
  activityPush(userId: number, groupId: number): Promise<StoredPush[]>;
  /** Someone's notifications in every team, newest first; older than `before` when given (#207). */
  notifications(
    recipient: number,
    limit: number,
    before?: { at: string; id: string },
  ): Promise<Notification[]>;
  /** How many of someone's notifications are unread. */
  unreadNotifications(recipient: number): Promise<number>;
  /** Keeps a new attachment (#506). */
  addAttachment(
    a: Omit<StoredAttachment, "attachedAt" | "unlinkedAt" | "expiredAt">,
  ): Promise<StoredAttachment>;
  /** An attachment, expired or not; null when there's none. */
  attachment(id: string): Promise<StoredAttachment | null>;
  /** A team's attachments that haven't expired, newest first. */
  attachmentsIn(groupId: number): Promise<StoredAttachment[]>;
  /** Every attachment that hasn't expired, with whether any update, reply, message or draft links it. */
  liveAttachments(
    /** Only these (to look again just before removing one). */
    ids?: readonly string[],
  ): Promise<(StoredAttachment & { linked: boolean })[]>;
  /** One reply, comment, reaction or help on a team's updates, or null (#518). */
  standupResponse(groupId: number, id: string): Promise<StandupResponse | null>;
  /**
   * Keeps a reminder (#518), unless the person has `max` already ("full") or its reply or
   * message has just gone (null). Counted and added together, so parallel ones can't pass max.
   */
  addReminder(
    r: Omit<StoredReminder, "id" | "createdAt">,
    max: number,
  ): Promise<StoredReminder | "full" | null>;
  /** Someone's upcoming reminders in every team, soonest first. */
  reminders(gitlabUserId: number): Promise<StoredReminder[]>;
  /** Removes one of someone's reminders; false if they have no such reminder. */
  deleteReminder(gitlabUserId: number, id: string): Promise<boolean>;
  /**
   * Takes the reminders due by `now` out, once each, and adds their notifications; one whose
   * item has gone, or whose person has left the team, is dropped without one. Returns the
   * notifications added.
   */
  fireReminders(now: Date): Promise<AddedNotification[]>;
  /** Changes an attachment's state. */
  markAttachment(
    id: string,
    change: Partial<Pick<StoredAttachment, "attachedAt" | "unlinkedAt" | "expiredAt">>,
  ): Promise<void>;
  /** Forgets an attachment altogether. */
  removeAttachment(id: string): Promise<void>;
  /** The What's new entries someone has seen (#511). */
  whatsNewSeen(gitlabUserId: number): Promise<Set<string>>;
  /** Marks What's new entries seen; marking again changes nothing. */
  setWhatsNewSeen(gitlabUserId: number, ids: readonly string[]): Promise<void>;
  /**
   * Withdraws an update's mention notifications from people it no longer mentions (an edit
   * took them out, or the day became not working).
   */
  dropUpdateMentions(
    groupId: number,
    owner: number,
    date: string,
    keep: readonly number[],
  ): Promise<void>;
  /** Withdraws a reply's mention notifications from people an edit took out (#178). */
  dropReplyMentions(responseId: string, keep: readonly number[]): Promise<void>;
  /** Marks someone's notifications read: these, all, or all about one update. */
  readNotifications(recipient: number, which: NotificationsWhich): Promise<number>;
  /** Makes some of someone's notifications unread again (#549). */
  unreadNotificationsAgain(recipient: number, ids: readonly string[]): Promise<number>;
  /**
   * A team's conversation (#323), oldest first: a sprint's messages (and those in no sprint),
   * or those written from–to
   * (inclusive dates, UTC), or those in some threads (by their first message, #538), or
   * some by ID (#623), or all.
   */
  teamMessages(
    groupId: number,
    which: {
      milestone?: string | null;
      from?: string;
      to?: string;
      threads?: readonly string[];
      ids?: readonly string[];
    },
  ): Promise<TeamMessage[]>;
  /**
   * The messages that start a thread, oldest first (#538): a sprint's (and no sprint's), or all.
   * With `every`, answers too (#623): each message on its own.
   */
  teamThreads(groupId: number, milestone: string | null, every?: boolean): Promise<ThreadStart[]>;
  teamMessage(groupId: number, id: string): Promise<TeamMessage | null>;
  /** A team's pinned messages (#520), whatever the sprint; newest pin first. */
  pinnedTeamMessages(groupId: number): Promise<TeamMessage[]>;
  /**
   * Pins a message for the team (by someone) or unpins it (null); "full" when the team has
   * `max` pinned already, null when there's no such message. Pinning again keeps the first pin.
   */
  pinTeamMessage(
    groupId: number,
    id: string,
    by: number | null,
    max: number,
  ): Promise<TeamMessage | "full" | null>;
  /** Adds a message; an import (#322, #323) gives its own ID and time. */
  addTeamMessage(
    groupId: number,
    m: {
      author: number;
      milestone: string | null;
      text: string;
      replyTo: string | null;
      /** Exactly which it answers, within the thread (#623); without, `replyTo`. */
      quotes?: string | null;
      id?: string;
      createdAt?: string;
    },
  ): Promise<TeamMessage | null>;
  editTeamMessage(groupId: number, id: string, text: string): Promise<TeamMessage | null>;
  deleteTeamMessage(groupId: number, id: string): Promise<boolean>;
  /** Adds (on) or takes back a reaction; true when something changed. */
  reactTeamMessage(
    groupId: number,
    id: string,
    author: number,
    emoji: string,
    on: boolean,
    createdAt?: string,
  ): Promise<boolean>;
  /** Saves (or replaces) someone's standup for a day. */
  saveStandup(
    groupId: number,
    s: Omit<Standup, "updatedAt" | "postedAt" | "editedAt">,
  ): Promise<Standup>;
  /**
   * Adds a standup as it was (#322), with its own posted time: "imported"; one already there for
   * that person and day is replaced when asked ("replaced"), else left ("exists").
   */
  importStandup(
    groupId: number,
    s: ImportedStandup,
    replace: boolean,
  ): Promise<"imported" | "replaced" | "exists">;
  /**
   * Adds a reply or reaction as it was (#322), with its own ID and time; false when it's there
   * already (the same ID, or the same reaction).
   */
  importResponse(groupId: number, r: Omit<StandupResponse, "editedAt">): Promise<boolean>;
  /**
   * An import's standups, then its replies and reactions in order (a reply before what answers
   * or reacts to it), all or nothing (#322): each standup's outcome, and whether each response
   * was added.
   */
  importBatch(
    groupId: number,
    standups: readonly ImportedStandup[],
    responses: readonly Omit<StandupResponse, "editedAt">[],
    replace: boolean,
    messages?: readonly ImportedMessage[],
  ): Promise<{
    standups: ("imported" | "replaced" | "exists")[];
    responses: boolean[];
    messages: boolean[];
  }>;
  /** A person's calendar feeds in a group, newest first. */
  feeds(userId: number, groupId: number): Promise<StoredFeed[]>;
  createFeed(
    f: Omit<StoredFeed, "id" | "createdAt" | "lastUsedAt">,
    tokenHash: string,
  ): Promise<StoredFeed>;
  /** Removes one of the person's feeds; false when it isn't theirs or doesn't exist. */
  deleteFeed(userId: number, id: string): Promise<boolean>;
  /** The feed for a token hash, marking it used. */
  useFeed(tokenHash: string): Promise<StoredFeed | null>;
  /** Reported RAG for a team's sprint, by GitLab user ID. */
  reports(groupId: number, milestoneId: string): Promise<Map<number, RagReported>>;
  setReport(
    groupId: number,
    milestoneId: string,
    userId: number,
    r: { level: RagLevel; note: string },
  ): Promise<RagReported>;
  /** Removes someone's reported RAG for a sprint (#452: their update moved off it). */
  dropReport(groupId: number, milestoneId: string, userId: number): Promise<void>;
  /** A group's saved settings as stored (JSON), or null when it has none. */
  getSettings(groupId: number): Promise<unknown | null>;
  setSettings(groupId: number, settings: unknown, by: number): Promise<void>;
  /** The scope to store a team's availability under; see ScopeTeam. */
  resolveScope(team: ScopeTeam): Promise<string>;
  /**
   * Saved patterns for these people, as in effect on `on` (#315; today, UTC, by default); anyone
   * missing uses the default.
   */
  patterns(scope: string, userIds: number[], on?: string): Promise<Map<number, WorkingPattern>>;
  /** Everyone's patterns over time (#315), oldest first; anyone missing has none set. */
  patternChanges(scope: string, userIds: number[]): Promise<Map<number, DatedPattern[]>>;
  /** Sets a pattern from a date (#315), or from the start (null, the default): `withPattern`. */
  setPattern(
    scope: string,
    userId: number,
    days: WorkingPattern,
    by: number,
    from?: string | null,
  ): Promise<void>;
  /** Entries for these people overlapping from–to (inclusive), by start date. */
  timeOff(scope: string, userIds: number[], from: string, to: string): Promise<TimeOff[]>;
  getTimeOff(scope: string, id: string): Promise<TimeOff | null>;
  createTimeOff(scope: string, t: TimeOffRecord): Promise<TimeOff>;
  /** Changes an entry; createdBy is kept. Null when it no longer exists. */
  updateTimeOff(
    scope: string,
    id: string,
    t: Omit<TimeOffRecord, "createdBy">,
  ): Promise<TimeOff | null>;
  deleteTimeOff(scope: string, id: string): Promise<boolean>;
  /** A team's own events overlapping from–to (inclusive), by start date (#111). */
  teamEvents(groupId: number, from: string, to: string): Promise<StoredTeamEvent[]>;
  getTeamEvent(groupId: number, id: string): Promise<StoredTeamEvent | null>;
  createTeamEvent(groupId: number, e: TeamEventInput, by: number): Promise<StoredTeamEvent>;
  /**
   * Changes an event, if `by` may (its author, or a lead); its author is kept. Null when it no
   * longer exists or isn't `by`'s to change: the rule holds in the write itself.
   */
  updateTeamEvent(
    groupId: number,
    id: string,
    e: TeamEventInput,
    by: EventActor,
  ): Promise<StoredTeamEvent | null>;
  /** Removes an event if `by` may; false otherwise. */
  deleteTeamEvent(groupId: number, id: string, by: EventActor): Promise<boolean>;
  /** The scope's time-off types in order; a scope with none starts with the defaults. */
  timeOffTypes(scope: string): Promise<TimeOffType[]>;
  /**
   * Replaces the scope's types. Time off of a removed type moves to `reassign[removed]`;
   * throws TypesInUseError, changing nothing, if a removed type in use has no target.
   */
  replaceTimeOffTypes(
    scope: string,
    types: TimeOffType[],
    reassign: Record<string, string>,
  ): Promise<TimeOffType[]>;

  /**
   * Holidays from–to (inclusive) in calendars of these groups (lowercase paths). `own` is the
   * group being viewed: a calendar at its path owned by another group ID is left out (it
   * belonged to a group that was renamed away, and this is a new group at the old path). With
   * the group's own events nobody works during (#601).
   */
  holidays(groupPaths: string[], own: OwnGroup, from: string, to: string): Promise<Holiday[]>;
  calendars(groupPaths: string[], own: OwnGroup): Promise<StoredCalendar[]>;
  /** Points a group's calendars at its current path, after a rename. */
  relinkCalendars(own: OwnGroup): Promise<void>;
  getCalendar(id: string): Promise<StoredCalendar | null>;
  createCalendar(
    c: { groupId: number; groupPath: string; name: string; url: string | null; importedBy: number },
    holidays: HolidayRecord[],
  ): Promise<StoredCalendar>;
  /** Swaps in a fresh import; null when the calendar no longer exists. */
  replaceHolidays(
    id: string,
    holidays: HolidayRecord[],
    importedBy: number,
  ): Promise<StoredCalendar | null>;
  deleteCalendar(id: string): Promise<boolean>;
  /** A calendar's days, by date. */
  calendarDays(id: string): Promise<(HolidayRecord & { off: HolidayOff })[]>;
  /**
   * Sets the holiday a lead adds by hand on a date (#599), in the group's own calendar for them
   * (made with its first); null takes it away, and the calendar with its last.
   */
  setHoliday(
    group: { groupId: number; groupPath: string },
    date: string,
    holiday: { name: string; off: HolidayOff } | null,
    by: number,
  ): Promise<void>;
}

/**
 * What decides a team's scope (#55). Scopes are named by GitLab IDs only, never paths, so a
 * rename changes nothing and a group created at an old path can't reach the old data:
 * - "top:<id>", the top-level group's: shared by every team in the organisation;
 * - "group:<id>", one group's own, used only while nobody who can see its top-level group
 *   (a member of only a subgroup of a private group can't) has opened it. Once someone has,
 *   the group is recorded as part of that organisation and its data merged in.
 */
export interface ScopeTeam {
  groupId: number;
  /** Null when the viewer can't see the top-level group. */
  topGroupId: number | null;
  /** The top-level group's lowercase path, to adopt data stored by path before #55. */
  topPath: string;
}

export const topScope = (id: number) => `top:${id}`;
export const groupScope = (id: number) => `group:${id}`;
/** Data stored before #55 was keyed by top-level path; migration 0005 prefixed it. */
export const legacyScope = (path: string) => `legacy:${path}`;

export type HolidayRecord = { date: string; name: string; off?: HolidayOff };
/** A calendar as stored, with its address; routes decide who may see it and edit. */
export type StoredCalendar = Omit<HolidayCalendar, "editable" | "source" | "days"> & {
  /** Its days are added by hand (#599), not imported. */
  byHand: boolean;
};
export interface StoredPush {
  id: string;
  gitlabUserId: number;
  groupId: number;
  groupPath: string;
  scope: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  /** The reminder's time; null when it only pushes notifications. */
  standupTime: string | null;
  timeZone: string;
  /** Whether notifications are pushed here too (#173). */
  activity: boolean;
  lastRemindedOn: string | null;
}

interface PushRow {
  id: string;
  gitlab_user_id: string;
  group_id: string;
  group_path: string;
  scope: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  standup_time: string | null;
  time_zone: string;
  activity: boolean;
  last_reminded_on: string | null;
}

const fromPushRow = (r: PushRow): StoredPush => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  groupId: Number(r.group_id),
  groupPath: r.group_path,
  scope: r.scope,
  endpoint: r.endpoint,
  p256dh: r.p256dh,
  auth: r.auth,
  standupTime: r.standup_time,
  timeZone: r.time_zone,
  activity: r.activity,
  lastRemindedOn: r.last_reminded_on,
});

interface NotificationRow {
  id: string;
  group_path: string;
  kind: NotificationKind;
  actor_id: string;
  actor_name: string;
  actor_avatar_url: string | null;
  owner_id: string;
  owner_username: string;
  owner_name: string;
  date: string;
  response_id: string | null;
  message_id: string | null;
  on_reply: boolean;
  text: string;
  created_at: Date;
  read_at: Date | null;
}

const fromNotificationRow = (r: NotificationRow): Notification => ({
  id: r.id,
  kind: r.kind,
  group: r.group_path,
  actor: {
    gitlabUserId: Number(r.actor_id),
    name: r.actor_name,
    avatarUrl: r.actor_avatar_url,
  },
  update: {
    gitlabUserId: Number(r.owner_id),
    username: r.owner_username,
    name: r.owner_name,
    date: r.date,
  },
  message: r.message_id,
  onReply: r.on_reply,
  inReply: r.response_id !== null,
  text: r.text,
  createdAt: r.created_at.toISOString(),
  read: r.read_at !== null,
});

const PUSH_COLUMNS = `id, gitlab_user_id, group_id, group_path, scope, endpoint, p256dh, auth,
  standup_time, time_zone, activity, last_reminded_on::text as last_reminded_on`;

/** A change to a session: decisions and send-backs as changes, merged under a lock. */
export type SessionChange = Partial<StoredSession> & {
  decisionChanges?: Record<string, Decision | null>;
  sendBackChanges?: Record<string, boolean>;
  /** Steps ticked (true) or unticked (false), by ID (#235). */
  stepChanges?: Record<string, boolean>;
  /** One change to the review's record (#236), applied under the lock. */
  reviewChange?: ReviewChange;
  /** The agenda a session saved for the first time gets; one already saved keeps its own. */
  agendaIfNew?: AgendaItem[];
  /** Only while the session hasn't started (#240): checked under the lock. */
  ifNotStarted?: boolean;
};

/** A change sent with `ifNotStarted` met a session that had started (#240). */
export class SessionStartedError extends Error {}

export interface StoredSession {
  agenda: AgendaItem[];
  current: number;
  itemStartedAt: string | null;
  notes: string;
  decisions: Record<string, Decision>;
  nextMilestone: string | null;
  exportedAt: string | null;
  plannedRefs: string[] | null;
  scheduledAt: string | null;
  goalOutcome: GoalOutcome | null;
  goalNote: string;
  /** Done tickets the review sent back (decided while closed): only these get reopened. */
  sendBack: string[];
  /** Agenda steps ticked so far (#235). */
  stepsDone: string[];
  /** What the Sprint Review recorded (#236). */
  review: Review;
  /** Stakeholders are coming (#240): the Review's suggestion grows. */
  stakeholders: boolean;
  /** The slot booked for the session, in minutes; null: the agenda's total (#240). */
  slotMinutes: number | null;
  /** When an item was first started (#361): the day it was held. Set once, by the store. */
  firstStartedAt: string | null;
}

/** Saved send-backs with changes applied (true adds, false removes). */
function mergeSendBack(saved: string[], changes: Record<string, boolean> | undefined) {
  const out = new Set(saved);
  for (const [ref, on] of Object.entries(changes ?? {})) {
    if (on) out.add(ref);
    else out.delete(ref);
  }
  return [...out];
}

/** Saved decisions with changes applied (null clears one). */
function mergeDecisions(
  saved: Record<string, Decision>,
  changes: Record<string, Decision | null> | undefined,
): Record<string, Decision> {
  const out = { ...saved };
  for (const [ref, d] of Object.entries(changes ?? {})) {
    if (d === null) delete out[ref];
    else out[ref] = d;
  }
  return out;
}

const NEW_SESSION: StoredSession = {
  agenda: DEFAULT_AGENDA,
  current: -1,
  itemStartedAt: null,
  notes: "",
  decisions: {},
  nextMilestone: null,
  exportedAt: null,
  plannedRefs: null,
  scheduledAt: null,
  goalOutcome: null,
  goalNote: "",
  sendBack: [],
  stepsDone: [],
  review: EMPTY_REVIEW,
  stakeholders: false,
  slotMinutes: null,
  firstStartedAt: null,
};

interface SessionRow {
  agenda: AgendaItem[];
  current_item: number;
  item_started_at: Date | null;
  notes: string;
  decisions: Record<string, Decision>;
  next_milestone: string | null;
  exported_at: Date | null;
  planned_refs: string[] | null;
  scheduled_at: Date | null;
  goal_outcome: GoalOutcome | null;
  goal_note: string;
  send_back: string[];
  steps_done: string[];
  review: Review | null;
  stakeholders: boolean | null;
  slot_minutes: number | null;
  first_started_at: Date | null;
}

/** An agenda as stored: ones saved before #235 have no steps. */
const withSteps = (agenda: AgendaItem[]): AgendaItem[] =>
  agenda.map((a) => ({ ...a, steps: a.steps ?? [] }));

const fromSessionRow = (r: SessionRow): StoredSession => ({
  agenda: withSteps(r.agenda),
  current: r.current_item,
  itemStartedAt: r.item_started_at?.toISOString() ?? null,
  notes: r.notes,
  decisions: r.decisions,
  nextMilestone: r.next_milestone,
  exportedAt: r.exported_at?.toISOString() ?? null,
  plannedRefs: r.planned_refs,
  scheduledAt: r.scheduled_at?.toISOString() ?? null,
  goalOutcome: r.goal_outcome,
  goalNote: r.goal_note,
  sendBack: r.send_back,
  stepsDone: r.steps_done ?? [],
  // Records from before recommendations (#417) get none.
  review: { ...EMPTY_REVIEW, ...r.review },
  stakeholders: r.stakeholders ?? false,
  slotMinutes: r.slot_minutes ?? null,
  firstStartedAt: r.first_started_at?.toISOString() ?? null,
});

const SESSION_COLUMNS = `agenda, current_item, item_started_at, notes, decisions, next_milestone,
  exported_at, planned_refs, scheduled_at, goal_outcome, goal_note, send_back, steps_done, review,
  stakeholders, slot_minutes, first_started_at`;

export interface StoredPlan {
  /** Changes on every save, so a write can tell it's still marking the plan it wrote. */
  version: string;
  goal: string;
  /** The goal's parts (#480). */
  goalParts: string[];
  items: PlanItemInput[];
  /** Tickets moved between Unsorted, Backlog and Blocked (#335), written with the plan. */
  sorting: PlanSort[];
  status: "draft" | "committed";
  overrideReason: string | null;
  committedAt: string | null;
}

interface PlanRow {
  version: string;
  goal: string;
  goal_parts: string[] | null;
  items: PlanItemInput[];
  sorting: PlanSort[] | null;
  status: "draft" | "committed";
  override_reason: string | null;
  committed_at: Date | null;
}

const fromPlanRow = (r: PlanRow): StoredPlan => ({
  version: r.version,
  goal: r.goal,
  goalParts: r.goal_parts ?? [],
  items: r.items,
  sorting: r.sorting ?? [],
  status: r.status,
  overrideReason: r.override_reason,
  committedAt: r.committed_at?.toISOString() ?? null,
});

export interface StoredFeed {
  id: string;
  gitlabUserId: number;
  groupId: number;
  groupPath: string;
  kind: "me" | "team";
  createdAt: string;
  lastUsedAt: string | null;
}

interface FeedRow {
  id: string;
  gitlab_user_id: string;
  group_id: string;
  group_path: string;
  kind: "me" | "team";
  created_at: Date;
  last_used_at: Date | null;
}

const fromFeedRow = (r: FeedRow): StoredFeed => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  groupId: Number(r.group_id),
  groupPath: r.group_path,
  kind: r.kind,
  createdAt: r.created_at.toISOString(),
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
});

interface StandupRow {
  gitlab_user_id: string;
  date: string;
  milestone_id: string | null;
  tickets: string[];
  done_tickets: string[] | null;
  next_tickets: string[] | null;
  no_ticket: string[];
  done: string;
  next: string;
  blockers: string;
  notes: string;
  rag: Standup["rag"];
  not_working: boolean;
  updated_at: Date;
  posted_at: Date;
  edited_at: Date | null;
}

const STANDUP_COLUMNS = `gitlab_user_id, date::text as date, milestone_id, tickets, done_tickets, next_tickets, no_ticket, done, next,
  blockers, notes, rag, not_working, updated_at, posted_at, edited_at`;

const fromStandupRow = (r: StandupRow): Standup => ({
  gitlabUserId: Number(r.gitlab_user_id),
  date: r.date,
  milestone: r.milestone_id,
  tickets: r.tickets,
  doneTickets: r.done_tickets,
  nextTickets: r.next_tickets,
  noTicket: r.no_ticket.filter((p): p is StandupPart => p === "done" || p === "next"),
  done: r.done,
  next: r.next,
  blockers: r.blockers,
  notes: r.notes,
  rag: r.rag,
  notWorking: r.not_working,
  updatedAt: r.updated_at.toISOString(),
  postedAt: r.posted_at.toISOString(),
  editedAt: r.edited_at?.toISOString() ?? null,
});

/** A group by GitLab ID and lowercase full path. */
export type OwnGroup = { id: number; path: string };

/** Who is changing a team event: authors their own, leads any; only leads one nobody works during. */
export interface EventActor {
  gitlabUserId: number;
  lead: boolean;
  /** May change or remove one nobody works during: a lead in a browser. */
  daysOff?: boolean;
}

/** A team event as stored: its author by GitLab ID. */
export interface StoredTeamEvent {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  note: string | null;
  portion: Portion;
  /** Nobody in the team works during it (#601). */
  nobodyWorks: boolean;
  createdBy: number;
}

interface TeamEventRow {
  id: string;
  title: string;
  start_date: string;
  end_date: string;
  note: string | null;
  portion: Portion;
  nobody_works: boolean;
  created_by: string;
}

const EVENT_COLUMNS = `id, title, start_date::text as start_date, end_date::text as end_date,
  note, portion, nobody_works, created_by`;

const fromEventRow = (r: TeamEventRow): StoredTeamEvent => ({
  id: r.id,
  title: r.title,
  startDate: r.start_date,
  endDate: r.end_date,
  note: r.note,
  portion: r.portion,
  nobodyWorks: r.nobody_works,
  createdBy: Number(r.created_by),
});

interface TimeOffRow {
  id: string;
  gitlab_user_id: string;
  kind: TimeOff["kind"];
  start_date: string;
  end_date: string;
  portion: TimeOff["portion"];
  reachable: boolean;
  note: string;
  created_by: string;
  updated_at: Date;
}

const fromRow = (r: TimeOffRow): TimeOff => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  kind: r.kind,
  startDate: r.start_date,
  endDate: r.end_date,
  portion: r.portion,
  reachable: r.reachable,
  note: r.note,
  createdBy: Number(r.created_by),
  updatedAt: r.updated_at.toISOString(),
});

/** What the calendar of holidays added by hand is called (#599). */
const BY_HAND_NAME = "Added by hand";

/** UUID shape: anything else can't exist, and Postgres would reject it with an error. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Dates come back as text so no time zone conversion can shift them by a day.
const COLUMNS = `id, gitlab_user_id, kind, start_date::text as start_date,
  end_date::text as end_date, portion, reachable, note, created_by, updated_at`;

interface CalendarRow {
  id: string;
  group_id: string;
  group_path: string;
  name: string;
  url: string | null;
  by_hand: boolean;
  imported_by: string;
  imported_at: Date;
  holidays: number;
  first_date: string | null;
  last_date: string | null;
}

const fromCalendarRow = (r: CalendarRow): StoredCalendar => ({
  id: r.id,
  name: r.name,
  group: r.group_path,
  groupId: Number(r.group_id),
  url: r.url,
  byHand: r.by_hand,
  holidays: Number(r.holidays),
  firstDate: r.first_date,
  lastDate: r.last_date,
  importedBy: Number(r.imported_by),
  importedAt: r.imported_at.toISOString(),
});

export class PgAvailabilityStore implements AvailabilityStore {
  constructor(private readonly sql: Sql) {}

  async savePush(p: Omit<StoredPush, "id" | "lastRemindedOn">) {
    const [row] = await this.sql<PushRow[]>`
      insert into push_subscriptions (gitlab_user_id, group_id, group_path, scope, endpoint,
        p256dh, auth, standup_time, time_zone, activity)
      values (${p.gitlabUserId}, ${p.groupId}, ${p.groupPath}, ${p.scope}, ${p.endpoint},
        ${p.p256dh}, ${p.auth}, ${p.standupTime}, ${p.timeZone}, ${p.activity ?? false})
      on conflict (endpoint, group_id) do update set gitlab_user_id = excluded.gitlab_user_id,
        group_path = excluded.group_path, scope = excluded.scope, p256dh = excluded.p256dh,
        auth = excluded.auth, standup_time = excluded.standup_time,
        time_zone = excluded.time_zone, activity = excluded.activity,
        -- A new time or zone may fall later today; the same one keeps today's reminder done.
        last_reminded_on = case
          when push_subscriptions.standup_time = excluded.standup_time
            and push_subscriptions.time_zone = excluded.time_zone
          then push_subscriptions.last_reminded_on else null end
      returning ${this.sql.unsafe(PUSH_COLUMNS)}`;
    return fromPushRow(row as PushRow);
  }

  async getPush(userId: number, groupId: number, endpoint: string) {
    const [row] = await this.sql<PushRow[]>`
      select ${this.sql.unsafe(PUSH_COLUMNS)} from push_subscriptions
      where gitlab_user_id = ${userId} and group_id = ${groupId} and endpoint = ${endpoint}`;
    return row ? fromPushRow(row) : null;
  }

  async deletePush(userId: number, groupId: number, endpoint: string) {
    const res = await this.sql`
      delete from push_subscriptions
      where gitlab_user_id = ${userId} and group_id = ${groupId} and endpoint = ${endpoint}`;
    return res.count > 0;
  }

  async allPush() {
    const rows = await this.sql<PushRow[]>`
      select ${this.sql.unsafe(PUSH_COLUMNS)} from push_subscriptions`;
    return rows.map(fromPushRow);
  }

  async claimReminder(id: string, day: string) {
    const res = await this.sql`
      update push_subscriptions set last_reminded_on = ${day}::date
      where id = ${id}::uuid and last_reminded_on is distinct from ${day}::date`;
    return res.count > 0;
  }

  async releaseReminder(id: string, previous: string | null) {
    await this.sql`
      update push_subscriptions set last_reminded_on = ${previous}::date where id = ${id}::uuid`;
  }

  async forgetEndpoint(userId: number, endpoint: string) {
    await this.sql`
      delete from push_subscriptions where gitlab_user_id = ${userId} and endpoint = ${endpoint}`;
  }

  async dropEndpoint(endpoint: string) {
    await this.sql`delete from push_subscriptions where endpoint = ${endpoint}`;
  }

  async getSession(groupId: number, milestoneId: string) {
    const [row] = await this.sql<SessionRow[]>`
      select ${this.sql.unsafe(SESSION_COLUMNS)} from sprint_sessions
      where group_id = ${groupId} and milestone_id = ${milestoneId}`;
    return row ? fromSessionRow(row) : null;
  }

  async listSessions(groupId: number) {
    const rows = await this.sql<(SessionRow & { milestone_id: string })[]>`
      select milestone_id, ${this.sql.unsafe(SESSION_COLUMNS)} from sprint_sessions
      where group_id = ${groupId}`;
    return new Map(rows.map((r) => [r.milestone_id, fromSessionRow(r)]));
  }

  async saveSession(groupId: number, milestoneId: string, change: SessionChange, by: number) {
    // Read, merge and write in one transaction, so two leads' changes don't undo each other.
    return this.sql.begin(async (tx) => {
      const q = tx as unknown as Sql;
      const [row] = await q<SessionRow[]>`
        select ${q.unsafe(SESSION_COLUMNS)} from sprint_sessions
        where group_id = ${groupId} and milestone_id = ${milestoneId} for update`;
      const {
        decisionChanges,
        sendBackChanges,
        stepChanges,
        reviewChange,
        ifNotStarted,
        agendaIfNew,
        ...rest
      } = change;
      const base = row
        ? fromSessionRow(row)
        : { ...NEW_SESSION, ...(agendaIfNew && { agenda: agendaIfNew }) };
      if (ifNotStarted && base.current >= 0) {
        throw new SessionStartedError("The session has started");
      }
      const next = {
        ...base,
        ...rest,
        decisions: mergeDecisions(rest.decisions ?? base.decisions, decisionChanges),
        sendBack: mergeSendBack(rest.sendBack ?? base.sendBack, sendBackChanges),
        stepsDone: mergeSendBack(rest.stepsDone ?? base.stepsDone, stepChanges),
        review: reviewChange ? applyReview(base.review, reviewChange) : base.review,
        // Set once, when an item first starts; never by a change.
        firstStartedAt: base.firstStartedAt ?? rest.itemStartedAt ?? null,
      };
      const [saved] = await q<SessionRow[]>`
        insert into sprint_sessions (group_id, milestone_id, agenda, current_item, item_started_at,
          notes, decisions, next_milestone, exported_at, planned_refs, scheduled_at,
          goal_outcome, goal_note, send_back, steps_done, review, stakeholders, slot_minutes,
          first_started_at, updated_by)
        values (${groupId}, ${milestoneId}, ${q.json(next.agenda as never)}, ${next.current},
          ${next.itemStartedAt}::timestamptz, ${next.notes}, ${q.json(next.decisions as never)},
          ${next.nextMilestone}, ${next.exportedAt}::timestamptz,
          ${next.plannedRefs === null ? null : q.json(next.plannedRefs as never)},
          ${next.scheduledAt}::timestamptz, ${next.goalOutcome}, ${next.goalNote},
          ${q.json(next.sendBack as never)}, ${q.json(next.stepsDone as never)},
          ${q.json(next.review as never)}, ${next.stakeholders}, ${next.slotMinutes},
          ${next.firstStartedAt}::timestamptz, ${by})
        on conflict (group_id, milestone_id) do update set agenda = excluded.agenda,
          current_item = excluded.current_item, item_started_at = excluded.item_started_at,
          notes = excluded.notes, decisions = excluded.decisions,
          next_milestone = excluded.next_milestone, exported_at = excluded.exported_at,
          planned_refs = excluded.planned_refs, scheduled_at = excluded.scheduled_at,
          goal_outcome = excluded.goal_outcome, goal_note = excluded.goal_note,
          send_back = excluded.send_back, steps_done = excluded.steps_done,
          review = excluded.review, stakeholders = excluded.stakeholders,
          slot_minutes = excluded.slot_minutes, first_started_at = excluded.first_started_at,
          updated_by = excluded.updated_by, updated_at = now()
        returning ${q.unsafe(SESSION_COLUMNS)}`;
      return fromSessionRow(saved as SessionRow);
    });
  }

  async getPlan(groupId: number, milestoneId: string) {
    const [row] = await this.sql<PlanRow[]>`
      select updated_at::text as version, goal, goal_parts, items, sorting, status, override_reason, committed_at
      from plans
      where group_id = ${groupId} and milestone_id = ${milestoneId}`;
    return row ? fromPlanRow(row) : null;
  }

  async savePlan(
    groupId: number,
    milestoneId: string,
    plan: { goal: string; goalParts?: string[]; items: PlanItemInput[]; sorting?: PlanSort[] },
    by: number,
  ) {
    const [row] = await this.sql<PlanRow[]>`
      insert into plans (group_id, milestone_id, goal, goal_parts, items, sorting, updated_by)
      values (${groupId}, ${milestoneId}, ${plan.goal}, ${this.sql.json((plan.goalParts ?? []) as never)},
        ${this.sql.json(plan.items as never)}, ${this.sql.json((plan.sorting ?? []) as never)}, ${by})
      on conflict (group_id, milestone_id) do update set goal = excluded.goal, goal_parts = excluded.goal_parts,
        items = excluded.items, sorting = excluded.sorting, status = 'draft', override_reason = null, committed_by = null,
        committed_at = null, updated_by = excluded.updated_by, updated_at = now()
      returning updated_at::text as version, goal, goal_parts, items, sorting, status, override_reason, committed_at`;
    return fromPlanRow(row as PlanRow);
  }

  async markPlanCommitted(
    groupId: number,
    milestoneId: string,
    by: number,
    overrideReason: string | null,
    version: string,
  ) {
    const [row] = await this.sql<PlanRow[]>`
      update plans set status = 'committed', override_reason = ${overrideReason},
        committed_by = ${by}, committed_at = now(),
        -- Written: GitLab's labels say where each issue is now (#335).
        sorting = '[]'
      where group_id = ${groupId} and milestone_id = ${milestoneId}
        and updated_at::text = ${version}
      returning updated_at::text as version, goal, goal_parts, items, sorting, status, override_reason, committed_at`;
    return row ? fromPlanRow(row) : null;
  }

  async standupDays(groupId: number, ids: readonly number[]) {
    if (!ids.length) return new Map<number, boolean[]>();
    const rows = await this.sql<{ gitlab_user_id: string; days: boolean[] }[]>`
      select gitlab_user_id, days from standup_days
      where group_id = ${groupId} and gitlab_user_id = any(${ids as number[]}::bigint[])`;
    return new Map(rows.map((r) => [Number(r.gitlab_user_id), r.days]));
  }

  async setStandupDays(groupId: number, gitlabUserId: number, days: boolean[] | null, by: number) {
    if (days === null) {
      await this.sql`
        delete from standup_days where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId}`;
      return;
    }
    await this.sql`
      insert into standup_days (group_id, gitlab_user_id, days, updated_by)
      values (${groupId}, ${gitlabUserId}, ${this.sql.json(days)}, ${by})
      on conflict (group_id, gitlab_user_id) do update set days = excluded.days,
        updated_by = excluded.updated_by, updated_at = now()`;
  }

  async chatWebhook(groupId: number) {
    const [row] = await this.sql<{ chat_webhook_url: string | null }[]>`
      select chat_webhook_url from team_integrations where group_id = ${groupId}`;
    return row?.chat_webhook_url ?? null;
  }

  async setChatWebhook(groupId: number, url: string | null, by: number) {
    await this.sql`
      insert into team_integrations (group_id, chat_webhook_url, updated_by)
      values (${groupId}, ${url}, ${by})
      on conflict (group_id) do update set chat_webhook_url = excluded.chat_webhook_url,
        updated_by = excluded.updated_by, updated_at = now()`;
  }

  async slackApp(groupId: number) {
    const [row] = await this.sql<
      { slack_token: string | null; slack_channel: string | null; slack_workspace: string | null }[]
    >`
      select slack_token, slack_channel, slack_workspace from team_integrations
      where group_id = ${groupId}`;
    if (!row?.slack_token || !row.slack_channel) return null;
    return { token: row.slack_token, channel: row.slack_channel, workspace: row.slack_workspace };
  }

  async setSlackApp(groupId: number, app: StoredSlackApp | null, by: number) {
    await this.sql`
      insert into team_integrations (group_id, slack_token, slack_channel, slack_workspace, updated_by)
      values (${groupId}, ${app?.token ?? null}, ${app?.channel ?? null},
        ${app?.workspace ?? null}, ${by})
      on conflict (group_id) do update set slack_token = excluded.slack_token,
        slack_channel = excluded.slack_channel, slack_workspace = excluded.slack_workspace,
        updated_by = excluded.updated_by, updated_at = now()`;
  }

  async standups(groupId: number, from: string, to: string) {
    const rows = await this.sql<StandupRow[]>`
      select ${this.sql.unsafe(STANDUP_COLUMNS)} from standups
      where group_id = ${groupId} and date between ${from}::date and ${to}::date
      order by date desc, updated_at desc`;
    return rows.map(fromStandupRow);
  }

  async firstStandups(groupId: number) {
    const rows = await this.sql<{ gitlab_user_id: string; first: string }[]>`
      select gitlab_user_id, to_char(min(date), 'YYYY-MM-DD') as first from standups
      where group_id = ${groupId} group by gitlab_user_id`;
    return new Map(rows.map((r) => [Number(r.gitlab_user_id), r.first]));
  }

  async standupResponses(groupId: number, from: string, to: string) {
    const rows = await this.sql<
      {
        id: string;
        owner_id: string;
        date: Date | string;
        author_id: string;
        kind: StandupResponse["kind"];
        text: string;
        on_id: string | null;
        reply_to: string | null;
        created_at: Date;
        edited_at: Date | null;
      }[]
    >`
      select id, owner_id, date, author_id, kind, text, on_id, reply_to, created_at, edited_at
      from standup_responses
      where group_id = ${groupId} and date between ${from}::date and ${to}::date
      order by created_at, id`;
    return rows.map((r) => ({
      id: r.id,
      owner: Number(r.owner_id),
      date: typeof r.date === "string" ? r.date.slice(0, 10) : r.date.toISOString().slice(0, 10),
      author: Number(r.author_id),
      kind: r.kind,
      text: r.text,
      on: r.on_id,
      replyTo: r.reply_to,
      editedAt: r.edited_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async editStandupReply(groupId: number, id: string, author: number, text: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<{ id: string }[]>`
      update standup_responses set text = ${text}, edited_at = now()
      where id = ${id}::uuid and group_id = ${groupId} and author_id = ${author} and kind = 'reply'
      returning id, date::text as date`;
    if (!row) return null;
    const date = (row as unknown as { date: string }).date;
    return (await this.standupResponses(groupId, date, date)).find((x) => x.id === id) ?? null;
  }

  async addStandupResponse(
    groupId: number,
    r: Omit<StandupResponse, "id" | "createdAt" | "editedAt">,
  ) {
    let row: { id: string; created_at: Date } | undefined;
    try {
      // Only while the update is there: it may be deleted between the route's check and here
      // (#203), and a response left behind would turn up on the next one posted that day.
      [row] = await this.sql<{ id: string; created_at: Date }[]>`
        insert into standup_responses (group_id, owner_id, date, author_id, kind, text, on_id,
          reply_to)
        select ${groupId}, ${r.owner}, ${r.date}::date, ${r.author}, ${r.kind}, ${r.text},
          ${r.on}::uuid, ${r.replyTo ?? null}::uuid
        where exists (
          select 1 from standups
          where group_id = ${groupId} and gitlab_user_id = ${r.owner} and date = ${r.date}::date
          for key share)
        on conflict do nothing
        returning id, created_at`;
      if (!row) {
        const [there] = await this.sql`
          select 1 from standups
          where group_id = ${groupId} and gitlab_user_id = ${r.owner} and date = ${r.date}::date`;
        if (!there) throw new MissingReplyError("That update has been deleted");
      }
    } catch (err) {
      // The reply went between the route's check and the insert.
      if ((err as { code?: string }).code === "23503") throw new MissingReplyError();
      throw err;
    }
    return row
      ? { ...r, id: row.id, editedAt: null, createdAt: row.created_at.toISOString() }
      : null;
  }

  async saveRoster(r: Roster) {
    await this.sql`
      insert into team_rosters (group_id, group_path, scope, members)
      values (${r.groupId}, ${r.groupPath}, ${r.scope}, ${this.sql.json(r.members)})
      on conflict (group_id) do update set group_path = excluded.group_path,
        scope = excluded.scope, members = excluded.members, updated_at = now()`;
  }

  async rosters() {
    const rows = await this.sql<
      {
        group_id: string;
        group_path: string;
        scope: string;
        members: Roster["members"];
        updated_at: Date;
      }[]
    >`select group_id, group_path, scope, members, updated_at from team_rosters`;
    return rows.map((r) => ({
      groupId: Number(r.group_id),
      groupPath: r.group_path,
      scope: r.scope,
      members: r.members,
      updatedAt: r.updated_at.toISOString(),
    }));
  }

  async claimDeadline(groupId: number, date: string) {
    const rows = await this.sql`
      insert into standup_deadline_runs (group_id, date) values (${groupId}, ${date}::date)
      on conflict do nothing returning group_id`;
    return rows.length > 0;
  }

  async releaseDeadline(groupId: number, date: string) {
    await this.sql`
      delete from standup_deadline_runs where group_id = ${groupId} and date = ${date}::date`;
  }

  async claimChatReminder(groupId: number, date: string) {
    const rows = await this.sql`
      insert into standup_chat_reminder_runs (group_id, date) values (${groupId}, ${date}::date)
      on conflict do nothing returning group_id`;
    return rows.length > 0;
  }

  async releaseChatReminder(groupId: number, date: string) {
    await this.sql`
      delete from standup_chat_reminder_runs
      where group_id = ${groupId} and date = ${date}::date`;
  }

  async standupViews(groupId: number, viewer: number, from: string, to: string) {
    const rows = await this.sql<{ owner_id: string; date: string; viewed_at: Date }[]>`
      select owner_id, date::text as date, viewed_at from standup_views
      where group_id = ${groupId} and viewer_id = ${viewer}
        and date between ${from}::date and ${to}::date`;
    return rows.map((r) => ({
      owner: Number(r.owner_id),
      date: r.date,
      viewedAt: r.viewed_at.toISOString(),
    }));
  }

  async viewStandup(groupId: number, viewer: number, owner: number, date: string, at: string) {
    // Kept to the millisecond, as the times it's compared with reach the browser; never moved back.
    const [row] = await this.sql<{ viewed_at: Date }[]>`
      insert into standup_views (group_id, viewer_id, owner_id, date, viewed_at)
      values (${groupId}, ${viewer}, ${owner}, ${date}::date, ${at}::timestamptz)
      on conflict (group_id, viewer_id, owner_id, date) do update
        set viewed_at = greatest(standup_views.viewed_at, excluded.viewed_at)
      returning viewed_at`;
    return (row as { viewed_at: Date }).viewed_at.toISOString();
  }

  async activityPush(userId: number, groupId: number) {
    const rows = await this.sql<PushRow[]>`
      select ${this.sql.unsafe(PUSH_COLUMNS)} from push_subscriptions
      where gitlab_user_id = ${userId} and group_id = ${groupId} and activity`;
    return rows.map(fromPushRow);
  }

  async addNotifications(list: readonly NewNotification[]) {
    const added: AddedNotification[] = [];
    for (const n of list) {
      // A response deleted meanwhile takes its notifications with it, so none to add.
      const [row] = await this.sql<{ id: string; created_at: Date }[]>`
        insert into notifications (group_id, group_path, recipient_id, kind, actor_id, actor_name,
          actor_avatar_url, owner_id, owner_username, owner_name, date, response_id, message_id,
          on_reply, text)
        select ${n.groupId}, ${n.groupPath}, ${n.recipient}, ${n.kind}, ${n.actor.gitlabUserId},
          ${n.actor.name}, ${n.actor.avatarUrl ?? null}, ${n.owner.gitlabUserId}, ${n.owner.username}, ${n.owner.name},
          ${n.date}::date, ${n.responseId}::uuid, ${n.messageId ?? null}::uuid, ${n.onReply}, ${n.text}
        where (${n.responseId}::uuid is null
            or exists (select 1 from standup_responses where id = ${n.responseId}::uuid))
          and (${n.messageId ?? null}::uuid is null
            or exists (select 1 from team_messages where id = ${n.messageId ?? null}::uuid))
        on conflict do nothing
        returning id, created_at`;
      if (row) added.push({ ...n, id: row.id, createdAt: row.created_at.toISOString() });
    }
    return added;
  }

  async dropUpdateMentions(groupId: number, owner: number, date: string, keep: readonly number[]) {
    await this.sql`
      delete from notifications
      where group_id = ${groupId} and owner_id = ${owner} and date = ${date}::date
        and response_id is null and kind = 'mention'
        and not (recipient_id = any(${keep as number[]}::bigint[]))`;
  }

  async dropReplyMentions(responseId: string, keep: readonly number[]) {
    if (!UUID.test(responseId)) return;
    await this.sql`
      delete from notifications
      where response_id = ${responseId}::uuid and kind = 'mention'
        and not (recipient_id = any(${keep as number[]}::bigint[]))`;
  }

  async notifications(recipient: number, limit: number, before?: { at: string; id: string }) {
    // To the millisecond, as cursors carry it (#207): rows in one millisecond are never skipped.
    const after = before
      ? this
          .sql`and (date_trunc('milliseconds', created_at), id) < (${before.at}::timestamptz, ${before.id}::uuid)`
      : this.sql``;
    const rows = await this.sql<NotificationRow[]>`
      select id, group_path, kind, actor_id, actor_name, actor_avatar_url, owner_id,
        owner_username, owner_name, date::text as date, response_id, message_id, on_reply, text,
        created_at, read_at
      from notifications where recipient_id = ${recipient} ${after}
      order by date_trunc('milliseconds', created_at) desc, id desc limit ${limit}`;
    return rows.map(fromNotificationRow);
  }

  async addAttachment(a: Omit<StoredAttachment, "attachedAt" | "unlinkedAt" | "expiredAt">) {
    const [row] = await this.sql<AttachmentRow[]>`
      insert into attachments (id, group_id, uploader_id, name, content_type, size, object_key,
        expires_at, created_at)
      values (${a.id}::uuid, ${a.groupId}, ${a.uploaderId}, ${a.name}, ${a.contentType}, ${a.size},
        ${a.objectKey}, ${a.expiresAt}::timestamptz, ${a.createdAt}::timestamptz)
      returning *`;
    return fromAttachmentRow(row as AttachmentRow);
  }

  async attachment(id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<AttachmentRow[]>`select * from attachments where id = ${id}::uuid`;
    return row ? fromAttachmentRow(row) : null;
  }

  async attachmentsIn(groupId: number) {
    const rows = await this.sql<AttachmentRow[]>`
      select * from attachments where group_id = ${groupId} and expired_at is null
      order by created_at desc`;
    return rows.map(fromAttachmentRow);
  }

  async liveAttachments(ids?: readonly string[]) {
    // Linked: any text of the team's that names it (#506): updates, written ahead, drafts,
    // replies and comments, and the team conversation.
    const rows = await this.sql<(AttachmentRow & { linked: boolean })[]>`
      select a.*, (
        exists (select 1 from standups s where s.group_id = a.group_id
          and (s.done || ' ' || s.next || ' ' || s.blockers || ' ' || s.notes) ilike '%' || a.id::text || '%')
        or exists (select 1 from standups_ahead x where x.group_id = a.group_id
          and x.input::text ilike '%' || a.id::text || '%')
        or exists (select 1 from standup_drafts d where d.group_id = a.group_id
          and d.body::text ilike '%' || a.id::text || '%')
        or exists (select 1 from standup_responses r where r.group_id = a.group_id
          and r.text ilike '%' || a.id::text || '%')
        or exists (select 1 from team_messages m where m.group_id = a.group_id
          and m.text ilike '%' || a.id::text || '%')
        or exists (select 1 from sprint_sessions v where v.group_id = a.group_id
          and (v.review->'presenting')::text ilike '%' || a.id::text || '%')
      ) as linked
      from attachments a where a.expired_at is null
        ${ids ? this.sql`and a.id = any(${ids as string[]}::uuid[])` : this.sql``}`;
    return rows.map((r) => ({ ...fromAttachmentRow(r), linked: r.linked }));
  }

  async standupResponse(groupId: number, id: string) {
    if (!UUID.test(id)) return null;
    const [r] = await this.sql<
      {
        id: string;
        owner_id: string;
        date: string;
        author_id: string;
        kind: StandupResponse["kind"];
        text: string;
        on_id: string | null;
        reply_to: string | null;
        created_at: Date;
        edited_at: Date | null;
      }[]
    >`
      select id, owner_id, date::text as date, author_id, kind, text, on_id, reply_to, created_at,
        edited_at
      from standup_responses where group_id = ${groupId} and id = ${id}::uuid`;
    if (!r) return null;
    return {
      id: r.id,
      owner: Number(r.owner_id),
      date: r.date,
      author: Number(r.author_id),
      kind: r.kind,
      text: r.text,
      on: r.on_id,
      replyTo: r.reply_to,
      editedAt: r.edited_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
    };
  }

  async addReminder(r: Omit<StoredReminder, "id" | "createdAt">, max: number) {
    try {
      return await this.sql.begin(async (tx) => {
        // One at a time per person, so the count holds (#519 review).
        await tx`select pg_advisory_xact_lock(hashtext('reminders'), ${r.gitlabUserId}::int)`;
        const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`
          select count(*)::int as n from reminders where gitlab_user_id = ${r.gitlabUserId}`;
        if (n >= max) return "full" as const;
        const [row] = await tx<ReminderRow[]>`
          insert into reminders (gitlab_user_id, group_id, group_path, owner_id, owner_username,
            owner_name, date, response_id, message_id, excerpt, due_at)
          values (${r.gitlabUserId}, ${r.groupId}, ${r.groupPath}, ${r.owner.gitlabUserId},
            ${r.owner.username}, ${r.owner.name}, ${r.date}::date, ${r.responseId}::uuid,
            ${r.messageId}::uuid, ${r.excerpt}, ${r.dueAt}::timestamptz)
          returning *, date::text as date`;
        return fromReminderRow(row as ReminderRow);
      });
    } catch (err) {
      // Its reply or message deleted since it was found (#519 review).
      if ((err as { code?: string }).code === "23503") return null;
      throw err;
    }
  }

  async reminders(gitlabUserId: number) {
    const rows = await this.sql<ReminderRow[]>`
      select *, date::text as date from reminders where gitlab_user_id = ${gitlabUserId}
      order by due_at, created_at`;
    return rows.map(fromReminderRow);
  }

  async deleteReminder(gitlabUserId: number, id: string) {
    if (!UUID.test(id)) return false;
    const gone = await this.sql`
      delete from reminders where id = ${id}::uuid and gitlab_user_id = ${gitlabUserId}`;
    return gone.count > 0;
  }

  async fireReminders(now: Date) {
    // One statement: each due reminder is taken once, even with two workers.
    const rows = await this.sql<(NotificationInsertRow & { id: string; created_at: Date })[]>`
      with due as (
        delete from reminders where due_at <= ${now.toISOString()}::timestamptz returning *
      )
      insert into notifications (group_id, group_path, recipient_id, kind, actor_id, actor_name,
        owner_id, owner_username, owner_name, date, response_id, message_id, on_reply, text)
      select group_id, group_path, gitlab_user_id, 'reminder', ${OPENRITUALS_ACTOR.gitlabUserId},
        ${OPENRITUALS_ACTOR.name}, owner_id, owner_username, owner_name, date, response_id,
        message_id, response_id is not null, excerpt
      from due
      where ((response_id is not null
          and exists (select 1 from standup_responses x where x.id = due.response_id))
        or (message_id is not null
          and exists (select 1 from team_messages x where x.id = due.message_id))
        or (response_id is null and message_id is null
          and exists (select 1 from standups x where x.group_id = due.group_id
            and x.gitlab_user_id = due.owner_id and x.date = due.date and not x.not_working)))
      -- Still in the team, as last seen (#519 review). A team never seen yet, or seen only before
      -- the reminder was set (they may have joined since), doesn't hold it up.
      and (not exists (select 1 from team_rosters t where t.group_id = due.group_id
          and t.updated_at > due.created_at)
        or exists (select 1 from team_rosters t, jsonb_array_elements(t.members) m
          where t.group_id = due.group_id
            and (m->>'gitlabUserId')::bigint = due.gitlab_user_id))
      returning id, created_at, group_id, group_path, recipient_id, owner_id, owner_username,
        owner_name, date::text as date, response_id, message_id, text`;
    return rows.map(
      (r): AddedNotification => ({
        ...reminderNotification({
          id: "",
          gitlabUserId: Number(r.recipient_id),
          groupId: Number(r.group_id),
          groupPath: r.group_path,
          owner: {
            gitlabUserId: Number(r.owner_id),
            username: r.owner_username,
            name: r.owner_name,
          },
          date: r.date,
          responseId: r.response_id,
          messageId: r.message_id,
          excerpt: r.text,
          dueAt: "",
          createdAt: "",
        }),
        id: r.id,
        createdAt: r.created_at.toISOString(),
      }),
    );
  }

  async markAttachment(
    id: string,
    change: Partial<Pick<StoredAttachment, "attachedAt" | "unlinkedAt" | "expiredAt">>,
  ) {
    await this.sql`
      update attachments set
        attached_at = case when ${"attachedAt" in change} then ${change.attachedAt ?? null}::timestamptz else attached_at end,
        unlinked_at = case when ${"unlinkedAt" in change} then ${change.unlinkedAt ?? null}::timestamptz else unlinked_at end,
        expired_at = case when ${"expiredAt" in change} then ${change.expiredAt ?? null}::timestamptz else expired_at end
      where id = ${id}::uuid`;
  }

  async removeAttachment(id: string) {
    await this.sql`delete from attachments where id = ${id}::uuid`;
  }

  async whatsNewSeen(gitlabUserId: number) {
    const rows = await this.sql<{ entry_id: string }[]>`
      select entry_id from whats_new_seen where gitlab_user_id = ${gitlabUserId}`;
    return new Set(rows.map((r) => r.entry_id));
  }

  async setWhatsNewSeen(gitlabUserId: number, ids: readonly string[]) {
    await this.sql`
      insert into whats_new_seen (gitlab_user_id, entry_id)
      select ${gitlabUserId}, unnest(${ids as string[]}::text[])
      on conflict do nothing`;
  }

  async unreadNotifications(recipient: number) {
    const [row] = await this.sql<{ n: string }[]>`
      select count(*) as n from notifications
      where recipient_id = ${recipient} and read_at is null`;
    return Number(row?.n ?? 0);
  }

  async readNotifications(recipient: number, which: NotificationsWhich) {
    const res =
      "ids" in which
        ? await this.sql`
            update notifications set read_at = now()
            where recipient_id = ${recipient} and read_at is null
              and id = any(${which.ids.filter((id) => UUID.test(id))}::uuid[])`
        : "all" in which
          ? await this.sql`
              update notifications set read_at = now()
              where recipient_id = ${recipient} and read_at is null`
          : "upTo" in which
            ? await this.sql`
                update notifications set read_at = now()
                where recipient_id = ${recipient} and read_at is null
                  -- To the millisecond, as the time was given out: microseconds would leave it unread.
                  and date_trunc('milliseconds', created_at) <= ${which.upTo}::timestamptz`
            : await this.sql`
              update notifications set read_at = now()
              where recipient_id = ${recipient} and read_at is null and kind <> 'team_late'
                and message_id is null and group_id = ${which.update.groupId}
                and owner_id = ${which.update.owner} and date = ${which.update.date}::date`;
    return res.count;
  }

  async unreadNotificationsAgain(recipient: number, ids: readonly string[]) {
    const res = await this.sql`
      update notifications set read_at = null
      where recipient_id = ${recipient} and read_at is not null
        and id = any(${ids.filter((id) => UUID.test(id))}::uuid[])`;
    return res.count;
  }

  async teamThreads(groupId: number, milestone: string | null, every = false) {
    const rows = await this.sql<{ id: string; created_at: Date }[]>`
      select id, created_at from team_messages
      where group_id = ${groupId} and (${every} or reply_to is null)
        and (${milestone}::text is null or milestone_id = ${milestone} or milestone_id is null)
      order by created_at, id`;
    return rows.map((r) => ({ id: r.id, createdAt: r.created_at.toISOString() }));
  }

  async teamMessages(
    groupId: number,
    which: {
      milestone?: string | null;
      from?: string;
      to?: string;
      threads?: readonly string[];
      ids?: readonly string[];
    },
  ) {
    const by = which.threads
      ? this
          .sql`and (m.id = any(${[...which.threads]}::uuid[]) or m.reply_to = any(${[...which.threads]}::uuid[]))`
      : which.ids
        ? this.sql`and m.id = any(${[...which.ids]}::uuid[])`
        : which.milestone !== undefined && which.milestone !== null
          ? // A sprint's, and those in no sprint (which belong to every one).
            this.sql`and (m.milestone_id = ${which.milestone} or m.milestone_id is null)`
          : which.from && which.to
            ? // Dates in UTC, whatever the database's time zone.
              this
                .sql`and (m.created_at at time zone 'UTC')::date between ${which.from}::date and ${which.to}::date`
            : this.sql``;
    const rows = await this.sql<TeamMessageRow[]>`
      select ${this.sql.unsafe(TEAM_MESSAGE_COLUMNS)} from team_messages m
      where m.group_id = ${groupId} ${by}
      order by m.created_at, m.id`;
    return rows.map(fromTeamMessageRow);
  }

  async teamMessage(groupId: number, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TeamMessageRow[]>`
      select ${this.sql.unsafe(TEAM_MESSAGE_COLUMNS)} from team_messages m
      where m.group_id = ${groupId} and m.id = ${id}::uuid`;
    return row ? fromTeamMessageRow(row) : null;
  }

  async pinnedTeamMessages(groupId: number) {
    const rows = await this.sql<TeamMessageRow[]>`
      select ${this.sql.unsafe(TEAM_MESSAGE_COLUMNS)} from team_messages m
      where m.group_id = ${groupId} and m.pinned_at is not null
      order by m.pinned_at desc, m.id`;
    return rows.map(fromTeamMessageRow);
  }

  async pinTeamMessage(groupId: number, id: string, by: number | null, max: number) {
    if (!UUID.test(id)) return null;
    return this.sql.begin(async (tx) => {
      // Read back in the transaction (#521 review): a delete just after can't turn a done pin
      // into "no such message".
      const read = async () => {
        const [row] = await tx<TeamMessageRow[]>`
          select ${this.sql.unsafe(TEAM_MESSAGE_COLUMNS)} from team_messages m
          where m.group_id = ${groupId} and m.id = ${id}::uuid`;
        return row ? fromTeamMessageRow(row) : null;
      };
      // One pin change at a time per team, so the count holds.
      await tx`select pg_advisory_xact_lock(hashtext('pins'), ${groupId}::int)`;
      const [m] = await tx<{ pinned_at: Date | null }[]>`
        select pinned_at from team_messages where group_id = ${groupId} and id = ${id}::uuid`;
      if (!m) return null;
      if (by === null) {
        await tx`update team_messages set pinned_by = null, pinned_at = null
          where group_id = ${groupId} and id = ${id}::uuid`;
        return read();
      }
      if (m.pinned_at) return read();
      const [{ n } = { n: 0 }] = await tx<{ n: number }[]>`
        select count(*)::int as n from team_messages
        where group_id = ${groupId} and pinned_at is not null`;
      if (n >= max) return "full" as const;
      // The time it's pinned, after the lock (#521 review): not when the transaction began.
      await tx`update team_messages set pinned_by = ${by}, pinned_at = clock_timestamp()
        where group_id = ${groupId} and id = ${id}::uuid`;
      return read();
    });
  }

  async addTeamMessage(
    groupId: number,
    m: {
      author: number;
      milestone: string | null;
      text: string;
      replyTo: string | null;
      quotes?: string | null;
      id?: string;
      createdAt?: string;
    },
  ) {
    const [row] = await this.sql<{ id: string }[]>`
      insert into team_messages (id, group_id, milestone_id, author_id, text, reply_to, quote_id, created_at)
      values (coalesce(${m.id ?? null}::uuid, gen_random_uuid()), ${groupId}, ${m.milestone},
        ${m.author}, ${m.text},
        (select id from team_messages where id = ${m.replyTo}::uuid and group_id = ${groupId}),
        ${m.quotes ?? m.replyTo}::uuid,
        coalesce(${m.createdAt ?? null}::timestamptz, now()))
      on conflict (id) do nothing
      returning id`;
    return row ? this.teamMessage(groupId, row.id) : null;
  }

  async editTeamMessage(groupId: number, id: string, text: string) {
    if (!UUID.test(id)) return null;
    const rows = await this.sql`
      update team_messages set text = ${text}, edited_at = now()
      where group_id = ${groupId} and id = ${id}::uuid returning id`;
    return rows.length ? this.teamMessage(groupId, id) : null;
  }

  async deleteTeamMessage(groupId: number, id: string) {
    if (!UUID.test(id)) return false;
    const rows = await this.sql`
      delete from team_messages where group_id = ${groupId} and id = ${id}::uuid returning id`;
    return rows.length > 0;
  }

  async reactTeamMessage(
    groupId: number,
    id: string,
    author: number,
    emoji: string,
    on: boolean,
    createdAt?: string,
  ) {
    if (!UUID.test(id)) return false;
    const rows = on
      ? await this.sql`
          insert into team_message_reactions (message_id, author_id, emoji, created_at)
          select id, ${author}, ${emoji}, coalesce(${createdAt ?? null}::timestamptz, now())
          from team_messages where group_id = ${groupId} and id = ${id}::uuid
          on conflict do nothing returning 1`
      : await this.sql`
          delete from team_message_reactions r using team_messages m
          where r.message_id = m.id and m.group_id = ${groupId} and m.id = ${id}::uuid
            and r.author_id = ${author} and r.emoji = ${emoji}
          returning 1`;
    return rows.length > 0;
  }

  async teamLlm(groupId: number) {
    const [row] = await this.sql<
      {
        provider: "openai" | "anthropic";
        base_url: string;
        api_key_enc: string | null;
        model: string;
        timeout_s: number;
        updated_at: Date;
      }[]
    >`select provider, base_url, api_key_enc, model, timeout_s, updated_at
      from team_llm where group_id = ${groupId}`;
    return row
      ? {
          provider: row.provider,
          baseUrl: row.base_url,
          apiKeySealed: row.api_key_enc,
          model: row.model,
          timeoutSeconds: row.timeout_s,
          updatedAt: row.updated_at.toISOString(),
        }
      : null;
  }

  async setTeamLlm(groupId: number, c: TeamLlm | null, by: number) {
    if (!c) {
      await this.sql`delete from team_llm where group_id = ${groupId}`;
      return;
    }
    await this.sql`
      insert into team_llm (group_id, provider, base_url, api_key_enc, model, timeout_s, updated_by)
      values (${groupId}, ${c.provider}, ${c.baseUrl}, ${c.apiKeySealed}, ${c.model},
        ${c.timeoutSeconds}, ${by})
      on conflict (group_id) do update set provider = excluded.provider,
        base_url = excluded.base_url, api_key_enc = excluded.api_key_enc, model = excluded.model,
        timeout_s = excluded.timeout_s, updated_by = excluded.updated_by, updated_at = now()`;
  }

  async estimateConfirmations(groupId: number, refs: readonly string[]) {
    if (!refs.length) return new Map<string, EstimateConfirmation>();
    const rows = await this.sql<
      { ref: string; seconds: number; gitlab_user_id: string; confirmed_at: Date }[]
    >`
      select ref, seconds, gitlab_user_id, confirmed_at from estimate_confirmations
      where group_id = ${groupId} and ref = any(${refs as string[]}::text[])`;
    return new Map(
      rows.map((r) => [
        r.ref,
        {
          seconds: r.seconds,
          gitlabUserId: Number(r.gitlab_user_id),
          confirmedAt: r.confirmed_at.toISOString(),
        },
      ]),
    );
  }

  async confirmEstimate(groupId: number, c: EstimateConfirmation & { ref: string }) {
    await this.sql`
      insert into estimate_confirmations (group_id, ref, seconds, gitlab_user_id, confirmed_at)
      values (${groupId}, ${c.ref}, ${c.seconds}, ${c.gitlabUserId}, ${c.confirmedAt}::timestamptz)
      on conflict (group_id, ref) do update set seconds = excluded.seconds,
        gitlab_user_id = excluded.gitlab_user_id, confirmed_at = excluded.confirmed_at`;
  }

  async standupDraft(groupId: number, gitlabUserId: number, date: string) {
    const [row] = await this.sql<{ body: StandupDraftInput; saved_at: Date }[]>`
      select body, saved_at from standup_drafts
      where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId} and date = ${date}::date`;
    return row ? { body: row.body, savedAt: row.saved_at.toISOString() } : null;
  }

  async setStandupDraft(
    groupId: number,
    gitlabUserId: number,
    date: string,
    body: StandupDraftInput | null,
    at: string,
  ) {
    if (!body) {
      await this.sql`
        delete from standup_drafts
        where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId} and date = ${date}::date`;
      return;
    }
    await this.sql`
      insert into standup_drafts (group_id, gitlab_user_id, date, body, saved_at)
      values (${groupId}, ${gitlabUserId}, ${date}::date, ${this.sql.json(body as never)}, ${at}::timestamptz)
      on conflict (group_id, gitlab_user_id, date)
      do update set body = excluded.body, saved_at = excluded.saved_at`;
  }

  async readyAt(groupId: number, milestoneId: string, kind: ReadyKind) {
    const rows = await this.sql<{ gitlab_user_id: string; ticked_at: Date }[]>`
      select gitlab_user_id, ticked_at from prep_ticks
      where group_id = ${groupId} and milestone_id = ${milestoneId} and item_id = ${readyItem(kind)}`;
    return new Map(rows.map((r) => [Number(r.gitlab_user_id), r.ticked_at.toISOString()]));
  }

  async setReady(
    groupId: number,
    milestoneId: string,
    kind: ReadyKind,
    gitlabUserId: number,
    at: string | null,
  ) {
    if (at) {
      // Said again: the time it was first said stands.
      await this.sql`
        insert into prep_ticks (group_id, milestone_id, gitlab_user_id, item_id, ticked_at)
        values (${groupId}, ${milestoneId}, ${gitlabUserId}, ${readyItem(kind)}, ${at}::timestamptz)
        on conflict do nothing`;
    } else {
      await this.sql`
        delete from prep_ticks
        where group_id = ${groupId} and milestone_id = ${milestoneId}
          and gitlab_user_id = ${gitlabUserId} and item_id = ${readyItem(kind)}`;
    }
  }

  async prepTicks(groupId: number, milestoneId: string, gitlabUserId: number) {
    const rows = await this.sql<{ item_id: string }[]>`
      select item_id from prep_ticks
      where group_id = ${groupId} and milestone_id = ${milestoneId}
        and gitlab_user_id = ${gitlabUserId} and item_id not like ':%'`;
    return rows.map((r) => r.item_id);
  }

  async setPrepTick(
    groupId: number,
    milestoneId: string,
    gitlabUserId: number,
    itemId: string,
    done: boolean,
  ) {
    if (done) {
      await this.sql`
        insert into prep_ticks (group_id, milestone_id, gitlab_user_id, item_id)
        values (${groupId}, ${milestoneId}, ${gitlabUserId}, ${itemId})
        on conflict do nothing`;
    } else {
      await this.sql`
        delete from prep_ticks
        where group_id = ${groupId} and milestone_id = ${milestoneId}
          and gitlab_user_id = ${gitlabUserId} and item_id = ${itemId}`;
    }
  }

  async aheadOf(groupId: number, gitlabUserId: number) {
    return (await this.aheadsOf(groupId, gitlabUserId))[0] ?? null;
  }

  async aheadsOf(groupId: number, gitlabUserId: number) {
    const rows = await this.sql<AheadRow[]>`
      select ${this.sql.unsafe(AHEAD_COLUMNS)} from standups_ahead
      where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId}
      order by date`;
    return rows.map(fromAheadRow);
  }

  async saveAhead(a: Omit<StoredAhead, "updatedAt">) {
    const [row] = await this.sql<AheadRow[]>`
      insert into standups_ahead (group_id, gitlab_user_id, group_path, date, input, time_zone,
        agent, token_id)
      values (${a.groupId}, ${a.gitlabUserId}, ${a.groupPath}, ${a.date}::date,
        ${this.sql.json(aheadInput(a) as never)}, ${a.timeZone}, ${a.agent}, ${a.tokenId})
      on conflict (group_id, gitlab_user_id, date) do update set group_path = excluded.group_path,
        input = excluded.input, time_zone = excluded.time_zone,
        agent = excluded.agent, token_id = excluded.token_id, updated_at = now()
      returning ${this.sql.unsafe(AHEAD_COLUMNS)}`;
    return fromAheadRow(row as AheadRow);
  }

  async allAhead() {
    const rows = await this.sql<AheadRow[]>`
      select ${this.sql.unsafe(AHEAD_COLUMNS)} from standups_ahead order by date`;
    return rows.map(fromAheadRow);
  }

  async takeAhead(groupId: number, gitlabUserId: number, date: string) {
    const [row] = await this.sql<AheadRow[]>`
      delete from standups_ahead
      where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId} and date = ${date}::date
      returning ${this.sql.unsafe(AHEAD_COLUMNS)}`;
    return row ? fromAheadRow(row) : null;
  }

  async deleteStandupResponse(groupId: number, id: string, author: number) {
    if (!UUID.test(id)) return false;
    const rows = await this.sql`
      delete from standup_responses
      where id = ${id}::uuid and group_id = ${groupId} and author_id = ${author}
      returning id`;
    return rows.length > 0;
  }

  async deleteStandup(groupId: number, gitlabUserId: number, date: string, report?: ReportChange) {
    return this.sql.begin(async (tx) => {
      const gone = await tx`
        delete from standups
        where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId} and date = ${date}::date`;
      if (gone.count === 0) return false;
      // Reactions (on_id) and notifications (response_id) go with their responses.
      await tx`
        delete from standup_responses
        where group_id = ${groupId} and owner_id = ${gitlabUserId} and date = ${date}::date`;
      await tx`
        delete from notifications
        where group_id = ${groupId} and owner_id = ${gitlabUserId} and date = ${date}::date
          and response_id is null and kind = 'mention'`;
      await tx`
        delete from standup_views
        where group_id = ${groupId} and owner_id = ${gitlabUserId} and date = ${date}::date`;
      if (report?.to) {
        await tx`
          update rag_reports set level = ${report.to.level}, note = ${report.to.note},
            updated_at = now()
          where group_id = ${groupId} and milestone_id = ${report.milestoneId}
            and gitlab_user_id = ${gitlabUserId}`;
      } else if (report) {
        await tx`
          delete from rag_reports
          where group_id = ${groupId} and milestone_id = ${report.milestoneId}
            and gitlab_user_id = ${gitlabUserId}`;
      }
      return true;
    });
  }

  async saveStandup(groupId: number, s: Omit<Standup, "updatedAt" | "postedAt" | "editedAt">) {
    const [row] = await this.sql<StandupRow[]>`
      insert into standups (group_id, gitlab_user_id, date, milestone_id, tickets, done_tickets,
        next_tickets, no_ticket, done, next, blockers, notes, rag, not_working)
      values (${groupId}, ${s.gitlabUserId}, ${s.date}::date, ${s.milestone}, ${s.tickets}::text[],
        ${s.doneTickets ?? null}::text[], ${s.nextTickets ?? null}::text[],
        ${s.noTicket ?? []}::text[],
        ${s.done}, ${s.next}, ${s.blockers}, ${s.notes ?? ""}, ${s.rag}, ${s.notWorking})
      on conflict (group_id, gitlab_user_id, date) do update set
        milestone_id = excluded.milestone_id, tickets = excluded.tickets,
        done_tickets = excluded.done_tickets, next_tickets = excluded.next_tickets,
        no_ticket = excluded.no_ticket,
        done = excluded.done,
        next = excluded.next, blockers = excluded.blockers, notes = excluded.notes,
        rag = excluded.rag, not_working = excluded.not_working, updated_at = now(),
        -- After a "not working" mark, this is the first real post, not an edit.
        posted_at = case when standups.not_working then now() else standups.posted_at end,
        edited_at = case when standups.not_working then null else now() end
      returning ${this.sql.unsafe(STANDUP_COLUMNS)}`;
    return fromStandupRow(row as StandupRow);
  }

  async importStandup(groupId: number, s: ImportedStandup, replace: boolean) {
    return importStandupOn(this.sql, groupId, s, replace);
  }

  async importResponse(groupId: number, r: Omit<StandupResponse, "editedAt">) {
    return importResponseOn(this.sql, groupId, r);
  }

  async importBatch(
    groupId: number,
    standups: readonly ImportedStandup[],
    responses: readonly Omit<StandupResponse, "editedAt">[],
    replace: boolean,
    messages: readonly ImportedMessage[] = [],
  ) {
    return this.sql.begin(async (tx) => {
      const q = tx as unknown as Sql;
      const out = {
        standups: [] as ("imported" | "replaced" | "exists")[],
        responses: [] as boolean[],
        messages: [] as boolean[],
      };
      for (const st of standups) out.standups.push(await importStandupOn(q, groupId, st, replace));
      for (const r of responses) out.responses.push(await importResponseOn(q, groupId, r));
      // The pins lock first, before any message is written (#521 review): never taken while
      // holding a row another import is waiting on, so two imports can't deadlock.
      if (messages.some((m) => m.pinned)) {
        await q`select pg_advisory_xact_lock(hashtext('pins'), ${groupId}::int)`;
      }
      // A message before what answers it; its reactions after it (#323).
      for (const m of messages) {
        const rows = await q`
          insert into team_messages (id, group_id, milestone_id, author_id, text, reply_to, quote_id, created_at)
          values (${m.id}::uuid, ${groupId}, ${m.milestone}, ${m.author}, ${m.text},
            (select id from team_messages where id = ${m.replyTo}::uuid and group_id = ${groupId}),
            ${m.quotes ?? m.replyTo}::uuid,
            ${m.createdAt}::timestamptz)
          on conflict (id) do nothing returning 1`;
        out.messages.push(rows.length > 0);
        for (const x of m.reactions) {
          await q`
            insert into team_message_reactions (message_id, author_id, emoji, created_at)
            values (${m.id}::uuid, ${x.author}, ${x.emoji}, ${x.createdAt}::timestamptz)
            on conflict do nothing`;
        }
        if (m.pinned && rows.length > 0) {
          await q`
            update team_messages set pinned_by = ${m.pinned.by}, pinned_at = ${m.pinned.at}::timestamptz
            where id = ${m.id}::uuid and group_id = ${groupId}
              and (select count(*) from team_messages
                where group_id = ${groupId} and pinned_at is not null) < ${MAX_PINNED}`;
        }
      }
      return out;
    });
  }

  async editStandupText(
    groupId: number,
    gitlabUserId: number,
    date: string,
    text: Pick<Standup, "done" | "next" | "blockers" | "notes">,
  ) {
    const [row] = await this.sql<StandupRow[]>`
      update standups set done = ${text.done}, next = ${text.next}, blockers = ${text.blockers},
        notes = ${text.notes ?? ""}, updated_at = now(), edited_at = now()
      where group_id = ${groupId} and gitlab_user_id = ${gitlabUserId} and date = ${date}::date
      returning ${this.sql.unsafe(STANDUP_COLUMNS)}`;
    return row ? fromStandupRow(row) : null;
  }

  async feeds(userId: number, groupId: number) {
    const rows = await this.sql<FeedRow[]>`
      select id, gitlab_user_id, group_id, group_path, kind, created_at, last_used_at
      from calendar_feeds where gitlab_user_id = ${userId} and group_id = ${groupId}
      order by created_at desc`;
    return rows.map(fromFeedRow);
  }

  async createFeed(f: Omit<StoredFeed, "id" | "createdAt" | "lastUsedAt">, tokenHash: string) {
    const [row] = await this.sql<FeedRow[]>`
      insert into calendar_feeds (token_hash, gitlab_user_id, group_id, group_path, kind)
      values (${tokenHash}, ${f.gitlabUserId}, ${f.groupId}, ${f.groupPath}, ${f.kind})
      returning id, gitlab_user_id, group_id, group_path, kind, created_at, last_used_at`;
    return fromFeedRow(row as FeedRow);
  }

  async deleteFeed(userId: number, id: string) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`
      delete from calendar_feeds where id = ${id}::uuid and gitlab_user_id = ${userId}`;
    return res.count > 0;
  }

  async useFeed(tokenHash: string) {
    const [row] = await this.sql<FeedRow[]>`
      update calendar_feeds set last_used_at = now() where token_hash = ${tokenHash}
      returning id, gitlab_user_id, group_id, group_path, kind, created_at, last_used_at`;
    return row ? fromFeedRow(row) : null;
  }

  async reports(groupId: number, milestoneId: string) {
    const rows = await this.sql<
      { gitlab_user_id: string; level: RagLevel; note: string; updated_at: Date }[]
    >`
      select gitlab_user_id, level, note, updated_at from rag_reports
      where group_id = ${groupId} and milestone_id = ${milestoneId}`;
    return new Map(
      rows.map((r) => [
        Number(r.gitlab_user_id),
        { level: r.level, note: r.note, updatedAt: r.updated_at.toISOString() },
      ]),
    );
  }

  async setReport(
    groupId: number,
    milestoneId: string,
    userId: number,
    r: { level: RagLevel; note: string },
  ) {
    const [row] = await this.sql<{ updated_at: Date }[]>`
      insert into rag_reports (group_id, milestone_id, gitlab_user_id, level, note)
      values (${groupId}, ${milestoneId}, ${userId}, ${r.level}, ${r.note})
      on conflict (group_id, milestone_id, gitlab_user_id) do update
      set level = excluded.level, note = excluded.note, updated_at = now()
      returning updated_at`;
    return { ...r, updatedAt: (row as { updated_at: Date }).updated_at.toISOString() };
  }

  async dropReport(groupId: number, milestoneId: string, userId: number) {
    await this.sql`
      delete from rag_reports
      where group_id = ${groupId} and milestone_id = ${milestoneId} and gitlab_user_id = ${userId}`;
  }

  async getSettings(groupId: number) {
    const [row] = await this.sql<{ settings: unknown }[]>`
      select settings from team_settings where group_id = ${groupId}`;
    return row ? row.settings : null;
  }

  async setSettings(groupId: number, settings: unknown, by: number) {
    await this.sql`
      insert into team_settings (group_id, settings, updated_by)
      values (${groupId}, ${this.sql.json(settings as never)}, ${by})
      on conflict (group_id) do update
      set settings = excluded.settings, updated_by = excluded.updated_by, updated_at = now()`;
  }

  async resolveScope({ groupId, topGroupId, topPath }: ScopeTeam) {
    if (topGroupId === null) {
      const [row] = await this.sql<{ top_group_id: string }[]>`
        select top_group_id from scope_groups where group_id = ${groupId}`;
      return row ? topScope(Number(row.top_group_id)) : groupScope(groupId);
    }
    const top = topScope(topGroupId);
    const ids = [...new Set([groupId, topGroupId])];
    // Nearly always already recorded: answer without a transaction.
    const known = await this.sql<{ group_id: string }[]>`
      select group_id from scope_groups
      where group_id = any(${ids}::bigint[]) and top_group_id = ${topGroupId}`;
    if (known.length === ids.length) return top;
    await this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('openrituals:scopes'))`;
      for (const id of ids) {
        await tx`insert into scope_groups (group_id, top_group_id) values (${id}, ${topGroupId})
          on conflict (group_id) do update set top_group_id = excluded.top_group_id`;
      }
      const q = tx as unknown as Sql;
      for (const from of [...ids.map(groupScope), legacyScope(topPath)]) {
        await mergeScope(q, from, top);
      }
    });
    return top;
  }

  async patterns(scope: string, userIds: number[], on = utcToday()) {
    return inEffect(await this.patternChanges(scope, userIds), on);
  }

  async patternChanges(scope: string, userIds: number[]) {
    return readPatternChanges(this.sql, scope, userIds);
  }

  async setPattern(
    scope: string,
    userId: number,
    days: WorkingPattern,
    by: number,
    from: string | null = null,
  ) {
    await this.sql.begin(async (tx) => {
      const q = tx as unknown as Sql;
      // One write at a time per person, so two changes can't interleave.
      await q`select pg_advisory_xact_lock(hashtext(${`pattern:${scope}:${userId}`}))`;
      // Read in the transaction, on its connection: never a second one from the pool.
      const before = (await readPatternChanges(q, scope, [userId])).get(userId) ?? [];
      const after = withPattern(before, days, from);
      const key = (c: DatedPattern) => c.from ?? PATTERN_START;
      const same = (a: DatedPattern, b: DatedPattern) =>
        key(a) === key(b) && a.days.every((d, i) => d === b.days[i]);
      // Rows that stay as they were keep who set them and when (scope merges compare it).
      for (const c of before) {
        if (after.some((x) => same(x, c))) continue;
        await q`
          delete from working_patterns
          where scope = ${scope} and gitlab_user_id = ${userId} and from_date = ${key(c)}`;
      }
      for (const c of after) {
        if (before.some((x) => same(x, c))) continue;
        await q`
          insert into working_patterns (scope, gitlab_user_id, from_date, days, updated_by)
          values (${scope}, ${userId}, ${key(c)}, ${c.days}::real[], ${by})`;
      }
    });
  }

  async timeOff(scope: string, userIds: number[], from: string, to: string) {
    if (!userIds.length) return [];
    const rows = await this.sql<TimeOffRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from time_off
      where scope = ${scope} and gitlab_user_id = any(${userIds}::bigint[])
        and start_date <= ${to}::date and end_date >= ${from}::date
      order by start_date, created_at`;
    return rows.map(fromRow);
  }

  async teamEvents(groupId: number, from: string, to: string) {
    const rows = await this.sql<TeamEventRow[]>`
      select ${this.sql.unsafe(EVENT_COLUMNS)} from team_events
      where group_id = ${groupId} and start_date <= ${to}::date and end_date >= ${from}::date
      order by start_date, title`;
    return rows.map(fromEventRow);
  }

  async getTeamEvent(groupId: number, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TeamEventRow[]>`
      select ${this.sql.unsafe(EVENT_COLUMNS)} from team_events
      where group_id = ${groupId} and id = ${id}::uuid`;
    return row ? fromEventRow(row) : null;
  }

  async createTeamEvent(groupId: number, e: TeamEventInput, by: number) {
    const [row] = await this.sql<TeamEventRow[]>`
      insert into team_events (group_id, title, start_date, end_date, note, portion,
        nobody_works, created_by)
      values (${groupId}, ${e.title}, ${e.startDate}::date, ${e.endDate}::date, ${e.note},
        ${e.portion ?? "full"}, ${e.nobodyWorks ?? false}, ${by})
      returning ${this.sql.unsafe(EVENT_COLUMNS)}`;
    return fromEventRow(row as TeamEventRow);
  }

  async updateTeamEvent(groupId: number, id: string, e: TeamEventInput, by: EventActor) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TeamEventRow[]>`
      update team_events set title = ${e.title}, start_date = ${e.startDate}::date,
        end_date = ${e.endDate}::date, note = ${e.note},
        portion = coalesce(${e.portion ?? null}, portion),
        nobody_works = coalesce(${e.nobodyWorks ?? null}::boolean, nobody_works),
        updated_at = now()
      where group_id = ${groupId} and id = ${id}::uuid
        and (${by.lead} or created_by = ${by.gitlabUserId})
        and (${by.daysOff ?? false} or not nobody_works)
      returning ${this.sql.unsafe(EVENT_COLUMNS)}`;
    return row ? fromEventRow(row) : null;
  }

  async deleteTeamEvent(groupId: number, id: string, by: EventActor) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`
      delete from team_events where group_id = ${groupId} and id = ${id}::uuid
        and (${by.lead} or created_by = ${by.gitlabUserId})
        and (${by.daysOff ?? false} or not nobody_works)`;
    return res.count > 0;
  }

  async getTimeOff(scope: string, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TimeOffRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from time_off where scope = ${scope} and id = ${id}::uuid`;
    return row ? fromRow(row) : null;
  }

  /**
   * Runs a time-off write under the scope's types lock, after checking its type exists, so
   * it can't land between a type's removal and the move of that type's time off.
   * `keep` is a type the entry already has, allowed even if removed meanwhile.
   */
  async #withType<T>(
    scope: string,
    kind: string,
    keep: string | null,
    write: (q: Sql) => Promise<T>,
  ) {
    await this.timeOffTypes(scope); // a new scope has its defaults first
    return this.sql.begin(async (tx) => {
      const q = tx as unknown as Sql;
      await q`select pg_advisory_xact_lock(hashtext(${`openrituals:types:${scope}`}))`;
      if (kind !== keep) {
        const [ok] = await q`select 1 from time_off_types where scope = ${scope} and id = ${kind}`;
        if (!ok) throw new UnknownTypeError(kind);
      }
      return write(q);
    });
  }

  async createTimeOff(scope: string, t: TimeOffRecord) {
    return this.#withType(scope, t.kind, null, async (q) => {
      const [row] = await q<TimeOffRow[]>`
        insert into time_off (scope, gitlab_user_id, kind, start_date, end_date, portion,
          reachable, note, created_by)
        values (${scope}, ${t.gitlabUserId}, ${t.kind}, ${t.startDate}::date, ${t.endDate}::date,
          ${t.portion}, ${t.reachable}, ${t.note}, ${t.createdBy})
        returning ${q.unsafe(COLUMNS)}`;
      return fromRow(row as TimeOffRow);
    });
  }

  async updateTimeOff(scope: string, id: string, t: Omit<TimeOffRecord, "createdBy">) {
    if (!UUID.test(id)) return null;
    const existing = await this.getTimeOff(scope, id);
    if (!existing) return null;
    return this.#withType(scope, t.kind, existing.kind, async (q) => {
      const [row] = await q<TimeOffRow[]>`
        update time_off set gitlab_user_id = ${t.gitlabUserId}, kind = ${t.kind},
          start_date = ${t.startDate}::date, end_date = ${t.endDate}::date,
          portion = ${t.portion}, reachable = ${t.reachable}, note = ${t.note},
          updated_at = now()
        where scope = ${scope} and id = ${id}::uuid
        returning ${q.unsafe(COLUMNS)}`;
      return row ? fromRow(row) : null;
    });
  }

  async deleteTimeOff(scope: string, id: string) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`delete from time_off where scope = ${scope} and id = ${id}::uuid`;
    return res.count > 0;
  }

  async timeOffTypes(scope: string) {
    const read = () => this.sql<TimeOffType[]>`
      select id, name, mark, colour, pattern from time_off_types
      where scope = ${scope} order by position, id`;
    const rows = await read();
    if (rows.length) return rows.map((r) => ({ ...r }));
    // First use: the defaults. A concurrent first use inserts the same rows; either wins.
    const seed = DEFAULT_TIME_OFF_TYPES.map((d, position) => ({ scope, ...d, position }));
    await this.sql`insert into time_off_types
      ${this.sql(seed, "scope", "id", "name", "mark", "colour", "pattern", "position")}
      on conflict do nothing`;
    return (await read()).map((r) => ({ ...r }));
  }

  async replaceTimeOffTypes(scope: string, types: TimeOffType[], reassign: Record<string, string>) {
    await this.timeOffTypes(scope); // a scope seen for the first time has its defaults
    await this.sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`openrituals:types:${scope}`}))`;
      const keep = new Set(types.map((x) => x.id));
      const old = await tx<{ id: string; name: string }[]>`
        select id, name from time_off_types where scope = ${scope}`;
      const removed = old.filter((o) => !keep.has(o.id));
      const used = removed.length
        ? await tx<{ kind: string; entries: number }[]>`
            select kind, count(*)::int as entries from time_off
            where scope = ${scope} and kind = any(${removed.map((r) => r.id)}::text[])
            group by kind`
        : [];
      const stuck = used.filter((u) => !keep.has(reassign[u.kind] ?? ""));
      if (stuck.length) {
        throw new TypesInUseError(
          stuck.map((u) => ({
            id: u.kind,
            name: removed.find((r) => r.id === u.kind)?.name ?? u.kind,
            entries: u.entries,
          })),
        );
      }
      for (const u of used) {
        await tx`update time_off set kind = ${reassign[u.kind] as string}, updated_at = now()
          where scope = ${scope} and kind = ${u.kind}`;
      }
      // Replaced whole, so swapping two names never trips the unique name index midway.
      await tx`delete from time_off_types where scope = ${scope}`;
      const rows = types.map((x, position) => ({ scope, ...x, position }));
      const q = tx as unknown as Sql;
      await q`insert into time_off_types
        ${q(rows, "scope", "id", "name", "mark", "colour", "pattern", "position")}`;
    });
    return this.timeOffTypes(scope);
  }

  async holidays(groupPaths: string[], own: OwnGroup, from: string, to: string) {
    if (!groupPaths.length) return [];
    const rows = await this.sql<
      { date: string; name: string; off_part: HolidayOff; calendar_id: string }[]
    >`
      select h.date::text as date, h.name, h.off_part, h.calendar_id::text as calendar_id
      from holidays h
      join holiday_calendars c on c.id = h.calendar_id
      where c.group_path = any(${groupPaths}::text[])
        and not (c.group_path = ${own.path} and c.group_id <> ${own.id})
        and h.date between ${from}::date and ${to}::date
      union all
      -- The team's own events nobody works during (#601), a row a day.
      select d::date::text, e.title, case e.portion when 'full' then 'all' else e.portion end,
        ${EVENT_DAY_OFF}::text || e.id::text
      from team_events e, generate_series(greatest(e.start_date, ${from}::date)::timestamp,
        least(e.end_date, ${to}::date)::timestamp, interval '1 day') d
      where e.group_id = ${own.id} and e.nobody_works
        and e.start_date <= ${to}::date and e.end_date >= ${from}::date
      order by 1, 2`;
    return rows.map((r) => ({
      date: r.date,
      name: r.name,
      off: r.off_part,
      calendarId: r.calendar_id,
    }));
  }

  #calendarQuery(where: ReturnType<Sql>, sql: Sql = this.sql) {
    return sql<CalendarRow[]>`
      select c.id, c.group_id, c.group_path, c.name, c.url, c.by_hand, c.imported_by, c.imported_at,
        count(distinct h.date)::int as holidays, min(h.date)::text as first_date,
        max(h.date)::text as last_date
      from holiday_calendars c left join holidays h on h.calendar_id = c.id
      where ${where}
      group by c.id order by c.group_path, c.name, c.imported_at`;
  }

  async calendars(groupPaths: string[], own: OwnGroup) {
    if (!groupPaths.length) return [];
    const rows = await this.#calendarQuery(
      this.sql`c.group_path = any(${groupPaths}::text[])
        and not (c.group_path = ${own.path} and c.group_id <> ${own.id})`,
    );
    return rows.map(fromCalendarRow);
  }

  async relinkCalendars(own: OwnGroup) {
    await this.sql`
      update holiday_calendars set group_path = ${own.path}
      where group_id = ${own.id} and group_path <> ${own.path}`;
  }

  async getCalendar(id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.#calendarQuery(this.sql`c.id = ${id}::uuid`);
    return row ? fromCalendarRow(row) : null;
  }

  async createCalendar(
    c: { groupId: number; groupPath: string; name: string; url: string | null; importedBy: number },
    holidays: HolidayRecord[],
  ) {
    // Read back inside the transaction, so a delete right after commit can't empty the reply.
    const created = await this.sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`
        insert into holiday_calendars (group_id, group_path, name, url, imported_by)
        values (${c.groupId}, ${c.groupPath}, ${c.name}, ${c.url}, ${c.importedBy})
        returning id`;
      const calendarId = (row as { id: string }).id;
      await insertHolidays(tx, calendarId, holidays);
      const sql = tx as unknown as Sql;
      const [summary] = await this.#calendarQuery(sql`c.id = ${calendarId}::uuid`, sql);
      return summary as CalendarRow;
    });
    return fromCalendarRow(created);
  }

  async replaceHolidays(id: string, holidays: HolidayRecord[], importedBy: number) {
    if (!UUID.test(id)) return null;
    const found = await this.sql.begin(async (tx) => {
      const res = await tx`
        update holiday_calendars set imported_by = ${importedBy}, imported_at = now()
        where id = ${id}::uuid`;
      if (!res.count) return false;
      await tx`delete from holidays where calendar_id = ${id}::uuid`;
      await insertHolidays(tx, id, holidays);
      return true;
    });
    return found ? this.getCalendar(id) : null;
  }

  async deleteCalendar(id: string) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`delete from holiday_calendars where id = ${id}::uuid`;
    return res.count > 0;
  }

  async calendarDays(id: string) {
    if (!UUID.test(id)) return [];
    const rows = await this.sql<{ date: string; name: string; off_part: HolidayOff }[]>`
      select date::text as date, name, off_part from holidays
      where calendar_id = ${id}::uuid order by date, name`;
    return rows.map((r) => ({ date: r.date, name: r.name, off: r.off_part }));
  }

  async setHoliday(
    group: { groupId: number; groupPath: string },
    date: string,
    holiday: { name: string; off: HolidayOff } | null,
    by: number,
  ) {
    await this.sql.begin(async (tx) => {
      if (!holiday) {
        // The calendar's row is locked first, as adding does, so neither undoes the other.
        const [c] = await tx<{ id: string }[]>`
          select id from holiday_calendars where group_id = ${group.groupId} and by_hand
          for update`;
        if (!c) return;
        await tx`delete from holidays where calendar_id = ${c.id}::uuid and date = ${date}::date`;
        await tx`
          delete from holiday_calendars where id = ${c.id}::uuid
            and not exists (select 1 from holidays where calendar_id = ${c.id}::uuid)`;
        return;
      }
      const [c] = await tx<{ id: string }[]>`
        insert into holiday_calendars (group_id, group_path, name, by_hand, imported_by)
        values (${group.groupId}, ${group.groupPath}, ${BY_HAND_NAME}, true, ${by})
        on conflict (group_id) where by_hand
        do update set imported_by = excluded.imported_by, imported_at = now()
        returning id`;
      const id = (c as { id: string }).id;
      await tx`delete from holidays where calendar_id = ${id}::uuid and date = ${date}::date`;
      await tx`
        insert into holidays (calendar_id, date, name, off_part)
        values (${id}::uuid, ${date}::date, ${holiday.name}, ${holiday.off})`;
    });
  }
}

/**
 * Moves one scope's data into another; where both have someone's patterns, the set changed last
 * wins whole.
 */
async function mergeScope(q: Sql, from: string, into: string) {
  // Per person, the whole set of patterns from whichever scope was changed last (#315): never a
  // mix of two people's histories.
  const winners = await q<{ gitlab_user_id: string }[]>`
    with f as (
      select gitlab_user_id, max(updated_at) as t from working_patterns
      where scope = ${from} group by gitlab_user_id
    ), i as (
      select gitlab_user_id, max(updated_at) as t from working_patterns
      where scope = ${into} group by gitlab_user_id
    )
    select f.gitlab_user_id from f left join i using (gitlab_user_id)
    where i.t is null or f.t > i.t`;
  const ids = winners.map((w) => w.gitlab_user_id);
  if (ids.length) {
    await q`
      delete from working_patterns
      where scope = ${into} and gitlab_user_id = any(${ids}::bigint[])`;
    await q`
      insert into working_patterns (scope, gitlab_user_id, from_date, days, updated_by, updated_at)
      select ${into}, gitlab_user_id, from_date, days, updated_by, updated_at
      from working_patterns where scope = ${from} and gitlab_user_id = any(${ids}::bigint[])`;
  }
  await q`delete from working_patterns where scope = ${from}`;
  // Types come along (see planTypeMerge): same names fold, clashing ids and marks are renamed.
  const theirs = await q<TimeOffType[]>`
    select id, name, mark, colour, pattern from time_off_types where scope = ${from}
    order by position, id`;
  if (theirs.length) {
    const ours = await q<(TimeOffType & { position: number })[]>`
      select id, name, mark, colour, pattern, position from time_off_types where scope = ${into}
      order by position, id`;
    const plan = planTypeMerge(ours, theirs);
    for (const [kind, to] of plan.moves) {
      await q`update time_off set kind = ${to} where scope = ${from} and kind = ${kind}`;
    }
    const start = ours.reduce((m, x) => Math.max(m, x.position + 1), 0);
    for (const [i, x] of plan.adds.entries()) {
      await q`insert into time_off_types (scope, id, name, mark, colour, pattern, position)
        values (${into}, ${x.id}, ${x.name}, ${x.mark}, ${x.colour}, ${x.pattern}, ${start + i})`;
    }
  }
  await q`delete from time_off_types where scope = ${from}`;
  await q`update time_off set scope = ${into} where scope = ${from}`;
}

// Sql and TransactionSql share the tagged-template call; that is all this needs.
async function insertHolidays(
  tx: (strings: TemplateStringsArray, ...values: never[]) => PromiseLike<unknown>,
  calendarId: string,
  holidays: HolidayRecord[],
) {
  const sql = tx as unknown as Sql;
  // In chunks, to stay well under Postgres's limit on parameters per statement.
  for (let i = 0; i < holidays.length; i += 1000) {
    const rows = holidays
      .slice(i, i + 1000)
      .map((h) => ({ calendar_id: calendarId, date: h.date, name: h.name }));
    await sql`insert into holidays ${sql(rows, "calendar_id", "date", "name")}
      on conflict do nothing`;
  }
}

/** In-memory store for tests and for running without a database. */
export class MemoryAvailabilityStore implements AvailabilityStore {
  readonly #patterns = new Map<string, DatedPattern[]>();
  readonly #timeOff = new Map<string, TimeOff & { scope: string }>();
  readonly #types = new Map<string, TimeOffType[]>();
  /** @param defaultTypes what a scope starts with (tests use the legacy kinds). */
  constructor(readonly defaultTypes: readonly TimeOffType[] = DEFAULT_TIME_OFF_TYPES) {}
  readonly #push = new Map<string, StoredPush>();
  async savePush(p: Omit<StoredPush, "id" | "lastRemindedOn">) {
    const key = `${p.endpoint}\n${p.groupId}`;
    const old = this.#push.get(key);
    const same = old && old.standupTime === p.standupTime && old.timeZone === p.timeZone;
    const saved = {
      ...p,
      id: old?.id ?? crypto.randomUUID(),
      lastRemindedOn: same ? old.lastRemindedOn : null,
    };
    this.#push.set(key, saved);
    return { ...saved };
  }
  async getPush(userId: number, groupId: number, endpoint: string) {
    const p = this.#push.get(`${endpoint}\n${groupId}`);
    return p && p.gitlabUserId === userId ? { ...p } : null;
  }
  async deletePush(userId: number, groupId: number, endpoint: string) {
    const key = `${endpoint}\n${groupId}`;
    const p = this.#push.get(key);
    return Boolean(p && p.gitlabUserId === userId && this.#push.delete(key));
  }
  async allPush() {
    return [...this.#push.values()].map((p) => ({ ...p }));
  }
  async claimReminder(id: string, day: string) {
    for (const p of this.#push.values()) {
      if (p.id !== id || p.lastRemindedOn === day) continue;
      p.lastRemindedOn = day;
      return true;
    }
    return false;
  }
  async releaseReminder(id: string, previous: string | null) {
    for (const p of this.#push.values()) if (p.id === id) p.lastRemindedOn = previous;
  }
  async forgetEndpoint(userId: number, endpoint: string) {
    for (const [key, p] of [...this.#push]) {
      if (p.gitlabUserId === userId && p.endpoint === endpoint) this.#push.delete(key);
    }
  }
  async dropEndpoint(endpoint: string) {
    for (const [key, p] of [...this.#push]) if (p.endpoint === endpoint) this.#push.delete(key);
  }

  readonly #sessions = new Map<string, StoredSession>();
  async getSession(groupId: number, milestoneId: string) {
    const s = this.#sessions.get(`${groupId}\n${milestoneId}`);
    return s ? { ...structuredClone(s), agenda: withSteps(structuredClone(s.agenda)) } : null;
  }
  async listSessions(groupId: number) {
    const out = new Map<string, StoredSession>();
    for (const [key, s] of this.#sessions) {
      const [g, milestoneId] = key.split("\n");
      if (Number(g) === groupId && milestoneId) out.set(milestoneId, structuredClone(s));
    }
    return out;
  }
  async saveSession(groupId: number, milestoneId: string, change: SessionChange) {
    const key = `${groupId}\n${milestoneId}`;
    const {
      decisionChanges,
      sendBackChanges,
      stepChanges,
      reviewChange,
      ifNotStarted,
      agendaIfNew,
      ...rest
    } = structuredClone(change);
    const base = this.#sessions.get(key) ?? {
      ...NEW_SESSION,
      ...(agendaIfNew && { agenda: agendaIfNew }),
    };
    if (ifNotStarted && base.current >= 0) throw new SessionStartedError("The session has started");
    const next = {
      ...base,
      ...rest,
      decisions: mergeDecisions(rest.decisions ?? base.decisions, decisionChanges),
      sendBack: mergeSendBack(rest.sendBack ?? base.sendBack, sendBackChanges),
      stepsDone: mergeSendBack(rest.stepsDone ?? base.stepsDone, stepChanges),
      review: reviewChange ? applyReview(base.review, reviewChange) : (base.review ?? EMPTY_REVIEW),
      firstStartedAt: base.firstStartedAt ?? rest.itemStartedAt ?? null,
    };
    this.#sessions.set(key, next);
    return structuredClone(next);
  }

  readonly #plans = new Map<string, StoredPlan>();
  #planVersion = 0;
  async getPlan(groupId: number, milestoneId: string) {
    const p = this.#plans.get(`${groupId}\n${milestoneId}`);
    return p ? structuredClone(p) : null;
  }
  async savePlan(
    groupId: number,
    milestoneId: string,
    plan: { goal: string; goalParts?: string[]; items: PlanItemInput[]; sorting?: PlanSort[] },
  ) {
    const saved: StoredPlan = {
      version: String(++this.#planVersion),
      goal: plan.goal,
      goalParts: [...(plan.goalParts ?? [])],
      items: structuredClone(plan.items),
      sorting: structuredClone(plan.sorting ?? []),
      status: "draft",
      overrideReason: null,
      committedAt: null,
    };
    this.#plans.set(`${groupId}\n${milestoneId}`, saved);
    return structuredClone(saved);
  }
  async markPlanCommitted(
    groupId: number,
    milestoneId: string,
    _by: number,
    overrideReason: string | null,
    version: string,
  ) {
    const p = this.#plans.get(`${groupId}\n${milestoneId}`);
    if (!p || p.version !== version) return null;
    Object.assign(p, {
      status: "committed",
      overrideReason,
      committedAt: new Date().toISOString(),
      // Written: GitLab's labels say where each issue is now (#335).
      sorting: [],
    });
    return structuredClone(p);
  }

  readonly #standupDays = new Map<string, boolean[]>();
  async standupDays(groupId: number, ids: readonly number[]) {
    const out = new Map<number, boolean[]>();
    for (const id of ids) {
      const d = this.#standupDays.get(`${groupId}:${id}`);
      if (d) out.set(id, [...d]);
    }
    return out;
  }
  async setStandupDays(groupId: number, gitlabUserId: number, days: boolean[] | null) {
    if (days === null) this.#standupDays.delete(`${groupId}:${gitlabUserId}`);
    else this.#standupDays.set(`${groupId}:${gitlabUserId}`, [...days]);
  }

  readonly #webhooks = new Map<number, string | null>();
  async chatWebhook(groupId: number) {
    return this.#webhooks.get(groupId) ?? null;
  }
  async setChatWebhook(groupId: number, url: string | null) {
    this.#webhooks.set(groupId, url);
  }

  readonly #slackApps = new Map<number, StoredSlackApp>();
  async slackApp(groupId: number) {
    const app = this.#slackApps.get(groupId);
    return app ? { ...app } : null;
  }
  async setSlackApp(groupId: number, app: StoredSlackApp | null) {
    if (app) this.#slackApps.set(groupId, { ...app });
    else this.#slackApps.delete(groupId);
  }

  readonly #responses: (StandupResponse & { groupId: number })[] = [];
  readonly #teamMessages: (Omit<TeamMessage, "reactions"> & { groupId: number })[] = [];
  readonly #teamReactions: {
    messageId: string;
    author: number;
    emoji: string;
    createdAt: string;
  }[] = [];
  async standupResponses(groupId: number, from: string, to: string) {
    return this.#responses
      .filter((r) => r.groupId === groupId && r.date >= from && r.date <= to)
      .map(({ groupId: _, ...r }) => ({ ...r }));
  }
  async addStandupResponse(
    groupId: number,
    r: Omit<StandupResponse, "id" | "createdAt" | "editedAt">,
  ) {
    const dupe = this.#responses.some(
      (x) =>
        r.kind !== "reply" &&
        x.groupId === groupId &&
        x.owner === r.owner &&
        x.date === r.date &&
        x.author === r.author &&
        x.kind === r.kind &&
        // A reaction is once per emoji per target (#172).
        (r.kind !== "reaction" || (x.text === r.text && x.on === r.on)),
    );
    if (dupe) return null;
    if (!this.#standups.has(`${groupId}:${r.owner}:${r.date}`)) {
      throw new MissingReplyError("That update has been deleted");
    }
    if (r.on && !this.#responses.some((x) => x.id === r.on && x.groupId === groupId)) {
      throw new MissingReplyError();
    }
    const saved = {
      ...r,
      id: crypto.randomUUID(),
      editedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.#responses.push({ ...saved, groupId });
    return saved;
  }
  readonly #notifications: (NewNotification & {
    id: string;
    createdAt: string;
    read: boolean;
  })[] = [];
  readonly #rosters = new Map<number, Roster>();
  async saveRoster(r: Roster) {
    this.#rosters.set(r.groupId, { ...structuredClone(r), updatedAt: new Date().toISOString() });
  }
  async rosters() {
    return [...this.#rosters.values()].map((r) => structuredClone(r));
  }
  readonly #deadlines = new Set<string>();
  async claimDeadline(groupId: number, date: string) {
    const key = `${groupId}:${date}`;
    if (this.#deadlines.has(key)) return false;
    this.#deadlines.add(key);
    return true;
  }
  async releaseDeadline(groupId: number, date: string) {
    this.#deadlines.delete(`${groupId}:${date}`);
  }
  readonly #chatReminders = new Set<string>();
  async claimChatReminder(groupId: number, date: string) {
    const key = `${groupId}:${date}`;
    if (this.#chatReminders.has(key)) return false;
    this.#chatReminders.add(key);
    return true;
  }
  async releaseChatReminder(groupId: number, date: string) {
    this.#chatReminders.delete(`${groupId}:${date}`);
  }
  readonly #views = new Map<string, string>();
  async standupViews(groupId: number, viewer: number, from: string, to: string) {
    return [...this.#views].flatMap(([key, viewedAt]) => {
      const [g, v, owner, date = ""] = key.split(":");
      return Number(g) === groupId && Number(v) === viewer && date >= from && date <= to
        ? [{ owner: Number(owner), date, viewedAt }]
        : [];
    });
  }
  async viewStandup(groupId: number, viewer: number, owner: number, date: string, at: string) {
    const key = `${groupId}:${viewer}:${owner}:${date}`;
    const before = this.#views.get(key);
    const kept = before && before > at ? before : at;
    this.#views.set(key, kept);
    return kept;
  }
  async activityPush(userId: number, groupId: number) {
    return [...this.#push.values()]
      .filter((p) => p.gitlabUserId === userId && p.groupId === groupId && p.activity)
      .map((p) => ({ ...p }));
  }
  async addNotifications(list: readonly NewNotification[]) {
    const added: AddedNotification[] = [];
    for (const n of list) {
      if (n.responseId && !this.#responses.some((r) => r.id === n.responseId)) continue;
      if (n.messageId && !this.#teamMessages.some((m) => m.id === n.messageId)) continue;
      // A reminder is never folded into another notification about the same item (#518).
      const dupe =
        n.kind !== "reminder" &&
        this.#notifications.some(
          (x) =>
            x.kind !== "reminder" &&
            x.recipient === n.recipient &&
            (n.messageId
              ? x.messageId === n.messageId
              : n.responseId
                ? x.responseId === n.responseId
                : x.responseId === null &&
                  !x.messageId &&
                  x.kind === n.kind &&
                  x.groupId === n.groupId &&
                  x.owner.gitlabUserId === n.owner.gitlabUserId &&
                  x.date === n.date),
        );
      if (dupe) continue;
      // Strictly increasing, so newest-first is stable within one millisecond.
      const last = this.#notifications.at(-1)?.createdAt;
      const now = new Date().toISOString();
      const createdAt = last && last >= now ? new Date(Date.parse(last) + 1).toISOString() : now;
      const id = crypto.randomUUID();
      this.#notifications.push({ ...n, id, createdAt, read: false });
      added.push({ ...n, id, createdAt });
    }
    return added;
  }
  async notifications(recipient: number, limit: number, before?: { at: string; id: string }) {
    return this.#notifications
      .filter(
        (n) =>
          n.recipient === recipient &&
          (!before || n.createdAt < before.at || (n.createdAt === before.at && n.id < before.id)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map(
        (n): Notification => ({
          id: n.id,
          kind: n.kind,
          group: n.groupPath,
          actor: { ...n.actor, avatarUrl: n.actor.avatarUrl ?? null },
          update: { ...n.owner, date: n.date },
          message: n.messageId ?? null,
          onReply: n.onReply,
          inReply: n.responseId !== null,
          text: n.text,
          createdAt: n.createdAt,
          read: n.read,
        }),
      );
  }
  async dropUpdateMentions(groupId: number, owner: number, date: string, keep: readonly number[]) {
    for (let j = this.#notifications.length - 1; j >= 0; j--) {
      const n = this.#notifications[j];
      if (
        n &&
        n.responseId === null &&
        n.kind === "mention" &&
        n.groupId === groupId &&
        n.owner.gitlabUserId === owner &&
        n.date === date &&
        !keep.includes(n.recipient)
      ) {
        this.#notifications.splice(j, 1);
      }
    }
  }
  async dropReplyMentions(responseId: string, keep: readonly number[]) {
    for (let j = this.#notifications.length - 1; j >= 0; j--) {
      const n = this.#notifications[j];
      if (n && n.responseId === responseId && n.kind === "mention" && !keep.includes(n.recipient)) {
        this.#notifications.splice(j, 1);
      }
    }
  }
  readonly #attachments = new Map<string, StoredAttachment>();
  async addAttachment(a: Omit<StoredAttachment, "attachedAt" | "unlinkedAt" | "expiredAt">) {
    const kept: StoredAttachment = {
      ...a,
      attachedAt: null,
      unlinkedAt: null,
      expiredAt: null,
    };
    this.#attachments.set(a.id, kept);
    return { ...kept };
  }
  async attachment(id: string) {
    const a = this.#attachments.get(id);
    return a ? { ...a } : null;
  }
  async attachmentsIn(groupId: number) {
    return [...this.#attachments.values()]
      .filter((a) => a.groupId === groupId && !a.expiredAt)
      .sort((x, y) => y.createdAt.localeCompare(x.createdAt))
      .map((a) => ({ ...a }));
  }
  async liveAttachments(ids?: readonly string[]) {
    const texts = (groupId: number) => [
      ...[...this.#standups.values()]
        .filter((x) => x.groupId === groupId)
        .map((x) => `${x.done} ${x.next} ${x.blockers} ${x.notes}`),
      ...[...this.#ahead.values()]
        .filter((x) => x.groupId === groupId)
        .map((x) => JSON.stringify(x)),
      ...[...this.#standupDrafts.entries()]
        .filter(([k]) => k.startsWith(`${groupId}\n`))
        .map(([, v]) => JSON.stringify(v.body)),
      ...this.#responses.filter((x) => x.groupId === groupId).map((x) => x.text),
      ...this.#teamMessages.filter((x) => x.groupId === groupId).map((x) => x.text),
      ...[...this.#sessions.entries()]
        .filter(([k]) => k.startsWith(`${groupId}\n`))
        .map(([, v]) => JSON.stringify(v.review?.presenting ?? {})),
    ];
    return [...this.#attachments.values()]
      .filter((a) => !a.expiredAt && (!ids || ids.includes(a.id)))
      .map((a) => ({ ...a, linked: texts(a.groupId).some((t) => t.toLowerCase().includes(a.id)) }));
  }
  async standupResponse(groupId: number, id: string) {
    const r = this.#responses.find((x) => x.groupId === groupId && x.id === id);
    if (!r) return null;
    const { groupId: _, ...rest } = r;
    return { ...rest };
  }
  readonly #reminders: StoredReminder[] = [];
  async addReminder(r: Omit<StoredReminder, "id" | "createdAt">, max: number) {
    if (this.#reminders.filter((x) => x.gitlabUserId === r.gitlabUserId).length >= max)
      return "full" as const;
    if (r.responseId && !this.#responses.some((x) => x.id === r.responseId)) return null;
    if (r.messageId && !this.#teamMessages.some((x) => x.id === r.messageId)) return null;
    const kept = { ...r, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
    this.#reminders.push(kept);
    return { ...kept };
  }
  async reminders(gitlabUserId: number) {
    return this.#reminders
      .filter((r) => r.gitlabUserId === gitlabUserId)
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.createdAt.localeCompare(b.createdAt))
      .map((r) => ({ ...r }));
  }
  async deleteReminder(gitlabUserId: number, id: string) {
    const i = this.#reminders.findIndex((r) => r.id === id && r.gitlabUserId === gitlabUserId);
    if (i < 0) return false;
    this.#reminders.splice(i, 1);
    return true;
  }
  async fireReminders(now: Date) {
    const due = this.#reminders.filter((r) => Date.parse(r.dueAt) <= now.getTime());
    for (const r of due) this.#reminders.splice(this.#reminders.indexOf(r), 1);
    const there = (r: StoredReminder) =>
      r.responseId
        ? this.#responses.some((x) => x.id === r.responseId)
        : r.messageId
          ? this.#teamMessages.some((x) => x.id === r.messageId)
          : [...this.#standups.values()].some(
              (x) =>
                x.groupId === r.groupId &&
                x.gitlabUserId === r.owner.gitlabUserId &&
                x.date === r.date &&
                !x.notWorking,
            );
    const inTeam = (r: StoredReminder) => {
      const roster = this.#rosters.get(r.groupId);
      return (
        !roster ||
        (roster.updatedAt ?? "") <= r.createdAt ||
        roster.members.some((m) => m.gitlabUserId === r.gitlabUserId)
      );
    };
    return this.addNotifications(
      due.filter((r) => there(r) && inTeam(r)).map(reminderNotification),
    );
  }
  async markAttachment(
    id: string,
    change: Partial<Pick<StoredAttachment, "attachedAt" | "unlinkedAt" | "expiredAt">>,
  ) {
    const a = this.#attachments.get(id);
    if (a) Object.assign(a, change);
  }
  async removeAttachment(id: string) {
    this.#attachments.delete(id);
  }

  readonly #whatsNew = new Map<number, Set<string>>();
  async whatsNewSeen(gitlabUserId: number) {
    return new Set(this.#whatsNew.get(gitlabUserId));
  }
  async setWhatsNewSeen(gitlabUserId: number, ids: readonly string[]) {
    const had = this.#whatsNew.get(gitlabUserId) ?? new Set<string>();
    for (const id of ids) had.add(id);
    this.#whatsNew.set(gitlabUserId, had);
  }

  async unreadNotifications(recipient: number) {
    return this.#notifications.filter((n) => n.recipient === recipient && !n.read).length;
  }
  #withReactions(m: Omit<TeamMessage, "reactions"> & { groupId: number }): TeamMessage {
    const { groupId: _, ...rest } = m;
    const mine = this.#teamReactions.filter((r) => r.messageId === m.id);
    const emojis = [...new Set(mine.map((r) => r.emoji))];
    return {
      ...rest,
      reactions: emojis.map((emoji) => ({
        emoji,
        authors: mine.filter((r) => r.emoji === emoji).map((r) => r.author),
      })),
    };
  }
  async teamThreads(groupId: number, milestone: string | null, every = false) {
    return (await this.teamMessages(groupId, { milestone }))
      .filter((m) => every || !m.replyTo)
      .map((m) => ({ id: m.id, createdAt: m.createdAt }));
  }
  async teamMessages(
    groupId: number,
    which: {
      milestone?: string | null;
      from?: string;
      to?: string;
      threads?: readonly string[];
      ids?: readonly string[];
    },
  ) {
    return (
      this.#teamMessages
        .filter(
          (m) =>
            m.groupId === groupId &&
            (which.threads
              ? which.threads.includes(m.replyTo ?? m.id)
              : which.ids
                ? which.ids.includes(m.id)
                : which.milestone !== undefined && which.milestone !== null
                  ? m.milestone === which.milestone || m.milestone === null
                  : which.from && which.to
                    ? m.createdAt.slice(0, 10) >= which.from && m.createdAt.slice(0, 10) <= which.to
                    : true),
        )
        // Same millisecond: in the order written (a stable sort), never by the random ID.
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((m) => this.#withReactions(m))
    );
  }
  async teamMessage(groupId: number, id: string) {
    const m = this.#teamMessages.find((x) => x.groupId === groupId && x.id === id);
    return m ? this.#withReactions(m) : null;
  }
  async pinnedTeamMessages(groupId: number) {
    return this.#teamMessages
      .filter((m) => m.groupId === groupId && m.pinned)
      .sort((a, b) => (b.pinned?.at ?? "").localeCompare(a.pinned?.at ?? ""))
      .map((m) => this.#withReactions(m));
  }
  async pinTeamMessage(groupId: number, id: string, by: number | null, max: number) {
    const m = this.#teamMessages.find((x) => x.groupId === groupId && x.id === id);
    if (!m) return null;
    if (by === null) m.pinned = null;
    else if (!m.pinned) {
      if (this.#teamMessages.filter((x) => x.groupId === groupId && x.pinned).length >= max)
        return "full" as const;
      // Strictly after the last pin, so newest-first is stable within one millisecond.
      const last = this.#teamMessages
        .map((x) => x.pinned?.at ?? "")
        .sort()
        .at(-1);
      const now = new Date().toISOString();
      const at = last && last >= now ? new Date(Date.parse(last) + 1).toISOString() : now;
      m.pinned = { by, at };
    }
    return this.#withReactions(m);
  }
  async addTeamMessage(
    groupId: number,
    m: {
      author: number;
      milestone: string | null;
      text: string;
      replyTo: string | null;
      quotes?: string | null;
      id?: string;
      createdAt?: string;
    },
  ) {
    const id = m.id ?? crypto.randomUUID();
    if (this.#teamMessages.some((x) => x.id === id)) return null;
    const there = (x: string | null) =>
      this.#teamMessages.some((t) => t.groupId === groupId && t.id === x) ? x : null;
    this.#teamMessages.push({
      id,
      groupId,
      author: m.author,
      milestone: m.milestone,
      text: m.text,
      replyTo: there(m.replyTo),
      // As given: in an import, what it quotes may come after it.
      quotes: m.quotes ?? m.replyTo,
      // In UTC, as Postgres keeps it, so dates and order agree.
      createdAt: new Date(m.createdAt ?? Date.now()).toISOString(),
      editedAt: null,
      pinned: null,
    });
    return this.teamMessage(groupId, id);
  }
  async editTeamMessage(groupId: number, id: string, text: string) {
    const m = this.#teamMessages.find((x) => x.groupId === groupId && x.id === id);
    if (!m) return null;
    m.text = text;
    m.editedAt = new Date().toISOString();
    return this.teamMessage(groupId, id);
  }
  async deleteTeamMessage(groupId: number, id: string) {
    const i = this.#teamMessages.findIndex((x) => x.groupId === groupId && x.id === id);
    if (i < 0) return false;
    this.#teamMessages.splice(i, 1);
    for (const m of this.#teamMessages) {
      if (m.replyTo === id) m.replyTo = null;
    }
    for (let j = this.#teamReactions.length - 1; j >= 0; j--) {
      if (this.#teamReactions[j]?.messageId === id) this.#teamReactions.splice(j, 1);
    }
    for (let j = this.#notifications.length - 1; j >= 0; j--) {
      if (this.#notifications[j]?.messageId === id) this.#notifications.splice(j, 1);
    }
    return true;
  }
  async reactTeamMessage(
    groupId: number,
    id: string,
    author: number,
    emoji: string,
    on: boolean,
    createdAt?: string,
  ) {
    if (!this.#teamMessages.some((x) => x.groupId === groupId && x.id === id)) return false;
    const i = this.#teamReactions.findIndex(
      (r) => r.messageId === id && r.author === author && r.emoji === emoji,
    );
    if (on) {
      if (i >= 0) return false;
      this.#teamReactions.push({
        messageId: id,
        author,
        emoji,
        createdAt: createdAt ?? new Date().toISOString(),
      });
      return true;
    }
    if (i < 0) return false;
    this.#teamReactions.splice(i, 1);
    return true;
  }
  async readNotifications(recipient: number, which: NotificationsWhich) {
    let count = 0;
    for (const n of this.#notifications) {
      if (n.recipient !== recipient || n.read) continue;
      const hit =
        "ids" in which
          ? which.ids.includes(n.id)
          : "all" in which
            ? true
            : "upTo" in which
              ? Date.parse(n.createdAt) <= Date.parse(which.upTo)
              : n.kind !== "team_late" &&
                !n.messageId &&
                n.groupId === which.update.groupId &&
                n.owner.gitlabUserId === which.update.owner &&
                n.date === which.update.date;
      if (hit) {
        n.read = true;
        count++;
      }
    }
    return count;
  }
  async unreadNotificationsAgain(recipient: number, ids: readonly string[]) {
    let count = 0;
    for (const n of this.#notifications) {
      if (n.recipient !== recipient || !n.read || !ids.includes(n.id)) continue;
      n.read = false;
      count++;
    }
    return count;
  }
  async editStandupReply(groupId: number, id: string, author: number, text: string) {
    const r = this.#responses.find(
      (x) => x.id === id && x.groupId === groupId && x.author === author && x.kind === "reply",
    );
    if (!r) return null;
    r.text = text;
    r.editedAt = new Date().toISOString();
    const { groupId: _, ...out } = r;
    return { ...out };
  }
  async deleteStandupResponse(groupId: number, id: string, author: number) {
    const i = this.#responses.findIndex(
      (x) => x.id === id && x.groupId === groupId && x.author === author,
    );
    if (i < 0) return false;
    const [gone] = this.#responses.splice(i, 1);
    // Its reactions go with it, as in Postgres (#172), and their notifications (#173).
    const dropped = new Set([gone?.id]);
    for (let j = this.#responses.length - 1; j >= 0; j--) {
      const x = this.#responses[j];
      if (x && x.on === gone?.id) {
        dropped.add(x.id);
        this.#responses.splice(j, 1);
      }
    }
    for (let j = this.#notifications.length - 1; j >= 0; j--) {
      if (dropped.has(this.#notifications[j]?.responseId ?? undefined)) {
        this.#notifications.splice(j, 1);
      }
    }
    return true;
  }

  readonly #llm = new Map<number, TeamLlm>();
  async teamLlm(groupId: number) {
    const c = this.#llm.get(groupId);
    return c ? { ...c } : null;
  }
  async setTeamLlm(groupId: number, c: TeamLlm | null, _by: number) {
    if (c) this.#llm.set(groupId, { ...c, updatedAt: new Date().toISOString() });
    else this.#llm.delete(groupId);
  }

  readonly #prep = new Set<string>();
  readonly #confirmations = new Map<string, EstimateConfirmation>();
  async estimateConfirmations(groupId: number, refs: readonly string[]) {
    return new Map(
      refs.flatMap((r) => {
        const c = this.#confirmations.get(`${groupId}\n${r}`);
        return c ? [[r, { ...c }] as const] : [];
      }),
    );
  }
  async confirmEstimate(groupId: number, c: EstimateConfirmation & { ref: string }) {
    const { ref, ...rest } = c;
    this.#confirmations.set(`${groupId}\n${ref}`, rest);
  }
  readonly #standupDrafts = new Map<string, { body: StandupDraftInput; savedAt: string }>();
  async standupDraft(groupId: number, gitlabUserId: number, date: string) {
    const d = this.#standupDrafts.get(`${groupId}\n${gitlabUserId}\n${date}`);
    return d ? structuredClone(d) : null;
  }
  async setStandupDraft(
    groupId: number,
    gitlabUserId: number,
    date: string,
    body: StandupDraftInput | null,
    at: string,
  ) {
    const key = `${groupId}\n${gitlabUserId}\n${date}`;
    if (body) this.#standupDrafts.set(key, { body: structuredClone(body), savedAt: at });
    else this.#standupDrafts.delete(key);
  }
  readonly #ready = new Map<string, string>();
  async readyAt(groupId: number, milestoneId: string, kind: ReadyKind) {
    const prefix = `${groupId}\n${milestoneId}\n${kind}\n`;
    return new Map(
      [...this.#ready]
        .filter(([k]) => k.startsWith(prefix))
        .map(([k, at]) => [Number(k.slice(prefix.length)), at] as const),
    );
  }
  async setReady(
    groupId: number,
    milestoneId: string,
    kind: ReadyKind,
    gitlabUserId: number,
    at: string | null,
  ) {
    const key = `${groupId}\n${milestoneId}\n${kind}\n${gitlabUserId}`;
    if (!at) this.#ready.delete(key);
    else if (!this.#ready.has(key)) this.#ready.set(key, at);
  }
  async prepTicks(groupId: number, milestoneId: string, gitlabUserId: number) {
    const prefix = `${groupId}\n${milestoneId}\n${gitlabUserId}\n`;
    return [...this.#prep].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }
  async setPrepTick(
    groupId: number,
    milestoneId: string,
    gitlabUserId: number,
    itemId: string,
    done: boolean,
  ) {
    const key = `${groupId}\n${milestoneId}\n${gitlabUserId}\n${itemId}`;
    if (done) this.#prep.add(key);
    else this.#prep.delete(key);
  }

  readonly #ahead = new Map<string, StoredAhead>();
  async aheadOf(groupId: number, gitlabUserId: number) {
    return (await this.aheadsOf(groupId, gitlabUserId))[0] ?? null;
  }
  async aheadsOf(groupId: number, gitlabUserId: number) {
    return [...this.#ahead.values()]
      .filter((a) => a.groupId === groupId && a.gitlabUserId === gitlabUserId)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((a) => structuredClone(a));
  }
  async saveAhead(a: Omit<StoredAhead, "updatedAt">) {
    const saved = { ...structuredClone(a), updatedAt: new Date().toISOString() };
    this.#ahead.set(`${a.groupId}:${a.gitlabUserId}:${a.date}`, saved);
    return structuredClone(saved);
  }
  async allAhead() {
    return [...this.#ahead.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((a) => structuredClone(a));
  }
  async takeAhead(groupId: number, gitlabUserId: number, date: string) {
    const key = `${groupId}:${gitlabUserId}:${date}`;
    const a = this.#ahead.get(key);
    if (!a) return null;
    this.#ahead.delete(key);
    return structuredClone(a);
  }

  readonly #standups = new Map<string, Standup & { groupId: number }>();
  async deleteStandup(groupId: number, gitlabUserId: number, date: string, report?: ReportChange) {
    if (!this.#standups.delete(`${groupId}:${gitlabUserId}:${date}`)) return false;
    if (report) {
      const key = `${groupId}\n${report.milestoneId}\n${gitlabUserId}`;
      if (!report.to) this.#reports.delete(key);
      else if (this.#reports.has(key)) {
        this.#reports.set(key, { ...report.to, updatedAt: new Date().toISOString() });
      }
    }
    const on = (x: { groupId: number; owner: number; date: string }) =>
      x.groupId === groupId && x.owner === gitlabUserId && x.date === date;
    const dropped = new Set<string>();
    for (let j = this.#responses.length - 1; j >= 0; j--) {
      const x = this.#responses[j];
      if (x && on(x)) {
        dropped.add(x.id);
        this.#responses.splice(j, 1);
      }
    }
    for (let j = this.#notifications.length - 1; j >= 0; j--) {
      const n = this.#notifications[j];
      if (!n) continue;
      const mention =
        n.responseId === null &&
        n.kind === "mention" &&
        on({ groupId: n.groupId, owner: n.owner.gitlabUserId, date: n.date });
      if (mention || (n.responseId && dropped.has(n.responseId))) {
        this.#notifications.splice(j, 1);
      }
    }
    for (const key of [...this.#views.keys()]) {
      const [g, , owner, d] = key.split(":");
      if (Number(g) === groupId && Number(owner) === gitlabUserId && d === date) {
        this.#views.delete(key);
      }
    }
    return true;
  }
  async standups(groupId: number, from: string, to: string) {
    return [...this.#standups.values()]
      .filter((s) => s.groupId === groupId && s.date >= from && s.date <= to)
      .sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt))
      .map(({ groupId: _, ...s }) => ({ ...s, tickets: [...s.tickets] }));
  }
  async firstStandups(groupId: number) {
    const out = new Map<number, string>();
    for (const s of this.#standups.values()) {
      if (s.groupId !== groupId) continue;
      const was = out.get(s.gitlabUserId);
      if (!was || s.date < was) out.set(s.gitlabUserId, s.date);
    }
    return out;
  }
  async saveStandup(groupId: number, s: Omit<Standup, "updatedAt" | "postedAt" | "editedAt">) {
    const key = `${groupId}:${s.gitlabUserId}:${s.date}`;
    const before = this.#standups.get(key);
    const now = new Date().toISOString();
    const saved = {
      ...s,
      notes: s.notes ?? "",
      tickets: [...s.tickets],
      updatedAt: now,
      // After a "not working" mark, this is the first real post, not an edit.
      postedAt: before && !before.notWorking ? (before.postedAt ?? now) : now,
      editedAt: before && !before.notWorking ? now : null,
    };
    this.#standups.set(key, { ...saved, groupId });
    return saved;
  }
  async importStandup(
    groupId: number,
    s: Omit<Standup, "updatedAt" | "editedAt"> & { postedAt: string },
    replace: boolean,
  ) {
    const key = `${groupId}:${s.gitlabUserId}:${s.date}`;
    const there = this.#standups.has(key);
    if (there && !replace) return "exists" as const;
    this.#standups.set(key, {
      ...s,
      notes: s.notes ?? "",
      tickets: [...s.tickets],
      updatedAt: s.postedAt,
      editedAt: null,
      groupId,
    });
    return there ? ("replaced" as const) : ("imported" as const);
  }
  async importBatch(
    groupId: number,
    standups: readonly ImportedStandup[],
    responses: readonly Omit<StandupResponse, "editedAt">[],
    replace: boolean,
    messages: readonly ImportedMessage[] = [],
  ) {
    const out = {
      standups: [] as ("imported" | "replaced" | "exists")[],
      responses: [] as boolean[],
      messages: [] as boolean[],
    };
    for (const st of standups) out.standups.push(await this.importStandup(groupId, st, replace));
    for (const r of responses) out.responses.push(await this.importResponse(groupId, r));
    for (const m of messages) {
      const added = await this.addTeamMessage(groupId, m);
      out.messages.push(Boolean(added));
      const kept = this.#teamMessages.find((x) => x.id === m.id);
      if (added && m.pinned && kept) {
        const n = this.#teamMessages.filter((x) => x.groupId === groupId && x.pinned).length;
        if (n < MAX_PINNED) kept.pinned = { ...m.pinned, at: new Date(m.pinned.at).toISOString() };
      }
      for (const x of m.reactions) {
        await this.reactTeamMessage(groupId, m.id, x.author, x.emoji, true, x.createdAt);
      }
    }
    return out;
  }
  async importResponse(groupId: number, r: Omit<StandupResponse, "editedAt">) {
    if (!this.#standups.has(`${groupId}:${r.owner}:${r.date}`)) return false;
    const dupe = this.#responses.some(
      (x) =>
        x.groupId === groupId &&
        (x.id === r.id ||
          (r.kind === "reaction" &&
            x.kind === "reaction" &&
            x.owner === r.owner &&
            x.date === r.date &&
            x.author === r.author &&
            x.text === r.text &&
            x.on === r.on)),
    );
    if (dupe) return false;
    this.#responses.push({ ...r, editedAt: null, groupId });
    return true;
  }
  async editStandupText(
    groupId: number,
    gitlabUserId: number,
    date: string,
    text: Pick<Standup, "done" | "next" | "blockers" | "notes">,
  ) {
    const s = this.#standups.get(`${groupId}:${gitlabUserId}:${date}`);
    if (!s) return null;
    const now = new Date().toISOString();
    Object.assign(s, text, { updatedAt: now, editedAt: now });
    const { groupId: _, ...out } = s;
    return { ...out, tickets: [...out.tickets] };
  }

  readonly #feeds = new Map<string, StoredFeed & { tokenHash: string }>();
  async feeds(userId: number, groupId: number) {
    return [...this.#feeds.values()]
      .filter((f) => f.gitlabUserId === userId && f.groupId === groupId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ tokenHash: _, ...f }) => ({ ...f }));
  }
  async createFeed(f: Omit<StoredFeed, "id" | "createdAt" | "lastUsedAt">, tokenHash: string) {
    const feed = {
      ...f,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };
    this.#feeds.set(feed.id, { ...feed, tokenHash });
    return { ...feed };
  }
  async deleteFeed(userId: number, id: string) {
    const f = this.#feeds.get(id);
    return Boolean(f && f.gitlabUserId === userId && this.#feeds.delete(id));
  }
  async useFeed(tokenHash: string) {
    for (const f of this.#feeds.values()) {
      if (f.tokenHash !== tokenHash) continue;
      f.lastUsedAt = new Date().toISOString();
      const { tokenHash: _, ...out } = f;
      return { ...out };
    }
    return null;
  }

  readonly #reports = new Map<string, RagReported>();
  async reports(groupId: number, milestoneId: string) {
    const out = new Map<number, RagReported>();
    const prefix = `${groupId}\n${milestoneId}\n`;
    for (const [key, r] of this.#reports) {
      if (key.startsWith(prefix)) out.set(Number(key.slice(prefix.length)), { ...r });
    }
    return out;
  }
  async setReport(
    groupId: number,
    milestoneId: string,
    userId: number,
    r: { level: RagLevel; note: string },
  ) {
    const saved = { ...r, updatedAt: new Date().toISOString() };
    this.#reports.set(`${groupId}\n${milestoneId}\n${userId}`, saved);
    return { ...saved };
  }
  async dropReport(groupId: number, milestoneId: string, userId: number) {
    this.#reports.delete(`${groupId}\n${milestoneId}\n${userId}`);
  }

  readonly #settings = new Map<number, unknown>();
  async getSettings(groupId: number) {
    const s = this.#settings.get(groupId);
    return s === undefined ? null : structuredClone(s);
  }
  async setSettings(groupId: number, settings: unknown) {
    this.#settings.set(groupId, structuredClone(settings));
  }

  /** Group ID → top-level group ID, once seen together. */
  readonly #scopeGroups = new Map<number, number>();

  async resolveScope({ groupId, topGroupId, topPath }: ScopeTeam) {
    if (topGroupId === null) {
      const top = this.#scopeGroups.get(groupId);
      return top === undefined ? groupScope(groupId) : topScope(top);
    }
    const top = topScope(topGroupId);
    for (const id of new Set([groupId, topGroupId])) {
      this.#scopeGroups.set(id, topGroupId);
      this.#merge(groupScope(id), top);
    }
    this.#merge(legacyScope(topPath), top);
    return top;
  }

  #merge(from: string, into: string) {
    // Patterns are keyed "scope:userId"; with no timestamps here, the merged-in one wins.
    for (const [key, changes] of [...this.#patterns]) {
      const cut = key.lastIndexOf(":");
      if (key.slice(0, cut) !== from) continue;
      this.#patterns.set(`${into}:${key.slice(cut + 1)}`, changes);
      this.#patterns.delete(key);
    }
    const theirs = this.#types.get(from) ?? [];
    if (theirs.length) {
      const ours = this.#types.get(into) ?? [];
      const plan = planTypeMerge(ours, theirs);
      for (const [kind, to] of plan.moves) {
        for (const x of this.#timeOff.values())
          if (x.scope === from && x.kind === kind) x.kind = to;
      }
      this.#types.set(into, [...ours, ...plan.adds]);
    }
    this.#types.delete(from);
    for (const t of this.#timeOff.values()) if (t.scope === from) t.scope = into;
  }

  readonly #calendars = new Map<
    string,
    Omit<StoredCalendar, "holidays" | "firstDate" | "lastDate"> & { days: HolidayRecord[] }
  >();

  #visible(groupPaths: string[], own: OwnGroup) {
    return [...this.#calendars.values()].filter(
      (c) => groupPaths.includes(c.group) && !(c.group === own.path && c.groupId !== own.id),
    );
  }
  async holidays(groupPaths: string[], own: OwnGroup, from: string, to: string) {
    const out: Holiday[] = [];
    for (const c of this.#visible(groupPaths, own)) {
      for (const h of c.days) {
        if (h.date >= from && h.date <= to)
          out.push({ ...h, off: h.off ?? "all", calendarId: c.id });
      }
    }
    for (const e of await this.teamEvents(own.id, from, to)) {
      if (!e.nobodyWorks) continue;
      for (const date of eachDay(
        e.startDate < from ? from : e.startDate,
        e.endDate > to ? to : e.endDate,
      ))
        out.push({
          date,
          name: e.title,
          off: e.portion === "full" ? "all" : e.portion,
          calendarId: `${EVENT_DAY_OFF}${e.id}`,
        });
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  }
  async calendars(groupPaths: string[], own: OwnGroup) {
    return this.#visible(groupPaths, own).map(summarise);
  }
  async relinkCalendars(own: OwnGroup) {
    for (const c of this.#calendars.values()) if (c.groupId === own.id) c.group = own.path;
  }
  async getCalendar(id: string) {
    const c = this.#calendars.get(id);
    return c ? summarise(c) : null;
  }
  async createCalendar(
    c: { groupId: number; groupPath: string; name: string; url: string | null; importedBy: number },
    holidays: HolidayRecord[],
  ) {
    const id = crypto.randomUUID();
    this.#calendars.set(id, {
      id,
      name: c.name,
      group: c.groupPath,
      groupId: c.groupId,
      url: c.url,
      byHand: false,
      importedBy: c.importedBy,
      importedAt: new Date().toISOString(),
      days: [...holidays],
    });
    return summarise(this.#calendars.get(id) as never);
  }
  async replaceHolidays(id: string, holidays: HolidayRecord[], importedBy: number) {
    const c = this.#calendars.get(id);
    if (!c) return null;
    Object.assign(c, { days: [...holidays], importedBy, importedAt: new Date().toISOString() });
    return summarise(c);
  }
  async deleteCalendar(id: string) {
    return this.#calendars.delete(id);
  }
  async calendarDays(id: string) {
    return (this.#calendars.get(id)?.days ?? [])
      .map((d) => ({ ...d, off: d.off ?? ("all" as const) }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  }
  async setHoliday(
    group: { groupId: number; groupPath: string },
    date: string,
    holiday: { name: string; off: HolidayOff } | null,
    by: number,
  ) {
    let c = [...this.#calendars.values()].find((x) => x.byHand && x.groupId === group.groupId);
    if (!c) {
      if (!holiday) return;
      const { id } = await this.createCalendar(
        { ...group, name: BY_HAND_NAME, url: null, importedBy: by },
        [],
      );
      const made = this.#calendars.get(id);
      if (!made) return;
      made.byHand = true;
      c = made;
    }
    c.days = c.days.filter((d) => d.date !== date);
    if (holiday) {
      c.days.push({ date, ...holiday });
      Object.assign(c, { importedBy: by, importedAt: new Date().toISOString() });
    } else if (!c.days.length) this.#calendars.delete(c.id);
  }

  async patterns(scope: string, userIds: number[], on = utcToday()) {
    return inEffect(await this.patternChanges(scope, userIds), on);
  }
  async patternChanges(scope: string, userIds: number[]) {
    const out = new Map<number, DatedPattern[]>();
    for (const id of userIds) {
      const p = this.#patterns.get(`${scope}:${id}`);
      if (p?.length)
        out.set(
          id,
          p.map((c) => ({ from: c.from, days: [...c.days] })),
        );
    }
    return out;
  }
  async setPattern(
    scope: string,
    userId: number,
    days: WorkingPattern,
    _by: number,
    from: string | null = null,
  ) {
    const key = `${scope}:${userId}`;
    this.#patterns.set(key, withPattern(this.#patterns.get(key) ?? [], days, from));
  }
  async timeOff(scope: string, userIds: number[], from: string, to: string) {
    const ids = new Set(userIds);
    return [...this.#timeOff.values()]
      .filter(
        (t) =>
          t.scope === scope && ids.has(t.gitlabUserId) && t.startDate <= to && t.endDate >= from,
      )
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map(strip);
  }
  readonly #events = new Map<string, StoredTeamEvent & { groupId: number }>();
  async teamEvents(groupId: number, from: string, to: string) {
    return [...this.#events.values()]
      .filter((e) => e.groupId === groupId && e.startDate <= to && e.endDate >= from)
      .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title))
      .map(({ groupId: _g, ...e }) => e);
  }
  async getTeamEvent(groupId: number, id: string) {
    const e = this.#events.get(id);
    if (!e || e.groupId !== groupId) return null;
    const { groupId: _g, ...rest } = e;
    return rest;
  }
  async createTeamEvent(groupId: number, e: TeamEventInput, by: number) {
    const row = {
      ...e,
      portion: e.portion ?? "full",
      nobodyWorks: e.nobodyWorks ?? false,
      id: crypto.randomUUID(),
      createdBy: by,
      groupId,
    };
    this.#events.set(row.id, row);
    const { groupId: _g, ...rest } = row;
    return rest;
  }
  async updateTeamEvent(groupId: number, id: string, e: TeamEventInput, by: EventActor) {
    const existing = this.#events.get(id);
    if (!existing || existing.groupId !== groupId) return null;
    if (!by.lead && existing.createdBy !== by.gitlabUserId) return null;
    if (existing.nobodyWorks && !by.daysOff) return null;
    const row = {
      ...existing,
      ...e,
      portion: e.portion ?? existing.portion,
      nobodyWorks: e.nobodyWorks ?? existing.nobodyWorks,
    };
    this.#events.set(id, row);
    const { groupId: _g, ...rest } = row;
    return rest;
  }
  async deleteTeamEvent(groupId: number, id: string, by: EventActor) {
    const e = this.#events.get(id);
    if (!e || e.groupId !== groupId) return false;
    if (!by.lead && e.createdBy !== by.gitlabUserId) return false;
    if (e.nobodyWorks && !by.daysOff) return false;
    return this.#events.delete(id);
  }

  async getTimeOff(scope: string, id: string) {
    const t = this.#timeOff.get(id);
    return t && t.scope === scope ? strip(t) : null;
  }
  async createTimeOff(scope: string, t: TimeOffRecord) {
    if (!(await this.timeOffTypes(scope)).some((x) => x.id === t.kind)) {
      throw new UnknownTypeError(t.kind);
    }
    const row = { ...t, scope, id: crypto.randomUUID(), updatedAt: new Date().toISOString() };
    this.#timeOff.set(row.id, row);
    return strip(row);
  }
  async updateTimeOff(scope: string, id: string, t: Omit<TimeOffRecord, "createdBy">) {
    const existing = this.#timeOff.get(id);
    if (!existing || existing.scope !== scope) return null;
    if (
      t.kind !== existing.kind &&
      !(await this.timeOffTypes(scope)).some((x) => x.id === t.kind)
    ) {
      throw new UnknownTypeError(t.kind);
    }
    const row = { ...existing, ...t, updatedAt: new Date().toISOString() };
    this.#timeOff.set(id, row);
    return strip(row);
  }
  async deleteTimeOff(scope: string, id: string) {
    const t = this.#timeOff.get(id);
    return Boolean(t && t.scope === scope && this.#timeOff.delete(id));
  }
  async timeOffTypes(scope: string) {
    let types = this.#types.get(scope);
    if (!types) {
      types = this.defaultTypes.map((d) => ({ ...d }));
      this.#types.set(scope, types);
    }
    return types.map((x) => ({ ...x }));
  }
  async replaceTimeOffTypes(scope: string, types: TimeOffType[], reassign: Record<string, string>) {
    const old = await this.timeOffTypes(scope);
    const keep = new Set(types.map((x) => x.id));
    const entries = [...this.#timeOff.values()].filter((t) => t.scope === scope);
    const stuck = old
      .filter((o) => !keep.has(o.id) && !keep.has(reassign[o.id] ?? ""))
      .map((o) => ({ ...o, entries: entries.filter((t) => t.kind === o.id).length }))
      .filter((o) => o.entries > 0);
    if (stuck.length) {
      throw new TypesInUseError(stuck.map((o) => ({ id: o.id, name: o.name, entries: o.entries })));
    }
    for (const t of entries) {
      if (!keep.has(t.kind)) t.kind = reassign[t.kind] ?? t.kind;
    }
    this.#types.set(
      scope,
      types.map((x) => ({ ...x })),
    );
    return this.timeOffTypes(scope);
  }
}

function summarise(
  c: Omit<StoredCalendar, "holidays" | "firstDate" | "lastDate"> & { days: HolidayRecord[] },
): StoredCalendar {
  const { days, ...rest } = c;
  const dates = [...new Set(days.map((d) => d.date))].sort();
  return {
    ...rest,
    holidays: dates.length,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
  };
}

const strip = ({ scope: _, ...t }: TimeOff & { scope: string }): TimeOff => ({ ...t });

const AHEAD_COLUMNS =
  "group_id, gitlab_user_id, group_path, date::text as date, input, time_zone, agent, token_id, updated_at";

interface AheadRow {
  group_id: string;
  gitlab_user_id: string;
  group_path: string;
  date: string;
  input: Omit<StandupAhead, "date" | "updatedAt">;
  time_zone: string | null;
  agent: string | null;
  token_id: string | null;
  updated_at: Date;
}

/** What an update written ahead says, as kept in its JSON column. */
const aheadInput = (
  a: Omit<StandupAhead, "updatedAt">,
): Omit<StandupAhead, "date" | "updatedAt"> => ({
  milestone: a.milestone,
  tickets: a.tickets,
  doneTickets: a.doneTickets ?? null,
  nextTickets: a.nextTickets ?? null,
  noTicket: a.noTicket ?? [],
  done: a.done,
  next: a.next,
  blockers: a.blockers,
  notes: a.notes,
  rag: a.rag,
  share: a.share,
  offDay: a.offDay ?? false,
});

const fromAheadRow = (r: AheadRow): StoredAhead => ({
  ...aheadInput({ ...r.input, date: r.date }),
  date: r.date,
  groupId: Number(r.group_id),
  gitlabUserId: Number(r.gitlab_user_id),
  groupPath: r.group_path,
  timeZone: r.time_zone,
  agent: r.agent,
  tokenId: r.token_id,
  updatedAt: r.updated_at.toISOString(),
});

interface ReminderRow {
  id: string;
  gitlab_user_id: string;
  group_id: string;
  group_path: string;
  owner_id: string;
  owner_username: string;
  owner_name: string;
  date: string;
  response_id: string | null;
  message_id: string | null;
  excerpt: string;
  due_at: Date;
  created_at: Date;
}

const fromReminderRow = (r: ReminderRow): StoredReminder => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  groupId: Number(r.group_id),
  groupPath: r.group_path,
  owner: { gitlabUserId: Number(r.owner_id), username: r.owner_username, name: r.owner_name },
  date: r.date,
  responseId: r.response_id,
  messageId: r.message_id,
  excerpt: r.excerpt,
  dueAt: r.due_at.toISOString(),
  createdAt: r.created_at.toISOString(),
});

/** A notification as a reminder's insert returns it. */
interface NotificationInsertRow {
  group_id: string;
  group_path: string;
  recipient_id: string;
  owner_id: string;
  owner_username: string;
  owner_name: string;
  date: string;
  response_id: string | null;
  message_id: string | null;
  text: string;
}

interface AttachmentRow {
  id: string;
  group_id: string;
  uploader_id: string;
  name: string;
  content_type: string;
  size: string;
  object_key: string;
  created_at: Date;
  attached_at: Date | null;
  unlinked_at: Date | null;
  expires_at: Date | null;
  expired_at: Date | null;
}

const fromAttachmentRow = (r: AttachmentRow): StoredAttachment => ({
  id: r.id,
  groupId: Number(r.group_id),
  uploaderId: Number(r.uploader_id),
  name: r.name,
  contentType: r.content_type,
  size: Number(r.size),
  objectKey: r.object_key,
  createdAt: r.created_at.toISOString(),
  attachedAt: r.attached_at?.toISOString() ?? null,
  unlinkedAt: r.unlinked_at?.toISOString() ?? null,
  expiresAt: r.expires_at?.toISOString() ?? null,
  expiredAt: r.expired_at?.toISOString() ?? null,
});
