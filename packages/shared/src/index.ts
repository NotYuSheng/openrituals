import { z } from "zod";

/** Basic facts about this OpenRituals instance, served at GET /api/v1/meta. */
export const MetaSchema = z
  .object({
    name: z.literal("OpenRituals"),
    version: z.string().meta({ example: "0.0.0" }),
    gitlabUrl: z.url().nullable().meta({ example: "https://gitlab.example.com" }),
    signIn: z.object({
      gitlab: z.boolean().meta({ description: "Whether GitLab sign-in is configured" }),
    }),
    defaultGroup: z
      .string()
      .nullable()
      .meta({ description: "Group opened by default", example: "my-team" }),
  })
  .meta({ id: "Meta" });
export type Meta = z.infer<typeof MetaSchema>;

/** Liveness and dependency status, served at GET /healthz. */
export const HealthSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    database: z.enum(["ok", "unreachable", "not_configured"]),
  })
  .meta({ id: "Health" });
export type Health = z.infer<typeof HealthSchema>;

/** The signed-in person, as GitLab reports them right now. GET /api/v1/me. */
export const MeSchema = z
  .object({
    gitlabUserId: z.number().int(),
    username: z.string().meta({ example: "sam" }),
    name: z.string().meta({ example: "Sam" }),
    avatarUrl: z.string().nullable(),
    webUrl: z.string().nullable(),
  })
  .meta({ id: "Me" });
export type Me = z.infer<typeof MeSchema>;

/** Error body for every non-2xx JSON response. */
export const ErrorSchema = z
  .object({
    error: z.string().meta({ example: "unauthenticated" }),
    message: z.string(),
  })
  .meta({ id: "Error" });
export type ApiError = z.infer<typeof ErrorSchema>;

/** A GitLab milestone that can act as a sprint. */
export const MilestoneSchema = z
  .object({
    id: z.string().meta({ description: "GitLab global ID" }),
    title: z.string().meta({ example: "Sprint 2" }),
    state: z.enum(["active", "closed"]),
    startDate: z.iso.date().nullable(),
    dueDate: z.iso.date().nullable(),
    webUrl: z.string().nullable(),
  })
  .meta({ id: "Milestone" });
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

export * from "./availability.js";
