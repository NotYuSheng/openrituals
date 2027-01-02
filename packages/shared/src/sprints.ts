import { z } from "zod";

/** A GitLab milestone that can act as a sprint. */
export const MilestoneSchema = z
  .object({
    id: z.string().meta({ description: "GitLab global ID" }),
    title: z.string().meta({ example: "Sprint 2" }),
    state: z.enum(["active", "closed"]),
    startDate: z.iso.date().nullable(),
    dueDate: z.iso.date().nullable(),
    webUrl: z.string().nullable(),
    goal: z.string().nullable().optional().meta({
      description:
        "A Goal: line in the milestone's description (#309); absent in data cached before it",
    }),
  })
  .meta({ id: "Milestone" });

/**
 * A sprint goal written in a milestone's description (#309): the text after a "Goal:" (or
 * "Sprint goal:") line's colon, markdown bold allowed, any case; a note in brackets before the
 * colon, such as "(draft)", is left out. Null when there's none.
 */
export function goalFromDescription(description: string | null | undefined): string | null {
  if (!description) return null;
  // The session summary OpenRituals writes into the description (between its markers) says
  // "Sprint goal: …: Met": never read back as the goal.
  const own = description.replace(
    /<!-- openrituals:session -->[\s\S]*?<!-- \/openrituals:session -->/g,
    "",
  );
  for (const line of own.split(/\r?\n/)) {
    // "Goal", or "Sprint goal", then only an optional note in brackets before the colon.
    const m =
      /^\s*(?:[-*]\s+)?\**\s*(?:sprint\s+)?goal\s*\**\s*(?:\([^)]*\))?\s*\**\s*:\s*\**\s*(.+)$/i.exec(
        line,
      );
    // At most what Planning can save (1000 characters).
    const text = m?.[1]?.replace(/\*\*/g, "").trim().slice(0, 1000);
    if (text) return text;
  }
  return null;
}

/**
 * A sprint's goal (#309): a saved plan's, committed or not (even cleared on purpose), else its
 * milestone's. `planGoal` is undefined when no plan has been saved.
 */
export const sprintGoal = (
  planGoal: string | null | undefined,
  milestone: Pick<Milestone, "goal"> | null | undefined,
): string | null =>
  planGoal !== undefined && planGoal !== null
    ? planGoal.trim() || null
    : milestone?.goal?.trim() || null;
export type Milestone = z.infer<typeof MilestoneSchema>;

export const PersonSchema = z
  .object({
    username: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
  })
  .meta({ id: "Person" });
export type Person = z.infer<typeof PersonSchema>;

/** One ticket in a sprint, normalised from a GitLab work item. Time values are seconds. */
export const SprintItemSchema = z
  .object({
    workItemId: z.string().optional().meta({
      description: "GitLab work item global ID, for writes (absent in data cached before #26)",
    }),
    ref: z.string().meta({ example: "my-team/core#5" }),
    iid: z.number().int(),
    projectPath: z.string().meta({ example: "my-team/core" }),
    title: z.string(),
    type: z.string().meta({ example: "Issue" }),
    state: z.enum(["open", "closed"]),
    webUrl: z.string(),
    assignees: z.array(PersonSchema),
    labels: z.array(z.string()),
    startDate: z.iso.date().nullable(),
    dueDate: z.iso.date().nullable(),
    timeEstimate: z.number().int().meta({ description: "Seconds (GitLab: 1d = 8h)" }),
    timeSpent: z.number().int().meta({ description: "Seconds" }),
    closedAt: z.iso.datetime({ offset: true }).nullable(),
    tasks: z.object({ done: z.number().int(), total: z.number().int() }).optional().meta({
      description:
        "The boxes in its description, as GitLab counts them: ones marked [~] don't count (absent in data cached before they were read)",
    }),
    createdAt: z.iso.datetime({ offset: true }).nullable().optional().meta({
      description:
        "When it was created in GitLab, for how long it may go unestimated (#532; absent in data cached before it)",
    }),
    updatedAt: z.iso.datetime({ offset: true }).nullable().optional().meta({
      description:
        "When it last changed in GitLab, for how long a waiting ticket has been quiet (#273; absent in data cached before it)",
    }),
  })
  .meta({ id: "SprintItem" });
export type SprintItem = z.infer<typeof SprintItemSchema>;

/** What a ticket's due date means to the team (#533). */
export const DUE_DATE_MEANINGS = ["plan", "finished"] as const;
export const DueDateMeansSchema = z.enum(DUE_DATE_MEANINGS).meta({
  id: "DueDateMeans",
  description:
    "What a ticket's due date means (#533): plan, when it should be finished; or finished, the day it was, set once it's done. With finished, no ticket needs a due date, and none is overdue",
});
export type DueDateMeans = z.infer<typeof DueDateMeansSchema>;

/** The date a ticket is planned to be done by: none where the due date says when it was (#533). */
export const plannedDue = (
  i: Pick<SprintItem, "dueDate">,
  means: DueDateMeans = "plan",
): string | null => (means === "finished" ? null : i.dueDate);

export const SprintSchema = z
  .object({
    group: z.string().meta({ example: "my-team" }),
    milestone: MilestoneSchema,
    items: z.array(SprintItemSchema),
    truncated: z.boolean().meta({
      description: "True when the milestone has more tickets than OpenRituals fetches (5,000)",
    }),
  })
  .meta({ id: "Sprint" });
export type Sprint = z.infer<typeof SprintSchema>;

/** How fresh cached GitLab data is. Sent with every synced response. */
export const SyncInfoSchema = z
  .object({
    syncedAt: z.iso.datetime({ offset: true }),
    stale: z.boolean().meta({
      description: "True when GitLab could not be reached and this is the last good copy",
    }),
    warning: z.string().nullable().meta({ example: "GitLab rate limit reached; retry in 30 s" }),
  })
  .meta({ id: "SyncInfo" });
export type SyncInfo = z.infer<typeof SyncInfoSchema>;

export const SprintResponseSchema = z
  .object({ sprint: SprintSchema, sync: SyncInfoSchema })
  .meta({ id: "SprintResponse" });
export type SprintResponse = z.infer<typeof SprintResponseSchema>;

export const MilestonesResponseSchema = z
  .object({ group: z.string(), milestones: z.array(MilestoneSchema), sync: SyncInfoSchema })
  .meta({ id: "MilestonesResponse" });
export type MilestonesResponse = z.infer<typeof MilestonesResponseSchema>;
