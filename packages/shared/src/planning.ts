import { z } from "zod";
import { PortionSchema, TimeOffKindSchema } from "./availability.js";
import { GoalOutcomeSchema, GoalPartOutcomeSchema } from "./session.js";
import {
  type DueDateMeans,
  DueDateMeansSchema,
  MilestoneSchema,
  PersonSchema,
  type SprintItem,
} from "./sprints.js";

/**
 * Planning (#26): goal, capacity, pick tickets, assign and set dates, order them (the last are
 * dropped first), then write to GitLab, every change previewed first. A plan belongs to a team
 * and the milestone it fills.
 */

/** Where an open issue is (#335): not sorted yet, in the backlog, or blocked. */
export const PLACES = ["unsorted", "backlog", "blocked"] as const;
export const PlacesSchema = z.enum(PLACES).meta({ id: "PlanPlace" });
export type Place = z.infer<typeof PlacesSchema>;

/** What the team's labels say about sorting (#335), from its settings. */
export const SortLabelsSchema = z
  .object({
    backlog: z.string().nullable().meta({ description: "The label sorting into the backlog adds" }),
    blocked: z.string().nullable().meta({ description: "The label moving to Blocked adds" }),
    blockedAll: z.array(z.string()).meta({ description: "Every label meaning blocked (any case)" }),
    unsorted: z.array(z.string()).meta({ description: "Labels meaning not sorted yet" }),
    todo: z.array(z.string()).default([]).meta({
      description: "Labels meaning planned and not started: off when it goes back",
    }),
    planned: z.string().nullable().default(null).meta({
      description:
        "The To Do label a ticket planned into the sprint gets, as GitLab spells it; null when the group has none",
    }),
    epics: z.array(z.string()).default([]).meta({
      description: "Labels of epics, which run across sprints: planning leaves their status alone",
    }),
    sorted: z.array(z.string()).meta({
      description: "Labels meaning it's been sorted already: Ready, and the other status labels",
    }),
  })
  .meta({ id: "SortLabels" });
export type SortLabels = z.infer<typeof SortLabelsSchema>;

const lower = (xs: readonly string[]) => new Set(xs.map((x) => x.toLowerCase()));

/**
 * What's wrong with a team's sorting labels (#335), or null: the backlog, "not sorted yet" and
 * blocked labels must differ, and the blocked label must be one of the blocked status labels so
 * Health counts what Planning parks.
 */
export function sortingSettingsProblem(
  planning: {
    backlogLabel: string | null;
    unsortedLabels: readonly string[];
    blockedLabel: string | null;
  },
  blockedStatus: readonly string[],
): string | null {
  const low = (x: string) => x.toLowerCase();
  const unsorted = new Set(planning.unsortedLabels.map(low));
  const blockedAll = new Set(blockedStatus.map(low));
  const backlog = planning.backlogLabel ? low(planning.backlogLabel) : null;
  const blocked = planning.blockedLabel ? low(planning.blockedLabel) : null;
  if (backlog && unsorted.has(backlog)) return "The backlog label can't also mean not sorted yet";
  if (backlog && (backlog === blocked || blockedAll.has(backlog)))
    return "The backlog label can't also mean blocked";
  if (blocked && unsorted.has(blocked)) return "The blocked label can't also mean not sorted yet";
  if (blocked && !blockedAll.has(blocked))
    return `Add ${planning.blockedLabel} to the blocked status labels too, so Health counts it`;
  return null;
}

/** Where an issue's labels put it (#335). */
export function placeOf(labels: readonly string[], s: SortLabels): Place {
  const mine = lower(labels);
  const has = (xs: readonly (string | null)[]) => xs.some((x) => x && mine.has(x.toLowerCase()));
  if (has([s.blocked, ...s.blockedAll])) return "blocked";
  if (!s.backlog) return "backlog";
  if (has([s.backlog, ...s.sorted])) return "backlog";
  return "unsorted";
}

/**
 * The labels to add and take off an issue to move it (#335). Off takes the issue's own
 * spelling, as GitLab needs; on uses the team's.
 */
export function sortLabelChange(
  labels: readonly string[],
  to: Place,
  s: SortLabels,
): { add: string[]; remove: string[] } {
  const own = (xs: readonly (string | null)[]) => {
    const want = lower(xs.filter((x): x is string => Boolean(x)));
    return labels.filter((l) => want.has(l.toLowerCase()));
  };
  const blocked = own([s.blocked, ...s.blockedAll]);
  const mine = lower(labels);
  if (to === "blocked") {
    return { add: s.blocked && !mine.has(s.blocked.toLowerCase()) ? [s.blocked] : [], remove: [] };
  }
  if (to === "backlog") {
    const sortedAlready = own([s.backlog, ...s.sorted]).length > 0;
    return {
      add: s.backlog && !sortedAlready ? [s.backlog] : [],
      remove: [...new Set([...blocked, ...own([...s.unsorted, ...(s.todo ?? [])])])],
    };
  }
  // Unsorted: off with what sorted it (backlog, Ready, status), on with "not sorted yet".
  const first = s.unsorted[0];
  return {
    add: first && !mine.has(first.toLowerCase()) ? [first] : [],
    remove: [
      ...new Set([
        ...blocked,
        ...own([s.backlog, ...s.sorted, ...(s.todo ?? [])]).filter(
          (l) => l.toLowerCase() !== first?.toLowerCase(),
        ),
      ]),
    ],
  };
}

/** "status" of "status::To Do": GitLab keeps one label per scope (on Free, nothing enforces it). */
const scopeOf = (label: string) => {
  const at = label.lastIndexOf("::");
  return at > 0 ? label.slice(0, at).toLowerCase() : null;
};

export interface LabelChange {
  /** What the ticket was, and what it becomes, in a word. */
  from: string;
  to: string;
  add: string[];
  remove: string[];
}

type Labelled = Pick<PlanTicket, "labels" | "started" | "type">;

const ownLabels = (t: Labelled, xs: readonly (string | null)[]) => {
  const want = lower(xs.filter((x): x is string => Boolean(x)));
  return t.labels.filter((l) => want.has(l.toLowerCase()));
};

/** Started, or an epic: planning leaves its status alone. */
const keepsStatus = (t: Labelled, s: SortLabels) =>
  t.started || t.type === "Epic" || ownLabels(t, s.epics).length > 0;

/**
 * The label change for a To Do ticket that leaves the sprint (#631), or null: back to the backlog
 * (one marked Ready needs no other label), unless it's been started. Blocked stays on.
 */
export function backToBacklog(t: Labelled, s: SortLabels | null): LabelChange | null {
  if (!s || keepsStatus(t, s)) return null;
  const remove = ownLabels(t, [s.planned, ...s.todo]);
  if (remove.length === 0) return null;
  return { from: "To Do", to: "Backlog", add: sortLabelChange(t.labels, "backlog", s).add, remove };
}

/** To Do on a planned ticket in place of Backlog or "not sorted yet" (#631); null: as it is. */
function toDo(t: PlanTicket, s: SortLabels): LabelChange | null {
  const { planned } = s;
  if (!planned || keepsStatus(t, s)) return null;
  const backlog = ownLabels(t, [s.backlog]);
  const before = [...backlog, ...ownLabels(t, s.unsorted)];
  const has = ownLabels(t, [planned, ...s.todo]);
  if (!has.length) {
    // Another status, one the settings don't name included: To Do would replace it, or be a second.
    const scope = scopeOf(planned);
    // Ready in To Do's scope stays as it is: where GitLab keeps one per scope, To Do would take it
    // off. Beside a Backlog of that scope, GitLab doesn't keep to one, so both can be.
    const fine = new Set([...before, ...(t.ready && before.length ? ownLabels(t, s.sorted) : [])]);
    if (scope && t.labels.some((l) => scopeOf(l) === scope && !fine.has(l))) return null;
    // Blocked alone is a status to some teams.
    if (t.place === "blocked" && !before.length) return null;
  }
  if (has.length && !before.length) return null;
  return {
    from: backlog.length ? "Backlog" : before.length ? "Unsorted" : t.ready ? "Ready" : "No status",
    to: "To Do",
    add: has.length ? [] : [planned],
    remove: before,
  };
}

/**
 * Every label change writing the plan makes, by ticket: sorting (#335); To Do on planned tickets,
 * and back to the backlog for ones taken out of the sprint (#631). The preview and the write both
 * use this, so what's written is what was shown.
 */
export function planLabelChanges(
  items: readonly Pick<PlanItemInput, "ref">[],
  tickets: ReadonlyMap<string, PlanTicket>,
  sorting: readonly PlanSort[],
  s: SortLabels | null,
): Map<string, LabelChange> {
  const out = new Map<string, LabelChange>();
  if (!s) return out;
  const planned = new Set(items.map((i) => i.ref));
  for (const { ref, to } of sorting) {
    const t = tickets.get(ref);
    if (!t || planned.has(ref) || t.place === to) continue;
    const c = sortLabelChange(t.labels, to, s);
    // Out of the sprint into Blocked: no longer To Do either. Blocked goes on top of the backlog,
    // unless it's a status of its own.
    const back = t.inSprint && to === "blocked" ? backToBacklog(t, s) : null;
    if (back) {
      const scope = s.blocked && scopeOf(s.blocked);
      c.add.push(...back.add.filter((l) => !scope || scopeOf(l) !== scope));
      c.remove.push(...back.remove);
    }
    if (c.add.length || c.remove.length)
      out.set(ref, { from: back ? back.from : PLACE_NAME[t.place], to: PLACE_NAME[to], ...c });
  }
  for (const t of tickets.values()) {
    if (out.has(t.ref)) continue;
    const c = planned.has(t.ref) ? toDo(t, s) : t.inSprint ? backToBacklog(t, s) : null;
    if (c) out.set(t.ref, c);
  }
  return out;
}

const PLACE_NAME: Record<Place, string> = {
  unsorted: "Unsorted",
  backlog: "Backlog",
  blocked: "Blocked",
};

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

export const PlanSortSchema = z
  .object({
    ref: z.string().min(1).max(300),
    to: PlacesSchema.meta({ description: "Where it's sorted to" }),
  })
  .meta({ id: "PlanSort" });
export type PlanSort = z.infer<typeof PlanSortSchema>;

/** A sprint goal's parts (#480): optional, each a short outcome of its own. */
export const MAX_GOAL_PARTS = 6;
export const GoalPartsSchema = z
  .array(z.string().trim().min(1).max(200))
  .max(MAX_GOAL_PARTS)
  .refine((a) => new Set(a.map((x) => x.toLowerCase())).size === a.length, {
    message: "Each part of the goal once",
  })
  .meta({
    id: "GoalParts",
    description:
      "The sprint goal's parts (#480), each an outcome the Review says was met or not; none when the goal is one thing",
  });

export const PlanInputSchema = z
  .object({
    goal: z.string().trim().max(1000).default(""),
    goalParts: GoalPartsSchema.default([]),
    items: z.array(PlanItemInputSchema).max(300).meta({
      description: "Planned tickets, most important first; the last are dropped first",
    }),
    sorting: z.array(PlanSortSchema).max(500).default([]).meta({
      description:
        "Tickets moved between Unsorted, Backlog and Blocked (#335), written to GitLab as labels with the plan",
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
    started: z.boolean().default(false).meta({
      description: "Being worked on, by its status label or time logged (#533)",
    }),
    ready: z
      .boolean()
      .default(false)
      .meta({ description: "Carries one of the team's Ready labels (#239, set in refinement)" }),
    place: PlacesSchema.default("backlog").meta({
      description:
        "Where its labels put it (#335): not sorted yet, in the backlog, or blocked; always backlog (or blocked) when the team doesn't sort",
    }),
  })
  .meta({ id: "PlanTicket" });
export type PlanTicket = z.infer<typeof PlanTicketSchema>;

export const PlanChangeSchema = z
  .object({
    ref: z.string(),
    title: z.string(),
    kind: z.enum(["add", "remove", "assignee", "dates", "label"]),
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
    undated: z.array(z.string()).meta({
      description:
        "Planned tickets missing a start or due date; where the due date means finished (#533), only those started with no start date",
    }),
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
    dueDateMeans: DueDateMeansSchema.default("plan"),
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
    goalParts: z
      .array(GoalPartOutcomeSchema)
      .default([])
      .meta({ description: "Its goal's parts, each with its outcome and what's left (#480)" }),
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
    workingDays: z.number().nullable().meta({
      description:
        "Working days in the sprint after public holidays (Monday to Friday); a half-day holiday leaves half",
    }),
    goal: z.string(),
    goalParts: z.array(z.string()).default([]).meta({ description: "The goal's parts (#480)" }),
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
    sorting: z.array(PlanSortSchema).default([]).meta({
      description: "The saved plan's sorting (#335), still to be written with it",
    }),
    sortLabels: SortLabelsSchema.nullable().default(null).meta({
      description:
        "The team's sorting labels (#335), for previewing changes; null when it doesn't sort (no backlog label)",
    }),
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
  sortLabels: SortLabels | null = null,
  started = false,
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
    started,
    ready: i.labels.some((l) => ready.has(l.toLowerCase())),
    // In the sprint, or carried over: sorted already, so the backlog unless blocked (#335).
    place: sortLabels
      ? inSprint || carryOver
        ? placeOf(i.labels, { ...sortLabels, backlog: null })
        : placeOf(i.labels, sortLabels)
      : "backlog",
  };
}

/**
 * Whether a planned ticket still needs dates: a start and a due date; or, where the due date says
 * when it was finished (#533), only a start date, and only once it's being worked on.
 */
export const planNeedsDates = (
  item: Pick<PlanItemInput, "startDate" | "dueDate">,
  ticket: Pick<PlanTicket, "started"> | undefined,
  means: DueDateMeans = "plan",
): boolean =>
  means === "finished"
    ? Boolean(ticket?.started) && !item.startDate
    : !item.startDate || !item.dueDate;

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
  dueDateMeans?: DueDateMeans;
}): PlanChecks {
  const days = (s: number) => s / (input.hoursPerDay * 3600);
  const planned = new Map<string, number>();
  const undated: string[] = [];
  const unassigned: string[] = [];
  const unestimated: string[] = [];
  for (const item of input.items) {
    const t = input.tickets.get(item.ref);
    if (planNeedsDates(item, t, input.dueDateMeans)) undated.push(item.ref);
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
    dueDateMeans: input.dueDateMeans ?? "plan",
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
  sorting: readonly PlanSort[] = [],
  labels: SortLabels | null = null,
  /** Where it means finished (#533), a plan leaves due dates as GitLab has them. */
  dueDateMeans: DueDateMeans = "plan",
): PlanChange[] {
  const changes: PlanChange[] = [];
  const planned = new Set(items.map((i) => i.ref));
  for (const [ref, c] of planLabelChanges(items, tickets, sorting, labels)) {
    const named = (name: string, xs: string[]) => (xs.length ? `${name} (${xs.join(", ")})` : name);
    changes.push({
      ref,
      title: tickets.get(ref)?.title ?? ref,
      kind: "label",
      from: named(c.from, c.remove),
      to: named(c.to, c.add),
    });
  }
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
    const due = dueDateMeans === "finished" ? t.dueDate : item.dueDate;
    if (t.startDate !== item.startDate || t.dueDate !== due) {
      changes.push({
        ref: t.ref,
        title: t.title,
        kind: "dates",
        from: span(t.startDate, t.dueDate),
        to: span(item.startDate, due),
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
