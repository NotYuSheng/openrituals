import { z } from "zod";
import { AttachmentSettingsSchema, attachmentField } from "./attachments.js";
import { availableDays, patternsOf } from "./availability.js";
import {
  type CapacityInput,
  CapacityPersonSchema,
  CapacityResponseSchema,
  sprintCapacity,
  toDays,
} from "./capacity.js";
import { DRAFT_KINDS, type DraftKind } from "./drafts.js";
import { DEFAULT_LOAD_LIMIT } from "./planning.js";
import {
  DEFAULT_PREP,
  PrepSettingsChangeSchema,
  PrepSettingsSchema,
  withCurrentWording,
  withNewBuiltIns,
} from "./prep.js";
import { DEFAULT_READY, ReadySettingsSchema, readyField } from "./refine.js";
import { AgendaItemSchema, DEFAULT_AGENDA, uniqueSteps } from "./session.js";
import { DueDateMeansSchema, PersonSchema, plannedDue, type SprintItem } from "./sprints.js";
import {
  DEFAULT_STATUS_LABELS,
  labelledStatuses,
  STATUS_NAMES,
  type StatusLabels,
  StatusLabelsSchema,
  statusLabelField,
  TICKET_STATUSES,
  ticketStatus,
} from "./status.js";
import { followUpDue, followUpText, isWaiting, quietDays } from "./waiting.js";

/**
 * Computed RAG (#20): what the tickets say about a sprint, so a reported green can't hide due
 * dates slipping. Rules work per person, for the team and per ticket, and every result says
 * why. Thresholds are set per team.
 */

export const RagLevelSchema = z.enum(["green", "amber", "red"]).meta({ id: "RagLevel" });
export type RagLevel = z.infer<typeof RagLevelSchema>;

const RANK: Record<RagLevel, number> = { green: 0, amber: 1, red: 2 };
export const worst = (levels: readonly RagLevel[]): RagLevel =>
  levels.reduce<RagLevel>((w, l) => (RANK[l] > RANK[w] ? l : w), "green");

/**
 * Each field without its default, so a change can name only some (a default inside a partial
 * object would still be filled in and overwrite the saved value).
 */
const ragField = {
  amberOverdueTickets: z.number().int().min(1).max(100).meta({
    description: "Amber once this many open tickets are past their due date",
  }),
  amberLoad: z.number().min(0.1).max(10).meta({
    description: "Amber when remaining work is more than this many times the days left",
  }),
  redLoad: z.number().min(0.1).max(10).meta({
    description: "Red when remaining work is more than this many times the days left",
  }),
  redUnfit: z.boolean().meta({
    description: "Red when an open ticket's remaining estimate can't fit before it is due",
  }),
  redBlocked: z.boolean().meta({
    description: "Red when a ticket has a blocked label (see statusLabels.blocked)",
  }),
  amberWaitingDays: z.number().int().min(0).max(90).meta({
    description:
      "Amber when a waiting ticket (statusLabels.waiting) has had no change in GitLab for this many days; 0 for never (#273)",
  }),
  amberUnestimatedHours: z.number().int().min(0).max(168).nullable().meta({
    description:
      "Amber when an open ticket has had no time estimate for this many hours since it was created; 0 at once, null for never (#532)",
  }),
};

/** The fields with defaults, without the cross-field check. */
const RagFields = z.object({
  amberOverdueTickets: ragField.amberOverdueTickets.default(1),
  amberLoad: ragField.amberLoad.default(1),
  redLoad: ragField.redLoad.default(1.5),
  redUnfit: ragField.redUnfit.default(true),
  redBlocked: ragField.redBlocked.default(true),
  amberWaitingDays: ragField.amberWaitingDays.default(5),
  amberUnestimatedHours: ragField.amberUnestimatedHours.default(4),
});

export const RagSettingsSchema = RagFields.refine((s) => s.redLoad >= s.amberLoad, {
  message: "The red load must be at least the amber load",
  path: ["redLoad"],
}).meta({ id: "RagSettings" });
export type RagSettings = z.infer<typeof RagSettingsSchema>;

export const DEFAULT_RAG: RagSettings = RagSettingsSchema.parse({});

const planningField = {
  loadLimit: z.number().min(0.1).max(2).meta({
    description: "Share of their available days a person can be planned to (0.8 = 80%)",
  }),
  spikeCapDays: z.number().min(0.5).max(30).nullable().meta({
    description: "Longest a spike may be estimated at, in days; null for no cap",
  }),
  productGoal: z.string().trim().max(500).meta({
    description:
      "What the product is working towards now (#225): sprint goals should serve it; empty when not set",
  }),
  backlogLabel: z.string().trim().min(1).max(255).nullable().meta({
    description:
      "The label an issue gets when it's sorted into the backlog in Planning (#335), as GitLab spells it (e.g. status::In Refinement); null: no sorting, every open issue is in the backlog",
    example: "status::In Refinement",
  }),
  unsortedLabels: z
    .array(z.string().trim().min(1).max(255))
    .max(20)
    .meta({
      description:
        "Labels meaning an issue isn't sorted yet (#335), e.g. status::New; one with none of the team's status, Ready, backlog or blocked labels is unsorted too",
      example: ["status::New"],
    }),
  blockedLabel: z.string().trim().min(1).max(255).nullable().meta({
    description:
      "The label an issue gets when it's moved to Blocked in Planning (#335), as GitLab spells it; null: the first of the team's blocked status labels",
    example: "status::Blocked",
  }),
  dueDateMeans: DueDateMeansSchema,
  todoLabels: z
    .array(z.string().trim().min(1).max(255))
    .max(20)
    .meta({
      description:
        "Labels meaning planned into a sprint and not started; one already used for another status keeps that meaning",
      example: ["status::To Do"],
    }),
  closedLabels: z
    .array(z.string().trim().min(1).max(255))
    .max(20)
    .meta({
      description:
        "Labels meaning not needed any more (obsolete, a duplicate, carried elsewhere); one already used for another status keeps that meaning",
      example: ["status::Closed"],
    }),
  checkStatuses: z.boolean().meta({
    description:
      "Whether the Roadmap says which tickets' status doesn't fit where they are (in a sprint or not, assigned, open or closed), and what to do",
  }),
  uncheckedLabels: z
    .array(z.string().trim().min(1).max(255))
    .max(20)
    .meta({
      description:
        "Epics and other tickets that run across sprints, by label: the status checks don't fit them, except `epicsAssigned`",
      example: ["epic"],
    }),
  epicsAssigned: z.boolean().meta({
    description:
      "Whether an epic (or one with an `uncheckedLabels` label) in progress should have somebody assigned",
  }),
  closedNeedsComment: z.boolean().meta({
    description: "Whether a ticket closed as not needed should have a comment saying why",
  }),
  backlogUnassigned: z
    .boolean()
    .meta({ description: "Whether a ticket in the backlog should have nobody assigned" }),
};

export const PlanningSettingsSchema = z
  .object({
    loadLimit: planningField.loadLimit.default(DEFAULT_LOAD_LIMIT),
    spikeCapDays: planningField.spikeCapDays.default(null),
    productGoal: planningField.productGoal.default(""),
    backlogLabel: planningField.backlogLabel.default(null),
    unsortedLabels: planningField.unsortedLabels.default([]),
    blockedLabel: planningField.blockedLabel.default(null),
    dueDateMeans: planningField.dueDateMeans.default("plan"),
    todoLabels: planningField.todoLabels.default([
      "status::to do",
      "status::todo",
      "workflow::to do",
      "to do",
    ]),
    closedLabels: planningField.closedLabels.default(["status::closed", "workflow::closed"]),
    checkStatuses: planningField.checkStatuses.default(true),
    uncheckedLabels: planningField.uncheckedLabels.default(["epic"]),
    backlogUnassigned: planningField.backlogUnassigned.default(true),
    epicsAssigned: planningField.epicsAssigned.default(true),
    closedNeedsComment: planningField.closedNeedsComment.default(true),
  })
  .meta({ id: "PlanningSettings" });
export type PlanningSettings = z.infer<typeof PlanningSettingsSchema>;
const DEFAULT_PLANNING: PlanningSettings = PlanningSettingsSchema.parse({});

/**
 * How far agents (API tokens) may go with one kind of outward write (#128):
 * - direct: tokens with write:direct do it at once; other tokens draft it.
 * - draft: every agent's write of this kind waits in its person's Inbox.
 * - off: agents can't do it at all, not even as a draft.
 */
export const AGENT_WRITE_MODES = ["direct", "draft", "off"] as const;
export const AgentWriteModeSchema = z.enum(AGENT_WRITE_MODES).meta({ id: "AgentWriteMode" });
export type AgentWriteMode = z.infer<typeof AgentWriteModeSchema>;

const writeModeField = (what: string) =>
  AgentWriteModeSchema.meta({ description: `For agents' ${what}` });
const writesField = {
  chat_post: writeModeField("posts to the team chat"),
  ticket_comment: writeModeField("comments on tickets and merge requests"),
  gitlab_issue: writeModeField("new GitLab issues (retro actions)"),
  gitlab_change: writeModeField(
    "other GitLab changes (plan commits, session decisions and summaries)",
  ),
  gitlab_milestone: writeModeField("new sprints (GitLab milestones, #175)"),
} satisfies Record<DraftKind, z.ZodType>;

const agentsField = {
  writes: z.object(writesField).meta({
    description:
      "Per kind of outward write: direct (tokens with write:direct act at once), draft (always waits for approval) or off (agents can't)",
  }),
  draftExpiryDays: z
    .number()
    .int()
    .min(1)
    .max(30)
    .meta({ description: "Days a draft waits for approval before it expires" }),
};
const ALL_DRAFT = Object.fromEntries(DRAFT_KINDS.map((k) => [k, "draft"])) as Record<
  DraftKind,
  AgentWriteMode
>;
export const AgentSettingsSchema = z
  .object({
    writes: agentsField.writes.default(ALL_DRAFT),
    draftExpiryDays: agentsField.draftExpiryDays.default(7),
  })
  .meta({ id: "AgentSettings" });
export type AgentSettings = z.infer<typeof AgentSettingsSchema>;
const DEFAULT_AGENTS: AgentSettings = AgentSettingsSchema.parse({});

const username = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[\w.-]+$/, "A GitLab username");
/** OpenRituals roles (#298): who's asked to do what. Permissions stay GitLab's. */
export const TEAM_ROLES = ["product_owner", "facilitator", "developer", "stakeholder"] as const;
export const TeamRoleSchema = z.enum(TEAM_ROLES).meta({ id: "TeamRole" });
export type TeamRole = z.infer<typeof TeamRoleSchema>;
export const ROLE_NAMES: Record<TeamRole, string> = {
  product_owner: "Product owner",
  facilitator: "Facilitator",
  developer: "Developer",
  stakeholder: "Stakeholder",
};

const membersField = {
  notPeople: z
    .array(username)
    .max(100)
    .refine((a) => new Set(a.map((u) => u.toLowerCase())).size === a.length, "Each username once")
    .meta({
      description:
        "Usernames that aren't people (integration accounts such as SonarQube or Renovate): left out of the team in OpenRituals; nothing changes in GitLab (#132)",
      example: ["sonarqube", "renovate"],
    }),
  roles: z
    .record(username, z.array(TeamRoleSchema).min(1).max(TEAM_ROLES.length))
    .refine((r) => Object.keys(r).length <= 200, "At most 200 people")
    .meta({
      description:
        "Roles a lead set for people, by username (#298); anyone not listed has the roles their GitLab role gives",
      example: { sam: ["developer", "facilitator"] },
    }),
  reportersAreStakeholders: z.boolean().meta({
    description:
      "GitLab Reporters and Guests count as stakeholders unless set otherwise (#298); off by default, so nobody leaves a team's people without a lead choosing it",
  }),
  developersOnly: z.boolean().meta({
    description:
      "Standups and capacity are for developers only (#313): someone without the developer role isn't asked for standups (unless they chose their own standup days) and isn't counted in capacity. Off by default",
  }),
};
export const MemberSettingsSchema = z
  .object({
    notPeople: membersField.notPeople.default([]),
    roles: membersField.roles.default({}),
    reportersAreStakeholders: membersField.reportersAreStakeholders.default(false),
    developersOnly: membersField.developersOnly.default(false),
  })
  .meta({ id: "MemberSettings" });

/** GitLab's Developer access level: Reporters and Guests are below it. */
const DEVELOPER_ACCESS = 30;
/** GitLab's Maintainer access level: Maintainers and Owners lead. */
const MAINTAINER_ACCESS = 40;

/**
 * Someone's OpenRituals roles (#298): the ones a lead set for them, or else what their GitLab role
 * gives (Maintainer and Owner: product owner and facilitator; Developer: developer; Reporter and
 * Guest: developer, or stakeholder when the team says so).
 */
export function rolesOf(
  m: { username: string; accessLevel: number },
  members: Pick<MemberSettings, "roles" | "reportersAreStakeholders">,
): { roles: TeamRole[]; from: "team" | "gitlab" } {
  const set = Object.entries(members.roles).find(
    ([u]) => u.toLowerCase() === m.username.toLowerCase(),
  )?.[1];
  if (set?.length) return { roles: TEAM_ROLES.filter((r) => set.includes(r)), from: "team" };
  if (m.accessLevel >= MAINTAINER_ACCESS) {
    return { roles: ["product_owner", "facilitator"], from: "gitlab" };
  }
  if (m.accessLevel >= DEVELOPER_ACCESS || !members.reportersAreStakeholders) {
    return { roles: ["developer"], from: "gitlab" };
  }
  return { roles: ["stakeholder"], from: "gitlab" };
}

/**
 * Whether someone does the sprint's work (#313): asked for standups and counted in capacity.
 * Everyone does, unless the team keeps those to developers.
 */
export const doesTheWork = (
  roles: readonly TeamRole[],
  members: Pick<MemberSettings, "developersOnly">,
): boolean => !members.developersOnly || roles.includes("developer");

/**
 * Whether an account looks like an integration rather than a person (#68), from its username
 * and name: a "bot" at the end, or a well-known tool. Only a suggestion for a lead to confirm.
 */
export function looksLikeBot(username: string, name = ""): boolean {
  const u = username.toLowerCase();
  const n = name.toLowerCase();
  return (
    // "bot" as its own part of the username (review-bot, ci_bot, bot.ci): not talbot or cabot.
    /(^|[-_.])bot($|[-_.])/.test(u) ||
    /\bbot\b/.test(n) ||
    // Tools whose names aren't also people's names, with any suffix (sonarqube-ci)...
    /^(sonar(qube|cloud)?|renovate(bot)?|dependabot|snyk|gitlab[-_]?ci|ci[-_]?user|semantic[-_]?release)([-_.]|$)/.test(
      u,
    ) ||
    // ...and ones that are, only as the whole username (jenkins, not jenkins.mary).
    /^(jenkins|danger|deploy(er)?)$/.test(u)
  );
}

/** A group account as Team settings lists it (#68), to choose who isn't a person. */
export const TeamAccountSchema = z
  .object({
    username: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
    notPerson: z.boolean().meta({ description: "Listed as not a person (members.notPeople)" }),
    roles: z
      .array(TeamRoleSchema)
      .default([])
      .meta({ description: "Their OpenRituals roles (#298)" }),
    rolesFrom: z.enum(["team", "gitlab"]).default("gitlab").meta({
      description: "Set by a lead, or from their GitLab role",
    }),
    gitlabRole: z.string().default("").meta({ description: "Their GitLab role, e.g. Developer" }),
    defaultRoles: z.array(TeamRoleSchema).default([]).meta({
      description: "The roles their GitLab role gives, when a lead hasn't set theirs",
    }),
    looksLikeBot: z
      .boolean()
      .meta({ description: "Its username or name looks like an integration: a suggestion" }),
  })
  .meta({ id: "TeamAccount" });
export type TeamAccount = z.infer<typeof TeamAccountSchema>;
export type MemberSettings = z.infer<typeof MemberSettingsSchema>;
const DEFAULT_MEMBERS: MemberSettings = MemberSettingsSchema.parse({});

/** Standup prompts (#134): what amber and red ask for, so whoever reads it can help. */
export const DEFAULT_AMBER_PROMPT =
  "What's at risk (ticket, date), what would keep it on track, and who could help (@name) by when.";
export const DEFAULT_RED_PROMPT =
  "What won't make it (ticket, date), what you need, from whom (@name), and by when.";
/** One emoji (a sequence such as 👍🏽 or 🧑‍💻 counts as one). */
/**
 * Matches exactly one emoji. RGI_Emoji (the `v` flag) where the engine has it; older browsers
 * (Safari 16, Chrome 111) get a close `u`-flag pattern, so loading never fails.
 */
/** For engines without the `v` flag. */
export const ONE_EMOJI_FALLBACK =
  /^(?:\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*)$/u;
let oneEmoji: RegExp | undefined;
function oneEmojiPattern(): RegExp {
  if (!oneEmoji) {
    try {
      oneEmoji = new RegExp("^\\p{RGI_Emoji}$", "v");
    } catch {
      oneEmoji = ONE_EMOJI_FALLBACK;
    }
  }
  return oneEmoji;
}
export const isOneEmoji = (text: string) => oneEmojiPattern().test(text);
export const DEFAULT_REACTIONS = ["👍", "🎉", "👀", "🙏", "❤️", "😄"];

const prompt = (which: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(300)
    .meta({ description: `The prompt for ${which} standups` });
/** Weekdays, Monday first: whether there's a standup that day (#133). */
export const StandupDaysSchema = z
  .array(z.boolean())
  .length(7)
  .meta({
    id: "StandupDays",
    description: "Monday to Sunday: whether there's a standup that day",
    example: [true, true, true, true, true, false, false],
  });
export type StandupDays = z.infer<typeof StandupDaysSchema>;
export const WEEKDAY_STANDUPS: StandupDays = [true, true, true, true, true, false, false];
/** A person who doesn't post standups (a stakeholder, a lead who facilitates). */
export const NO_STANDUPS: StandupDays = [false, false, false, false, false, false, false];

const standupField = {
  days: StandupDaysSchema,
  time: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .meta({
      description:
        "When the team usually stands up, HH:MM in timeZone (a meeting's time); shown, never makes anyone late; null for any time",
    }),
  postBy: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .meta({
      description:
        "A deadline for standups (#183), HH:MM in timeZone: after it, people who haven't posted are late; null for none",
    }),
  postByFrom: z.iso.date().nullable().meta({
    description:
      "The day the deadline took effect (set by the server when postBy changes): days before it aren't judged late",
  }),
  lateToLeads: z
    .boolean()
    .meta({ description: "Whether the team's leads are told who is late, once a day (#183)" }),
  lateToPerson: z.boolean().meta({
    description:
      "Whether each person who hasn't posted by the deadline gets a late notice and push (#550); off, they're still marked late",
  }),
  chatReminderAt: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .meta({
      description:
        "A reminder in the team's chat (#93), HH:MM in timeZone: one message naming who works that day and hasn't posted; null for none. Needs the chat webhook and the team's time zone",
    }),
  chatReminderFrom: z.iso.date().nullable().meta({
    description:
      "The first day the chat reminder goes out (set by the server when chatReminderAt changes): today if its time hasn't passed yet, else tomorrow",
  }),
  flagPostedLate: z.boolean().meta({
    description:
      "Whether an update posted after the deadline is marked late (#261). Off: once someone posts, they aren't flagged; before that they're still late",
  }),
  timeZone: z
    .string()
    .min(1)
    .max(64)
    .refine((z) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: z });
        return true;
      } catch {
        return false;
      }
    }, "A time zone, e.g. Asia/Singapore")
    .nullable()
    .meta({ description: "The team's time zone for the standup time", example: "Asia/Singapore" }),
  mode: z
    .enum(["async", "meeting"])
    .meta({ description: "async: post any time that day; meeting: at the standup time" }),
  ticketComments: z
    .boolean()
    .meta({ description: "Whether a standup may be added as a comment on its tickets" }),
  amberPrompt: prompt("amber"),
  redPrompt: prompt("red"),
  requireHelpOnRed: z
    .boolean()
    .meta({ description: "Whether a red standup must say what would help before it's posted" }),
  requireDoneNext: z
    .boolean()
    .meta({ description: "Whether a working-day standup must say what got done and what's next" }),
  requireTickets: z.boolean().meta({
    description:
      "Whether a working-day standup must name a ticket for what got done and for what's next (#491), unless that part is marked not on a ticket",
  }),
  reactions: z
    .array(z.string())
    .max(12)
    .superRefine((list, ctx) => {
      // Say which one, so a stray character is easy to find.
      for (const item of list) {
        if (!isOneEmoji(item))
          ctx.addIssue({ code: "custom", message: `"${item}" isn't one emoji` });
      }
      if (new Set(list).size !== list.length)
        ctx.addIssue({ code: "custom", message: "Each emoji once" });
    })
    .meta({
      description:
        "The quick set of emoji for reactions on updates and replies (#172); empty turns reactions off",
      example: DEFAULT_REACTIONS,
    }),
  backfillDays: z.number().int().min(0).max(90).meta({
    description:
      "How many days back people can post or change their own standup (#452); 0: today only",
  }),
  pinning: z.enum(["everyone", "leads"]).meta({
    description: "Who can pin team conversation messages (#520): everyone, or leads only",
  }),
  readReceipts: z.enum(["auto", "manual", "off"]).meta({
    description:
      "Read receipts on updates (#171): auto records who saw an update when they open or view it; manual is a Seen button; off records nothing",
  }),
};
export const StandupSettingsSchema = z
  .object({
    amberPrompt: standupField.amberPrompt.default(DEFAULT_AMBER_PROMPT),
    redPrompt: standupField.redPrompt.default(DEFAULT_RED_PROMPT),
    requireHelpOnRed: standupField.requireHelpOnRed.default(false),
    requireDoneNext: standupField.requireDoneNext.default(true),
    requireTickets: standupField.requireTickets.default(true),
    postBy: standupField.postBy.default(null),
    postByFrom: standupField.postByFrom.default(null),
    lateToLeads: standupField.lateToLeads.default(false),
    lateToPerson: standupField.lateToPerson.default(true),
    chatReminderAt: standupField.chatReminderAt.default(null),
    chatReminderFrom: standupField.chatReminderFrom.default(null),
    flagPostedLate: standupField.flagPostedLate.default(true),
    days: standupField.days.default(WEEKDAY_STANDUPS),
    time: standupField.time.default(null),
    timeZone: standupField.timeZone.default(null),
    mode: standupField.mode.default("async"),
    ticketComments: standupField.ticketComments.default(true),
    readReceipts: standupField.readReceipts.default("auto"),
    pinning: standupField.pinning.default("everyone"),
    backfillDays: standupField.backfillDays.default(14),
    reactions: standupField.reactions.default(DEFAULT_REACTIONS),
  })
  .refine((s) => s.mode === "async" || s.time !== null, {
    message: "A meeting needs a standup time",
    path: ["time"],
  })
  .refine((s) => s.postBy === null || s.timeZone !== null, {
    message: "A deadline needs the team's time zone",
    path: ["timeZone"],
  })
  .refine((s) => s.chatReminderAt === null || s.timeZone !== null, {
    message: "A chat reminder needs the team's time zone",
    path: ["timeZone"],
  })
  .meta({ id: "StandupSettings" });
export type StandupSettings = z.infer<typeof StandupSettingsSchema>;
const DEFAULT_STANDUP: StandupSettings = StandupSettingsSchema.parse({});

/**
 * When a ritual falls: the sprint's last day, a weekday of its last week, or the first day of the
 * next sprint (#242), for teams that hold the session as the new sprint starts.
 */
export const RitualDaySchema = z
  .union([z.literal("last"), z.literal("first"), z.number().int().min(0).max(6)])
  .meta({
    id: "RitualDay",
    description:
      '"last" (the sprint\'s last day), "first" (the first day of the next sprint), or a weekday, 0 = Monday, in the sprint\'s last week',
  });
export type RitualDay = z.infer<typeof RitualDaySchema>;

/**
 * A refinement meeting during the sprint (#358): none, the sprint's middle day, or a weekday
 * (Monday to Friday), its last one on or before the sprint ends. Days off are skipped.
 */
export const RefinementDaySchema = z
  .union([z.literal("none"), z.literal("mid"), z.number().int().min(0).max(4)])
  .meta({
    id: "RefinementDay",
    description:
      '"none" (no meeting; refinement is prep work), "mid" (the sprint\'s middle working day), or a weekday, 0 = Monday to 4 = Friday, its last one on or before the sprint\'s last day',
  });
export type RefinementDay = z.infer<typeof RefinementDaySchema>;
const cadenceField = {
  retroEvery: z.number().int().min(1).max(6).meta({ description: "A retro every N sprints" }),
  retroDay: RitualDaySchema,
  sessionEvery: z
    .number()
    .int()
    .min(1)
    .max(6)
    .meta({ description: "A sprint session (review and planning) every N sprints" }),
  sessionDay: RitualDaySchema,
  retroAnonymous: z.boolean().meta({
    description:
      "New retros hide who wrote each card (#279); the lead can still change it during a retro",
  }),
  refinementDay: RefinementDaySchema,
  retroActionIssues: z.boolean().meta({
    description:
      "Committed retro actions also become GitLab issues (#398), labelled retro, with their owner and due date; off (the default), they're kept in OpenRituals and checked at the next retro",
  }),
  retroCardsWhileWriting: z.enum(["hidden", "shown"]).meta({
    description:
      "While cards are written (#394): hidden (others' cards show only once the team votes or decides, so nobody is swayed) or shown as they're written",
  }),
  retroOrder: z.enum(["last_actions_first", "write_first"]).meta({
    description:
      "The retro's first two steps (#374): last_actions_first (last retro's actions, then write) or write_first (cards written before the session, then last retro's actions together)",
  }),
  retroSteps: z.enum(["free", "lead"]).meta({
    description:
      "How retros move between steps (#413): free (each step is a tab anyone opens, for a team in one room or on a shared screen) or lead (the lead moves everyone's screen from step to step)",
  }),
  retroVoting: z.enum(["dots", "decide"]).meta({
    description:
      "The retro's vote step (#345): dots (each person has votes for what to discuss first) or decide (the team goes through each card together and a lead records whether it agrees)",
  }),
};
export const CadenceSettingsSchema = z
  .object({
    retroEvery: cadenceField.retroEvery.default(1),
    retroDay: cadenceField.retroDay.default("last"),
    sessionEvery: cadenceField.sessionEvery.default(1),
    sessionDay: cadenceField.sessionDay.default("last"),
    retroAnonymous: cadenceField.retroAnonymous.default(false),
    retroVoting: cadenceField.retroVoting.default("dots"),
    retroOrder: cadenceField.retroOrder.default("last_actions_first"),
    retroCardsWhileWriting: cadenceField.retroCardsWhileWriting.default("hidden"),
    retroSteps: cadenceField.retroSteps.default("free"),
    // Off by default (#398): actions are kept and checked in OpenRituals.
    retroActionIssues: cadenceField.retroActionIssues.default(false),
    refinementDay: cadenceField.refinementDay.default("none"),
  })
  .meta({ id: "CadenceSettings" });
export type CadenceSettings = z.infer<typeof CadenceSettingsSchema>;
const DEFAULT_CADENCE: CadenceSettings = CadenceSettingsSchema.parse({});

/** LLM assistance (#145), per ritual: off until a team turns it on, except Health (#388). */
const assistField = {
  planning: z.boolean().meta({
    description:
      "Sprint goal coach and check in Planning, and whether the goal was met at the Review (#419)",
  }),
  standups: z.boolean().meta({ description: "Tidy up in the standup form" }),
  messages: z.boolean().meta({
    description:
      "Refine in replies and comments on updates and in the team conversation (#507): runs only when asked",
  }),
  retros: z.boolean().meta({
    description: "Help a person draft their own retro notes from their sprint (#237)",
  }),
  health: z.boolean().meta({
    description:
      "Suggest what to do for someone amber or red on Health (#384), from their sprint alone",
  }),
  includeNames: z.boolean().meta({
    description: "Send people's names to the model; otherwise they're replaced (Person A…)",
  }),
};
export const AssistSettingsSchema = z
  .object({
    planning: assistField.planning.default(false),
    standups: assistField.standups.default(false),
    // On by default (#507), as Health is: it still needs a model, runs only when asked.
    messages: assistField.messages.default(true),
    retros: assistField.retros.default(false),
    // On by default (#388): it still needs a model, runs only when asked, and hides names.
    health: assistField.health.default(true),
    includeNames: assistField.includeNames.default(false),
  })
  .meta({ id: "AssistSettings" });
export type AssistSettings = z.infer<typeof AssistSettingsSchema>;
const DEFAULT_ASSIST: AssistSettings = AssistSettingsSchema.parse({});

/** The team's sprint session (#235): the agenda a new session starts from. */
const sessionField = {
  agenda: z
    .array(AgendaItemSchema)
    .min(1)
    .max(20)
    .refine((a) => new Set(a.map((i) => i.id)).size === a.length, {
      message: "Each part needs its own ID",
    })
    .refine(uniqueSteps, { message: "Each step needs its own ID, across the agenda" })
    .meta({ description: "The parts, their times and steps, that a new session starts from" }),
  ready: ReadySettingsSchema.meta({
    description: "What counts as ready for a sprint, in backlog refinement (#238)",
  }),
};
export const SessionSettingsSchema = z
  .object({
    agenda: sessionField.agenda.default(DEFAULT_AGENDA),
    ready: sessionField.ready.default(DEFAULT_READY),
  })
  .meta({ id: "SessionSettings" });
export type SessionSettings = z.infer<typeof SessionSettingsSchema>;
const DEFAULT_SESSION: SessionSettings = SessionSettingsSchema.parse({});

export const TeamSettingsSchema = z
  .object({
    rag: RagSettingsSchema.default(DEFAULT_RAG),
    statusLabels: StatusLabelsSchema.default(DEFAULT_STATUS_LABELS),
    planning: PlanningSettingsSchema.default(DEFAULT_PLANNING),
    agents: AgentSettingsSchema.default(DEFAULT_AGENTS),
    members: MemberSettingsSchema.default(DEFAULT_MEMBERS),
    standup: StandupSettingsSchema.default(DEFAULT_STANDUP),
    cadence: CadenceSettingsSchema.default(DEFAULT_CADENCE),
    assist: AssistSettingsSchema.default(DEFAULT_ASSIST),
    prep: PrepSettingsSchema.default(DEFAULT_PREP),
    session: SessionSettingsSchema.default(DEFAULT_SESSION),
    // File attachments (#506): used only when the instance has storage.
    attachments: AttachmentSettingsSchema.default(AttachmentSettingsSchema.parse({})),
    setup: z
      .object({
        done: z.boolean().default(false).meta({
          description:
            "A lead finished first-time setup (#299), or the team set itself up before it",
        }),
      })
      .default({ done: false })
      .meta({ id: "SetupState" }),
  })
  .meta({ id: "TeamSettings" });
export type TeamSettings = z.infer<typeof TeamSettingsSchema>;

export const DEFAULT_TEAM_SETTINGS: TeamSettings = TeamSettingsSchema.parse({});

/** A change to team settings: only the fields given change. */
export const TeamSettingsChangeSchema = z
  .object({
    // Strict, so a misspelt or retired setting is refused rather than silently ignored.
    rag: z.strictObject(ragField).partial().optional(),
    statusLabels: z.strictObject(statusLabelField).partial().optional(),
    planning: z.strictObject(planningField).partial().optional(),
    agents: z
      .strictObject({
        writes: z.strictObject(writesField).partial().optional(),
        draftExpiryDays: agentsField.draftExpiryDays.optional(),
      })
      .optional(),
    members: z
      .strictObject({
        ...membersField,
        // A change names only the people it changes (#298), so two leads' edits both stand; [] puts
        // someone back to the roles their GitLab role gives.
        roles: z
          .record(username, z.array(TeamRoleSchema).max(TEAM_ROLES.length))
          .refine((r) => Object.keys(r).length <= 200, "At most 200 people")
          .meta({
            description:
              "People whose roles change, by username: their roles, or [] for the ones their GitLab role gives",
          }),
      })
      .partial()
      .optional(),
    // The server sets the From dates (#183, #93 review): a change can't.
    standup: z
      .strictObject(standupField)
      .omit({ postByFrom: true, chatReminderFrom: true })
      .partial()
      .optional(),
    cadence: z.strictObject(cadenceField).partial().optional(),
    assist: z.strictObject(assistField).partial().optional(),
    prep: PrepSettingsChangeSchema.optional(),
    // Only the ready fields given change (#238); a misspelt one is refused.
    session: z
      .strictObject({
        agenda: sessionField.agenda.optional(),
        ready: z.strictObject(readyField).partial().optional(),
      })
      .optional(),
    attachments: z.strictObject(attachmentField).partial().optional(),
    // Finishing first-time setup (#299).
    setup: z.strictObject({ done: z.boolean() }).optional(),
  })
  .strict()
  .meta({ id: "TeamSettingsChange" });
export type TeamSettingsChange = z.infer<typeof TeamSettingsChangeSchema>;

/**
 * Stored settings read leniently: each saved value that is still valid is kept, the rest get
 * defaults, so a stricter schema later doesn't wipe a team's choices. Returns what was
 * dropped, for logging.
 */
/**
 * The saved section as a whole if it's valid; otherwise value by value (each checked with the
 * values kept so far), so one bad value doesn't take the rest with it. Whole first, because
 * values can depend on each other (amber 2 is only valid once red 3 is in place).
 */
function lenient<T extends object>(
  schema: z.ZodType<T>,
  defaults: T,
  saved: Record<string, unknown>,
  name: string,
  dropped: string[],
): T {
  const whole = schema.safeParse({ ...defaults, ...saved });
  if (whole.success) return whole.data;
  let out = defaults;
  // Twice: a value that depends on another (a deadline on its time zone) gets a second try once
  // the rest are in, whatever order they were saved in.
  let left = Object.entries(saved);
  for (const pass of [1, 2]) {
    const failed: [string, unknown][] = [];
    for (const [key, value] of left) {
      const next = schema.safeParse({ ...out, [key]: value });
      if (next.success) out = next.data;
      else failed.push([key, value]);
    }
    left = failed;
    if (pass === 2) for (const [key] of failed) dropped.push(`${name}.${key}`);
  }
  return out;
}

export function readTeamSettings(raw: unknown): { settings: TeamSettings; dropped: string[] } {
  const section = (name: string): Record<string, unknown> => {
    const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[name] : undefined;
    return v && typeof v === "object" ? { ...(v as Record<string, unknown>) } : {};
  };
  const dropped: string[] = [];
  const savedRag = section("rag");
  const savedLabels = section("statusLabels");
  const savedMembers = section("members");
  // Before #23, blocked labels were a RAG setting.
  if ("blockedLabels" in savedRag) {
    if (!("blocked" in savedLabels)) savedLabels.blocked = savedRag.blockedLabels;
    delete savedRag.blockedLabels;
  }
  // Before #273 there was no Waiting status: its defaults leave out any label the team already
  // gave another status, so they never clash with (and drop) the team's own mapping.
  if (!("waiting" in savedLabels)) {
    const taken = new Set(
      TICKET_STATUSES.filter((st) => st !== "waiting").flatMap((st) => {
        const v = savedLabels[st] ?? DEFAULT_STATUS_LABELS[st];
        return Array.isArray(v) ? v.map((l) => String(l).toLowerCase()) : [];
      }),
    );
    savedLabels.waiting = DEFAULT_STATUS_LABELS.waiting.filter((l) => !taken.has(l.toLowerCase()));
  }
  const rag = lenient(RagSettingsSchema, DEFAULT_RAG, savedRag, "rag", dropped);
  const statusLabels = lenient(
    StatusLabelsSchema,
    DEFAULT_STATUS_LABELS,
    savedLabels,
    "statusLabels",
    dropped,
  );
  const planning = lenient(
    PlanningSettingsSchema,
    DEFAULT_PLANNING,
    section("planning"),
    "planning",
    dropped,
  );
  const savedAgents = section("agents");
  // Before #128, one switch let write:direct tokens do every kind at once.
  if ("allowDirect" in savedAgents) {
    if (!("writes" in savedAgents)) {
      const mode = savedAgents.allowDirect === true ? "direct" : "draft";
      // The kinds that switch covered; kinds added since start as drafts (#175).
      const before128 = ["chat_post", "ticket_comment", "gitlab_issue", "gitlab_change"];
      savedAgents.writes = Object.fromEntries(before128.map((k) => [k, mode]));
    }
    delete savedAgents.allowDirect;
  }
  // Kind by kind, so one bad or retired value (or a kind added later) keeps the others.
  const savedWrites = savedAgents.writes;
  if (savedWrites && typeof savedWrites === "object") {
    const writes = { ...ALL_DRAFT };
    for (const [kind, mode] of Object.entries(savedWrites)) {
      const known = (DRAFT_KINDS as readonly string[]).includes(kind);
      if (known && AgentWriteModeSchema.safeParse(mode).success) {
        writes[kind as DraftKind] = mode as AgentWriteMode;
      } else {
        dropped.push(`agents.writes.${kind}`);
      }
    }
    savedAgents.writes = writes;
  }
  const agents = lenient(AgentSettingsSchema, DEFAULT_AGENTS, savedAgents, "agents", dropped);
  const members = lenient(MemberSettingsSchema, DEFAULT_MEMBERS, savedMembers, "members", dropped);
  const standup = lenient(
    StandupSettingsSchema,
    DEFAULT_STANDUP,
    section("standup"),
    "standup",
    dropped,
  );
  const savedCadence = section("cadence");
  // Before #279 every retro started anonymous: a team that has saved settings keeps that until
  // it chooses otherwise; only a new team starts with authors shown.
  const savedAny = Boolean(raw && typeof raw === "object" && Object.keys(raw).length > 0);
  if (savedAny && !("retroAnonymous" in savedCadence)) savedCadence.retroAnonymous = true;
  const cadence = lenient(CadenceSettingsSchema, DEFAULT_CADENCE, savedCadence, "cadence", dropped);
  const assist = lenient(
    AssistSettingsSchema,
    DEFAULT_ASSIST,
    section("assist"),
    "assist",
    dropped,
  );
  const savedPrep = lenient(PrepSettingsSchema, DEFAULT_PREP, section("prep"), "prep", dropped);
  // A saved checklist gets newer built-in items once (#297), in today's wording.
  const savedSection = section("prep");
  const withNew = "items" in savedSection ? withNewBuiltIns(savedPrep, savedSection) : savedPrep;
  const prep = { ...withNew, items: withCurrentWording(withNew.items) };
  const session = lenient(
    SessionSettingsSchema,
    DEFAULT_SESSION,
    section("session"),
    "session",
    dropped,
  );
  const attachments = lenient(
    AttachmentSettingsSchema,
    AttachmentSettingsSchema.parse({}),
    section("attachments"),
    "attachments",
    dropped,
  );
  return {
    settings: {
      rag,
      statusLabels,
      planning,
      agents,
      members,
      standup,
      cadence,
      assist,
      prep,
      session,
      attachments,
      setup: { done: setupDone(raw) },
    },
    dropped,
  };
}

/** The settings sections first-time setup covers (#299); saving any of them sets a team up. */
const SETUP_SECTIONS = ["members", "standup", "cadence", "planning", "assist", "rag", "prep"];

/**
 * Whether a team is set up (#299): a lead finished setup, or (before it existed) saved any of the
 * settings it covers. A row holding only a session agenda saved from a sprint session isn't.
 */
function setupDone(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  const setup = r.setup as { done?: unknown } | undefined;
  if (setup && typeof setup.done === "boolean") return setup.done;
  return SETUP_SECTIONS.some((s) => s in r);
}

export const RAG_RULES = [
  "overdue",
  "overloaded",
  "unfit",
  "blocked",
  "waiting",
  "unestimated",
  "status_conflict",
] as const;
export const RagRuleSchema = z.enum(RAG_RULES).meta({ id: "RagRule" });
export type RagRule = z.infer<typeof RagRuleSchema>;

export const RagReasonSchema = z
  .object({
    rule: RagRuleSchema,
    level: RagLevelSchema,
    message: z.string().meta({ example: "2 tickets past their due date" }),
    refs: z.array(z.string()).meta({ description: "Tickets involved, e.g. my-team/core#5" }),
  })
  .meta({ id: "RagReason" });
export type RagReason = z.infer<typeof RagReasonSchema>;

const RagResultShape = {
  level: RagLevelSchema,
  reasons: z.array(RagReasonSchema).meta({ description: "Empty when green" }),
};

/** What someone says about their own sprint, e.g. at standup (#21). */
export const RagReportSchema = z
  .object({
    level: RagLevelSchema,
    note: z.string().trim().max(280).default(""),
  })
  .meta({ id: "RagReportInput" });
export type RagReportInput = z.input<typeof RagReportSchema>;

export const RagReportedSchema = z
  .object({
    level: RagLevelSchema,
    note: z.string(),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "RagReport" });
export type RagReported = z.infer<typeof RagReportedSchema>;

/** A person's capacity and computed RAG, as the engine gives it. */
export const ComputedPersonSchema = CapacityPersonSchema.extend(RagResultShape);
export type ComputedPerson = z.infer<typeof ComputedPersonSchema>;

export const HealthPersonSchema = ComputedPersonSchema.extend({
  reported: RagReportedSchema.nullable().meta({
    description: "What they reported for this sprint, if anything",
  }),
}).meta({ id: "HealthPerson" });
export type HealthPerson = z.infer<typeof HealthPersonSchema>;

/** Which reason a ticket's fix answers: blocked first (nothing else helps until then). */
const FIX_ORDER: RagRule[] = [
  "blocked",
  "unfit",
  "overdue",
  "waiting",
  "unestimated",
  "status_conflict",
  "overloaded",
];
const fixFor = (reasons: readonly RagReason[]): RagRule =>
  FIX_ORDER.find((rule) => reasons.some((r) => r.rule === rule)) ?? "overdue";

/** What to do about a ticket, from its worst reason. */
export const FIX: Record<RagRule, string> = {
  blocked: "Unblock it, or swap in work that's ready",
  unfit: "Split it, share it, or move it to the next sprint",
  overdue: "Agree a new due date, or finish and close it",
  waiting: "Follow up with whoever it's waiting on, and note the answer on the ticket",
  overloaded: "Move work to someone with days left, or out of the sprint",
  unestimated: "Estimate it: /estimate in GitLab, e.g. /estimate 1d",
  status_conflict: "Keep one status label on it",
};

export const HealthTicketSchema = z
  .object({
    ref: z.string(),
    title: z.string(),
    webUrl: z.string(),
    dueDate: z.iso.date().nullable(),
    assignees: z.array(PersonSchema),
    remaining: z.number().int().meta({ description: "Estimate not yet spent, in seconds" }),
    ...RagResultShape,
    fix: z.string().meta({ description: "A suggested fix, for the worst reason" }),
  })
  .meta({ id: "HealthTicket" });
export type HealthTicket = z.infer<typeof HealthTicketSchema>;

export const HealthResponseSchema = CapacityResponseSchema.omit({ people: true })
  .extend({
    settings: TeamSettingsSchema,
    team: z.object(RagResultShape),
    people: z.array(HealthPersonSchema),
    tickets: z.array(HealthTicketSchema).meta({
      description: "Open tickets that aren't green, worst first",
    }),
  })
  .meta({ id: "HealthResponse" });
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fmt = (d: number) => String(Math.round(d * 10) / 10);
const days = (d: number) => `${fmt(d)} ${fmt(d) === "1" ? "day" : "days"}`;
/** "Sam", "Sam and Alex", "Sam, Alex and Jordan". */
const names_ = (n: string[]) =>
  n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`;
const remainingOf = (i: SprintItem) =>
  i.state === "open" ? Math.max(0, i.timeEstimate - i.timeSpent) : 0;

/** The capacity numbers plus computed RAG for each person, the team and each ticket. */
export function sprintHealth(
  input: CapacityInput,
  teamSettings: TeamSettings = DEFAULT_TEAM_SETTINGS,
) {
  const settings = teamSettings.rag;
  const capacity = sprintCapacity(input);
  const { range } = capacity;
  const today = input.today;
  const open = input.sprint.items.filter((i) => i.state === "open");
  const isBlocked = (i: SprintItem) =>
    labelledStatuses(i, teamSettings.statusLabels).includes("blocked");
  // Waiting on someone outside the team (#273): its dates aren't the assignee's to keep, so it's
  // neither overdue nor unfit; it's amber once it has gone quiet for too long.
  const waiting = (i: SprintItem) => isWaiting(i, teamSettings.statusLabels);
  // Callers that judge tickets alone (tests, older callers) may leave the standup settings out.
  const zone = teamSettings.standup?.timeZone ?? null;
  const quiet = (i: SprintItem) => quietDays(i, today, zone);
  const stale = (i: SprintItem) => waiting(i) && followUpDue(quiet(i), settings.amberWaitingDays);
  // Callers that judge tickets alone may leave the planning settings out, as above.
  const means = teamSettings.planning?.dueDateMeans ?? "plan";
  const dueOf = (i: SprintItem) => plannedDue(i, means);
  const isOverdue = (i: SprintItem) => {
    const due = dueOf(i);
    return due !== null && due < today && !waiting(i);
  };
  // No time estimate, once past the team's grace since it was created (#532). A ticket read
  // before creation times were kept waits for the next read (#536 review), so cached data
  // doesn't flag every unestimated ticket the moment this ships.
  const nowMs = input.now ? Date.parse(input.now) : Date.now();
  const unestimated = (i: SprintItem) =>
    settings.amberUnestimatedHours !== null &&
    i.state === "open" &&
    i.timeEstimate <= 0 &&
    Boolean(i.createdAt) &&
    nowMs - Date.parse(i.createdAt ?? "") >= settings.amberUnestimatedHours * 3_600_000;

  // Per ticket and assignee: does the assignee's share of the remaining estimate fit in the
  // days they have from today until the ticket is due (or the sprint ends)? Overdue tickets
  // are already flagged as overdue, so they're not also called unfit.
  const unfitFor = new Map<string, Set<string>>(); // ref → usernames who can't fit it
  if (range && settings.redUnfit) {
    const sprintOver = today > range.to;
    for (const i of open) {
      const left = remainingOf(i);
      if (!left || isOverdue(i) || waiting(i) || !i.assignees.length) continue;
      // Work is due by the ticket's date, or the sprint's end while the sprint runs. Once the
      // sprint is over, only tickets with their own (later) due date can still be judged.
      if (sprintOver && !dueOf(i)) continue;
      const own = dueOf(i) ?? range.to;
      const due = !sprintOver && own > range.to ? range.to : own;
      // Work in the sprint starts at its start, unless the ticket is due before then.
      const from = today < range.from && due >= range.from ? range.from : today;
      const share = toDays(left) / i.assignees.length;
      for (const a of i.assignees) {
        const p = input.people.find((x) => x.username === a.username);
        // Days not counted (#313): nothing to fit the work into, nothing to warn about.
        if (!p || input.notCounted?.includes(p.username)) continue;
        const off = input.timeOff.filter((t) => t.gitlabUserId === p.gitlabUserId);
        const free = from > due ? 0 : availableDays(patternsOf(p), off, from, due, input.holidays);
        if (share > free) {
          const names = unfitFor.get(i.ref) ?? new Set<string>();
          names.add(a.username);
          unfitFor.set(i.ref, names);
        }
      }
    }
  }

  /**
   * Rules over a set of tickets and, when given, the days left to do them in. With `who`, only
   * tickets that person can't fit count as unfit (not a co-assignee's).
   */
  function judge(
    items: SprintItem[],
    load: { remaining: number; daysLeft: number | null } | null,
    who?: string,
  ) {
    const reasons: RagReason[] = [];
    const overdue = items.filter(isOverdue);
    if (overdue.length >= settings.amberOverdueTickets) {
      reasons.push({
        rule: "overdue",
        level: "amber",
        message: `${plural(overdue.length, "ticket")} past ${overdue.length === 1 ? "its" : "their"} due date`,
        refs: overdue.map((i) => i.ref),
      });
    }
    if (load && load.daysLeft !== null) {
      const work = toDays(load.remaining);
      const ratio = load.daysLeft > 0 ? work / load.daysLeft : work > 0 ? Infinity : 0;
      const level: RagLevel | null =
        ratio > settings.redLoad ? "red" : ratio > settings.amberLoad ? "amber" : null;
      if (level) {
        reasons.push({
          rule: "overloaded",
          level,
          message: `${days(work)} of work left, ${days(load.daysLeft)} to do it`,
          refs: [],
        });
      }
    }
    const unfit = items.filter((i) => {
      const names = unfitFor.get(i.ref);
      return names !== undefined && (who === undefined || names.has(who));
    });
    if (unfit.length) {
      reasons.push({
        rule: "unfit",
        level: "red",
        message: `${plural(unfit.length, "ticket")} can't be finished before ${means === "finished" ? "the sprint ends" : `${unfit.length === 1 ? "it's" : "they're"} due`}`,
        refs: unfit.map((i) => i.ref),
      });
    }
    const blocked = settings.redBlocked ? items.filter(isBlocked) : [];
    if (blocked.length) {
      reasons.push({
        rule: "blocked",
        level: "red",
        message: `${plural(blocked.length, "ticket")} blocked`,
        refs: blocked.map((i) => i.ref),
      });
    }
    const quietOnes = items.filter(stale);
    if (quietOnes.length) {
      reasons.push({
        rule: "waiting",
        level: "amber",
        message: `${plural(quietOnes.length, "waiting ticket")} with no change in ${days(settings.amberWaitingDays)} or more`,
        refs: quietOnes.map((i) => i.ref),
      });
    }
    const noEstimate = items.filter(unestimated);
    if (noEstimate.length) {
      reasons.push({
        rule: "unestimated",
        level: "amber",
        message: `${plural(noEstimate.length, "ticket")} with no estimate`,
        refs: noEstimate.map((i) => i.ref),
      });
    }
    const clashing = items.filter(
      (i) => ticketStatus(i, teamSettings.statusLabels).conflict.length > 0,
    );
    if (clashing.length) {
      reasons.push({
        rule: "status_conflict",
        level: "amber",
        message: `${plural(clashing.length, "ticket")} with more than one status label`,
        refs: clashing.map((i) => i.ref),
      });
    }
    return { level: worst(reasons.map((r) => r.level)), reasons };
  }

  const people: ComputedPerson[] = capacity.people.map((p) => {
    const mine = open.filter((i) => i.assignees.some((a) => a.username === p.username));
    const load = p.counted ? { remaining: p.remaining, daysLeft: p.daysLeft } : null;
    return { ...p, ...judge(mine, load, p.username) };
  });

  // The team's load is its members' work against their days; unassigned work and outsiders'
  // aren't counted against days nobody in the team has.
  const team = judge(open, {
    remaining: capacity.people.filter((p) => p.inGroup).reduce((t, p) => t + p.remaining, 0),
    daysLeft: capacity.totals.daysLeft,
  });

  // Per ticket, with messages about that ticket. Any overdue ticket is flagged, whatever the
  // team's count threshold.
  const tickets: HealthTicket[] = [];
  for (const i of open) {
    const reasons: RagReason[] = [];
    if (isOverdue(i)) {
      reasons.push({ rule: "overdue", level: "amber", message: `Due ${i.dueDate}`, refs: [i.ref] });
    }
    const names = unfitFor.get(i.ref);
    if (names) {
      const who = i.assignees.filter((a) => names.has(a.username)).map((a) => a.name);
      reasons.push({
        rule: "unfit",
        level: "red",
        message: `${days(toDays(remainingOf(i)))} of estimate left; ${names_(who)} can't fit it before ${means === "finished" ? "the sprint ends" : "it's due"}`,
        refs: [i.ref],
      });
    }
    if (settings.redBlocked && isBlocked(i)) {
      reasons.push({ rule: "blocked", level: "red", message: "Labelled blocked", refs: [i.ref] });
    }
    if (stale(i)) {
      reasons.push({
        rule: "waiting",
        level: "amber",
        message: followUpText(quiet(i) ?? 0),
        refs: [i.ref],
      });
    }
    if (unestimated(i)) {
      reasons.push({
        rule: "unestimated",
        level: "amber",
        message: "No time estimate",
        refs: [i.ref],
      });
    }
    // On GitLab Free nothing stops two status labels; say which ones clash.
    const { conflict } = ticketStatus(i, teamSettings.statusLabels);
    if (conflict.length) {
      reasons.push({
        rule: "status_conflict",
        level: "amber",
        message: `Labelled ${names_(conflict.map((s) => STATUS_NAMES[s]))} at once`,
        refs: [i.ref],
      });
    }
    if (!reasons.length) continue;
    tickets.push({
      ref: i.ref,
      title: i.title,
      webUrl: i.webUrl,
      dueDate: i.dueDate,
      assignees: i.assignees,
      remaining: remainingOf(i),
      level: worst(reasons.map((r) => r.level)),
      reasons,
      fix: FIX[fixFor(reasons)],
    });
  }
  tickets.sort(
    (a, b) =>
      RANK[b.level] - RANK[a.level] ||
      (plannedDue(a, means) ?? "9").localeCompare(plannedDue(b, means) ?? "9"),
  );

  return { ...capacity, people, team, tickets };
}
