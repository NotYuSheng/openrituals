import { z } from "zod";

/**
 * GitLab edition (#4, #101). OpenRituals is built for Free; paid features are used only when
 * the instance has them, and each one is switched on by itself, not by plan name alone.
 */

export const GITLAB_PLANS = ["free", "premium", "ultimate"] as const;
export type GitLabPlan = (typeof GITLAB_PLANS)[number];

/** Paid features an adapter may use (M5). */
export const PAID_FEATURES = [
  "iterations",
  "epics",
  "blockingLinks",
  "healthStatus",
  "weight",
  "multipleAssignees",
  "scopedLabels",
  "burndown",
] as const;
export type PaidFeature = (typeof PAID_FEATURES)[number];

/** Which plan first has each feature, from GitLab's pricing docs. */
export const FEATURE_PLAN: Record<PaidFeature, Exclude<GitLabPlan, "free">> = {
  iterations: "premium",
  epics: "premium",
  blockingLinks: "premium",
  healthStatus: "ultimate",
  weight: "premium",
  multipleAssignees: "premium",
  scopedLabels: "premium",
  burndown: "premium",
};

/** The features a plan includes. */
export function planFeatures(plan: GitLabPlan): Record<PaidFeature, boolean> {
  const rank = { free: 0, premium: 1, ultimate: 2 } as const;
  return Object.fromEntries(
    PAID_FEATURES.map((f) => [f, rank[plan] >= rank[FEATURE_PLAN[f]]]),
  ) as Record<PaidFeature, boolean>;
}

export const EditionSourceSchema = z.enum(["community", "plan", "probe", "assumed"]).meta({
  id: "GitLabEditionSource",
  description:
    "community: Community Edition (always Free); plan: GitLab reported its plan; probe: older Enterprise Edition, found by trying a paid feature; assumed: detection failed or was unclear, so Free",
});

export const GitLabEditionSchema = z
  .object({
    version: z.string().nullable().meta({ example: "19.6.2-ee" }),
    enterprise: z
      .boolean()
      .nullable()
      .meta({ description: "Enterprise Edition code (licensed or not); null if unknown" }),
    plan: z.enum(GITLAB_PLANS).meta({ description: "Free unless a paid plan was found" }),
    source: EditionSourceSchema,
    detectedAt: z.iso.datetime({ offset: true }),
    features: z
      .record(z.enum(PAID_FEATURES), z.boolean())
      .meta({ description: "Paid features this instance has" }),
    note: z
      .string()
      .nullable()
      .meta({ description: "Why detection fell back to Free, or what wasn't checked" }),
  })
  .meta({ id: "GitLabEdition" });
export type GitLabEdition = z.infer<typeof GitLabEditionSchema>;

/** Settings → Edition features: what OpenRituals does on Free, and with a paid edition. */
export const EDITION_ROWS: readonly {
  need: string;
  feature: PaidFeature;
  free: string;
  paid: string;
}[] = [
  {
    need: "Sprint container",
    feature: "iterations",
    free: "Milestones",
    paid: "Iterations and cadences (choose per group)",
  },
  {
    need: "Start and due dates",
    feature: "epics",
    free: 'Issue dates; if a start date is missing, the first day the ticket had "in progress"',
    paid: "Same, plus epic dates",
  },
  {
    need: "Rows above tickets",
    feature: "epics",
    free: "Group by person, project or label",
    paid: "Group by epic (roadmap rows)",
  },
  {
    need: "Dependencies",
    feature: "blockingLinks",
    free: '"Relates to" links shown as info only',
    paid: '"Blocks / blocked by" drawn as arrows; late blockers flagged',
  },
  {
    need: "Ticket health",
    feature: "healthStatus",
    free: "Worked out from dates and capacity",
    paid: "Can also read and write the health status field",
  },
  {
    need: "Estimates",
    feature: "weight",
    free: "Time estimate and time spent",
    paid: "Weight can be used instead",
  },
  {
    need: "Assignees",
    feature: "multipleAssignees",
    free: "One assignee",
    paid: "Several assignees, capacity split between them",
  },
  {
    need: "Burndown",
    feature: "burndown",
    free: "Worked out from issue events",
    paid: "Links to GitLab's own burndown chart",
  },
  {
    need: "Status labels",
    feature: "scopedLabels",
    free: "Ordinary labels; OpenRituals enforces one status",
    paid: "Scoped labels, which GitLab enforces",
  },
];

/** Paid features OpenRituals already uses when available. None until the M5 adapters. */
export const ADAPTERS_BUILT: readonly PaidFeature[] = [];
