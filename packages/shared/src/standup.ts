import { z } from "zod";
import { withoutAttachmentLinks } from "./attachments.js";
import {
  addDays,
  dayAvailability,
  type HolidayDates,
  patternsOf,
  type TeamMember,
  type TimeOff,
  weekdayIndex,
} from "./availability.js";
import { isOneEmoji, RagLevelSchema } from "./rag.js";
import { linkRefs, type RefContext } from "./refs.js";

/**
 * Standups (#24): a short daily update checked against tickets. One entry per person, team
 * and day. Days someone doesn't work (time off, holidays, their pattern) never count as missed.
 */

/** How long done, next and blockers can be (#504; 2000 before). */
export const STANDUP_TEXT_MAX = 10000;
/** How long an update's notes can be (#504; 5000 before). */
export const STANDUP_NOTES_MAX = 20000;
const text = (description: string) =>
  z.string().trim().max(STANDUP_TEXT_MAX).default("").meta({ description });
/** The free-form section (#179): longer, since it's for anything else. */
const notes = () =>
  z
    .string()
    .trim()
    .max(STANDUP_NOTES_MAX)
    .default("")
    .meta({ description: "Anything else, in Markdown (#179); optional" });

export const StandupInputSchema = z
  .object({
    milestone: z
      .string()
      .min(1)
      .nullable()
      .default(null)
      .meta({ description: "Sprint (milestone global ID); its reported RAG is set too" }),
    tickets: z.array(z.string().min(1).max(300)).max(50).default([]).meta({
      description: "Tickets and merge requests touched: my-team/core#5, my-team/core!34",
    }),
    doneTickets: z.array(z.string().min(1).max(300)).max(50).nullable().default(null).meta({
      description:
        "Of `tickets`, those the last update covers (#404); a ticket can be in both lists. Null: not said, so the text's mentions say it",
    }),
    nextTickets: z.array(z.string().min(1).max(300)).max(50).nullable().default(null).meta({
      description: "Of `tickets`, those up next (#404); null: not said",
    }),
    noTicket: z
      .array(z.enum(["done", "next"]))
      .max(2)
      .default([])
      .meta({
        description:
          "Parts not on a ticket (#491): meetings, support, training. A team that asks for tickets accepts a part with none when it's here",
      }),
    done: text("What got done; required on a working day unless the team turned that off (#157)"),
    next: text("What's next; required on a working day unless the team turned that off (#157)"),
    blockers: text("What's in the way"),
    notes: notes(),
    rag: RagLevelSchema.nullable()
      .default(null)
      .meta({ description: "Will your due dates hold? Null when not working" }),
    notWorking: z.boolean().default(false).meta({ description: "Not working today" }),
    anyway: z.boolean().default(false).meta({
      description:
        "Written ahead for a day you don't work (#513): post it on that day all the same. Without it, such a day is refused",
    }),
    share: z
      .object({
        chat: z.boolean().default(false).meta({ description: "Post it to the team's chat" }),
        comment: z
          .boolean()
          .default(false)
          .meta({ description: "Add it as a comment on the picked tickets (needs the api scope)" }),
      })
      .default({ chat: false, comment: false })
      .meta({ description: "Opt-in, per post" }),
  })
  .refine((s) => s.notWorking || s.rag !== null, {
    message: "Say whether your due dates will hold (green, amber or red)",
    path: ["rag"],
  })
  .meta({ id: "StandupInput" });
export type StandupInput = z.input<typeof StandupInputSchema>;

export const StandupSchema = z
  .object({
    gitlabUserId: z.number().int(),
    date: z.iso.date(),
    milestone: z.string().nullable(),
    tickets: z.array(z.string()),
    // Optional: standups from before #404, and imported ones, have none.
    doneTickets: z
      .array(z.string())
      .nullable()
      .optional()
      .meta({ description: "Of `tickets`, those the last update covers (#404); null: not said" }),
    nextTickets: z
      .array(z.string())
      .nullable()
      .optional()
      .meta({ description: "Of `tickets`, those up next (#404); null: not said" }),
    noTicket: z
      .array(z.enum(["done", "next"]))
      .optional()
      .meta({ description: "Parts said to be not on a ticket (#491)" }),
    done: z.string(),
    next: z.string(),
    blockers: z.string(),
    notes: z.string().default("").meta({ description: "Anything else, in Markdown (#179)" }),
    rag: RagLevelSchema.nullable(),
    notWorking: z.boolean(),
    updatedAt: z.iso.datetime({ offset: true }),
    postedAt: z.iso
      .datetime({ offset: true })
      .optional()
      .meta({ description: "When it was first posted (#178); updatedAt moves with each change" }),
    editedAt: z.iso
      .datetime({ offset: true })
      .nullable()
      .default(null)
      .meta({ description: "When it was last changed after posting; null if never" }),
  })
  .meta({ id: "Standup" });
export type Standup = z.infer<typeof StandupSchema>;

/** Changing what an update says, on any day (#178): due dates and tickets stay as posted. */
const changed = (description: string) =>
  z
    .string()
    .trim()
    .max(STANDUP_TEXT_MAX)
    .optional()
    .meta({ description: `${description}; left out: kept` });
export const StandupTextEditSchema = z
  .object({
    done: changed("What got done"),
    next: changed("What's next"),
    blockers: changed("What's in the way, or what would help"),
    notes: z
      .string()
      .trim()
      .max(STANDUP_NOTES_MAX)
      .optional()
      .meta({ description: "Anything else, in Markdown (#179); left out: kept" }),
  })
  .meta({ id: "StandupTextEdit" });
export type StandupTextEdit = z.input<typeof StandupTextEditSchema>;

/** How long a reply or comment on an update can be (#504; 1000 before). */
export const STANDUP_REPLY_MAX = 5000;

/** Changing a reply's text (#178). */
export const StandupReplyEditSchema = z
  .object({ text: z.string().trim().min(1, "A reply needs some text").max(STANDUP_REPLY_MAX) })
  .meta({ id: "StandupReplyEdit" });

/** A merge request someone can pick in their standup (#112): theirs, open or just merged. */
export const MergeRequestChoiceSchema = z
  .object({
    ref: z.string().meta({ example: "my-team/core!34" }),
    projectPath: z.string(),
    iid: z.number().int(),
    title: z.string(),
    webUrl: z.string(),
    state: z.enum(["opened", "merged"]),
  })
  .meta({ id: "MergeRequestChoice" });
export type MergeRequestChoice = z.infer<typeof MergeRequestChoiceSchema>;

/** What a standup can mention and link (#112): your merge requests, and the group's projects. */
export const StandupReferencesSchema = z
  .object({
    mergeRequests: z.array(MergeRequestChoiceSchema),
    projects: z.array(z.string()).meta({
      description:
        "Project paths in the team's group (and subgroups), which references resolve against",
    }),
  })
  .meta({ id: "StandupReferences" });

export const STANDUP_MARKS = ["posted", "not_working", "off", "missed", "due", "upcoming"] as const;
export const StandupMarkSchema = z.enum(STANDUP_MARKS).meta({
  id: "StandupMark",
  description:
    "posted; not_working (posted as not working); off (time off, holiday or not a working day); missed (a past working day with nothing posted); due (today, not posted yet); upcoming",
});
export type StandupMark = z.infer<typeof StandupMarkSchema>;

/** When someone last opened an update's page (#182). */
export const StandupViewSchema = z
  .object({
    owner: z.number().int().meta({ description: "Whose update (GitLab user ID)" }),
    date: z.iso.date(),
    viewedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "StandupView" });
export type StandupView = z.infer<typeof StandupViewSchema>;

export const StandupFeedSchema = z
  .object({
    group: z.object({ id: z.number().int(), path: z.string(), name: z.string() }),
    today: z.iso.date(),
    me: z.object({
      gitlabUserId: z.number().int(),
      standupDays: z
        .array(z.boolean())
        .length(7)
        .meta({ description: "Your standup days, Monday first (#133)" }),
      ownDays: z.boolean().meta({ description: "Whether you've set your own" }),
      works: z.boolean().default(true).meta({
        description:
          "Asked for standups by default (#313): false when the team keeps standups to developers and they aren't one; without their own days they have none",
      }),
      nextDay: z.iso.date().nullable().default(null).meta({
        description:
          "Your next standup day after today (by your standup days, time off and holidays, within two weeks), else the next day you work (#478): the day Today offers first to write ahead for (#214)",
      }),
      ahead: z
        .lazy(() => StandupAheadSchema)
        .nullable()
        .default(null)
        .meta({ description: "The first of what you've written ahead, not yet posted (#214)" }),
      aheads: z
        .array(z.lazy(() => StandupAheadSchema))
        .default([])
        .meta({ description: "Everything you've written ahead, by day (#253)" }),
      aheadDays: z.array(z.iso.date()).default([]).meta({
        description:
          "The days you work after today, within two weeks (#253): your standup days or the team's (#478), less time off and holidays. Any other day in the window can be written for with anyway (#513)",
      }),
      aheadFrom: z.iso.date().optional().meta({
        description: "The first day you can write ahead for, as the team's today has it (#513)",
      }),
      aheadUntil: z.iso.date().optional().meta({
        description: "The last day you can write ahead for, two weeks on (#513)",
      }),
    }),
    days: z.array(z.iso.date()).meta({ description: "The record's days, oldest first" }),
    people: z.array(
      z.object({
        gitlabUserId: z.number().int(),
        username: z.string(),
        name: z.string(),
        avatarUrl: z.string().nullable(),
        marks: z.array(StandupMarkSchema).meta({ description: "One per day in `days`" }),
        standupDays: z.array(z.boolean()).length(7).meta({
          description: "Their standup days, Monday first: their own if set, else the team's (#133)",
        }),
        ownDays: z.boolean().meta({ description: "Whether they have their own standup days" }),
        works: z.boolean().default(true).meta({
          description:
            "Asked for standups by default (#313): false when the team keeps standups to developers and they aren't one; without their own days they have none",
        }),
        late: z
          .array(z.enum(["late", "posted_late"]).nullable())
          .default([])
          .meta({ description: "One per day in `days`: late against the team's deadline (#183)" }),
      }),
    ),
    entries: z
      .array(StandupSchema)
      .meta({ description: "Updates posted on those days, newest first" }),
    responses: z
      .array(z.lazy(() => StandupResponseSchema))
      .default([])
      .meta({ description: "Replies, help and seen on those updates (#146), oldest first" }),
    conversation: z.lazy(() => StandupConversationSchema),
    views: z
      .array(StandupViewSchema)
      .default([])
      .meta({ description: "When you last opened each update's page (#182)" }),
  })
  .meta({ id: "StandupFeed" });
export type StandupFeed = z.infer<typeof StandupFeedSchema>;

const ShareResult = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  draftId: z
    .string()
    .nullable()
    .default(null)
    .meta({ description: "Set when it became a draft waiting for approval (#31) instead" }),
});

export const StandupPostedSchema = StandupSchema.extend({
  shared: z.object({
    chat: ShareResult.nullable().meta({ description: "Null when not asked for" }),
    comments: z.array(ShareResult.extend({ ref: z.string() })),
  }),
  ahead: z.boolean().default(false).meta({
    description:
      "Written ahead for one of your standup days in the next two weeks (#214, #253): kept for you only, and posted (with its sharing) when that day starts",
  }),
}).meta({ id: "StandupPosted" });

/** An update written ahead for one of the author's standup days (#214, #253); only they see it. */
export const StandupAheadSchema = z
  .object({
    date: z.iso.date().meta({ description: "The day it posts on" }),
    milestone: z.string().nullable(),
    tickets: z.array(z.string()),
    // Its tags (#404), kept until it posts; null when not said.
    doneTickets: z.array(z.string()).nullable().optional(),
    nextTickets: z.array(z.string()).nullable().optional(),
    noTicket: z.array(z.enum(["done", "next"])).optional(),
    done: z.string(),
    next: z.string(),
    blockers: z.string(),
    notes: z.string(),
    rag: RagLevelSchema,
    share: z.object({ chat: z.boolean(), comment: z.boolean() }),
    offDay: z.boolean().optional().meta({
      description: "Written for a day you don't work (#513): it posts on that day all the same",
    }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "StandupAhead" });

/** How far ahead you can look and write (#253, #513): two weeks. */
export const STANDUP_AHEAD_DAYS = 14;
export type StandupAhead = z.infer<typeof StandupAheadSchema>;
export type StandupPosted = z.infer<typeof StandupPostedSchema>;

export const TeamIntegrationsSchema = z
  .object({
    chat: z.object({
      configured: z.boolean().meta({ description: "Standups can be posted to the team's chat" }),
      kind: z.enum(["slack", "webhook"]).nullable().meta({
        description:
          "How posts reach the chat (#543): through a Slack app when one is set, else the webhook",
      }),
      url: z.string().nullable().meta({
        description: "The webhook address, for leads only: anyone with it can post to the chat",
      }),
    }),
    slack: z
      .object({
        available: z.boolean().meta({
          description: "This server can keep a Slack bot token (it has a secret to encrypt it)",
        }),
        configured: z.boolean(),
        channel: z
          .string()
          .nullable()
          .meta({ description: "The channel posted to, for leads only" }),
        workspace: z
          .string()
          .nullable()
          .meta({ description: "The Slack workspace the token belongs to, for leads only" }),
      })
      .meta({
        description: "A Slack app (#543); its bot token is never returned, even to leads",
      }),
    comments: z.object({
      available: z.boolean().meta({
        description: "Your sign-in can write to GitLab (OpenRituals was given the api scope)",
      }),
    }),
    editable: z.boolean(),
  })
  .meta({ id: "TeamIntegrations" });
export type TeamIntegrations = z.infer<typeof TeamIntegrationsSchema>;

/** A Slack channel ID (C…, G…) or a channel name with or without its #. */
export const SLACK_CHANNEL = /^(?:[CG][A-Z0-9]{6,}|#?[a-z0-9][a-z0-9_.-]{0,79})$/;

export const TeamIntegrationsChangeSchema = z
  .object({
    chatWebhookUrl: z
      .url({ protocol: /^https$/ })
      .max(2000)
      .nullable()
      .optional()
      .meta({ description: "A Slack-compatible incoming webhook (https), or null to remove it" }),
    slack: z
      .object({
        botToken: z
          .string()
          .trim()
          .regex(/^xoxb-[A-Za-z0-9-]+$/, "A Slack bot token starts with xoxb-")
          .max(500)
          .optional()
          .meta({
            description: "The app's bot token (xoxb-…); leave it out to keep the saved one",
          }),
        channel: z
          .string()
          .trim()
          .regex(SLACK_CHANNEL, "A channel ID such as C0123ABCD, or a channel name")
          .meta({ description: "The channel ID (recommended) or name to post to" }),
      })
      .nullable()
      .optional()
      .meta({ description: "Set the team's Slack app (#543), or null to remove it" }),
  })
  .refine((v) => v.chatWebhookUrl !== undefined || v.slack !== undefined, {
    message: "Give chatWebhookUrl, slack or both",
  })
  .meta({ id: "TeamIntegrationsChange" });

const RAG_WORD = { green: "Green", amber: "Amber", red: "Red" } as const;

/**
 * Chat text as Slack reads it: &, < and > escaped (so <!channel> or <url|label> can't be
 * smuggled in), and @channel-style mentions defused for chats that read those (Mattermost).
 */
export function chatSafe(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@(channel|here|all|everyone)\b/gi, "@\u200b$1");
}

/**
 * Text for a GitLab comment: a line starting with "/" would run as a quick action (/close,
 * /assign…) as the poster, so its slash is escaped; later lines are indented under the item.
 */
export function commentSafe(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line, i) => `${i ? "  " : ""}${line.replace(/^(\s*)\//, "$1\\/")}`)
    .join("\n");
}

/**
 * What the third field is called (#134): amber or red means "I could use support", so it asks
 * what would help; otherwise it's blockers.
 */
export const helpLabel = (rag: Standup["rag"]) =>
  rag === "amber" || rag === "red" ? "What would help" : "Blockers";

/** Words that only say there's nothing in the way ("None.", "n/a", "No blockers today", "-"). */
const NO_BLOCKERS =
  /^(?:none|nil|nothing|nope|no|n\.?\/?a\.?|-+|—|–|no blocker(?:s)?|no block(?:s|ers)?|not blocked|nothing blocking|all good)(?:\s+(?:at the moment|atm|so far|for now|right now|currently|today|yet|as of now))?[.!]*$/i;

/**
 * Whether the third field names something in the way (#564): any text, unless every line only
 * says there's nothing (so "None" in the box doesn't flag the update).
 */
export function hasBlockers(text: string): boolean {
  return text.split(/\r?\n/).some((line) => {
    const t = line
      .replace(/^\s*(?:>\s*)*(?:[-*+]\s+|\d+\.\s+)?/, "")
      .replace(/\*\*|__|[*_`]/g, "")
      .trim();
    return t !== "" && !NO_BLOCKERS.test(t);
  });
}

/** Whether an update asks for help (#134, #564): amber or red, or it names a blocker. */
export const asksForHelp = (s: Pick<Standup, "rag" | "blockers">) =>
  s.rag === "amber" || s.rag === "red" || hasBlockers(s.blockers);

/**
 * Markdown with each line that starts with `/` escaped, so GitLab can't read it as a quick action,
 * except inside code blocks (where GitLab doesn't run them and `\/` would show).
 */
export function noQuickActions(markdown: string): string {
  let fence: string | null = null;
  return markdown
    .split("\n")
    .map((line) => {
      const open = /^\s*(```|~~~)/.exec(line)?.[1];
      if (open) {
        fence = fence === open ? null : (fence ?? open);
        return line;
      }
      return fence ? line : line.replace(/^(\s*)\//, "$1\\/");
    })
    .join("\n");
}

/**
 * Basic Markdown in Slack's mrkdwn (#179): **bold** and __bold__ as *bold*, *italic* as _italic_,
 * ~~struck~~ as ~struck~, [text](https://…) as <https://…|text>, and headings as bold lines.
 * Run on text that's already chat-safe (& < > escaped).
 */
export function markdownToMrkdwn(text: string): string {
  return text
    .replace(/^#{1,6}\s+(.+)$/gm, "\u0000$1\u0000")
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, (_, a, b) => `\u0000${a ?? b}\u0000`)
    .replace(/(?<![*\w])\*([^*\n]+)\*(?![*\w])/g, "_$1_")
    .replace(/~~([^~\n]+)~~/g, "~$1~")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s|]+)\)/g, "<$2|$1>")
    .replace(/\u0000/g, "*");
}

/**
 * Whether text names a ticket (#404): its whole reference, or the end of it after a "/" (core#5
 * for my-team/core#5), as a reference of its own, any case.
 */
export function namesTicket(text: string, ref: string): boolean {
  const parts = ref.split("/");
  return parts.some((_, k) => {
    const tail = parts
      .slice(k)
      .join("/")
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\w./-])${tail}(?!\\d)`, "i").test(text);
  });
}

/** A ticket in a standup with its tags (#404): covered by the last update, up next, or both. */
export type TaggedTicket = { ref: string; done: boolean; next: boolean };

/**
 * Each ticket's tags (#404): as stored; a standup from before them (none stored) by where its
 * text names it.
 */
export function taggedTickets(
  s: Pick<Standup, "tickets" | "done" | "next"> & {
    doneTickets?: readonly string[] | null | undefined;
    nextTickets?: readonly string[] | null | undefined;
  },
): TaggedTicket[] {
  // Said (even as none) when either list is there; null or absent: not said.
  const said = s.doneTickets != null || s.nextTickets != null;
  return s.tickets.map((ref) => {
    if (said) {
      return {
        ref,
        done: Boolean(s.doneTickets?.includes(ref)),
        next: Boolean(s.nextTickets?.includes(ref)),
      };
    }
    const done = namesTicket(s.done, ref);
    const next = namesTicket(s.next, ref);
    // Named nowhere: it was picked, so worked on, the last update's (as the form has it).
    return done || next ? { ref, done, next } : { ref, done: true, next: false };
  });
}

/** "last update", "doing next", both, or nothing (#404). */
export const tagWords = (t: Pick<TaggedTicket, "done" | "next">) =>
  [t.done ? "last update" : "", t.next ? "doing next" : ""].filter(Boolean).join(", ");

/** A standup as one chat message (Slack-compatible mrkdwn). */
export function standupDigest(
  s: Pick<Standup, "tickets" | "done" | "next" | "blockers" | "rag" | "notWorking"> & {
    notes?: string;
    doneTickets?: readonly string[] | null | undefined;
    nextTickets?: readonly string[] | null | undefined;
  },
  who: string,
  when: string,
  /** To link #12 and !34 (#112); without it, text stays plain. */
  refs?: RefContext,
): string {
  const name = chatSafe(who);
  if (s.notWorking) return `*${name}* · ${when}: not working today`;
  // Attached files are the app's (#506): named, not linked.
  s = {
    ...s,
    done: withoutAttachmentLinks(s.done),
    next: withoutAttachmentLinks(s.next),
    blockers: withoutAttachmentLinks(s.blockers),
    ...(s.notes !== undefined && { notes: withoutAttachmentLinks(s.notes) }),
  };
  // Slack-format links, <url|text>; everything else made safe for mrkdwn.
  const chat = (t: string) =>
    refs
      ? linkRefs(t, refs)
          .map((p) => {
            const url = p.ref?.url ?? p.mention?.url;
            return url ? `<${url}|${chatSafe(p.text)}>` : markdownToMrkdwn(chatSafe(p.text));
          })
          .join("")
      : markdownToMrkdwn(chatSafe(t));
  const lines = [`*${name}* · standup, ${when}${s.rag ? ` · due dates: ${RAG_WORD[s.rag]}` : ""}`];
  // What would help (amber or red) or a blocker comes first, so whoever can help sees it (#134,
  // #564); "None" isn't posted.
  const ask = hasBlockers(s.blockers);
  if (ask) {
    const label = s.rag === "amber" || s.rag === "red" ? "What would help" : "Blocked";
    lines.push(`*${label}:* ${chat(s.blockers)}`);
  }
  // Each with its tags (#404): last update, doing next, or both.
  if (s.tickets.length) {
    const tagged = taggedTickets(s).map((t) => {
      const words = tagWords(t);
      return words ? `${t.ref} (${words})` : t.ref;
    });
    lines.push(`Tickets: ${chat(tagged.join(", "))}`);
  }
  if (s.done) lines.push(`Done: ${chat(s.done)}`);
  if (s.next) lines.push(`Next: ${chat(s.next)}`);
  if (s.notes) lines.push(`Notes: ${chat(s.notes)}`);
  return lines.join("\n");
}

/** A standup as a GitLab comment (Markdown). */
export function standupComment(
  s: Pick<Standup, "done" | "next" | "blockers" | "rag"> & { notes?: string },
  when: string,
): string {
  // Attached files are the app's (#506): named, not linked.
  s = {
    ...s,
    done: withoutAttachmentLinks(s.done),
    next: withoutAttachmentLinks(s.next),
    blockers: withoutAttachmentLinks(s.blockers),
    ...(s.notes !== undefined && { notes: withoutAttachmentLinks(s.notes) }),
  };
  const lines = [`**Standup update**, ${when}`, ""];
  if (s.done) lines.push(`- **Done:** ${commentSafe(s.done)}`);
  if (s.next) lines.push(`- **Next:** ${commentSafe(s.next)}`);
  if (hasBlockers(s.blockers)) lines.push(`- **${helpLabel(s.rag)}:** ${commentSafe(s.blockers)}`);
  if (s.rag) lines.push(`- **Due dates:** ${RAG_WORD[s.rag]}`);
  // Notes are Markdown already: kept as a block of their own (#179).
  if (s.notes) lines.push("", "**Notes**", "", noQuickActions(s.notes));
  lines.push("", "_Posted from OpenRituals_");
  return lines.join("\n");
}

/** How many working days the record shows. */
export const RECORD_DAYS = 5;

/**
 * Each person's mark for each day: posted, off or missed. Today is "due" until they post; a
 * day they don't work is "off" even with nothing posted.
 */
export function standupMarks(input: {
  people: readonly Pick<TeamMember, "gitlabUserId" | "pattern" | "changes">[];
  timeOff: readonly TimeOff[];
  holidays: HolidayDates;
  entries: readonly Pick<Standup, "gitlabUserId" | "date" | "notWorking">[];
  days: readonly string[];
  today: string;
  /** Each person's standup days (#133); without, every working day. */
  standupDays?: ReadonlyMap<number, readonly boolean[]>;
}): Map<number, StandupMark[]> {
  const posted = new Map(input.entries.map((e) => [`${e.gitlabUserId}:${e.date}`, e]));
  const out = new Map<number, StandupMark[]>();
  for (const p of input.people) {
    const off = input.timeOff.filter((t) => t.gitlabUserId === p.gitlabUserId);
    out.set(
      p.gitlabUserId,
      input.days.map((date): StandupMark => {
        const e = posted.get(`${p.gitlabUserId}:${date}`);
        if (e) return e.notWorking ? "not_working" : "posted";
        if (date > input.today) return "upcoming";
        if (dayAvailability(date, patternsOf(p), off, input.holidays).available === 0) return "off";
        // Not one of their standup days: nothing expected, so never missed.
        if (input.standupDays?.get(p.gitlabUserId)?.[weekdayIndex(date)] === false) return "off";
        return date === input.today ? "due" : "missed";
      }),
    );
  }
  return out;
}

const NO_DAYS: readonly boolean[] = [false, false, false, false, false, false, false];

/**
 * Someone's standup days: their own if set (#133), else the team's; none for someone who doesn't
 * do the sprint's work (#313, `doesTheWork`) and hasn't chosen days.
 */
export const standupDaysFor = (
  team: readonly boolean[],
  own: readonly boolean[] | null | undefined,
  works = true,
): readonly boolean[] => own ?? (works ? team : NO_DAYS);

const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon–Fri", "Mon, Wed, Fri", "none". */
export function describeDays(days: readonly boolean[]): string {
  const on = WEEKDAY_SHORT.filter((_, i) => days[i]);
  if (on.length === 0) return "none";
  if (on.length === 7) return "every day";
  const idx = days.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  const run = idx.every((v, i) => i === 0 || v === (idx[i - 1] ?? 0) + 1);
  return run && on.length > 2 ? `${on[0]}–${on[on.length - 1]}` : on.join(", ");
}

export const StandupDaysChangeSchema = z
  .object({
    days: z.array(z.boolean()).length(7).nullable().meta({
      description: "Your own standup days, Monday first; all false for none; null for the team's",
    }),
  })
  .meta({ id: "StandupDaysChange" });

/**
 * Responses to a standup (#146): a reply in its thread, "I'll help" on an amber or red ask,
 * "Seen" (a read receipt, #171) or a reaction (one emoji, on the update or a reply, #172). Each is one person's, on one person's standup for a day.
 */
export const STANDUP_RESPONSE_KINDS = ["reply", "help", "seen", "reaction"] as const;
export const StandupResponseKindSchema = z
  .enum(STANDUP_RESPONSE_KINDS)
  .meta({ id: "StandupResponseKind" });
export type StandupResponseKind = z.infer<typeof StandupResponseKindSchema>;

export const StandupResponseSchema = z
  .object({
    id: z.string(),
    owner: z.number().int().meta({ description: "Whose standup (GitLab user ID)" }),
    date: z.iso.date().meta({ description: "The standup's day" }),
    author: z.number().int().meta({ description: "Who responded (GitLab user ID)" }),
    kind: StandupResponseKindSchema,
    text: z
      .string()
      .meta({ description: "A reply's text, or a reaction's emoji; empty for help and seen" }),
    on: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: "For a reaction: the reply it reacts to; null for the update (#172)" }),
    replyTo: z.string().nullable().default(null).meta({
      description:
        "For a reply: the comment it answers (#206); null when it answers the update. The comment may since have been deleted",
    }),
    editedAt: z.iso
      .datetime({ offset: true })
      .nullable()
      .default(null)
      .meta({ description: "When a reply was last edited (#178); null if never" }),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "StandupResponse" });
export type StandupResponse = z.infer<typeof StandupResponseSchema>;

export const StandupResponseInputSchema = z
  .object({
    owner: z.number().int().meta({ description: "Whose standup (GitLab user ID)" }),
    date: z.iso.date(),
    kind: StandupResponseKindSchema,
    text: z.string().trim().max(STANDUP_REPLY_MAX).default(""),
    // Ids are stored lower-case; an upper-case one still finds its reply.
    on: z.uuid().toLowerCase().nullable().default(null).meta({
      description: "For a reaction: the reply to react to; null or left out for the update",
    }),
    replyTo: z.uuid().toLowerCase().nullable().default(null).meta({
      description: "For a reply: the comment (another reply on this update) it answers (#206)",
    }),
    alsoHelp: z.boolean().default(false).meta({
      description:
        "For a reply: offer help too, in the same request and notification (#569); ignored where the update doesn't ask for help or it's your own",
    }),
  })
  .refine((r) => r.kind !== "reply" || r.text.length > 0, {
    message: "A reply needs some text",
    path: ["text"],
  })
  .refine((r) => r.kind !== "reaction" || isOneEmoji(r.text), {
    message: "A reaction is one emoji",
    path: ["text"],
  })
  .refine((r) => r.kind === "reaction" || r.on === null, {
    message: "Only a reaction can be on a reply",
    path: ["on"],
  })
  .refine((r) => r.kind === "reply" || r.replyTo === null, {
    message: "Only a reply can answer a comment",
    path: ["replyTo"],
  })
  .meta({ id: "StandupResponseInput" });
export type StandupResponseInput = z.input<typeof StandupResponseInputSchema>;

/** How the team's conversations on updates work, from its settings. */
export const StandupConversationSchema = z
  .object({
    readReceipts: z.enum(["auto", "manual", "off"]).meta({
      description:
        "auto: seen is recorded on opening or viewing; manual: a Seen button; off (#171)",
    }),
    reactions: z.array(z.string()).meta({
      description: "The team's quick set of reaction emoji; empty when reactions are off",
    }),
    deadline: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: "The team's standup deadline, HH:MM in its time zone (#183)" }),
    timeZone: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: "The team's time zone, for which day a time falls on (#193)" }),
  })
  .meta({ id: "StandupConversation" });
export type StandupConversation = z.infer<typeof StandupConversationSchema>;

/** One update with its conversation (#162): for its own page. */
export const StandupEntrySchema = z
  .object({
    group: z.object({ id: z.number().int(), path: z.string(), name: z.string() }),
    me: z.object({ gitlabUserId: z.number().int() }),
    person: z.object({
      gitlabUserId: z.number().int(),
      username: z.string(),
      name: z.string(),
      avatarUrl: z.string().nullable(),
    }),
    entry: StandupSchema.nullable().meta({ description: "Null when nothing was posted that day" }),
    responses: z.array(StandupResponseSchema).meta({ description: "Oldest first" }),
    conversation: StandupConversationSchema,
    people: z
      .array(
        z.object({
          gitlabUserId: z.number().int(),
          username: z.string(),
          name: z.string(),
          avatarUrl: z
            .string()
            .nullable()
            .default(null)
            .meta({ description: "Their GitLab picture (#212)" }),
        }),
      )
      .meta({ description: "The team's people, for names and pictures" }),
    refs: z
      .object({ gitlabUrl: z.string().nullable(), projects: z.array(z.string()) })
      .meta({ description: "What #12, !34 and core#12 in the text link against" }),
    loadedAt: z.iso.datetime({ offset: true }).optional().meta({
      description: "When this was read: send it back to record you viewed what it shows (#182)",
    }),
  })
  .meta({ id: "StandupEntry" });
export type StandupEntry = z.infer<typeof StandupEntrySchema>;

/** The date and HH:MM somewhere at an instant. */
export function zonedNow(zone: string, at: Date): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** Late against a standup deadline (#183): not posted by it, or posted after it. */
export type Lateness = "late" | "posted_late" | null;

/**
 * Whether someone was late on a day they were due to post (their mark: posted, due or
 * missed), against the team's deadline (HH:MM in its time zone).
 */
export function latenessOf(input: {
  date: string;
  mark: StandupMark;
  /** When their update was first posted, if it was. */
  postedAt: string | null;
  postBy: string | null;
  timeZone: string | null;
  /** The day the deadline took effect: earlier days aren't judged. */
  from?: string | null;
  /** Whether an update posted after the deadline counts as late (#261); default yes. */
  flagPosted?: boolean;
  now: Date;
}): Lateness {
  const { date, mark, postedAt, postBy, timeZone, now } = input;
  if (!postBy || !timeZone) return null;
  if (input.from && date < input.from) return null;
  if (mark === "posted" && input.flagPosted === false) return null;
  if (mark === "posted" && postedAt) {
    const at = zonedNow(timeZone, new Date(postedAt));
    return at.date > date || (at.date === date && at.time >= postBy) ? "posted_late" : null;
  }
  if (mark !== "due" && mark !== "missed") return null;
  const here = zonedNow(timeZone, now);
  return here.date > date || (here.date === date && here.time >= postBy) ? "late" : null;
}

// ---------- Standup history (#321) ----------

const count = (description: string) => z.number().int().min(0).meta({ description });

export const StandupHistoryPersonSchema = z
  .object({
    gitlabUserId: z.number().int(),
    username: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
    expected: count(
      "Their standup days in the range, up to today, that they were working (pattern, time off, holidays), from their first standup on unless asked otherwise",
    ),
    posted: count("Standups posted on days they were expected (or any day: see `extra`)"),
    extra: count("Standups posted on days they weren't expected (a day off, not a standup day)"),
    postedLate: count("Posted after the team's deadline"),
    missed: count("Expected days, before today, with nothing posted and not marked not working"),
    notWorking: count("Days they marked themselves not working"),
    rag: z
      .object({ green: count("Green"), amber: count("Amber"), red: count("Red") })
      .meta({ description: "Their posted standups by RAG" }),
    missedDays: z.array(z.iso.date()).meta({ description: "The days counted as missed" }),
    lateDays: z.array(z.iso.date()).meta({ description: "The days posted late" }),
    firstStandup: z.iso.date().nullable().meta({
      description: "Their first standup in this team, if they've posted one",
    }),
  })
  .meta({ id: "StandupHistoryPerson" });
export type StandupHistoryPerson = z.infer<typeof StandupHistoryPersonSchema>;

export const StandupHistorySchema = z
  .object({
    group: z.object({ id: z.number().int(), path: z.string(), name: z.string() }),
    milestone: z
      .object({ id: z.string(), title: z.string() })
      .nullable()
      .meta({ description: "The sprint asked for, if one was" }),
    from: z.iso.date(),
    to: z.iso.date(),
    today: z.iso.date(),
    countedFrom: z.iso.date().nullable().meta({
      description:
        "The team's first standup in OpenRituals: earlier days aren't counted (unless `countBeforeFirst`); null before anyone has posted",
    }),
    people: z.array(StandupHistoryPersonSchema),
    entries: z
      .array(z.lazy(() => StandupSchema))
      .optional()
      .meta({ description: "With `entries=true`: the team's people's standups, oldest first" }),
    responses: z
      .array(z.lazy(() => StandupResponseSchema))
      .optional()
      .meta({ description: "With `entries=true`: replies and reactions on them, oldest first" }),
    messages: z
      .array(z.lazy(() => TeamMessageSchema))
      .optional()
      .meta({
        description: "With `entries=true`: the team conversation in the range (#323), oldest first",
      }),
  })
  .meta({ id: "StandupHistory" });
export type StandupHistory = z.infer<typeof StandupHistorySchema>;

/** The team's first standup day in OpenRituals (#321): where counting starts; null before any. */
export const teamStart = (firsts: ReadonlyMap<number, string>): string | null =>
  [...firsts.values()].sort()[0] ?? null;

/**
 * Each person's standups over a range (#321): the days they were expected (their standup days
 * they were working, each judged with that day's pattern), posted, late, missed, not working.
 * Days after today don't count, and today is never missed (it's still due). Days before
 * the team's first standup aren't counted unless `countBeforeFirst`, so a team that starts using
 * OpenRituals mid-sprint isn't marked as missing the days before; from then on everyone counts,
 * whether or not they've ever posted.
 */
export function standupHistoryOf(input: {
  people: readonly (Pick<TeamMember, "gitlabUserId" | "pattern" | "changes"> & {
    standupDays: readonly boolean[];
  })[];
  timeOff: readonly TimeOff[];
  holidays: HolidayDates;
  entries: readonly Pick<
    Standup,
    "gitlabUserId" | "date" | "notWorking" | "rag" | "postedAt" | "updatedAt"
  >[];
  from: string;
  to: string;
  today: string;
  firstStandups: ReadonlyMap<number, string>;
  countBeforeFirst?: boolean;
  deadline: {
    postBy: string | null;
    timeZone: string | null;
    from?: string | null;
    flagPosted?: boolean;
  };
  now: Date;
}): Map<number, Omit<StandupHistoryPerson, "username" | "name" | "avatarUrl" | "gitlabUserId">> {
  const last = input.to < input.today ? input.to : input.today;
  const days: string[] = [];
  for (let d = input.from; d <= last; d = addDays(d, 1)) days.push(d);
  const start = teamStart(input.firstStandups);
  const marks = standupMarks({
    people: input.people,
    timeOff: input.timeOff,
    holidays: input.holidays,
    entries: input.entries,
    days,
    today: input.today,
    standupDays: new Map(input.people.map((p) => [p.gitlabUserId, p.standupDays])),
  });
  const out = new Map<
    number,
    Omit<StandupHistoryPerson, "username" | "name" | "avatarUrl" | "gitlabUserId">
  >();
  for (const p of input.people) {
    const first = input.firstStandups.get(p.gitlabUserId) ?? null;
    const counted = (d: string) => input.countBeforeFirst || (start !== null && d >= start);
    const mine = new Map(
      input.entries.filter((e) => e.gitlabUserId === p.gitlabUserId).map((e) => [e.date, e]),
    );
    const row = {
      expected: 0,
      posted: 0,
      extra: 0,
      postedLate: 0,
      missed: 0,
      notWorking: 0,
      rag: { green: 0, amber: 0, red: 0 },
      missedDays: [] as string[],
      lateDays: [] as string[],
      firstStandup: first,
    };
    (marks.get(p.gitlabUserId) ?? []).forEach((mark, i) => {
      const date = days[i] as string;
      const e = mine.get(date);
      // What they'd have been asked for that day, posted or not.
      const due =
        p.standupDays[weekdayIndex(date)] === true &&
        dayAvailability(
          date,
          patternsOf(p),
          input.timeOff.filter((t) => t.gitlabUserId === p.gitlabUserId),
          input.holidays,
        ).available > 0;
      if (e && !e.notWorking) {
        if (due) row.expected++;
        if (due) row.posted++;
        else row.extra++;
        if (e.rag) row.rag[e.rag]++;
        // Late only on a day they were asked for one.
        if (!due) return;
        const late = latenessOf({
          date,
          mark: "posted",
          postedAt: e.postedAt ?? e.updatedAt,
          postBy: input.deadline.postBy,
          timeZone: input.deadline.timeZone,
          from: input.deadline.from ?? null,
          flagPosted: input.deadline.flagPosted ?? true,
          now: input.now,
        });
        if (late === "posted_late") {
          row.postedLate++;
          row.lateDays.push(date);
        }
        return;
      }
      if (e?.notWorking) {
        row.notWorking++;
        return;
      }
      if (!due || !counted(date)) return;
      // Today, not posted yet: still to come, not expected yet.
      if (mark === "due") return;
      row.expected++;
      if (mark === "missed") {
        row.missed++;
        row.missedDays.push(date);
      }
    });
    out.set(p.gitlabUserId, row);
  }
  return out;
}

// ---------- Importing standups (#322) ----------

const importUser = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .meta({ description: "A GitLab username in the team" });
const importKey = z.string().trim().min(1).max(100);
/** At most this many pinned messages per team (#520). */
export const MAX_PINNED = 25;

export const StandupImportReplySchema = z
  .object({
    key: importKey.optional().meta({
      description:
        "Your own name for this reply, unique within its standup, for `replyTo` and reactions' `on`; importing again with the same keys adds nothing twice",
    }),
    author: importUser,
    // As a reply posted here may be (#322 review).
    text: z.string().trim().min(1).max(STANDUP_REPLY_MAX),
    createdAt: z.iso.datetime({ offset: true }).optional().meta({
      description: "When it was written; without, the standup's time",
    }),
    replyTo: importKey.optional().meta({ description: "The `key` of the reply it answers" }),
  })
  .meta({ id: "StandupImportReply" });

export const StandupImportReactionSchema = z
  .object({
    author: importUser,
    emoji: z.string().trim().min(1).max(32).refine(isOneEmoji, "One emoji"),
    on: importKey.optional().meta({
      description: "The `key` of the reply it reacts to; without, the standup",
    }),
    createdAt: z.iso.datetime({ offset: true }).optional(),
  })
  .meta({ id: "StandupImportReaction" });

export const StandupImportItemSchema = z
  .object({
    person: importUser,
    date: z.iso.date().meta({ description: "The standup's day" }),
    postedAt: z.iso.datetime({ offset: true }).optional().meta({
      description: "When it was posted (for lateness); without, midnight UTC that day",
    }),
    milestone: z.string().min(1).max(200).nullable().default(null).meta({
      description: "Its sprint (milestone global ID)",
    }),
    tickets: z.array(z.string().min(1).max(300)).max(50).default([]),
    done: text("What got done"),
    next: text("What's next"),
    blockers: text("Blockers"),
    notes: notes(),
    rag: RagLevelSchema.nullable().default(null),
    notWorking: z.boolean().default(false),
    replies: z.array(StandupImportReplySchema).max(50).default([]),
    reactions: z.array(StandupImportReactionSchema).max(100).default([]),
  })
  // As a posted standup: a working day says how it's going.
  .refine((s) => s.notWorking || s.rag !== null, {
    message: "A RAG is needed unless it's marked not working",
    path: ["rag"],
  })
  .superRefine((s, ctx) => {
    const keys = s.replies.flatMap((r) => (r.key ? [r.key] : []));
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({
        code: "custom",
        message: "Each reply key once per standup",
        path: ["replies"],
      });
    }
    const known = new Set(keys);
    s.replies.forEach((r, i) => {
      if (r.replyTo && !known.has(r.replyTo)) {
        ctx.addIssue({
          code: "custom",
          message: `No reply with key ${r.replyTo}`,
          path: ["replies", i, "replyTo"],
        });
      }
    });
    s.reactions.forEach((x, i) => {
      if (x.on && !known.has(x.on)) {
        ctx.addIssue({
          code: "custom",
          message: `No reply with key ${x.on}`,
          path: ["reactions", i, "on"],
        });
      }
    });
  })
  .meta({ id: "StandupImportItem" });
export type StandupImportItem = z.infer<typeof StandupImportItemSchema>;

/** Longest team conversation message (#323), in characters. */
export const TEAM_MESSAGE_MAX = 10000;

/** A team conversation message to import (#323), with what it answers and its reactions. */
export const TeamMessageImportSchema = z
  .object({
    key: importKey.meta({
      description: "Your own name for it, unique in the import: importing again adds nothing twice",
    }),
    author: importUser,
    text: z.string().trim().min(1).max(TEAM_MESSAGE_MAX),
    createdAt: z.iso.datetime({ offset: true }),
    milestone: z.string().min(1).max(200).nullable().default(null),
    replyTo: importKey.optional().meta({ description: "The `key` of the message it answers" }),
    reactions: z
      .array(StandupImportReactionSchema.omit({ on: true }))
      .max(100)
      .default([]),
    pinned: z
      .object({ by: importUser, at: z.iso.datetime({ offset: true }) })
      .optional()
      .meta({
        description: `Pinned for the team (#520), by whom and when; past ${MAX_PINNED} pins, left unpinned`,
      }),
  })
  .meta({ id: "TeamMessageImport" });

export const StandupImportSchema = z
  .object({
    // At most this many a request; send more in several (each is all or nothing).
    standups: z.array(StandupImportItemSchema).max(500).default([]),
    messages: z.array(TeamMessageImportSchema).max(500).default([]).meta({
      description: "Messages to the whole team (#323), for the team conversation",
    }),
    existing: z.enum(["skip", "replace"]).default("skip").meta({
      description:
        "A standup already there for the same person and day: left alone (default), or replaced (its text, RAG and time; its replies stay)",
    }),
    dryRun: z.boolean().default(false).meta({
      description: "Say what would happen, and change nothing",
    }),
  })
  .refine((b) => b.standups.length + b.messages.length > 0, "Nothing to import")
  .superRefine((b, ctx) => {
    const keys = b.messages.map((m) => m.key);
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: "custom", message: "Each message key once", path: ["messages"] });
    }
    const known = new Set(keys);
    b.messages.forEach((m, i) => {
      if (m.replyTo && !known.has(m.replyTo)) {
        ctx.addIssue({
          code: "custom",
          message: `No message with key ${m.replyTo}`,
          path: ["messages", i, "replyTo"],
        });
      }
    });
  })
  .meta({ id: "StandupImport" });
export type StandupImport = z.infer<typeof StandupImportSchema>;

export const StandupImportResultSchema = z
  .object({
    dryRun: z.boolean(),
    imported: z.number().int().meta({ description: "Standups added" }),
    replaced: z.number().int().meta({ description: "Standups replaced" }),
    skipped: z
      .array(
        z.object({
          person: z.string(),
          date: z.iso.date(),
          reason: z.enum(["exists", "not_in_team", "duplicate"]),
        }),
      )
      .meta({ description: "Standups not imported, and why" }),
    replies: z
      .number()
      .int()
      .meta({ description: "Replies added, not counting ones already there" }),
    reactions: z
      .number()
      .int()
      .meta({ description: "Reactions added, not counting ones already there" }),
    messages: z.number().int().default(0).meta({
      description: "Team conversation messages added (#323), not counting ones already there",
    }),
    left: z.number().int().meta({
      description:
        "Replies and reactions left out: by someone not in the team, or on a reply that was left out",
    }),
    unknownPeople: z.array(z.string()).meta({
      description: "Usernames not in the team (their standups, replies or reactions were left out)",
    }),
  })
  .meta({ id: "StandupImportResult" });
export type StandupImportResult = z.infer<typeof StandupImportResultSchema>;

// ---------- Team conversation (#323) ----------

export const TeamMessageSchema = z
  .object({
    id: z.string(),
    author: z.number().int().meta({ description: "Who wrote it (GitLab user ID)" }),
    milestone: z.string().nullable().meta({ description: "The sprint it was written in" }),
    text: z.string().meta({ description: "Markdown" }),
    replyTo: z.string().nullable().meta({
      description:
        "The first message of the thread it answers in; null for one to the team. `quotes` says exactly which it answers",
    }),
    quotes: z.string().nullable().default(null).meta({
      description:
        "Exactly which message it answers, which may itself be an answer; null when it answers none. Kept when that one is deleted: then no message has this ID",
    }),
    reactions: z
      .array(z.object({ emoji: z.string(), authors: z.array(z.number().int()) }))
      .meta({ description: "Emoji reactions, each with who reacted" }),
    createdAt: z.iso.datetime({ offset: true }),
    editedAt: z.iso.datetime({ offset: true }).nullable(),
    pinned: z
      .object({
        by: z.number().int().meta({ description: "Who pinned it (GitLab user ID)" }),
        at: z.iso.datetime({ offset: true }),
      })
      .nullable()
      .default(null)
      .meta({ description: "Pinned for the whole team (#520); null when not" }),
  })
  .meta({ id: "TeamMessage" });

export type TeamMessage = z.infer<typeof TeamMessageSchema>;

export const TeamConversationSchema = z
  .object({
    group: z.object({ id: z.number().int(), path: z.string(), name: z.string() }),
    milestone: z.string().nullable().meta({
      description:
        "The sprint asked for, or the one the message asked for was written in; null for every message",
    }),
    messages: z.array(TeamMessageSchema).meta({ description: "Oldest first" }),
    quoted: z.array(TeamMessageSchema).default([]).meta({
      description: "With `by=message`: the messages answered by these that aren't among them",
    }),
    start: z.string().nullable().default(null).meta({
      description:
        "Where this page starts (#538): `before` it for the ones before, `from` it to read the page again",
    }),
    hasOlder: z.boolean().default(false).meta({ description: "Whether there are messages before" }),
    pinned: z.array(TeamMessageSchema).default([]).meta({
      description: "The team's pinned messages (#520), whatever the sprint; newest pin first",
    }),
    canPin: z.boolean().default(false).meta({
      description: "Whether you may pin and unpin, by the team's setting",
    }),
    people: z
      .array(
        z.object({
          gitlabUserId: z.number().int(),
          username: z.string(),
          name: z.string(),
          avatarUrl: z.string().nullable(),
        }),
      )
      .meta({ description: "Everyone who wrote or reacted, for names and pictures" }),
    reactions: z.array(z.string()).meta({ description: "The team's reaction emoji" }),
  })
  .meta({ id: "TeamConversation" });
export type TeamConversation = z.infer<typeof TeamConversationSchema>;

export const TeamMessageInputSchema = z
  .object({
    text: z
      .string()
      .trim()
      .min(1)
      .max(TEAM_MESSAGE_MAX)
      .meta({ description: "Markdown; @username mentions notify" }),
    milestone: z.string().min(1).max(200).nullable().default(null).meta({
      description: "The sprint it's written in",
    }),
    replyTo: z.uuid().toLowerCase().nullable().default(null).meta({
      description:
        "The message it answers. Threads have one level: an answer to an answer is in the first's thread, and `quotes` keeps which it answers",
    }),
  })
  .meta({ id: "TeamMessageInput" });
export type TeamMessageInput = z.infer<typeof TeamMessageInputSchema>;

export const TeamMessageEditSchema = z
  .object({ text: z.string().trim().min(1).max(TEAM_MESSAGE_MAX) })
  .meta({ id: "TeamMessageEdit" });

export const TeamReactionInputSchema = z
  .object({
    emoji: z.string().trim().min(1).max(32).refine(isOneEmoji, "One emoji"),
    on: z.boolean().default(true).meta({ description: "True to react, false to take it back" }),
  })
  .meta({ id: "TeamReactionInput" });

/** What a standup draft holds (#440): what's written, not yet posted, so nothing is required. */
export const StandupDraftInputSchema = z
  .object({
    tickets: z.array(z.string().min(1).max(300)).max(50).default([]),
    doneTickets: z.array(z.string().min(1).max(300)).max(50).nullable().default(null),
    nextTickets: z.array(z.string().min(1).max(300)).max(50).nullable().default(null),
    // Kept with the draft (#491 review), so a part marked not on a ticket stays marked.
    noTicket: z
      .array(z.enum(["done", "next"]))
      .max(2)
      .default([]),
    done: text("What got done, so far"),
    next: text("What's next, so far"),
    blockers: text("What's in the way, so far"),
    notes: notes(),
    rag: RagLevelSchema.nullable().default(null),
  })
  .meta({ id: "StandupDraftInput" });
export type StandupDraftInput = z.infer<typeof StandupDraftInputSchema>;

/** Your saved draft for a day (#440), or null when there's none. */
export const StandupDraftSchema = z
  .object({
    draft: StandupDraftInputSchema.extend({
      savedAt: z.iso.datetime({ offset: true }),
    }).nullable(),
  })
  .meta({ id: "StandupDraft" });
export type StandupDraft = z.infer<typeof StandupDraftSchema>;

/** A standup's parts that name tickets (#491): what got done, and what's next. */
export type StandupPart = "done" | "next";

/**
 * The parts that name no ticket and aren't marked as not on one (#491), for a team that asks
 * for tickets. A part names one when a ticket is tagged for it; with no tags said (older
 * clients), any ticket picked counts.
 */
export function partsWithoutTicket(s: {
  tickets: readonly string[];
  doneTickets?: readonly string[] | null | undefined;
  nextTickets?: readonly string[] | null | undefined;
  noTicket?: readonly StandupPart[] | undefined;
}): StandupPart[] {
  const has = (tags: readonly string[] | null | undefined) =>
    (tags == null ? s.tickets : tags).length > 0;
  const out: StandupPart[] = [];
  if (!has(s.doneTickets) && !s.noTicket?.includes("done")) out.push("done");
  if (!has(s.nextTickets) && !s.noTicket?.includes("next")) out.push("next");
  return out;
}

/**
 * The parts kept as not on a ticket (#491 review): only those that name none, so an update
 * never shows "Not on a ticket" beside a ticket tagged for that part.
 */
export function noTicketParts(s: Parameters<typeof partsWithoutTicket>[0]): StandupPart[] {
  const has = (tags: readonly string[] | null | undefined) =>
    (tags == null ? s.tickets : tags).length > 0;
  return (["done", "next"] as const).filter(
    (p) => s.noTicket?.includes(p) && !has(p === "done" ? s.doneTickets : s.nextTickets),
  );
}

/** What a team that asks for tickets says when a part names none (#491). */
export function missingTicketsMessage(parts: readonly StandupPart[]): string {
  const name = (p: StandupPart) => (p === "done" ? "what got done" : "what's next");
  const which = parts.map(name).join(" and ");
  return `Pick the ticket for ${which}, or post ${parts.length > 1 ? "them" : "it"} as not on a ticket`;
}
