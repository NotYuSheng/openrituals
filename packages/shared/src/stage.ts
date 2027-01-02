import { z } from "zod";
import { SprintItemSchema } from "./sprints.js";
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
  };
  session: { ready: { labels: readonly string[] } };
  members: { notPeople: readonly string[] };
}

type Labelled = Pick<z.infer<typeof SprintItemSchema>, "labels">;

/**
 * The stages a ticket's labels say, in workflow order. To Do and Closed have default labels, so
 * one the team already uses for another stage keeps that meaning. Ready counts only alone: it's
 * added on top of the others.
 */
export function ticketStages(item: Labelled, rules: StageRules): TicketStage[] {
  const mine = new Set(item.labels.map((l) => l.toLowerCase()));
  const { planning, statusLabels } = rules;
  const taken = new Set(
    [
      ...planning.unsortedLabels,
      ...(planning.backlogLabel ? [planning.backlogLabel] : []),
      ...rules.session.ready.labels,
      ...Object.values(statusLabels).flat(),
    ].map((l) => l.toLowerCase()),
  );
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

/** What doesn't fit about a ticket's status, and what to do; empty when it's as it should be. */
export function stageAdvice(
  item: Omit<z.infer<typeof SprintItemSchema>, "ref">,
  rules: StageRules,
  inSprint: boolean,
): StageAdvice[] {
  const { planning } = rules;
  if (!planning.checkStatuses || item.type === "MergeRequest" || item.type === "Epic") return [];
  const unchecked = new Set(planning.uncheckedLabels.map((l) => l.toLowerCase()));
  if (item.labels.some((l) => unchecked.has(l.toLowerCase()))) return [];

  const stages = ticketStages(item, rules);
  const name = (s: TicketStage) => STAGE_NAMES[s];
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
        ...boxes,
      ];
    }
    return boxes;
  }

  if (stages.length > 1) {
    return [
      { problem: `Has ${stages.length} statuses: ${stages.map(name).join(", ")}`, fix: "Keep one" },
    ];
  }
  const people = new Set(rules.members.notPeople.map((u) => u.toLowerCase()));
  const assigned = item.assignees.some((a) => !people.has(a.username.toLowerCase()));
  const logged = item.timeSpent > 0;
  const stage = stages[0];
  const unassigned = (s: TicketStage): StageAdvice[] =>
    assigned ? [] : [{ problem: `${name(s)}, with nobody assigned`, fix: "Assign it" }];

  switch (stage) {
    case undefined: {
      // Blocked or waiting alone is a status to many teams.
      const held = labelledStatuses(item, rules.statusLabels).length > 0;
      if (held || !(inSprint || planning.backlogLabel)) return [];
      return [
        {
          problem: "No status",
          fix: !inSprint
            ? "Add Draft, or Backlog if it's refined"
            : logged
              ? "Add In progress: time is logged on it"
              : "Add To Do, or In progress if it's been started",
        },
      ];
    }
    case "draft":
    case "backlog":
      if (inSprint) {
        const then = logged
          ? "change it to In progress: time is logged on it"
          : "change it to To Do";
        const first = [
          ...(stage === "draft" ? ["refine it"] : []),
          ...(assigned ? [] : ["assign it"]),
        ];
        const fix = [...first, then].join(", then ");
        return [
          {
            problem: `${name(stage)}, but planned into a sprint`,
            fix: `${fix.charAt(0).toUpperCase()}${fix.slice(1)}. Or take it out of the sprint`,
          },
        ];
      }
      return stage === "backlog" && assigned && planning.backlogUnassigned
        ? [
            {
              problem: "Backlog, but already assigned",
              fix: "Take the assignee off until it's planned into a sprint",
            },
          ]
        : [];
    case "todo":
      return [
        ...(inSprint
          ? []
          : [
              {
                problem: "To Do, but not in a sprint",
                fix: "Plan it into a sprint, or change it to Backlog",
              },
            ]),
        ...(logged
          ? [{ problem: "To Do, but time is logged on it", fix: "Change it to In progress" }]
          : []),
        ...unassigned(stage),
      ];
    case "in_progress":
    case "review":
      return [
        ...(inSprint
          ? []
          : [
              {
                problem: `${name(stage)}, but not in a sprint`,
                fix: "Add it to the sprint it's being worked on in, or change it to Backlog",
              },
            ]),
        ...unassigned(stage),
      ];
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
}).meta({ id: "CheckedTicket" });
export type CheckedTicket = z.infer<typeof CheckedTicketSchema>;

export const TicketChecksSchema = z
  .object({
    checking: z.boolean().meta({ description: "False when the team turned these checks off" }),
    sprint: z
      .array(CheckedTicketSchema)
      .meta({ description: "Tickets in the sprint whose status doesn't fit" }),
    outside: z
      .array(CheckedTicketSchema)
      .meta({ description: "Open tickets in no sprint whose status doesn't fit" }),
    truncated: z
      .boolean()
      .meta({ description: "True when there were more tickets than were read" }),
  })
  .meta({ id: "TicketChecks" });
export type TicketChecks = z.infer<typeof TicketChecksSchema>;
