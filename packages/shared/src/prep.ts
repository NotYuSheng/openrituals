import { z } from "zod";
import { addDays, weekdayIndex } from "./availability.js";

/**
 * Getting ready for the next ritual (#204): a checklist on Today in the days before the next
 * retro or sprint session, ticked per person per sprint. The defaults follow common practice
 * for the end of a sprint: prep is done on your own beforehand, so the session itself is short.
 */
export const PREP_LINKS = ["tickets", "retro", "availability", "planning", "session"] as const;
export const PrepLinkSchema = z.enum(PREP_LINKS).meta({ id: "PrepLink" });
export type PrepLink = z.infer<typeof PrepLinkSchema>;

export const PrepItemSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
      .meta({ description: "Stable ID; ticks are kept against it", example: "retro-notes" }),
    text: z.string().trim().min(1).max(200),
    who: z
      .enum(["everyone", "leads"])
      .meta({ description: "Who it's for: everyone, or the team's leads only" }),
    link: PrepLinkSchema.nullable().meta({
      description: "Where it's done in OpenRituals, if anywhere",
    }),
  })
  .meta({ id: "PrepItem" });
export type PrepItem = z.infer<typeof PrepItemSchema>;

export const DEFAULT_PREP_ITEMS: PrepItem[] = [
  {
    id: "ticket-status",
    text: "Bring each of your tickets' status up to date (dropped work is closed with a comment, never marked done)",
    who: "everyone",
    link: "tickets",
  },
  {
    id: "retro-notes",
    text: "Write your retro notes: what went well, what went badly, what we can do better",
    who: "everyone",
    link: "retro",
  },
  {
    id: "retro-actions",
    text: "Check the actions you took on at the last retro are done",
    who: "everyone",
    link: "retro",
  },
  {
    id: "demo-ready",
    text: "Be ready to show your finished tickets against their acceptance criteria, and what's left and why",
    who: "everyone",
    link: "tickets",
  },
  {
    id: "next-estimates",
    text: "Comment on and roughly estimate your tickets for the next sprint",
    who: "everyone",
    link: "planning",
  },
  {
    id: "time-off",
    text: "Add your time off and part-time days for the next sprint",
    who: "everyone",
    link: "availability",
  },
  {
    id: "backlog-ready",
    text: "Refine the backlog: next sprint's tickets have acceptance criteria, an estimate and a priority",
    who: "leads",
    link: "planning",
  },
  {
    id: "goal-draft",
    text: "Draft the next sprint goal",
    who: "leads",
    link: "planning",
  },
  {
    id: "stakeholders",
    text: "Invite stakeholders to the review, or plan a written summary for them",
    who: "leads",
    link: null,
  },
];

const prepField = {
  daysBefore: z.number().int().min(0).max(10).meta({
    description: "Working days before the next retro or sprint session that the checklist shows",
  }),
  items: z
    .array(PrepItemSchema)
    .max(20)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length, {
      message: "Each item needs its own ID",
    })
    .meta({ description: "The checklist, in order; empty turns it off" }),
};
export const PrepSettingsSchema = z
  .object({
    daysBefore: prepField.daysBefore.default(2),
    items: prepField.items.default(DEFAULT_PREP_ITEMS),
  })
  .meta({ id: "PrepSettings" });
export type PrepSettings = z.infer<typeof PrepSettingsSchema>;
export const DEFAULT_PREP: PrepSettings = PrepSettingsSchema.parse({});
export const PrepSettingsChangeSchema = z.strictObject(prepField).partial();

/** A date `n` working days (Monday to Friday) before `date`; `date` itself for 0. */
export function workingDaysBefore(date: string, n: number): string {
  let d = date;
  for (let left = n; left > 0; ) {
    d = addDays(d, -1);
    if (weekdayIndex(d) < 5) left--;
  }
  return d;
}

export const PrepSchema = z
  .object({
    ritual: z
      .object({
        kind: z.enum(["retro", "session"]),
        name: z.string().meta({ example: "Retro" }),
        date: z.iso.date(),
        milestone: z.object({ id: z.string(), title: z.string() }),
      })
      .nullable()
      .meta({ description: "The next retro or sprint session; null when none is planned" }),
    from: z.iso
      .date()
      .nullable()
      .meta({ description: "The first day the checklist shows (daysBefore working days before)" }),
    shown: z.boolean().meta({ description: "Whether it shows today" }),
    items: z
      .array(PrepItemSchema.extend({ done: z.boolean() }))
      .meta({ description: "Your items (leads' items only for leads), with what you've ticked" }),
  })
  .meta({ id: "Prep" });
export type Prep = z.infer<typeof PrepSchema>;

export const PrepTickSchema = z
  .object({
    milestone: z.string().min(1).meta({ description: "The sprint (milestone ID) it's for" }),
    item: z.string().min(1).max(40),
    done: z.boolean(),
  })
  .meta({ id: "PrepTick" });
