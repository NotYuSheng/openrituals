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
  for (const line of description.split("\n")) {
    const m = /^\s*(?:[-*]\s+)?\**\s*(?:sprint\s+)?goal\b[^:\n]*:\s*\**\s*(.+)$/i.exec(line);
    const text = m?.[1]?.replace(/\*\*/g, "").trim();
    if (text) return text;
  }
  return null;
}

/** A sprint's goal (#309): its plan's, committed or not, else its milestone's. */
export const sprintGoal = (
  planGoal: string | null | undefined,
  milestone: Pick<Milestone, "goal"> | null | undefined,
): string | null => planGoal?.trim() || milestone?.goal?.trim() || null;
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
    updatedAt: z.iso.datetime({ offset: true }).nullable().optional().meta({
      description:
        "When it last changed in GitLab, for how long a waiting ticket has been quiet (#273; absent in data cached before it)",
    }),
  })
  .meta({ id: "SprintItem" });
export type SprintItem = z.infer<typeof SprintItemSchema>;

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
