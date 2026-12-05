import { z } from "zod";
import { PersonSchema, type SprintItem } from "./sprints.js";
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
  })
  .meta({ id: "AgendaItem" });
export type AgendaItem = z.infer<typeof AgendaItemSchema>;

const step = (id: string, text: string, link: AgendaStep["link"] = null): AgendaStep => ({
  id,
  text,
  link,
});

/**
 * The sprint session's four parts (#235): Sprint Review, Retro, Backlog refinement and Sprint
 * Planning, about two hours with prep done beforehand. Teams change the times and steps.
 */
export const DEFAULT_AGENDA: AgendaItem[] = [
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
      step("review-followups", "Confirm owners and timelines for follow-ups"),
    ],
  },
  {
    id: "retro",
    title: "Retro",
    minutes: 30,
    steps: [
      step("retro-actions", "Check the last retro's actions were done", "retro"),
      step("retro-read", "Read the notes written beforehand", "retro"),
      step("retro-vote", "Group the notes and vote", "retro"),
      step("retro-discuss", "Discuss the top few, a few minutes each"),
      step("retro-act", "Agree actions, each with an owner and a due date", "retro"),
    ],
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

export const SessionStateSchema = z
  .object({
    group: z.string(),
    milestone: z.object({ id: z.string(), title: z.string(), webUrl: z.string().nullable() }),
    agenda: z.array(AgendaItemSchema),
    current: z.number().int().meta({ description: "Index of the agenda item running; -1 before" }),
    itemStartedAt: z.iso.datetime({ offset: true }).nullable(),
    notes: z.string(),
    nextMilestone: z.string().nullable().meta({ description: "Where 'move' sends tickets" }),
    decisions: z.record(z.string(), DecisionSchema).meta({ description: "By ticket reference" }),
    stepsDone: z
      .array(z.string())
      .default([])
      .meta({ description: "The agenda steps ticked so far (#235), by step ID" }),
    delivery: DeliverySchema,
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
    goal: z.string().nullable().meta({ description: "The committed plan's sprint goal" }),
    goalOutcome: GoalOutcomeSchema.nullable(),
    goalNote: z.string(),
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
    step: z
      .object({ id: z.string().min(1).max(40), done: z.boolean() })
      .optional()
      .meta({ description: "Tick or untick one of the agenda's steps (#235)" }),
    saveAsTeamDefault: z.boolean().optional().meta({
      description: "Also make this agenda the team's default for sessions not yet changed (#235)",
    }),
    goalOutcome: GoalOutcomeSchema.nullable().optional(),
    goalNote: z.string().trim().max(500).optional(),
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
  delivery: Delivery;
  decisions: Readonly<Record<string, Decision>>;
  tickets: readonly SessionTicket[];
  notes: string;
  hoursPerDay: number;
}): string {
  const d = s.delivery;
  const days = (sec: number) => Math.round((sec / (s.hoursPerDay * 3600)) * 10) / 10;
  const safe = (text: string) => text.replace(/<!--|-->/g, "–");
  const lines = [`## ${s.milestone.title}: sprint session`, ""];
  if (s.goal?.trim()) {
    const outcome = s.goalOutcome ? `: **${GOAL_OUTCOME_NAMES[s.goalOutcome]}**` : "";
    const note = s.goalNote?.trim() ? `. ${safe(s.goalNote.trim())}` : "";
    lines.push(`Sprint goal: ${safe(s.goal.trim())}${outcome}${note}`, "");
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
  // Notes can't carry comment markers, so they can never end the block early.
  if (s.notes.trim()) lines.push("", "### Notes", "", s.notes.trim().replace(/<!--|-->/g, "–"));
  lines.push("", "_Written by OpenRituals_");
  return lines.join("\n");
}
