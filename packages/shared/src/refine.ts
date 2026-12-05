import { z } from "zod";
import { taskList } from "./session.js";
import { PersonSchema } from "./sprints.js";

/**
 * Backlog refinement (#238): which tickets proposed for the next sprint are ready for it, and
 * what each still lacks. What counts as ready is the team's (a `session` setting).
 */
export const READY_CHECKS = ["why", "criteria", "estimate", "priority"] as const;
export const ReadyCheckSchema = z.enum(READY_CHECKS).meta({ id: "ReadyCheck" });
export type ReadyCheck = z.infer<typeof ReadyCheckSchema>;

export const READY_CHECK_NAMES: Record<ReadyCheck, string> = {
  why: "a description saying why",
  criteria: "acceptance criteria (a task list)",
  estimate: "an estimate",
  priority: "a priority",
};

const label = z.string().trim().min(1).max(100);
const readyField = {
  labels: z.array(label).min(1).max(10).meta({
    description:
      "Labels meaning ready for a sprint (any case); the first is the one OpenRituals adds",
  }),
  needs: z.array(ReadyCheckSchema).max(READY_CHECKS.length).meta({
    description: "What a ticket needs before it's ready",
  }),
  priorityLabels: z.array(label).max(20).meta({
    description: "A label starting with any of these (any case) gives a ticket its priority",
  }),
  whyLength: z.number().int().min(1).max(1000).meta({
    description: "How many characters of description, outside the task list, say why",
  }),
};
export const ReadySettingsSchema = z
  .object({
    labels: readyField.labels.default(["status::ready", "workflow::ready", "ready"]),
    needs: readyField.needs.default([...READY_CHECKS]),
    priorityLabels: readyField.priorityLabels.default(["priority", "p0", "p1", "p2", "p3", "p4"]),
    whyLength: readyField.whyLength.default(30),
  })
  .meta({ id: "ReadySettings" });
export type ReadySettings = z.infer<typeof ReadySettingsSchema>;
export const DEFAULT_READY: ReadySettings = ReadySettingsSchema.parse({});

/** A ticket's description without its task list, on how much it says beyond the criteria. */
const prose = (description: string) =>
  description
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+.*$/gm, "")
    .replace(/^#+\s.*$/gm, "") // headings alone ("## Acceptance criteria") say nothing
    .replace(/\s+/g, " ")
    .trim();

/** Which of the team's checks a ticket passes, and whether it's labelled ready. */
export function readiness(
  t: { description: string | null; labels: string[]; estimate: number },
  s: ReadySettings,
): { ready: boolean; checks: { check: ReadyCheck; ok: boolean }[]; missing: ReadyCheck[] } {
  const mine = t.labels.map((l) => l.toLowerCase());
  const description = t.description ?? "";
  const pass: Record<ReadyCheck, boolean> = {
    why: prose(description).length >= s.whyLength,
    criteria: taskList(description).length > 0,
    estimate: t.estimate > 0,
    priority: s.priorityLabels.some((p) => mine.some((l) => l.startsWith(p.toLowerCase()))),
  };
  const checks = READY_CHECKS.filter((c) => s.needs.includes(c)).map((c) => ({
    check: c,
    ok: pass[c],
  }));
  return {
    ready: s.labels.some((l) => mine.includes(l.toLowerCase())),
    checks,
    missing: checks.filter((c) => !c.ok).map((c) => c.check),
  };
}

export const RefineTicketSchema = z
  .object({
    ref: z.string().meta({ example: "my-team/core#5" }),
    title: z.string(),
    webUrl: z.string(),
    state: z.enum(["open", "closed"]),
    assignees: z.array(PersonSchema),
    labels: z.array(z.string()),
    estimate: z.number().int().meta({ description: "Seconds" }),
    proposed: z.boolean().meta({ description: "Proposed for the next sprint" }),
    flagged: z.boolean().meta({ description: "Flagged in the review (#236)" }),
    ready: z.boolean().meta({ description: "Carries one of the team's Ready labels" }),
    checks: z.array(z.object({ check: ReadyCheckSchema, ok: z.boolean() })),
    missing: z.array(ReadyCheckSchema).meta({ description: "The checks it fails" }),
  })
  .meta({ id: "RefineTicket" });
export type RefineTicket = z.infer<typeof RefineTicketSchema>;

export const RefinementSchema = z
  .object({
    next: z
      .object({ id: z.string(), title: z.string() })
      .nullable()
      .meta({ description: "The next sprint the tickets are proposed for; null when none" }),
    order: z.enum(["plan", "milestone", "none"]).meta({
      description: "Where the proposed order comes from: its saved plan, or its milestone",
    }),
    tickets: z.array(RefineTicketSchema).meta({
      description: "Proposed tickets in the lead's order, then flagged ones not proposed",
    }),
    unread: z
      .array(z.string())
      .meta({ description: "Tickets that couldn't be read from GitLab, so aren't checked" }),
    truncated: z.boolean().meta({ description: "More proposed tickets than are checked (50)" }),
    readyLabel: z.string().meta({ description: "The label marking a ticket ready adds" }),
    lead: z.boolean(),
    canWrite: z.boolean(),
  })
  .meta({ id: "Refinement" });
export type Refinement = z.infer<typeof RefinementSchema>;

export const ReadyInputSchema = z
  .object({
    ref: z.string().min(1).max(300),
    ready: z.boolean().meta({ description: "true adds the Ready label; false takes them all off" }),
  })
  .meta({ id: "ReadyInput" });

export const RefineNoteInputSchema = z
  .object({
    ref: z.string().min(1).max(300),
    text: z.string().trim().min(1).max(5000),
  })
  .meta({ id: "RefineNoteInput" });

export { readyField };
