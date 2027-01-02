import { z } from "zod";
import { DueDateMeansSchema, PersonSchema, type SprintItem } from "./sprints.js";
import { type StatusLabels, ticketStatus } from "./status.js";

/**
 * Sprint session (#28): review, retro, refinement and planning run together from one timed
 * agenda, with planned vs delivered from GitLab, a decision for each unfinished ticket, notes,
 * a present mode, and the summary exported to the milestone's description.
 */

/** Where in OpenRituals a session step is done (#235). */
export const SESSION_STEP_LINKS = [
  "session",
  "roadmap",
  "retro",
  "planning",
  "tickets",
  "health",
] as const;

/** A step of a session part (#235): what the team does, in order; ticked as it goes. */
export const AgendaStepSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
    text: z.string().trim().min(1).max(200),
    link: z.enum(SESSION_STEP_LINKS).nullable().default(null),
  })
  .meta({ id: "AgendaStep" });
export type AgendaStep = z.infer<typeof AgendaStepSchema>;

export const AgendaItemSchema = z
  .object({
    id: z.string().min(1).max(40),
    title: z.string().trim().min(1).max(100),
    minutes: z.number().int().min(1).max(240),
    steps: z.array(AgendaStepSchema).max(15).default([]).meta({
      description: "The part's steps, in order (#235)",
    }),
    audience: z.enum(["team", "stakeholders"]).optional().meta({
      description:
        "Who it's for (#307): the team only, or the team and stakeholders; left out, the review is for both and the rest for the team",
    }),
  })
  .meta({ id: "AgendaItem" });
export type AgendaItem = z.infer<typeof AgendaItemSchema>;

/** Who an agenda part is for (#307): as set, else the review for both, the rest the team. */
export const audienceOf = (item: Pick<AgendaItem, "id" | "audience">): "team" | "stakeholders" =>
  item.audience ?? (item.id === "review" ? "stakeholders" : "team");

export const AUDIENCE_NAMES = {
  team: "Team only",
  stakeholders: "Team and stakeholders",
} as const;

const step = (id: string, text: string, link: AgendaStep["link"] = null): AgendaStep => ({
  id,
  text,
  link,
});

/**
 * The sprint session's built-in parts (#235): Sprint Review, Retro, Backlog refinement and
 * Sprint Planning. Teams change the times and steps, and can add back one they took out (#357).
 */
export const BUILT_IN_PARTS: readonly AgendaItem[] = [
  {
    id: "review",
    title: "Sprint Review",
    minutes: 30,
    steps: [
      step("review-goal", "Restate the sprint goal, and what was committed to", "session"),
      step(
        "review-demo",
        "Demo the Done tickets against their acceptance criteria; note any deviation from the requirements",
        "session",
      ),
      step(
        "review-incomplete",
        "Present incomplete work and its blockers; decide each: close, move or back to the backlog",
        "session",
      ),
      step("review-feedback", "Take feedback as comments or new tickets", "tickets"),
      step("review-roadmap", "Review the impact on the roadmap and priorities", "roadmap"),
      step("review-flag", "Flag items for refinement or the next planning"),
    ],
  },
  {
    id: "retro",
    title: "Retro",
    minutes: 30,
    // The retro page runs its own steps (#450): none to tick here.
    steps: [],
  },
  {
    id: "refine",
    title: "Backlog refinement",
    minutes: 20,
    steps: [
      step("refine-present", "Present the tickets proposed for the next sprint", "planning"),
      step(
        "refine-each",
        "For each: why we're doing it, its link to the goal and roadmap, acceptance criteria, actions needed, an estimate",
      ),
      step("refine-more", "Ask for other tickets to discuss or add"),
      step("refine-ready", "Set priorities; move ready tickets to Ready"),
    ],
  },
  {
    id: "plan",
    title: "Sprint Planning",
    minutes: 30,
    steps: [
      step("plan-direction", "Recap the product goal and direction", "planning"),
      step("plan-close", "Close the last sprint: rollovers and accomplishments", "session"),
      step("plan-goal", "Set the sprint goal", "planning"),
      step("plan-capacity", "Check capacity: part-time days, leave, events", "planning"),
      step(
        "plan-pick",
        "Review the proposed tickets; pick from Ready within capacity; balance the load",
        "planning",
      ),
      step(
        "plan-start",
        "Estimate and assign each ticket, check the workload, start the sprint",
        "planning",
      ),
    ],
  },
];

/**
 * The agenda a team starts with (#357): Sprint Review, Retro and Sprint Planning, about an hour
 * and a half. Refinement is the team's work before the session (#349), as Scrum has it; a team
 * that refines in the session adds that part back.
 */
export const DEFAULT_AGENDA: AgendaItem[] = structuredClone(
  BUILT_IN_PARTS.filter((p) => p.id !== "refine"),
);

/** The built-in parts an agenda doesn't hold, to add back (#357). */
export const missingParts = (agenda: readonly Pick<AgendaItem, "id">[]) =>
  BUILT_IN_PARTS.filter((p) => !agenda.some((a) => a.id === p.id));

export const DECISIONS = ["close", "move", "backlog"] as const;
export const DecisionSchema = z.enum(DECISIONS).meta({
  id: "TicketDecision",
  description: "close it; move it to the next milestone; or send it back to the backlog",
});
export type Decision = z.infer<typeof DecisionSchema>;

export const DECISION_NAMES: Record<Decision, string> = {
  close: "Close",
  move: "Move to next sprint",
  backlog: "Back to backlog",
};

export const GOAL_OUTCOMES = ["met", "partly", "not_met"] as const;
export const GoalOutcomeSchema = z.enum(GOAL_OUTCOMES).meta({ id: "GoalOutcome" });
export type GoalOutcome = z.infer<typeof GoalOutcomeSchema>;
/** One part of the sprint goal at the Review (#480): its outcome, and what's left of it. */
export const GoalPartOutcomeSchema = z
  .object({
    text: z.string().meta({ description: "The part, as the plan has it" }),
    outcome: GoalOutcomeSchema.nullable(),
    left: z.string().meta({
      description: "What's left of it, about the work (not people); empty when nothing is",
    }),
  })
  .meta({ id: "GoalPartOutcome" });
export type GoalPartOutcome = z.infer<typeof GoalPartOutcomeSchema>;

/**
 * The goal's outcome its parts suggest (#480): all met, met; all not met, not met; any other
 * mix, partly. Null until every part has one.
 */
export function outcomeFromParts(
  parts: readonly { outcome: GoalOutcome | null }[],
): GoalOutcome | null {
  if (!parts.length || parts.some((p) => p.outcome === null)) return null;
  if (parts.every((p) => p.outcome === "met")) return "met";
  if (parts.every((p) => p.outcome === "not_met")) return "not_met";
  return "partly";
}

export const GOAL_OUTCOME_NAMES: Record<GoalOutcome, string> = {
  met: "met",
  partly: "partly met",
  not_met: "not met",
};

export const OUTCOMES = ["done", "partly", "not_started"] as const;
export const OutcomeSchema = z.enum(OUTCOMES).meta({
  id: "TicketOutcome",
  description:
    "done: closed; partly: open with time logged or a status label; not_started: neither",
});
export type Outcome = z.infer<typeof OutcomeSchema>;
export const OUTCOME_NAMES: Record<Outcome, string> = {
  done: "Done",
  partly: "Partly",
  not_started: "Not started",
};

/** How far a ticket got: closed is done; open with time logged or a status label is partly. */
export function ticketOutcome(
  item: Pick<SprintItem, "state" | "labels" | "timeSpent">,
  labels: StatusLabels,
): Outcome {
  if (item.state === "closed") return "done";
  if (item.timeSpent > 0) return "partly";
  return ticketStatus(item, labels).status === "not_started" ? "not_started" : "partly";
}

/** Went past its due date: closed after it, or still open after it. */
export function wentPastDue(
  item: Pick<SprintItem, "state" | "dueDate" | "closedAt">,
  today: string,
  /** The team's date for a moment (UTC's by default). */
  dayOf: (iso: string) => string = (iso) => iso.slice(0, 10),
): boolean {
  if (!item.dueDate) return false;
  if (item.state === "closed") return item.closedAt ? dayOf(item.closedAt) > item.dueDate : false;
  return today > item.dueDate;
}

export const SessionTicketSchema = z
  .object({
    ref: z.string(),
    title: z.string(),
    webUrl: z.string(),
    assignees: z.array(PersonSchema),
    state: z.enum(["open", "closed"]),
    planned: z.boolean().meta({ description: "In the committed plan (or the milestone, if none)" }),
    inMilestone: z.boolean(),
    estimate: z.number().int().meta({ description: "Seconds" }),
    spent: z.number().int().meta({ description: "Seconds logged" }),
    outcome: OutcomeSchema,
    pastDue: z.boolean().meta({ description: "Closed after its due date, or open past it" }),
    blocked: z
      .boolean()
      .default(false)
      .meta({ description: "Has the team's blocked label (#236)" }),
    blocker: z.string().nullable().default(null).meta({
      description: "What would help, from the latest standup in the sprint that picked it (#236)",
    }),
  })
  .meta({ id: "SessionTicket" });
export type SessionTicket = z.infer<typeof SessionTicketSchema>;

export const DeliverySchema = z
  .object({
    basis: z.enum(["plan", "milestone"]).meta({
      description: "Planned means the committed plan, or the milestone's tickets when there's none",
    }),
    planned: z.number().int(),
    delivered: z.number().int().meta({ description: "Planned tickets now closed" }),
    added: z.number().int().meta({ description: "In the milestone but not planned" }),
    addedDelivered: z.number().int(),
    dropped: z.number().int().meta({ description: "Planned, no longer in the milestone" }),
    plannedEstimate: z.number().int().meta({ description: "Seconds" }),
    deliveredEstimate: z.number().int().meta({ description: "Seconds" }),
    plannedSpent: z.number().int().meta({ description: "Seconds logged on planned tickets" }),
    pastDue: z.number().int().meta({ description: "Planned tickets that went past due" }),
  })
  .meta({ id: "Delivery" });
export type Delivery = z.infer<typeof DeliverySchema>;

/** A follow-up from the review (#236): what, who and by when. */
export const FollowupSchema = z
  .object({
    id: z.string().min(1).max(40),
    text: z.string().trim().min(1).max(300),
    owner: z.string().max(100).nullable().default(null).meta({ description: "Username" }),
    due: z.iso.date().nullable().default(null),
    done: z.boolean().default(false),
  })
  .meta({ id: "Followup" });
export type Followup = z.infer<typeof FollowupSchema>;

/**
 * A new ticket proposed for the Review (#424): raised before the session, created in GitLab
 * (or skipped) when the team agrees, at New tickets.
 */
export const ReviewProposalSchema = z
  .object({
    id: z.string(),
    title: z.string().trim().min(1).max(255),
    text: z.string().trim().max(5000).default("").meta({ description: "What it's for" }),
    project: z.string().min(1).max(300).meta({ description: "One of the sprint's projects" }),
    by: z.string().meta({ description: "Username of who proposed it" }),
    at: z.iso.datetime({ offset: true }),
    status: z.enum(["proposed", "creating", "created", "skipped"]).default("proposed").meta({
      description: "creating: a lead's request is making it in GitLab now (#425 review)",
    }),
    claim: z.string().nullable().default(null).meta({
      description: "Which request is creating it, so two never both do",
    }),
    ref: z.string().nullable().default(null).meta({ description: "The issue, once created" }),
    url: z.string().nullable().default(null),
    estimateDays: z.number().min(0).max(100).nullable().default(null).meta({
      description: "In days of 8 hours (#470), set on the issue when it's created; null for none",
    }),
    labels: z.array(z.string().trim().min(1).max(100)).max(20).default([]).meta({
      description: "Labels for the issue (#470), only ones its project has in GitLab",
    }),
  })
  .meta({ id: "ReviewProposal" });
export type ReviewProposal = z.infer<typeof ReviewProposalSchema>;

export const ProposeInputSchema = z
  .object({
    title: z.string().trim().min(1).max(255),
    text: z.string().trim().max(5000).default(""),
    project: z.string().min(1).max(300),
    estimateDays: z.number().min(0).max(100).nullable().default(null).meta({
      description: "In days of 8 hours (#470), set on the issue when it's created; null for none",
    }),
    labels: z.array(z.string().trim().min(1).max(100)).max(20).default([]).meta({
      description: "Labels for the issue (#470), only ones its project has in GitLab",
    }),
  })
  .meta({ id: "ProposeInput" });

/** Feedback taken in the review (#236): a comment on a ticket, or a new ticket. */
export const ReviewFeedbackSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["comment", "ticket"]),
    ref: z.string().nullable().meta({ description: "The ticket commented on, or the new ticket" }),
    text: z.string(),
    url: z.string().nullable(),
    at: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "ReviewFeedback" });
export type ReviewFeedback = z.infer<typeof ReviewFeedbackSchema>;

/**
 * What a ticket's developer recommends for it at the Review (#417), said before the session:
 * move it on, send it back to the backlog, or close it, and why.
 */
export const RecommendationSchema = z
  .object({
    decision: DecisionSchema,
    reason: z.string().trim().max(300).default(""),
    by: z.string().meta({ description: "Username of who recommended it" }),
    at: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "ReviewRecommendation" });
export type Recommendation = z.infer<typeof RecommendationSchema>;

/** A recommendation, or null to take one back (#417). */
export const RecommendInputSchema = z
  .object({
    ref: z.string().min(1).max(300),
    decision: DecisionSchema.nullable(),
    reason: z.string().trim().max(300).default(""),
  })
  .meta({ id: "RecommendInput" });

/** The longest a person's notes to present can be. */
export const PRESENT_NOTES_MAX = 10_000;

/** What someone wants to say and show on their turn at the Review, written before it. */
export const PresentNotesSchema = z
  .object({
    username: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
    text: z.string().max(PRESENT_NOTES_MAX).meta({
      description: "Markdown; files are linked from it as in updates and messages",
    }),
    at: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "PresentNotes" });
export type PresentNotes = z.infer<typeof PresentNotesSchema>;

export const PresentNotesInputSchema = z
  .object({
    text: z.string().trim().max(PRESENT_NOTES_MAX).meta({ description: "Empty removes them" }),
    replaces: z.iso.datetime({ offset: true }).nullable().optional().meta({
      description:
        "The `at` of the notes these were written from, null for none: refused with 409 if they've changed since. Leave it out to replace whatever is there",
    }),
  })
  .meta({ id: "PresentNotesInput" });

/** What the Sprint Review records (#236), kept with the session. */
export const ReviewSchema = z
  .object({
    deviations: z
      .record(z.string(), z.string())
      .meta({ description: "Deviations from the requirements, by ticket reference" }),
    flags: z.array(z.string()).meta({ description: "Tickets flagged for refinement or planning" }),
    feedback: z.array(ReviewFeedbackSchema),
    followups: z.array(FollowupSchema),
    recommendations: z
      .record(z.string(), RecommendationSchema)
      .default({})
      .meta({ description: "Each open ticket's developer's recommendation, by reference (#417)" }),
    proposals: z
      .array(ReviewProposalSchema)
      .default([])
      .meta({ description: "New tickets proposed for the team to create or skip (#424)" }),
    goalParts: z
      .record(z.string(), z.object({ outcome: GoalOutcomeSchema.nullable(), left: z.string() }))
      .default({})
      .meta({ description: "Each goal part's outcome and what's left, by its text (#480)" }),
    presenting: z
      .record(z.string(), PresentNotesSchema)
      .default({})
      .meta({ description: "Each person's notes to present, by GitLab user ID" }),
  })
  .meta({ id: "Review" });
export type Review = z.infer<typeof ReviewSchema>;

/** A ticket's acceptance criteria (#236): its description's task list. */
export const CriteriaSchema = z
  .object({
    ref: z.string(),
    criteria: z.array(z.object({ text: z.string(), done: z.boolean() })),
    description: z.boolean().meta({ description: "Whether the ticket has a description at all" }),
  })
  .meta({ id: "Criteria" });
export type Criteria = z.infer<typeof CriteriaSchema>;

/** A task list in Markdown (- [ ] item, * [x] item), as acceptance criteria (#236). */
export function taskList(markdown: string): { text: string; done: boolean }[] {
  return [...markdown.matchAll(/^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/gm)].map((m) => ({
    done: (m[1] ?? " ").toLowerCase() === "x",
    text: (m[2] ?? "").trim(),
  }));
}

export const FeedbackInputSchema = z
  .object({
    kind: z.enum(["comment", "ticket"]),
    ref: z
      .string()
      .min(1)
      .max(300)
      .meta({ description: "For a comment, the ticket; for a new ticket, one in its project" }),
    title: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .optional()
      .meta({ description: "A new ticket's title" }),
    text: z.string().trim().min(1).max(5000),
    estimateDays: z.number().min(0).max(100).nullable().optional().meta({
      description: "A new ticket's estimate in days of 8 hours (#470)",
    }),
    labels: z.array(z.string().trim().min(1).max(100)).max(20).optional().meta({
      description: "A new ticket's labels (#470), only ones its project has in GitLab",
    }),
  })
  .meta({ id: "FeedbackInput" });

export const SessionStateSchema = z
  .object({
    group: z.string(),
    milestone: z.object({ id: z.string(), title: z.string(), webUrl: z.string().nullable() }),
    agenda: z.array(AgendaItemSchema),
    current: z.number().int().meta({ description: "Index of the agenda item running; -1 before" }),
    itemStartedAt: z.iso.datetime({ offset: true }).nullable(),
    notes: z.string(),
    me: z
      .string()
      .default("")
      .meta({ description: "The viewer's username: whose tickets are theirs (#417)" }),
    nextMilestone: z.string().nullable().meta({ description: "Where 'move' sends tickets" }),
    upcoming: z.object({ id: z.string(), title: z.string() }).nullable().default(null).meta({
      description:
        "The next sprint (#305): the one chosen for 'move', else the team's first starting after this one; the same one Refinement uses",
    }),
    decisions: z.record(z.string(), DecisionSchema).meta({ description: "By ticket reference" }),
    stepsDone: z
      .array(z.string())
      .default([])
      .meta({ description: "The agenda steps ticked so far (#235), by step ID" }),
    review: z
      .lazy(() => ReviewSchema)
      .default({
        deviations: {},
        flags: [],
        feedback: [],
        followups: [],
        recommendations: {},
        proposals: [],
        goalParts: {},
        presenting: {},
      }),
    people: z
      .array(z.object({ username: z.string(), name: z.string() }))
      .default([])
      .meta({ description: "The team's people, for follow-up owners" }),
    delivery: DeliverySchema,
    dueDateMeans: DueDateMeansSchema.default("plan"),
    tickets: z.array(SessionTicketSchema),
    unfinished: z.array(z.string()).meta({
      description: "Open tickets in the milestone (done ones can be decided on too: sent back)",
    }),
    sendBack: z.array(z.string()).meta({
      description: "Done tickets decided on while closed: carrying out reopens them",
    }),
    exportedAt: z.iso.datetime({ offset: true }).nullable(),
    scheduledAt: z.iso.datetime({ offset: true }).nullable().meta({
      description: "When the session is held; its length is the agenda's total",
    }),
    stakeholders: z
      .boolean()
      .default(false)
      .meta({ description: "Stakeholders are coming to the review (#240)" }),
    slotMinutes: z.number().int().nullable().default(null).meta({
      description: "The slot booked for the session, in minutes; null when not said (#240)",
    }),
    presenters: z.number().int().default(0).meta({
      description: "People with finished work in the sprint to show in the review (#240)",
    }),
    suggestedReview: z.number().int().default(30).meta({
      description: "Suggested minutes for the review, from presenters and stakeholders (#240)",
    }),
    goal: z.string().nullable().meta({ description: "The committed plan's sprint goal" }),
    goalOutcome: GoalOutcomeSchema.nullable(),
    goalNote: z.string(),
    goalParts: z
      .array(GoalPartOutcomeSchema)
      .default([])
      .meta({ description: "The goal's parts from the plan, each with its outcome (#480)" }),
    lead: z.boolean(),
    canWrite: z.boolean(),
  })
  .meta({ id: "SessionState" });
export type SessionState = z.infer<typeof SessionStateSchema>;

/** Every step ID in an agenda is its own (#235): ticks are kept by step ID. */
export const uniqueSteps = (agenda: readonly AgendaItem[]) => {
  const ids = agenda.flatMap((a) => (a.steps ?? []).map((st) => st.id));
  return new Set(ids).size === ids.length;
};

export const SessionChangeSchema = z
  .object({
    agenda: z
      .array(AgendaItemSchema)
      .max(20)
      .refine(uniqueSteps, { message: "Each step needs its own ID, across the agenda" })
      .optional(),
    notes: z.string().max(10_000).optional(),
    decisions: z.record(z.string(), DecisionSchema.nullable()).optional().meta({
      description: "Set or (null) clear decisions by ticket reference",
    }),
    nextMilestone: z.string().min(1).nullable().optional(),
    current: z.number().int().min(-1).max(19).optional().meta({
      description: "Start this agenda item now (its timer starts); -1 stops",
    }),
    scheduledAt: z.iso.datetime({ offset: true }).nullable().optional(),
    stakeholders: z.boolean().optional().meta({ description: "Stakeholders are coming (#240)" }),
    ifNotStarted: z.boolean().optional().meta({
      description:
        "Refuse the change if the session has started (#240): a suggestion taken from a screen that didn't know",
    }),
    slotMinutes: z.number().int().min(5).max(480).nullable().optional().meta({
      description: "The slot booked for the session, in minutes; null clears (#240)",
    }),
    step: z
      .object({ id: z.string().min(1).max(40), done: z.boolean() })
      .optional()
      .meta({ description: "Tick or untick one of the agenda's steps (#235)" }),
    deviation: z
      .object({ ref: z.string().min(1).max(300), note: z.string().trim().max(1000) })
      .optional()
      .meta({
        description: "A done ticket's deviation from its requirements (#236); empty clears",
      }),
    flag: z
      .object({ ref: z.string().min(1).max(300), on: z.boolean() })
      .optional()
      .meta({ description: "Flag a ticket for refinement or the next planning (#236)" }),
    followup: z
      .union([FollowupSchema, z.object({ id: z.string(), remove: z.literal(true) })])
      .optional()
      .meta({ description: "Add or change a follow-up (by id), or remove one (#236)" }),
    saveAsTeamDefault: z.boolean().optional().meta({
      description: "Also make this agenda the team's default for sessions not yet changed (#235)",
    }),
    goalOutcome: GoalOutcomeSchema.nullable().optional(),
    goalNote: z.string().trim().max(500).optional(),
    goalPart: z
      .object({
        text: z.string().min(1).max(200).meta({ description: "The part, as the plan has it" }),
        outcome: GoalOutcomeSchema.nullable().optional(),
        left: z.string().trim().max(300).optional(),
      })
      .optional()
      .meta({ description: "One goal part's outcome or what's left (#480); leads" }),
  })
  .meta({ id: "SessionChange" });

export const ApplyResultSchema = z
  .object({
    results: z.array(z.object({ ref: z.string(), ok: z.boolean(), error: z.string().nullable() })),
  })
  .meta({ id: "ApplyResult" });

/** Planned vs delivered, and what's left to decide. */
export function delivery(tickets: readonly SessionTicket[], basis: Delivery["basis"]): Delivery {
  const planned = tickets.filter((t) => t.planned);
  const added = tickets.filter((t) => !t.planned && t.inMilestone);
  const done = (t: SessionTicket) => t.state === "closed";
  return {
    basis,
    planned: planned.length,
    // Delivered means closed in this sprint; a planned ticket moved out counts as dropped only.
    delivered: planned.filter((t) => done(t) && t.inMilestone).length,
    added: added.length,
    addedDelivered: added.filter(done).length,
    dropped: planned.filter((t) => !t.inMilestone).length,
    plannedEstimate: planned.reduce((s, t) => s + t.estimate, 0),
    deliveredEstimate: planned
      .filter((t) => done(t) && t.inMilestone)
      .reduce((s, t) => s + t.estimate, 0),
    plannedSpent: planned.reduce((s, t) => s + t.spent, 0),
    pastDue: planned.filter((t) => t.pastDue).length,
  };
}

const START = "<!-- openrituals:session -->";
const END = "<!-- /openrituals:session -->";

/**
 * A milestone description with the session summary in it: replacing an earlier export
 * between OpenRituals' markers, or appended, so whatever else the description says stays.
 */
export function withSummary(description: string, summary: string): string {
  const block = `${START}\n${summary}\n${END}`;
  const a = description.indexOf(START);
  const b = a >= 0 ? description.indexOf(END, a + START.length) : -1;
  if (a >= 0 && b > a) return description.slice(0, a) + block + description.slice(b + END.length);
  return description.trim() ? `${description.trimEnd()}\n\n${block}` : block;
}

/** The session as Markdown, for the milestone's description. */
export function sessionSummary(s: {
  milestone: { title: string };
  goal?: string | null;
  goalOutcome?: GoalOutcome | null;
  goalNote?: string;
  /** The goal's parts and what the Review said of each (#480). */
  goalParts?: readonly GoalPartOutcome[];
  delivery: Delivery;
  decisions: Readonly<Record<string, Decision>>;
  tickets: readonly SessionTicket[];
  notes: string;
  hoursPerDay: number;
  /** What the review recorded (#236), for stakeholders who weren't there. */
  review?: Review;
  people?: readonly { username: string; name: string }[];
}): string {
  const d = s.delivery;
  const days = (sec: number) => Math.round((sec / (s.hoursPerDay * 3600)) * 10) / 10;
  const safe = (text: string) => text.replace(/<!--|-->/g, "–");
  const lines = [`## ${s.milestone.title}: sprint session`, ""];
  if (s.goal?.trim()) {
    const outcome = s.goalOutcome ? `: **${GOAL_OUTCOME_NAMES[s.goalOutcome]}**` : "";
    const note = s.goalNote?.trim() ? `. ${safe(s.goalNote.trim())}` : "";
    lines.push(`Sprint goal: ${safe(s.goal.trim())}${outcome}${note}`, "");
    // Each part, and what's left of it (#480).
    if (s.goalParts?.length) {
      for (const p of s.goalParts) {
        const o = p.outcome ? `: **${GOAL_OUTCOME_NAMES[p.outcome]}**` : "";
        const left = p.left.trim() ? `. What's left: ${safe(p.left.trim())}` : "";
        lines.push(`- ${safe(p.text)}${o}${left}`);
      }
      lines.push("");
    }
  }
  lines.push(
    `- Delivered **${d.delivered} of ${d.planned}** planned tickets (${days(d.deliveredEstimate)} of ${days(d.plannedEstimate)} days estimated, ${days(d.plannedSpent)} days logged)`,
  );
  if (d.pastDue) lines.push(`- Went past due: ${d.pastDue}`);
  if (d.added) lines.push(`- Added during the sprint: ${d.added} (${d.addedDelivered} delivered)`);
  if (d.dropped) lines.push(`- Dropped from the sprint: ${d.dropped}`);
  const decided = Object.entries(s.decisions);
  if (decided.length) {
    lines.push("", "### Decisions", "");
    for (const [ref, decision] of decided) {
      const t = s.tickets.find((x) => x.ref === ref);
      lines.push(`- ${ref}${t ? ` ${t.title}` : ""}: ${DECISION_NAMES[decision].toLowerCase()}`);
    }
  }
  const r = s.review;
  const title = (ref: string) => s.tickets.find((x) => x.ref === ref)?.title;
  if (r && Object.keys(r.deviations).length) {
    lines.push("", "### Deviations from the requirements", "");
    for (const [ref, note] of Object.entries(r.deviations)) {
      lines.push(`- ${ref}${title(ref) ? ` ${title(ref)}` : ""}: ${safe(note)}`);
    }
  }
  if (r?.feedback.length) {
    lines.push("", "### Feedback", "");
    for (const f of r.feedback) {
      lines.push(
        `- ${f.kind === "ticket" ? "New ticket" : "On"} ${f.ref ?? ""}: ${safe(f.text)}`.replace(
          "  ",
          " ",
        ),
      );
    }
  }
  if (r?.flags.length) {
    lines.push("", "### For refinement or the next planning", "");
    for (const ref of r.flags) lines.push(`- ${ref}${title(ref) ? ` ${title(ref)}` : ""}`);
  }
  // Follow-ups are the retro's now (#417): ones saved before aren't summed up here.
  // Notes can't carry comment markers, so they can never end the block early.
  if (s.notes.trim()) lines.push("", "### Notes", "", s.notes.trim().replace(/<!--|-->/g, "–"));
  lines.push("", "_Written by OpenRituals_");
  return lines.join("\n");
}

/** One change to the review's record (#236). */
export interface ReviewChange {
  deviation?: { ref: string; note: string };
  flag?: { ref: string; on: boolean };
  followup?: Followup | { id: string; remove: true };
  feedback?: ReviewFeedback;
  /** A ticket's recommendation set, or taken back with null (#417). */
  recommend?: { ref: string; value: Recommendation | null };
  /** A proposal added or changed (by id), or taken back (#424). */
  proposal?: ReviewProposal | { id: string; remove: true };
  /** Someone's notes to present, by their GitLab user ID; null takes them away. */
  present?: {
    userId: number;
    value: PresentNotes | null;
    /** Only over the notes written at this time (null: over none); otherwise nothing changes. */
    replaces?: string | null | undefined;
  };
  /** A goal part's outcome or what's left (#480), by its text. */
  goalPart?: { text: string; outcome?: GoalOutcome | null | undefined; left?: string | undefined };
  /**
   * A proposal moved on, only from the statuses given, under the store's lock: creating it is
   * claimed, so two requests never both make its issue (#425 review).
   */
  proposalMove?: {
    id: string;
    from: ReviewProposal["status"][];
    to: ReviewProposal["status"];
    claim?: string | null;
    ref?: string | null;
    url?: string | null;
  };
}

/** Built-in agenda steps no longer offered (#417): dropped from saved agendas too. */
export const RETIRED_STEPS: ReadonlySet<string> = new Set(["review-followups"]);

/**
 * An agenda without what's no longer ticked on the session page: the retro part's steps, any
 * at all, since the retro page runs its own (#450); and retired built-in steps, a re-added
 * copy's too (review-followups-2). Used when an agenda is read and when it's saved.
 */
export function withoutRetiredSteps<A extends { id: string; steps: { id: string }[] }>(
  agenda: readonly A[],
): A[] {
  return agenda.map((a) => ({
    ...a,
    steps:
      a.id === "retro" || /^retro-\d+$/.test(a.id)
        ? []
        : a.steps.filter((x) => !RETIRED_STEPS.has(x.id.replace(/-\d+$/, ""))),
  }));
}

/** What the Review recorded of a goal part (#480), by its text; own keys only. */
export function goalPartRecord(
  recorded: Readonly<Record<string, { outcome: GoalOutcome | null; left: string }>> | undefined,
  text: string,
): { outcome: GoalOutcome | null; left: string } | undefined {
  return recorded && Object.hasOwn(recorded, text) ? recorded[text] : undefined;
}

export const EMPTY_REVIEW: Review = {
  deviations: {},
  flags: [],
  feedback: [],
  followups: [],
  recommendations: {},
  proposals: [],
  goalParts: {},
  presenting: {},
};

/** The review's record with one change made; pure, so a store can apply it under its lock. */
export function applyReview(r: Review | undefined, c: ReviewChange): Review {
  const out: Review = {
    deviations: { ...(r?.deviations ?? {}) },
    flags: [...(r?.flags ?? [])],
    feedback: [...(r?.feedback ?? [])],
    followups: [...(r?.followups ?? [])],
    // Older records have none (#417).
    recommendations: { ...(r?.recommendations ?? {}) },
    proposals: [...(r?.proposals ?? [])],
    // Older records have none (#480).
    goalParts: { ...(r?.goalParts ?? {}) },
    // Older records have none.
    presenting: { ...(r?.presenting ?? {}) },
  };
  const there = c.present && (out.presenting[c.present.userId]?.at ?? null);
  if (c.present && (c.present.replaces === undefined || c.present.replaces === there)) {
    if (c.present.value) out.presenting[c.present.userId] = c.present.value;
    else delete out.presenting[c.present.userId];
  }
  if (c.goalPart) {
    const g = c.goalPart;
    // Own keys only (#480 review): a part called "constructor" or "__proto__" is a part too.
    const was = goalPartRecord(out.goalParts, g.text) ?? { outcome: null, left: "" };
    Object.defineProperty(out.goalParts, g.text, {
      value: {
        outcome: g.outcome !== undefined ? g.outcome : was.outcome,
        left: g.left !== undefined ? g.left.trim() : was.left,
      },
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  if (c.deviation) {
    if (c.deviation.note.trim()) out.deviations[c.deviation.ref] = c.deviation.note.trim();
    else delete out.deviations[c.deviation.ref];
  }
  if (c.flag) {
    out.flags = out.flags.filter((x) => x !== c.flag?.ref);
    if (c.flag.on) out.flags.push(c.flag.ref);
  }
  if (c.followup) {
    const f = c.followup;
    const i = out.followups.findIndex((x) => x.id === f.id);
    if ("remove" in f) {
      if (i >= 0) out.followups.splice(i, 1);
    } else if (i >= 0) out.followups[i] = f;
    else out.followups.push(f);
  }
  if (c.feedback) out.feedback.push(c.feedback);
  if (c.proposal) {
    const x = c.proposal;
    const i = out.proposals.findIndex((y) => y.id === x.id);
    if ("remove" in x) {
      if (i >= 0) out.proposals.splice(i, 1);
    } else if (i >= 0) out.proposals[i] = x;
    else out.proposals.push(x);
  }
  if (c.proposalMove) {
    const m = c.proposalMove;
    const i = out.proposals.findIndex((y) => y.id === m.id);
    const p = out.proposals[i];
    if (p && m.from.includes(p.status)) {
      out.proposals[i] = {
        ...p,
        status: m.to,
        ...(m.claim !== undefined && { claim: m.claim }),
        ...(m.ref !== undefined && { ref: m.ref }),
        ...(m.url !== undefined && { url: m.url }),
      };
    }
  }
  if (c.recommend) {
    if (c.recommend.value) out.recommendations[c.recommend.ref] = c.recommend.value;
    else delete out.recommendations[c.recommend.ref];
  }
  return out;
}

/**
 * The Review's suggested length (#240): 15 minutes, and about 3 more for each person with
 * finished work to show, at most 45; stakeholders bring questions, so 10 more when they come.
 */
export function suggestReviewMinutes(presenters: number, stakeholders: boolean): number {
  return Math.min(45, 15 + 3 * Math.max(0, presenters)) + (stakeholders ? 10 : 0);
}

/**
 * Where a sprint's unfinished tickets can move (#471): milestones still open, other than this
 * sprint, and none that ends before it does (an earlier sprint). One without dates is kept, as
 * its place can't be told.
 */
export function moveTargets<
  M extends { id: string; state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], current: Pick<M, "id" | "startDate" | "dueDate">): M[] {
  const end = current.dueDate ?? current.startDate;
  const start = current.startDate ?? current.dueDate;
  // Earlier: it ends before this one does; without an end, it starts before this one starts
  // (#472 review: a next sprint may start before this one ends).
  const earlier = (m: M) =>
    m.dueDate
      ? Boolean(end && m.dueDate < end)
      : Boolean(start && m.startDate && m.startDate < start);
  return milestones.filter((m) => m.id !== current.id && m.state === "active" && !earlier(m));
}
