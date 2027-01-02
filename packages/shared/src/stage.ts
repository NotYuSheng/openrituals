import { z } from "zod";
import { PersonSchema, SprintItemSchema } from "./sprints.js";
import { labelledStatuses, type StatusLabels } from "./status.js";

/**
 * Where a ticket is in the team's workflow, from its labels, and whether that fits where the
 * ticket is: in a sprint or not, assigned or not, open or closed. Advice only; nothing is written.
 */
export const TICKET_STAGES = [
  "draft",
  "backlog",
  "ready",
  "todo",
  "in_progress",
  "review",
  "done",
  "closed",
] as const;
export const TicketStageSchema = z.enum(TICKET_STAGES).meta({
  id: "TicketStage",
  description:
    "draft (not refined), backlog (refined, not planned), ready (has a Ready label alone), todo (planned, not started), in_progress, review, done, closed (not needed any more)",
});
export type TicketStage = z.infer<typeof TicketStageSchema>;

export const STAGE_NAMES: Record<TicketStage, string> = {
  draft: "Draft",
  backlog: "Backlog",
  ready: "Ready",
  todo: "To Do",
  in_progress: "In progress",
  review: "Review",
  done: "Done",
  closed: "Closed",
};

/** The team settings the stages and their checks are read from. */
export interface StageRules {
  statusLabels: StatusLabels;
  planning: {
    backlogLabel: string | null;
    unsortedLabels: readonly string[];
    todoLabels: readonly string[];
    closedLabels: readonly string[];
    checkStatuses: boolean;
    uncheckedLabels: readonly string[];
    backlogUnassigned: boolean;
    epicsAssigned: boolean;
    closedNeedsComment: boolean;
  };
  session: { ready: { labels: readonly string[] } };
  members: { notPeople: readonly string[] };
}

/** "status::In Refinement" → "In Refinement". */
const lastPart = (label: string) => label.split("::").at(-1)?.trim() || label;

/**
 * A stage in the team's words: what comes before a sprint is called what the team's label says
 * (New, In Refinement), the rest by its usual name.
 */
export function stageName(stage: TicketStage, rules: StageRules): string {
  const { unsortedLabels, backlogLabel } = rules.planning;
  if (stage === "draft" && unsortedLabels[0]) return lastPart(unsortedLabels[0]);
  if (stage === "backlog" && backlogLabel) return lastPart(backlogLabel);
  return STAGE_NAMES[stage];
}

/** The part that says which label is which stage. */
export type StageLabels = Pick<StageRules, "statusLabels" | "planning" | "session">;

/** Labels already used for another stage than To Do and Closed, which have default labels. */
const takenLabels = (rules: StageLabels) =>
  new Set(
    [
      ...rules.planning.unsortedLabels,
      ...(rules.planning.backlogLabel ? [rules.planning.backlogLabel] : []),
      ...rules.session.ready.labels,
      ...Object.values(rules.statusLabels).flat(),
    ].map((l) => l.toLowerCase()),
  );

/** Whether the team has a To Do of its own: not one it uses for something else. */
const hasTodo = (rules: StageRules) => {
  const taken = takenLabels(rules);
  const { todoLabels } = rules.planning;
  return todoLabels.length > 0 && !todoLabels.some((l) => taken.has(l.toLowerCase()));
};

/**
 * The label a ticket planned into a sprint gets: the team's first To Do label that GitLab has, in
 * GitLab's own spelling (another spelling would make a new label). Null when there's none.
 */
export function todoLabelIn(names: readonly string[], rules: StageLabels): string | null {
  const taken = takenLabels(rules);
  for (const label of rules.planning.todoLabels) {
    if (taken.has(label.toLowerCase())) continue;
    const found =
      names.find((n) => n === label) ?? names.find((n) => n.toLowerCase() === label.toLowerCase());
    if (found) return found;
  }
  return null;
}

type Labelled = Pick<z.infer<typeof SprintItemSchema>, "labels">;

/**
 * The stages a ticket's labels say, in workflow order. To Do and Closed have default labels, so
 * one the team already uses for another stage keeps that meaning. Ready counts only alone: it's
 * added on top of the others.
 */
export function ticketStages(item: Labelled, rules: StageLabels): TicketStage[] {
  const mine = new Set(item.labels.map((l) => l.toLowerCase()));
  const { planning, statusLabels } = rules;
  const taken = takenLabels(rules);
  const has = (labels: readonly string[]) => labels.some((l) => mine.has(l.toLowerCase()));
  const free = (labels: readonly string[]) =>
    has(labels.filter((l) => !taken.has(l.toLowerCase())));
  const mapped = labelledStatuses(item, statusLabels);
  const is: Record<TicketStage, boolean> = {
    draft: has(planning.unsortedLabels),
    backlog: planning.backlogLabel !== null && has([planning.backlogLabel]),
    ready: false,
    todo: free(planning.todoLabels),
    in_progress: mapped.includes("in_progress"),
    review: mapped.includes("review"),
    done: mapped.includes("done"),
    closed: free(planning.closedLabels),
  };
  const found = TICKET_STAGES.filter((s) => is[s]);
  return found.length === 0 && has(rules.session.ready.labels) ? ["ready"] : found;
}

/** What to show for a ticket: its stage (the furthest along, if it has several), and what holds it up. */
export function ticketStage(
  item: Labelled & Pick<z.infer<typeof SprintItemSchema>, "state">,
  rules: StageRules,
): { stage: TicketStage | null; held: ("blocked" | "waiting")[] } {
  const stages = ticketStages(item, rules);
  if (item.state === "closed") {
    return { stage: stages.includes("closed") ? "closed" : "done", held: [] };
  }
  const mapped = labelledStatuses(item, rules.statusLabels);
  return {
    stage: stages.at(-1) ?? null,
    held: (["blocked", "waiting"] as const).filter((s) => mapped.includes(s)),
  };
}

export const StageAdviceSchema = z
  .object({
    problem: z.string().meta({ example: "Draft, but planned into a sprint" }),
    fix: z.string().meta({ example: "Refine it, then change it to To Do" }),
  })
  .meta({ id: "StageAdvice" });
export type StageAdvice = z.infer<typeof StageAdviceSchema>;

/** A ticket closed with nothing on it saying why: no comment, not moved, not a duplicate. */
export const UnexplainedClosingSchema = z
  .object({ by: PersonSchema.nullable().meta({ description: "Who closed it, if GitLab says" }) })
  .meta({ id: "UnexplainedClosing" });
export type UnexplainedClosing = z.infer<typeof UnexplainedClosingSchema>;

/** What doesn't fit about a ticket's status, and what to do; empty when it's as it should be. */
export function stageAdvice(
  item: Omit<z.infer<typeof SprintItemSchema>, "ref">,
  rules: StageRules,
  inSprint: boolean,
  /** When it was closed with nothing saying why; only GitLab's comments tell. */
  unexplained: UnexplainedClosing | null = null,
): StageAdvice[] {
  const { planning } = rules;
  if (!planning.checkStatuses || item.type === "MergeRequest") return [];
  const stages = ticketStages(item, rules);
  const people = new Set(rules.members.notPeople.map((u) => u.toLowerCase()));
  const isPerson = (p: { username: string }) => !people.has(p.username.toLowerCase());
  const assigned = item.assignees.some(isPerson);
  const unchecked = new Set(planning.uncheckedLabels.map((l) => l.toLowerCase()));
  if (item.type === "Epic" || item.labels.some((l) => unchecked.has(l.toLowerCase()))) {
    // It runs across sprints, so the rest doesn't fit; but work going on has someone leading it.
    return planning.epicsAssigned &&
      item.state === "open" &&
      stages.includes("in_progress") &&
      !assigned
      ? [
          {
            problem: `${stageName("in_progress", rules)}, but nobody assigned`,
            fix: "Assign whoever is leading it",
          },
        ]
      : [];
  }

  const name = (s: TicketStage) => stageName(s, rules);
  const ended = stages.find((s) => s === "done" || s === "closed");
  const openBoxes = item.tasks ? item.tasks.total - item.tasks.done : 0;
  const boxes: StageAdvice[] =
    ended && openBoxes > 0
      ? [
          {
            problem: `${name(ended)}, with ${openBoxes} of ${item.tasks?.total} boxes not ticked`,
            fix:
              ended === "done"
                ? "Tick what's done, and mark the rest as not needed with [~]"
                : "Mark the open boxes as not needed with [~]",
          },
        ]
      : [];

  if (item.state === "closed") {
    const closer = unexplained?.by && isPerson(unexplained.by) ? unexplained.by.name : null;
    const why: StageAdvice[] =
      unexplained && planning.closedNeedsComment && ended === "closed"
        ? [
            {
              problem: `${name("closed")}, with no comment saying why`,
              fix: `${closer ? `For ${closer}, who closed it: add` : "Add"} a comment saying why it isn't needed any more`,
            },
          ]
        : [];
    const left = stages.filter((s) => s !== "done" && s !== "closed" && s !== "ready");
    if (left.length > 0) {
      const still = left
        .map(name)
        .join(", ")
        .replace(/, ([^,]*)$/, " and $1");
      return [
        {
          problem: `Closed in GitLab, but still ${still}`,
          fix: ended
            ? `Take ${still} off`
            : "Change it to Done, or to Closed if it wasn't needed any more",
        },
        ...why,
        ...boxes,
      ];
    }
    return [...why, ...boxes];
  }

  if (stages.length > 1) {
    return [
      { problem: `Has ${stages.length} statuses: ${stages.map(name).join(", ")}`, fix: "Keep one" },
    ];
  }
  const logged = item.timeSpent > 0;
  const stage = stages[0];
  const unassigned = (s: TicketStage): StageAdvice[] =>
    assigned ? [] : [{ problem: `${name(s)}, with nobody assigned`, fix: "Assign it" }];

  // Out of the sprint: to the backlog, if the team has a label for it.
  const backlog = planning.backlogLabel
    ? `, or change it to ${name("backlog")}${assigned && planning.backlogUnassigned ? " and take the assignee off" : ""}`
    : "";
  const capital = (t: string) => `${t.charAt(0).toUpperCase()}${t.slice(1)}`;

  switch (stage) {
    case undefined: {
      // Blocked or waiting alone is a status to many teams; in no sprint, it's only not sorted yet.
      if (!inSprint || labelledStatuses(item, rules.statusLabels).length > 0) return [];
      const start = hasTodo(rules) ? "Add To Do, or In progress" : "Add In progress";
      return [
        {
          problem: "No status",
          fix: logged
            ? "Add In progress: time is logged on it"
            : `${start} ${hasTodo(rules) ? "if it's been started" : "once it's started"}`,
        },
      ];
    }
    case "draft":
    case "backlog":
      if (inSprint) {
        // No To Do: a team leaves these on until the work starts.
        if (!logged && !hasTodo(rules)) return unassigned(stage);
        const steps = [
          ...(stage === "draft" && !logged ? ["refine it"] : []),
          ...(assigned ? [] : ["assign it"]),
          logged ? "change it to In progress: time is logged on it" : "change it to To Do",
        ];
        return [
          {
            problem: `${name(stage)}, but planned into a sprint`,
            fix: `${capital(steps.join(", then "))}. Or take it out of the sprint`,
          },
        ];
      }
      return stage === "backlog" && assigned && planning.backlogUnassigned
        ? [
            {
              problem: `${name(stage)}, but already assigned`,
              fix: "Take the assignee off until it's planned into a sprint",
            },
          ]
        : [];
    case "ready":
      if (!inSprint) return [];
      return [
        ...(logged
          ? [{ problem: "Ready, but time is logged on it", fix: "Change it to In progress" }]
          : []),
        ...unassigned(stage),
      ];
    case "todo":
      if (!inSprint) {
        return [
          logged
            ? {
                problem: "To Do in no sprint, but time is logged on it",
                fix: `Add it to the sprint and change it to In progress${backlog}`,
              }
            : { problem: "To Do, but not in a sprint", fix: `Plan it into a sprint${backlog}` },
        ];
      }
      return [
        ...(logged
          ? [{ problem: "To Do, but time is logged on it", fix: "Change it to In progress" }]
          : []),
        ...unassigned(stage),
      ];
    case "in_progress":
    case "review":
      if (!inSprint) {
        return [
          {
            problem: `${name(stage)}, but not in a sprint${assigned ? "" : " and nobody assigned"}`,
            fix: `Add it to the sprint it's being worked on in${assigned ? "" : " and assign it"}${backlog}`,
          },
        ];
      }
      return unassigned(stage);
    case "done":
      return [{ problem: "Done, but still open", fix: "Close it in GitLab" }, ...boxes];
    case "closed":
      return [
        {
          problem: "Labelled Closed, but still open",
          fix: "Close it in GitLab, with a comment saying why",
        },
        ...boxes,
      ];
    default:
      return [];
  }
}

export const CheckedTicketSchema = SprintItemSchema.extend({
  stage: TicketStageSchema.nullable().meta({ description: "null: no status label" }),
  advice: z.array(StageAdviceSchema).meta({ description: "What doesn't fit, and what to do" }),
  unexplained: UnexplainedClosingSchema.nullable()
    .default(null)
    .meta({ description: "Set when it was closed as not needed with nothing saying why" }),
}).meta({ id: "CheckedTicket" });
export type CheckedTicket = z.infer<typeof CheckedTicketSchema>;

export const TicketChecksSchema = z
  .object({
    checking: z.boolean().meta({ description: "False when the team turned these checks off" }),
    sprint: z
      .array(CheckedTicketSchema)
      .meta({ description: "Tickets in the sprint whose status doesn't fit" }),
    outside: z.array(CheckedTicketSchema).meta({
      description:
        "Tickets in no sprint whose status doesn't fit: open ones, and ones closed since the sprint started with nothing saying why; none for a closed sprint",
    }),
    truncated: z.boolean().meta({
      description:
        "True when some may be missing: there were more tickets than were read, or a read failed",
    }),
  })
  .meta({ id: "TicketChecks" });
export type TicketChecks = z.infer<typeof TicketChecksSchema>;
