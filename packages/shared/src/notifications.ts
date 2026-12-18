import { z } from "zod";
import { mentionsIn } from "./refs.js";

/**
 * Notifications about standup conversations (#173): someone replied to, offered help on or
 * reacted to your update (or reacted to your reply), replied in a conversation you're in, or
 * @mentioned you.
 */
export const NOTIFICATION_KINDS = [
  "reply",
  "help",
  "reaction",
  "thread_reply",
  "mention",
  // Someone answered your comment in a conversation (#206).
  "comment_reply",
  // A standup deadline passed (#183): yours isn't posted, or (for leads) whose aren't.
  "late",
  "team_late",
  // The team conversation (#323): you were mentioned, or someone answered your message.
  "team_mention",
  "team_reply",
  // Remind me (#518): something you asked to come back to; from OpenRituals, with its text.
  "reminder",
] as const;
export const NotificationKindSchema = z.enum(NOTIFICATION_KINDS).meta({ id: "NotificationKind" });
export type NotificationKind = z.infer<typeof NotificationKindSchema>;

export const NotificationSchema = z
  .object({
    id: z.string(),
    kind: NotificationKindSchema,
    group: z.string().meta({ description: "The team's group path" }),
    actor: z.object({
      gitlabUserId: z.number().int(),
      name: z.string(),
      avatarUrl: z
        .string()
        .nullable()
        .default(null)
        .meta({ description: "Their GitLab picture when it was made (#212)" }),
    }),
    update: z
      .object({
        gitlabUserId: z.number().int(),
        username: z.string(),
        name: z.string(),
        date: z.iso.date(),
      })
      .meta({ description: "The standup update it's about" }),
    message: z.string().nullable().default(null).meta({
      description:
        "The team conversation message it's about (#323); `update` then names its author and day",
    }),
    onReply: z.boolean().meta({ description: "A reaction to your reply, not to your update" }),
    inReply: z.boolean().meta({ description: "A mention in a reply, not in the update itself" }),
    text: z.string().meta({ description: "The reply (shortened) or the emoji; empty for help" }),
    createdAt: z.iso.datetime({ offset: true }),
    read: z.boolean(),
  })
  .meta({ id: "Notification" });
export type Notification = z.infer<typeof NotificationSchema>;

export const NotificationsSchema = z
  .object({
    notifications: z.array(NotificationSchema).meta({ description: "Newest first" }),
    unread: z.number().int().meta({ description: "How many are unread, in all" }),
    next: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: "Cursor for older ones (#207); null when there are no more" }),
  })
  .meta({ id: "Notifications" });
export type Notifications = z.infer<typeof NotificationsSchema>;

export const NotificationsReadSchema = z
  .object({
    ids: z.array(z.uuid().toLowerCase()).max(200).optional(),
    all: z.literal(true).optional(),
    upTo: z.iso.datetime({ offset: true }).optional().meta({
      description:
        "Everything up to and including this time (the newest one you've seen), so ones arriving after aren't read unseen (#554)",
    }),
    update: z
      .object({ group: z.string().min(1), gitlabUserId: z.number().int(), date: z.iso.date() })
      .optional()
      .meta({ description: "Everything about one update, as when its page is opened" }),
  })
  .refine((r) => [r.ids, r.all, r.upTo, r.update].filter((x) => x !== undefined).length === 1, {
    message: "Say which: ids, all, upTo or update",
  })
  .meta({ id: "NotificationsRead" });
export type NotificationsRead = z.input<typeof NotificationsReadSchema>;

/** Notifications to make unread again (#549), to come back to them. */
export const NotificationsUnreadSchema = z
  .object({ ids: z.array(z.uuid().toLowerCase()).min(1).max(200) })
  .meta({ id: "NotificationsUnread" });
export type NotificationsUnread = z.input<typeof NotificationsUnreadSchema>;

/** How long a reply's text is kept in its notification. */
export const NOTIFICATION_TEXT = 200;

/** Text cut to a length in characters, never inside an emoji's surrogate pair. */
export const clip = (text: string, n = NOTIFICATION_TEXT) =>
  text.length <= n ? text : Array.from(text).slice(0, n).join("");

/**
 * Who hears about a new response, and as what: one notification each, the most specific
 * winning (a mention over a reply to your update over a reply in a conversation you're in).
 * Never the person who did it, and only the team's people.
 */
export function notificationRecipients(input: {
  kind: "reply" | "help" | "reaction" | "seen";
  author: number;
  owner: number;
  text: string;
  /** For a reaction on a reply: that reply's author. */
  replyAuthor?: number | null;
  /** For a reply to a comment (#206): that comment's author. */
  answeredAuthor?: number | null;
  /** Others who replied on this update before. */
  earlierRepliers: readonly number[];
  people: readonly { gitlabUserId: number; username: string }[];
}): Map<number, NotificationKind> {
  const out = new Map<number, NotificationKind>();
  const isPerson = new Set(input.people.map((p) => p.gitlabUserId));
  const give = (who: number, kind: NotificationKind) => {
    if (who === input.author || !isPerson.has(who) || out.has(who)) return;
    out.set(who, kind);
  };
  if (input.kind === "reply") {
    const byName = new Map(input.people.map((p) => [p.username, p.gitlabUserId]));
    for (const u of mentionsIn(
      input.text,
      input.people.map((p) => p.username),
    )) {
      const id = byName.get(u);
      if (id !== undefined) give(id, "mention");
    }
    // Answering someone's comment tells them so, over "replied to your update".
    if (input.answeredAuthor != null) give(input.answeredAuthor, "comment_reply");
    give(input.owner, "reply");
    for (const r of input.earlierRepliers) give(r, "thread_reply");
  } else if (input.kind === "help") {
    give(input.owner, "help");
  } else if (input.kind === "reaction") {
    give(input.replyAuthor ?? input.owner, "reaction");
  }
  return out;
}

/** People @mentioned in an update, other than its author: each told once that day. */
export function updateMentions(
  fields: readonly string[],
  author: number,
  people: readonly { gitlabUserId: number; username: string }[],
): { gitlabUserId: number; text: string }[] {
  const out: { gitlabUserId: number; text: string }[] = [];
  for (const p of people) {
    if (p.gitlabUserId === author) continue;
    const where = fields.find((f) => mentionsIn(f, [p.username]).length > 0);
    if (where) out.push({ gitlabUserId: p.gitlabUserId, text: clip(where) });
  }
  return out;
}

/** Notices from OpenRituals itself (#183), not from a person. */
export const fromOpenRituals = (n: Notification) => n.kind === "late" || n.kind === "team_late";

/** Written by OpenRituals (a late notice, a reminder, #518): "OpenRituals: …", not a person. */
export const byOpenRituals = (n: Notification) => fromOpenRituals(n) || n.kind === "reminder";

/** What happened, as a sentence (without the actor, who comes first in bold). */
export function notificationSentence(n: Notification, me: number): string {
  const whose = n.update.gitlabUserId === me ? "your update" : `${n.update.name}'s update`;
  switch (n.kind) {
    case "reply":
      return "replied to your update";
    case "help":
      return "offered to help with your update";
    case "reaction":
      return `reacted ${n.text} to ${n.onReply ? `your reply on ${whose}` : "your update"}`;
    case "thread_reply":
      return `replied on ${whose}`;
    case "comment_reply":
      return `replied to your comment on ${whose}`;
    case "mention":
      return n.inReply ? `mentioned you in a reply on ${whose}` : `mentioned you in ${whose}`;
    // From OpenRituals itself, at the team's deadline (#183).
    case "late":
      return `your standup isn't posted yet (${n.text.toLowerCase()})`;
    case "team_late":
      return `not posted yet: ${n.text}`;
    case "team_mention":
      return "mentioned you in the team conversation";
    case "team_reply":
      return "replied to your message in the team conversation";
    case "reminder":
      return n.message
        ? "a reminder about a message in the team conversation"
        : n.onReply
          ? `a reminder about a reply on ${whose}`
          : `a reminder about ${whose}`;
  }
}

/**
 * Where a notification leads (#173): the update's page, or for a late notice, Today (to post)
 * or the team's standups.
 */
export function notificationUrl(
  n: Pick<Notification, "kind" | "group" | "update"> & { message?: string | null },
): string {
  const group = encodeURIComponent(n.group);
  if (n.kind === "late") return `/today?group=${group}`;
  if (n.kind === "team_late") return `/rituals/standup?group=${group}`;
  // The team conversation, at the message (#323).
  if (n.message) return `/rituals/standup?group=${group}&message=${n.message}`;
  return `/rituals/standup/update?group=${group}&person=${encodeURIComponent(n.update.username)}&date=${n.update.date}`;
}
