import { z } from "zod";
import { RagLevelSchema } from "./rag.js";

/**
 * LLM assistance for rituals (#145): a model the instance configures suggests and reviews;
 * people decide. It never writes anything itself.
 */

export const AssistStatusSchema = z
  .object({
    available: z.boolean().meta({ description: "This instance has a model configured" }),
    model: z.string().nullable(),
    planning: z.boolean().meta({ description: "The team turned it on for planning" }),
    standups: z.boolean().meta({ description: "The team turned it on for standups" }),
    includeNames: z
      .boolean()
      .meta({ description: "Whether people's names are sent; otherwise they're replaced" }),
  })
  .meta({ id: "AssistStatus" });
export type AssistStatus = z.infer<typeof AssistStatusSchema>;

const Sent = z.string().meta({ description: "Exactly what was sent to the model, for the record" });

export const GoalOptionsSchema = z
  .object({
    options: z
      .array(z.object({ goal: z.string(), why: z.string() }))
      .meta({ description: "Two or three sprint goals to choose from, with reasons" }),
    sent: Sent,
  })
  .meta({ id: "GoalOptions" });
export type GoalOptions = z.infer<typeof GoalOptionsSchema>;

/** What a goal check looks at, in order. */
export const GOAL_CRITERIA = [
  "single_focus",
  "outcome",
  "verifiable",
  "achievable",
  "aligned",
] as const;
export type GoalCriterion = (typeof GOAL_CRITERIA)[number];
export const GOAL_CRITERION_NAME: Record<GoalCriterion, string> = {
  single_focus: "One focus",
  outcome: "An outcome, not a ticket list",
  verifiable: "Clear when it's met",
  achievable: "Doable in the time and people there are",
  aligned: "The chosen tickets serve it",
};

export const GoalCheckInputSchema = z
  .object({
    goal: z.string().trim().min(1).max(1000),
    items: z
      .array(z.object({ ref: z.string().min(1).max(300), assignees: z.array(z.string()).max(10) }))
      .max(300)
      .optional()
      .meta({ description: "The plan's tickets as shown, saved or not; without, the saved plan" }),
  })
  .meta({ id: "GoalCheckInput" });

export const GoalCheckSchema = z
  .object({
    criteria: z.array(
      z.object({
        id: z.enum(GOAL_CRITERIA),
        ok: z.boolean(),
        note: z.string().meta({ description: "Why, in a sentence" }),
      }),
    ),
    summary: z.string(),
    rewrite: z.string().nullable().meta({ description: "A clearer goal, if it would help" }),
    sent: Sent,
  })
  .meta({ id: "GoalCheck" });
export type GoalCheck = z.infer<typeof GoalCheckSchema>;

export const TidyInputSchema = z
  .object({
    done: z.string().max(2000).default(""),
    next: z.string().max(2000).default(""),
    blockers: z.string().max(2000).default(""),
    rag: RagLevelSchema.nullable().default(null),
  })
  .meta({ id: "TidyInput" });

export const TidySchema = z
  .object({
    done: z.string(),
    next: z.string(),
    blockers: z.string(),
    missing: z.array(z.string()).meta({
      description: "For amber or red: what the ask doesn't say yet (what, from whom, by when)",
    }),
    sent: Sent,
  })
  .meta({ id: "Tidy" });
export type Tidy = z.infer<typeof TidySchema>;

/** References and mentions in text (#12, !34, core#5, @name), which tidying must keep as written. */
export function keptTokens(text: string): string[] {
  // A mention's dots must sit between name parts: "@sam." at a sentence's end is "@sam".
  return [...text.matchAll(/(?:[\w.-]+\/)*[\w.-]*[#!]\d+|@[\w-]+(?:\.[\w-]+)*/g)]
    .map((m) => m[0])
    .sort();
}
