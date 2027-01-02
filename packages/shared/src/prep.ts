import { z } from "zod";
import {
  addDays,
  DEFAULT_PATTERN,
  dayAvailability,
  type HolidayDates,
  type Patterns,
  patternOn,
  type TimeOffLike,
  weekdayIndex,
} from "./availability.js";

/**
 * Getting ready for the next ritual (#204): a checklist on Today in the days before the next
 * retro or sprint session, ticked per person per sprint. The defaults follow common practice
 * for the end of a sprint: prep is done on your own beforehand, so the session itself is short.
 */
export const PREP_LINKS = ["tickets", "retro", "availability", "planning", "session"] as const;
export const PrepLinkSchema = z.enum(PREP_LINKS).meta({ id: "PrepLink" });
export type PrepLink = z.infer<typeof PrepLinkSchema>;

/** Who a checklist item is for (#298). */
export const PREP_WHO = ["everyone", "leads", "product_owner", "facilitator"] as const;
export type PrepWho = (typeof PREP_WHO)[number];
export const PREP_WHO_NAMES: Record<PrepWho, string> = {
  everyone: "Everyone",
  leads: "Leads",
  product_owner: "Product owner",
  facilitator: "Facilitator",
};

/** Whether an item is for someone with these roles (`lead`: a GitLab Maintainer or Owner). */
export const prepItemFor = (
  who: PrepWho,
  me: { lead: boolean; roles: readonly string[] },
): boolean => who === "everyone" || (who === "leads" ? me.lead : me.roles.includes(who));

export const PrepItemSchema = z
  .object({
    id: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
      .meta({ description: "Stable ID; ticks are kept against it", example: "retro-notes" }),
    text: z.string().trim().min(1).max(200),
    who: z.enum(PREP_WHO).meta({
      description:
        "Who it's for: everyone; the team's leads (GitLab Maintainers and Owners); or the people with that OpenRituals role (#298)",
    }),
    link: PrepLinkSchema.nullable().meta({
      description: "Where it's done in OpenRituals, if anywhere",
    }),
    part: z
      .enum(["review", "retro", "refine", "plan"])
      .nullable()
      .default(null)
      .meta({ description: "Which part of the sprint session it prepares (#235)" }),
  })
  .meta({ id: "PrepItem" });
export type PrepItem = z.infer<typeof PrepItemSchema>;

const item = (
  id: string,
  part: PrepItem["part"],
  who: PrepItem["who"],
  text: string,
  link: PrepItem["link"] = null,
): PrepItem => ({ id, part, who, text, link });

/**
 * What to do on your own before the sprint session (#235), by the part it prepares. Anything
 * that can be done alone is done beforehand, so the session itself is about an hour and a half
 * by default (#357).
 */
export const DEFAULT_PREP_ITEMS: PrepItem[] = [
  item(
    "ticket-status",
    "review",
    "everyone",
    "Bring your tickets' status up to date: done means merged; dropped work is closed with a comment, never done. Log your time",
    "tickets",
  ),
  item(
    "demo-ready",
    "review",
    "everyone",
    "For your done tickets: tick the acceptance criteria, deploy where they'll be shown, and note any deviation from the requirements on the ticket",
    "tickets",
  ),
  item(
    "incomplete",
    "review",
    "everyone",
    "For your unfinished tickets: recommend on the Review what happens to each (move it on, back to the backlog, or close it), and why",
    "tickets",
  ),
  item(
    "retro-notes",
    "retro",
    "everyone",
    "Write your retro notes: what went well, what went badly, what we can do better",
    "retro",
  ),
  item(
    "retro-actions",
    "retro",
    "everyone",
    "Did the actions from the last retro get done? The team goes through them together at the start of the retro, so say how each one went",
    "retro",
  ),
  item(
    "backlog-order",
    "refine",
    "product_owner",
    "Put the likely tickets for the next sprint in order, first: what matters most at the top, so the team knows what to refine",
    "planning",
  ),
  item(
    "tech-tickets",
    "refine",
    "everyone",
    "Add the technical tickets you know the next sprint needs (follow-ups, tech debt, a spike's next step)",
    "planning",
  ),
  item(
    "next-estimates",
    "refine",
    "everyone",
    "Get your tickets for the next sprint ready by the team's checks (an estimate is yours to give); flag the unclear ones",
    "planning",
  ),
  item(
    "time-off",
    "plan",
    "everyone",
    "Update your availability for the next sprint: leave, part-time days, events",
    "availability",
  ),
  item(
    "review-prep",
    "review",
    "product_owner",
    "Prepare the review: delivery numbers and the impact on the roadmap; invite stakeholders, or plan a written summary for them",
    "session",
  ),
  item(
    "backlog-ready",
    "refine",
    "product_owner",
    "Refine the backlog: the proposed tickets have background, acceptance criteria and a priority, in order, with flagged items in",
    "planning",
  ),
  item(
    "goal-draft",
    "plan",
    "product_owner",
    "Draft a sprint goal for the next sprint (a draft: Planning sets it), checked against the product goal; look over capacity",
    "planning",
  ),
];

const prepField = {
  daysBefore: z.number().int().min(0).max(10).meta({
    description:
      "How many of each person's own working days before the next retro or sprint session the checklist shows (#579): their working pattern, time off and public holidays count",
  }),
  items: z
    .array(PrepItemSchema)
    .max(20)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length, {
      message: "Each item needs its own ID",
    })
    .meta({ description: "The checklist, in order; empty turns it off" }),
  offered: z.array(z.string().min(1).max(40)).max(50).meta({
    description:
      "Built-in items this team has been given (#297): a newer built-in is added to a saved checklist once, and stays gone if the team removes it",
  }),
};
export const PrepSettingsSchema = z
  .object({
    daysBefore: prepField.daysBefore.default(2),
    items: prepField.items.default(DEFAULT_PREP_ITEMS),
    offered: prepField.offered.default(DEFAULT_PREP_ITEMS.map((i) => i.id)),
  })
  .meta({ id: "PrepSettings" });
export type PrepSettings = z.infer<typeof PrepSettingsSchema>;
export const DEFAULT_PREP: PrepSettings = PrepSettingsSchema.parse({});
export const PrepSettingsChangeSchema = z.strictObject(prepField).partial();

/** How far back someone's own working days are looked for. */
export const PREP_LOOKBACK_DAYS = 92;

/**
 * The first day someone sees the checklist (#579): `n` of their own working days before `date`,
 * by their pattern, less time off and public holidays, a part day counting as one; and any days
 * off right before that, so looking in on one shows it too. So someone away just before the
 * session sees it before they go. Someone with no working days set has weekdays counted;
 * someone away for all of the lookback, plain weekdays.
 */
export function ownWorkingDaysBefore(
  date: string,
  n: number,
  pattern: Patterns,
  timeOff: readonly TimeOffLike[],
  holidays: HolidayDates,
  /** Count the days off right before the first one too. */
  withDaysOff = true,
): string {
  if (n <= 0) return date;
  const works = (d: string) => {
    const usual = patternOn(pattern, d);
    const days = usual.some((x) => x > 0) ? usual : DEFAULT_PATTERN;
    return dayAvailability(d, days, timeOff, holidays).available > 0;
  };
  let first: string | null = null;
  let left = n;
  for (let i = 1; i <= PREP_LOOKBACK_DAYS; i++) {
    const d = addDays(date, -i);
    if (works(d)) {
      if (left === 0) break;
      left--;
      first = d;
    } else if (left === 0 && withDaysOff) first = d;
  }
  return left === 0 && first ? first : workingDaysBefore(date, n);
}

/** A date `n` working days (Monday to Friday) before `date`; `date` itself for 0. */
export function workingDaysBefore(date: string, n: number): string {
  let d = date;
  for (let left = n; left > 0; ) {
    d = addDays(d, -1);
    if (weekdayIndex(d) < 5) left--;
  }
  return d;
}

/** How one of the last retro's actions went, as someone says before the next retro (#594). */
export const ACTION_ANSWERS = ["done", "partly", "not_done", "not_sure"] as const;
export type ActionAnswer = (typeof ACTION_ANSWERS)[number];
export const ACTION_ANSWER_NAMES: Record<ActionAnswer, string> = {
  done: "Done",
  partly: "Partly",
  not_done: "Not done",
  not_sure: "Not sure",
};

/** The card one of the last retro's actions was agreed on (#597). */
export const ActionCardSchema = z
  .object({
    column: z.enum(["keep", "change", "try"]),
    text: z.string().meta({ description: "The whole card, as written (Markdown)" }),
    author: z.string().nullable().meta({
      description: "Who wrote it; null when it was written anonymously",
      example: "Sam",
    }),
  })
  .meta({ id: "ActionCard" });
export type ActionCard = z.infer<typeof ActionCardSchema>;

export const LastActionSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    owner: z
      .object({ username: z.string(), name: z.string() })
      .nullable()
      .meta({ description: "Whose it is; null for the whole team's" }),
    mine: z.boolean().meta({ description: "You own it" }),
    card: ActionCardSchema.nullable().default(null).meta({
      description:
        "The card it was agreed on (#597): for one carried over, the card it first came from",
    }),
    issue: z
      .object({
        ref: z.string(),
        url: z.string(),
        state: z
          .enum(["open", "closed"])
          .nullable()
          .meta({ description: "null when it couldn't be read" }),
      })
      .nullable(),
    carriedOverFrom: z.string().nullable().meta({
      description: "The sprint whose retro it was carried over from, if it was",
      example: "Sprint 1",
    }),
    answer: z.enum(ACTION_ANSWERS).nullable().meta({ description: "Yours, if you've answered" }),
    note: z.string().meta({ description: "Yours" }),
  })
  .meta({ id: "LastAction" });
export type LastAction = z.infer<typeof LastActionSchema>;

/** Your answer on one of the last retro's actions (#594), shown by name at the retro. */
export const ActionAnswerChangeSchema = z
  .object({
    milestone: z.string().min(1).meta({ description: "The sprint (milestone ID) in hand" }),
    answer: z.enum(ACTION_ANSWERS).nullable().meta({ description: "null takes it back" }),
    note: z.string().trim().max(500).default(""),
  })
  .meta({ id: "ActionAnswerChange" });

/**
 * What an item's check found (#254), from the sprint's data, read as the person: done (nothing
 * left), todo (what's left, listed), or info (listed, but only the person can say it's done).
 */
export const PrepCheckSchema = z
  .object({
    state: z.enum(["done", "todo", "info"]),
    summary: z.string().meta({ example: "2 tickets to bring up to date" }),
    items: z
      .array(
        z.object({
          ref: z.string(),
          title: z.string(),
          url: z.string(),
          why: z.string().meta({ example: "past its due date" }),
        }),
      )
      .meta({ description: "What's left, linked" }),
    actions: z.array(LastActionSchema).optional().meta({
      description: "On `retro-actions` (#594): the last retro's actions, to say how each went",
    }),
  })
  .meta({ id: "PrepCheck" });
export type PrepCheck = z.infer<typeof PrepCheckSchema>;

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
    from: z.iso.date().nullable().meta({
      description:
        "The first day the checklist shows you: daysBefore of your own working days before, and any days off right before those (#579)",
    }),
    shown: z.boolean().meta({ description: "Whether it shows today" }),
    lastDay: z.iso.date().nullable().default(null).meta({
      description:
        "Your last working day before it (#581): from then, Today warns you about what's left",
    }),
    readyAt: z.iso.datetime({ offset: true }).nullable().default(null).meta({
      description: "When you said you're ready for it (#434); null when you haven't",
    }),
    items: z
      .array(
        PrepItemSchema.extend({
          done: z.boolean().meta({ description: "Ticked by you, or found done by its check" }),
          ticked: z.boolean().default(false).meta({ description: "Ticked by you" }),
          check: PrepCheckSchema.nullable().default(null),
        }),
      )
      .meta({ description: "Your items (leads' items only for leads), with what you've ticked" }),
  })
  .meta({ id: "Prep" });
export type Prep = z.infer<typeof PrepSchema>;

/**
 * Whether Today warns about the checklist (#581): items left on your last working day before the
 * session or after it ("soon"), or on its day ("today"). Not once you've said you're ready, nor
 * before the checklist shows: a team that shows it only on the day is warned only then.
 */
export function prepWarning(
  prep: Prep,
  today: string,
): { level: "soon" | "today"; left: number; total: number } | null {
  if (!prep.ritual || !prep.shown || prep.readyAt) return null;
  const total = prep.items.length;
  const left = prep.items.filter((i) => !i.done).length;
  if (left === 0) return null;
  // A list read before midnight can outlive its session.
  if (today > prep.ritual.date) return null;
  if (today === prep.ritual.date) return { level: "today", left, total };
  return prep.lastDay && today >= prep.lastDay ? { level: "soon", left, total } : null;
}

/** Who's ready for the next ritual (#406), from stored data alone: no GitLab reads per person. */
export const TeamReadinessSchema = z
  .object({
    ritual: z
      .object({
        name: z.string(),
        date: z.iso.date(),
        milestone: z.object({ id: z.string(), title: z.string() }),
      })
      .nullable()
      .meta({ description: "The next retro or sprint session; null when none is planned" }),
    people: z.array(
      z.object({
        username: z.string(),
        name: z.string(),
        avatarUrl: z.string().nullable(),
        items: z.number().int().meta({ description: "Their Get ready items" }),
        ticked: z.number().int().meta({
          description:
            "Of those, ticked by them (an item a check finds done counts only on their own page)",
        }),
        cards: z.number().int().nullable().meta({
          description:
            "Cards written in the sprint's retro; null without a retro, or when it hides authors (counts would unmask them)",
        }),
        readyAt: z.iso.datetime({ offset: true }).nullable().default(null).meta({
          description: "When they said they're ready (#434); null when they haven't",
        }),
      }),
    ),
  })
  .meta({ id: "TeamReadiness" });
export type TeamReadiness = z.infer<typeof TeamReadinessSchema>;

export const PrepReadySchema = z
  .object({
    milestone: z.string().min(1).meta({ description: "The sprint (milestone ID) it's for" }),
    ready: z.boolean(),
  })
  .meta({ id: "PrepReady" });

export const PrepTickSchema = z
  .object({
    milestone: z.string().min(1).meta({ description: "The sprint (milestone ID) it's for" }),
    item: z.string().min(1).max(40),
    done: z.boolean(),
  })
  .meta({ id: "PrepTick" });

/**
 * Built-in items' earlier shipped wording, by id (#275). A saved checklist that still has one
 * is read with today's wording, so it reads as shipped and its check keeps running; text a
 * team wrote itself is never touched.
 */
export const FORMER_PREP_TEXTS: Readonly<Record<string, readonly string[]>> = {
  incomplete: [
    "For your unfinished tickets: comment where each stands, what's blocking it, and what's left",
  ],
  "next-estimates": [
    "Comment on and roughly estimate your likely tickets for the next sprint; flag the unclear ones",
  ],
  "retro-actions": [
    "Check the actions you took on at the last retro are done",
    "Make sure the actions you agreed to at the last retro are done",
    "Be ready to say how your actions from the last retro went: the team goes through them together",
  ],
  "goal-draft": [
    "Draft the next sprint goal, checked against the product goal; look over capacity",
  ],
};

/** Saved items with a built-in's former wording, in today's wording. */
export function withCurrentWording<T extends { id: string; text: string }>(
  items: readonly T[],
): T[] {
  return items.map((i) => {
    const now = DEFAULT_PREP_ITEMS.find((d) => d.id === i.id);
    return now && FORMER_PREP_TEXTS[i.id]?.includes(i.text) ? { ...i, text: now.text } : i;
  });
}

/** The built-in items there were before #297, for checklists saved without `offered`. */
const BUILT_INS_BEFORE_297 = [
  "ticket-status",
  "demo-ready",
  "incomplete",
  "retro-notes",
  "retro-actions",
  "next-estimates",
  "time-off",
  "review-prep",
  "backlog-ready",
  "goal-draft",
];

/**
 * A saved checklist with the built-in items it hasn't been given yet (#297), each at its place in
 * the default order (after the built-in before it that the team kept, else first). Once given,
 * an item the team removes stays removed.
 */
export function withNewBuiltIns<
  T extends { items: { id: string }[]; offered?: string[] | undefined },
>(prep: T, saved: { offered?: unknown }): T & { offered: string[] } {
  const offered = Array.isArray(saved.offered) ? (saved.offered as string[]) : BUILT_INS_BEFORE_297;
  const items = [...prep.items];
  DEFAULT_PREP_ITEMS.forEach((d, i) => {
    if (offered.includes(d.id) || items.some((x) => x.id === d.id)) return;
    const before = DEFAULT_PREP_ITEMS.slice(0, i)
      .map((x) => items.findIndex((y) => y.id === x.id))
      .filter((at) => at >= 0);
    items.splice(before.length ? Math.max(...before) + 1 : 0, 0, d as (typeof items)[number]);
  });
  return { ...prep, items, offered: DEFAULT_PREP_ITEMS.map((d) => d.id) } as T & {
    offered: string[];
  };
}
