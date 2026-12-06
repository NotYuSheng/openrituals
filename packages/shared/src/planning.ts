import { z } from "zod";
import { PortionSchema, TimeOffKindSchema } from "./availability.js";
import { GoalOutcomeSchema } from "./session.js";
import { MilestoneSchema, PersonSchema, type SprintItem } from "./sprints.js";

/**
 * Planning (#26): goal, capacity, pick tickets, assign and set dates, order them (the last are
 * dropped first), then write to GitLab, every change previewed first. A plan belongs to a team
 * and the milestone it fills.
 */

/** Share of available days a person can be planned to, before the plan warns. */
export const DEFAULT_LOAD_LIMIT = 0.8;

export const PlanItemInputSchema = z
  .object({
    ref: z.string().min(1).max(300).meta({ example: "my-team/core#5" }),
    assignees: z.array(z.string().min(1)).max(10).meta({ description: "Usernames; may be empty" }),
    startDate: z.iso.date().nullable(),
    dueDate: z.iso.date().nullable(),
    dropFirst: z.boolean().default(false).meta({
      description: "Marked to drop first if the sprint runs short (one per person is enough)",
    }),
  })
  .refine((i) => !i.startDate || !i.dueDate || i.startDate <= i.dueDate, {
    message: "The start date is after the due date",
    path: ["dueDate"],
  })
  .meta({ id: "PlanItemInput" });
export type PlanItemInput = z.infer<typeof PlanItemInputSchema>;

export const PlanInputSchema = z
  .object({
    goal: z.string().trim().max(1000).default(""),
    items: z.array(PlanItemInputSchema).max(300).meta({
      description: "Planned tickets, most important first; the last are dropped first",
    }),
  })
  .meta({ id: "PlanInput" });
export type PlanInput = z.input<typeof PlanInputSchema>;

export const PlanTicketSchema = z
  .object({
    ref: z.string(),
    workItemId: z.string().nullable(),
    title: z.string(),
    webUrl: z.string(),
    type: z.string().meta({ example: "Issue" }),
    labels: z.array(z.string()),
    inSprint: z.boolean().meta({ description: "Already in the milestone being planned" }),
    carryOver: z.boolean().meta({
      description: "Came from the previous sprint: open in it, or moved here by its session",
    }),
    assignees: z.array(PersonSchema),
    startDate: z.iso.date().nullable(),
    dueDate: z.iso.date().nullable(),
    remaining: z.number().int().meta({ description: "Estimate not yet spent, in seconds" }),
    ready: z
      .boolean()
      .default(false)
      .meta({ description: "Carries one of the team's Ready labels (#239, set in refinement)" }),
  })
  .meta({ id: "PlanTicket" });
export type PlanTicket = z.infer<typeof PlanTicketSchema>;

export const PlanChangeSchema = z
  .object({
    ref: z.string(),
    title: z.string(),
    kind: z.enum(["add", "remove", "assignee", "dates"]),
    from: z.string(),
    to: z.string(),
  })
  .meta({ id: "PlanChange" });
export type PlanChange = z.infer<typeof PlanChangeSchema>;

export const PlanLoadSchema = z
  .object({
    username: z.string(),
    name: z.string(),
    avatarUrl: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: "Their GitLab picture (#212)" }),
    availableDays: z.number().nullable(),
    plannedDays: z.number().meta({ description: "Remaining estimate of their planned tickets" }),
    load: z.number().nullable().meta({ description: "plannedDays / availableDays" }),
    over: z.boolean(),
    daysPerWeek: z.number().meta({ description: "Working days in their pattern" }),
    patternSet: z.boolean().meta({ description: "Their working pattern has been entered" }),
    timeOff: z
      .array(
        z.object({
          kind: TimeOffKindSchema,
          name: z.string().meta({ description: "The type's name", example: "Exam" }),
          startDate: z.iso.date(),
          endDate: z.iso.date(),
          portion: PortionSchema,
        }),
      )
      .meta({ description: "Time off in the sprint" }),
  })
  .meta({ id: "PlanLoad" });
export type PlanLoad = z.infer<typeof PlanLoadSchema>;

export const PlanChecksSchema = z
  .object({
    limit: z.number(),
    people: z.array(PlanLoadSchema),
    undated: z
      .array(z.string())
      .meta({ description: "Planned tickets missing a start or due date" }),
    unassigned: z.array(z.string()),
    unestimated: z.array(z.string()).meta({ description: "Planned tickets with no estimate left" }),
    noAvailability: z
      .array(z.string())
      .meta({ description: "People whose working pattern hasn't been entered (usernames)" }),
    noDropFirst: z.array(z.string()).meta({
      description: "People with planned tickets but none marked to drop first (usernames)",
    }),
    spikesOverCap: z.array(z.string()).meta({ description: "Spikes estimated over the cap" }),
    spikeCapDays: z.number().nullable(),
    ok: z.boolean().meta({
      description: "Nothing undated and nobody over the limit; otherwise closing needs a reason",
    }),
  })
  .meta({ id: "PlanChecks" });
export type PlanChecks = z.infer<typeof PlanChecksSchema>;

const LastTicketSchema = z.object({ ref: z.string(), title: z.string(), webUrl: z.string() });

/**
 * The sprint before, closed out (#239): what it delivered, and where its unfinished tickets
 * went by its session's decisions. Planning starts from it.
 */
export const LastSprintSchema = z
  .object({
    milestone: z.object({ id: z.string(), title: z.string() }),
    goal: z.string().meta({ description: "Its committed plan's goal; empty when none" }),
    goalOutcome: GoalOutcomeSchema.nullable(),
    goalNote: z.string(),
    delivered: z
      .array(LastTicketSchema)
      .meta({ description: "Closed in it: not dropped, and not waiting to be sent back" }),
    moved: z.array(LastTicketSchema).meta({ description: "Moved to this sprint" }),
    backlog: z.array(LastTicketSchema).meta({ description: "Sent back to the backlog" }),
    dropped: z.array(LastTicketSchema).meta({ description: "Closed unfinished (dropped)" }),
    pending: z.array(LastTicketSchema).meta({
      description: "Decided in its session but not carried out in GitLab yet",
    }),
    undecided: z
      .array(LastTicketSchema)
      .meta({ description: "Still open in it with no decision from its session" }),
    sessionHeld: z.boolean().meta({ description: "Its sprint session made decisions" }),
  })
  .meta({ id: "LastSprint" });
export type LastSprint = z.infer<typeof LastSprintSchema>;

export const PlanningResponseSchema = z
  .object({
    group: z.string(),
    milestone: MilestoneSchema,
    workingDays: z.number().int().nullable().meta({
      description: "Working days in the sprint after public holidays (Monday to Friday)",
    }),
    goal: z.string(),
    items: z.array(PlanItemInputSchema).meta({ description: "The saved plan, in drop order" }),
    candidates: z.array(PlanTicketSchema).meta({
      description: "Tickets that can be planned: open ones in the milestone, then the backlog",
    }),
    checks: PlanChecksSchema,
    changes: z.array(PlanChangeSchema).meta({ description: "What writing the plan would change" }),
    saved: z.boolean().default(false).meta({
      description:
        "A plan has been saved for this milestone (#305); otherwise `items` is the milestone's open tickets as they are",
    }),
    status: z.enum(["draft", "committed"]),
    committedAt: z.iso.datetime({ offset: true }).nullable(),
    overrideReason: z.string().nullable(),
    canWrite: z.boolean().meta({ description: "Your GitLab sign-in has the api scope" }),
    backlogTruncated: z.boolean().meta({
      description: "The backlog has more open tickets than are listed (planned ones still are)",
    }),
    hoursPerDay: z.number(),
    lastSprint: LastSprintSchema.nullable()
      .default(null)
      .meta({ description: "The sprint before, closed out; null when there's none" }),
  })
  .meta({ id: "PlanningResponse" });
export type PlanningResponse = z.infer<typeof PlanningResponseSchema>;

export const CommitPlanSchema = z
  .object({
    overrideReason: z.string().trim().max(500).optional().meta({
      description: "Required when the checks fail: why the plan goes ahead anyway",
    }),
  })
  .meta({ id: "CommitPlan" });

export const CommitResultSchema = z
  .object({
    results: z.array(z.object({ ref: z.string(), ok: z.boolean(), error: z.string().nullable() })),
    committed: z.boolean().meta({ description: "Every change was written" }),
  })
  .meta({ id: "CommitResult" });

/** A spike: labelled "spike", or titled "Spike: …" or "[SPIKE] …" (#295). */
export const isSpike = (t: Pick<PlanTicket, "labels" | "title" | "type">) =>
  t.type.toLowerCase() === "spike" ||
  t.labels.some((l) => l.toLowerCase() === "spike") ||
  /^\s*\[?spike\b/i.test(t.title);

/** A ticket as the planning screen lists it. */
export function planTicket(
  i: SprintItem,
  inSprint: boolean,
  carryOver = false,
  readyLabels: readonly string[] = [],
): PlanTicket {
  const ready = new Set(readyLabels.map((l) => l.toLowerCase()));
  return {
    ref: i.ref,
    workItemId: i.workItemId ?? null,
    title: i.title,
    webUrl: i.webUrl,
    type: i.type,
    labels: i.labels,
    inSprint,
    carryOver,
    assignees: i.assignees,
    startDate: i.startDate,
    dueDate: i.dueDate,
    remaining: Math.max(0, i.timeEstimate - i.timeSpent),
    ready: i.labels.some((l) => ready.has(l.toLowerCase())),
  };
}

/** Load per person, and what blocks closing the plan. */
export function planChecks(input: {
  items: readonly PlanItemInput[];
  tickets: ReadonlyMap<string, PlanTicket>;
  people: readonly {
    username: string;
    name: string;
    avatarUrl?: string | null;
    availableDays: number | null;
    daysPerWeek?: number;
    patternSet?: boolean;
    timeOff?: PlanLoad["timeOff"];
  }[];
  limit: number;
  hoursPerDay: number;
  spikeCapDays?: number | null;
}): PlanChecks {
  const days = (s: number) => s / (input.hoursPerDay * 3600);
  const planned = new Map<string, number>();
  const undated: string[] = [];
  const unassigned: string[] = [];
  const unestimated: string[] = [];
  for (const item of input.items) {
    const t = input.tickets.get(item.ref);
    if (!item.startDate || !item.dueDate) undated.push(item.ref);
    if (!item.assignees.length) unassigned.push(item.ref);
    if (!t?.remaining) unestimated.push(item.ref);
    // Shared equally, as capacity counts it.
    for (const a of t ? item.assignees : []) {
      planned.set(a, (planned.get(a) ?? 0) + days(t?.remaining ?? 0) / item.assignees.length);
    }
  }
  const people = input.people.map((p) => {
    const plannedDays = Math.round((planned.get(p.username) ?? 0) * 10) / 10;
    const raw =
      p.availableDays === null
        ? null
        : p.availableDays > 0
          ? plannedDays / p.availableDays
          : plannedDays > 0
            ? Number.POSITIVE_INFINITY
            : 0;
    const shown = raw === null ? null : Number.isFinite(raw) ? Math.round(raw * 100) / 100 : 999;
    return {
      username: p.username,
      name: p.name,
      avatarUrl: p.avatarUrl ?? null,
      availableDays: p.availableDays,
      daysPerWeek: p.daysPerWeek ?? 5,
      patternSet: p.patternSet ?? true,
      timeOff: p.timeOff ?? [],
      plannedDays,
      // JSON has no Infinity: a load of 999 means planned work and no days at all.
      load: shown,
      // Compared as shown, so 2.1 of 3 days is 70%, not 70.00000000000001%.
      over: shown !== null && shown > input.limit,
    };
  });
  // Advice, not blockers: each person should have something to drop first; spikes stay short.
  const assigned = new Set(input.items.flatMap((i) => i.assignees));
  const marked = new Set(input.items.filter((i) => i.dropFirst).flatMap((i) => i.assignees));
  const cap = input.spikeCapDays ?? null;
  const spikesOverCap =
    cap === null
      ? []
      : input.items
          .filter((i) => {
            const t = input.tickets.get(i.ref);
            return t && isSpike(t) && days(t.remaining) > cap;
          })
          .map((i) => i.ref);
  return {
    limit: input.limit,
    people,
    undated,
    unassigned,
    unestimated,
    noAvailability: people.filter((p) => !p.patternSet).map((p) => p.username),
    noDropFirst: people
      .filter((p) => assigned.has(p.username) && !marked.has(p.username))
      .map((p) => p.username),
    spikesOverCap,
    spikeCapDays: cap,
    ok: undated.length === 0 && !people.some((p) => p.over),
  };
}

const who = (usernames: readonly string[]) => [...usernames].sort().join(", ") || "nobody";
const span = (start: string | null, due: string | null) =>
  start || due ? `${start ?? "?"} → ${due ?? "?"}` : "no dates";

/**
 * Everything writing the plan would change in GitLab: tickets added to or removed from the
 * milestone, new assignees, new dates. Tickets already as planned produce nothing.
 */
export function planChanges(
  items: readonly PlanItemInput[],
  tickets: ReadonlyMap<string, PlanTicket>,
): PlanChange[] {
  const changes: PlanChange[] = [];
  const planned = new Set(items.map((i) => i.ref));
  for (const item of items) {
    const t = tickets.get(item.ref);
    if (!t) continue;
    if (!t.inSprint) {
      changes.push({ ref: t.ref, title: t.title, kind: "add", from: "backlog", to: "this sprint" });
    }
    const current = who(t.assignees.map((a) => a.username));
    const next = who(item.assignees);
    if (current !== next) {
      changes.push({ ref: t.ref, title: t.title, kind: "assignee", from: current, to: next });
    }
    if (t.startDate !== item.startDate || t.dueDate !== item.dueDate) {
      changes.push({
        ref: t.ref,
        title: t.title,
        kind: "dates",
        from: span(t.startDate, t.dueDate),
        to: span(item.startDate, item.dueDate),
      });
    }
  }
  for (const t of tickets.values()) {
    if (t.inSprint && !planned.has(t.ref)) {
      changes.push({
        ref: t.ref,
        title: t.title,
        kind: "remove",
        from: "this sprint",
        to: "backlog",
      });
    }
  }
  return changes;
}
