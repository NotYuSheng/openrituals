import { z } from "zod";

/** At most this many upcoming reminders per person (#518). */
export const MAX_REMINDERS = 50;

/** How far ahead a reminder may be set. */
export const REMINDER_MAX_DAYS = 366;

/** How much of an item's text a reminder keeps, to say what it's about. */
export const REMINDER_EXCERPT = 140;

/** What a reminder is about (#518): a standup update, a reply or comment on one, or a message. */
export const ReminderItemSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("update"),
      username: z.string().min(1).max(255).meta({ description: "Whose update" }),
      date: z.iso.date().meta({ description: "Its day" }),
    }),
    z.object({
      kind: z.literal("response"),
      id: z.uuid().meta({ description: "The reply or comment" }),
    }),
    z.object({
      kind: z.literal("message"),
      id: z.uuid().meta({ description: "The team conversation message or answer" }),
    }),
  ])
  .meta({ id: "ReminderItem" });
export type ReminderItem = z.infer<typeof ReminderItemSchema>;

/** Setting a reminder (#518). */
export const ReminderInputSchema = z
  .object({
    item: ReminderItemSchema,
    dueAt: z.iso.datetime({ offset: true }).meta({ description: "When to be reminded" }),
  })
  .meta({ id: "ReminderInput" });
export type ReminderInput = z.infer<typeof ReminderInputSchema>;

/** A reminder someone set (#518), until it's due. */
export const ReminderSchema = z
  .object({
    id: z.string(),
    group: z.string().meta({ description: "The team's group path" }),
    dueAt: z.iso.datetime({ offset: true }),
    kind: z.enum(["update", "response", "message"]),
    owner: z.object({ username: z.string(), name: z.string() }).meta({
      description: "Whose update it's about (for a message, its author)",
    }),
    date: z.iso
      .date()
      .meta({ description: "The update's day (for a message, the day it was written)" }),
    responseId: z.string().nullable(),
    messageId: z.string().nullable(),
    excerpt: z.string().meta({ description: "The start of the item's text when it was set" }),
    url: z.string().meta({ description: "Where the item is, in the app" }),
    createdAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "Reminder" });
export type Reminder = z.infer<typeof ReminderSchema>;

/** Someone's upcoming reminders, soonest first. */
export const RemindersSchema = z
  .object({ reminders: z.array(ReminderSchema) })
  .meta({ id: "Reminders" });
export type Reminders = z.infer<typeof RemindersSchema>;

/** The start of a text, plain and on one line, to say what a reminder is about. */
export function reminderExcerpt(text: string): string {
  // Only the start is kept, so only the start is read (#519 review): bounded work.
  const plain = text
    .slice(0, 1000)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    // Markdown's marks only (#519 review): core#12 and retry_backoff stay as written.
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,!?:;]|$)/gm, "$1$2")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  // By code point, counted and cut alike: an emoji is never split or miscounted.
  const chars = Array.from(plain);
  return chars.length > REMINDER_EXCERPT
    ? `${chars
        .slice(0, REMINDER_EXCERPT - 1)
        .join("")
        .trimEnd()}…`
    : plain;
}

/** Whether a reminder is about this item, in this team (#519 review: the same person and day can be in two). */
export function reminderFor(r: Reminder, group: string, item: ReminderItem): boolean {
  if (r.group.toLowerCase() !== group.toLowerCase()) return false;
  if (item.kind === "response") return r.responseId === item.id;
  if (item.kind === "message") return r.messageId === item.id;
  return (
    r.kind === "update" &&
    r.owner.username.toLowerCase() === item.username.toLowerCase() &&
    r.date === item.date
  );
}

/** At 09:00 local time on a day; that day counted from `now` (0 today, 1 tomorrow). */
function morning(now: Date, days: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(9, 0, 0, 0);
  return d;
}

/**
 * The times offered (#518), in the person's own time: in 1 hour, in 3 hours, tomorrow at 09:00,
 * and next Monday at 09:00 (a week on, from a Monday).
 */
export function reminderPresets(now: Date): { label: string; at: Date }[] {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  return [
    { label: "In 1 hour", at: new Date(now.getTime() + 3_600_000) },
    { label: "In 3 hours", at: new Date(now.getTime() + 3 * 3_600_000) },
    { label: "Tomorrow morning", at: morning(now, 1) },
    { label: "Next Monday morning", at: morning(now, toMonday) },
  ];
}
