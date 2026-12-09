import { z } from "zod";
import { RagLevelSchema } from "./rag.js";
import { STANDUP_REPLY_MAX, STANDUP_TEXT_MAX, TEAM_MESSAGE_MAX } from "./standup.js";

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
    messages: z
      .boolean()
      .default(true)
      .meta({ description: "Refine in replies and the team conversation (#507)" }),
    retros: z
      .boolean()
      .default(false)
      .meta({ description: "The team turned it on for retros (#237)" }),
    health: z
      .boolean()
      .default(true)
      .meta({ description: "It's on for Health (#384; on unless the team turned it off, #388)" }),
    includeNames: z
      .boolean()
      .meta({ description: "Whether people's names are sent; otherwise they're replaced" }),
    problem: z.string().nullable().default(null).meta({
      description: "Why the team's own connection can't be used (#202), e.g. its key can't be read",
    }),
  })
  .meta({ id: "AssistStatus" });
export type AssistStatus = z.infer<typeof AssistStatusSchema>;

const Sent = z.string().meta({ description: "Exactly what was sent to the model, for the record" });

/**
 * A question the goal coach asks before suggesting (#225), when something it needs isn't known:
 * the product's direction, what matters most this sprint, anything fixed in time.
 */
export const GoalQuestionSchema = z
  .object({
    id: z.string().max(40),
    question: z.string(),
    choices: z
      .array(z.string())
      .max(6)
      .meta({ description: "Answers to pick from; any other answer can be typed" }),
  })
  .meta({ id: "GoalQuestion" });
export type GoalQuestion = z.infer<typeof GoalQuestionSchema>;

/** Longest answer to a goal coach question (#319). */
export const GOAL_ANSWER_MAX = 2000;

export const GoalAnswerSchema = z
  .object({
    id: z.string().max(40),
    question: z.string().max(300),
    // Room for some context (#319), not a sentence only.
    answer: z.string().trim().min(1).max(GOAL_ANSWER_MAX),
  })
  .meta({ id: "GoalAnswer" });
export type GoalAnswer = z.infer<typeof GoalAnswerSchema>;

export const GoalOptionSchema = z
  .object({
    goal: z.string().meta({ description: "One objective, as an outcome" }),
    why: z.string().meta({ description: "Why it matters now" }),
    measure: z.string().default("").meta({ description: "How the team will know it's met" }),
    serves: z
      .array(z.string())
      .default([])
      .meta({ description: "The tickets that serve it; the rest are knowingly extra" }),
  })
  .meta({ id: "GoalOption" });
export type GoalOption = z.infer<typeof GoalOptionSchema>;

export const GoalOptionsSchema = z
  .object({
    options: z
      .array(GoalOptionSchema)
      .meta({ description: "Two or three sprint goals to choose from; empty while asking" }),
    questions: z.array(GoalQuestionSchema).default([]).meta({
      description: "Asked first when something's missing; answer them and ask again",
    }),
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
  "flexible",
  "aligned",
] as const;
export type GoalCriterion = (typeof GOAL_CRITERIA)[number];
export const GOAL_CRITERION_NAME: Record<GoalCriterion, string> = {
  single_focus: "One focus",
  outcome: "An outcome, not a ticket list",
  verifiable: "Clear when it's met",
  achievable: "Doable in the time and people there are",
  flexible: "Leaves room to trade tickets and still meet it",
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
    answers: z
      .array(z.lazy(() => GoalAnswerSchema))
      .max(6)
      .optional()
      .meta({ description: "Answers given to the goal coach (#225), for context" }),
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

/** What a product goal check looks at (#263), in order. */
export const PRODUCT_GOAL_CRITERIA = [
  "outcome",
  "single_focus",
  "measurable",
  "horizon",
  "guides",
] as const;
export type ProductGoalCriterion = (typeof PRODUCT_GOAL_CRITERIA)[number];
export const PRODUCT_GOAL_CRITERION_NAME: Record<ProductGoalCriterion, string> = {
  outcome: "An outcome for users or the business, not a feature list",
  single_focus: "One goal",
  measurable: "You can tell when it's met",
  horizon: "Months away, not one sprint",
  guides: "Helps choose each sprint's goal",
};

export const ProductGoalCheckInputSchema = z
  .object({ goal: z.string().trim().min(1).max(500) })
  .meta({ id: "ProductGoalCheckInput" });

export const ProductGoalCheckSchema = z
  .object({
    criteria: z.array(
      z.object({
        id: z.enum(PRODUCT_GOAL_CRITERIA),
        ok: z.boolean(),
        note: z.string().meta({ description: "Why, in a sentence" }),
      }),
    ),
    summary: z.string(),
    rewrite: z
      .string()
      .nullable()
      .meta({ description: "A clearer product goal, if it would help; never saved" }),
    sent: Sent,
  })
  .meta({ id: "ProductGoalCheck" });
export type ProductGoalCheck = z.infer<typeof ProductGoalCheckSchema>;

export const TidyInputSchema = z
  .object({
    // As long as the update's own parts (#504).
    done: z.string().max(STANDUP_TEXT_MAX).default(""),
    next: z.string().max(STANDUP_TEXT_MAX).default(""),
    blockers: z.string().max(STANDUP_TEXT_MAX).default(""),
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

/** A reply, comment or team message to refine (#507). */
export const RefineMessageInputSchema = z
  .object({
    text: z.string().trim().min(1).max(TEAM_MESSAGE_MAX),
    kind: z
      .enum(["reply", "team"])
      .meta({ description: "A reply or comment on an update, or a team conversation message" }),
  })
  // As long as what it refines may be (#508 review): a reply is shorter than a team message.
  .refine((r) => r.text.length <= refineMax(r.kind), {
    message: `A reply is at most ${STANDUP_REPLY_MAX} characters`,
    path: ["text"],
  })
  .meta({ id: "RefineMessageInput" });

/** The longest text a refine is for, and may answer with (#507). */
export const refineMax = (kind: "reply" | "team") =>
  kind === "reply" ? STANDUP_REPLY_MAX : TEAM_MESSAGE_MAX;

/** The refined text, not posted (#507). */
export const RefineMessageSchema = z
  .object({ text: z.string(), sent: Sent })
  .meta({ id: "RefineMessage" });
export type RefineMessage = z.infer<typeof RefineMessageSchema>;

/**
 * The same references and mentions in both texts. GitLab usernames ignore case, and a mention
 * comes back from hidden names in the username's own case, so "@Jordan" and "@jordan" match.
 */
export function keepsTokens(before: string, after: string): boolean {
  const key = (t: string) =>
    keptTokens(t)
      .map((x) => x.toLowerCase())
      .sort()
      .join(" ");
  return key(before) === key(after);
}

/** References and mentions in text (#12, !34, core#5, @name), which tidying must keep as written. */
export function keptTokens(text: string): string[] {
  // A mention's dots must sit between name parts: "@sam." at a sentence's end is "@sam".
  return [...text.matchAll(/(?:[\w.-]+\/)*[\w.-]*[#!]\d+|@[\w-]+(?:\.[\w-]+)*/g)]
    .map((m) => m[0])
    .sort();
}

/**
 * A team's own LLM connection (#202), used for its assistance instead of the instance's. The
 * key is never sent back, only whether one is set.
 */
export const LlmProviderSchema = z.enum(["openai", "anthropic"]).meta({
  id: "LlmProvider",
  description: "openai: any OpenAI-compatible endpoint (OpenAI, vLLM, Ollama, LM Studio…)",
});

export const TeamLlmSchema = z
  .object({
    source: z.enum(["team", "instance", "none"]).meta({
      description: "Whose connection assistance uses: the team's, the instance's, or none",
    }),
    team: z
      .object({
        provider: LlmProviderSchema,
        baseUrl: z.string(),
        model: z.string(),
        timeoutSeconds: z.number().int(),
        keySet: z.boolean().meta({ description: "Whether an API key is stored (never shown)" }),
      })
      .nullable(),
    instance: z.object({ model: z.string().nullable() }).meta({
      description: "The instance's own connection, used when the team sets none",
    }),
    allowPrivate: z.boolean().meta({
      description: "Whether this instance lets teams use endpoints on private network addresses",
    }),
  })
  .meta({ id: "TeamLlm" });
export type TeamLlm = z.infer<typeof TeamLlmSchema>;

const llmFields = {
  provider: LlmProviderSchema,
  baseUrl: z.url().max(500).meta({ example: "https://api.openai.com/v1" }),
  apiKey: z.string().max(500).nullable().optional().meta({
    description: "A new key; null clears it; left out keeps the stored one",
  }),
  timeoutSeconds: z.number().int().min(5).max(600).default(120),
};

export const TeamLlmInputSchema = z
  .object({ ...llmFields, model: z.string().trim().min(1).max(200) })
  .meta({ id: "TeamLlmInput" });

export const LlmTestInputSchema = z
  .object({ ...llmFields, model: z.string().trim().max(200).optional() })
  .meta({ id: "LlmTestInput" });

export const LlmTestSchema = z
  .object({
    ok: z.boolean(),
    message: z.string().meta({ description: "What happened, in plain words" }),
    models: z.array(z.string()).meta({ description: "The models the endpoint offers" }),
  })
  .meta({ id: "LlmTest" });
export type LlmTest = z.infer<typeof LlmTestSchema>;

/**
 * Draft retro notes (#237): cards a person might write, from their own sprint, for them alone
 * to edit, add or discard. Nothing is posted for them.
 */
export const RetroNotesSchema = z
  .object({
    keep: z.array(z.string()).meta({ description: "What went well" }),
    change: z.array(z.string()).meta({ description: "What went badly" }),
    try: z.array(z.string()).meta({ description: "What we can do better" }),
    sent: Sent,
  })
  .meta({ id: "RetroNotes" });
export type RetroNotes = z.infer<typeof RetroNotesSchema>;

/** A retro card to refine (#277): its text and the column it's for. */
export const RetroCardRefineInputSchema = z
  .object({
    column: z.enum(["keep", "change", "try"]),
    text: z.string().trim().min(1).max(500),
  })
  .meta({ id: "RetroCardRefineInput" });

export const RetroCardRefineSchema = z
  .object({
    text: z.string().meta({ description: "A clearer card, at most 500 characters; not added" }),
    sent: Sent,
  })
  .meta({ id: "RetroCardRefine" });
export type RetroCardRefine = z.infer<typeof RetroCardRefineSchema>;

/**
 * Groups of retro cards that say the same thing (#372), suggested at the Decide step; the lead
 * groups each with one press, or not. Each card is in one suggestion at most.
 */
export const RetroGroupsSchema = z
  .object({
    groups: z.array(
      z.object({
        head: z.string().meta({ description: "The card the others go under" }),
        cards: z
          .array(z.string())
          .min(1)
          .meta({ description: "The cards that go under it: ungrouped, none with cards under it" }),
        why: z.string().meta({ description: "Why they say the same thing, in one sentence" }),
      }),
    ),
    sent: Sent,
  })
  .meta({ id: "RetroGroups" });
export type RetroGroups = z.infer<typeof RetroGroupsSchema>;

/** The query for what to do about someone amber or red on Health (#384). */
export const HealthAdviceQuerySchema = z.object({
  milestone: z.string().min(1).max(200),
  username: z.string().min(1).max(255),
  today: z.iso.date().optional(),
});

/** A project's issue templates (#438), by name, as GitLab has them. */
export const IssueTemplatesSchema = z
  .object({
    project: z.string(),
    templates: z.array(z.object({ name: z.string(), content: z.string() })),
  })
  .meta({ id: "IssueTemplates" });
export type IssueTemplates = z.infer<typeof IssueTemplatesSchema>;

/** A project's labels in GitLab (#470), its own and its groups', for a new ticket. */
export const ProjectLabelsSchema = z
  .object({
    project: z.string(),
    labels: z.array(z.object({ name: z.string(), description: z.string().nullable() })),
  })
  .meta({ id: "ProjectLabels" });
export type ProjectLabels = z.infer<typeof ProjectLabelsSchema>;

export const IssueDraftInputSchema = z
  .object({
    project: z.string().min(1).max(300),
    template: z.string().max(200).nullable().default(null).meta({
      description: "The template to follow, by name; null for none",
    }),
    note: z.string().trim().min(1).max(2000).meta({ description: "What the ticket is about" }),
    milestone: z.string().min(1).max(200).nullable().default(null).meta({
      description:
        "A sprint whose finished tickets, with the time they took, calibrate the estimate (#470)",
    }),
  })
  .meta({ id: "IssueDraftInput" });

/** A new ticket drafted from a note (#438), to edit before it's created: nothing is created. */
export const IssueDraftSchema = z
  .object({
    title: z.string(),
    description: z.string(),
    estimateDays: z.number().nullable().default(null).meta({
      description: "Suggested estimate in days of 8 hours (#470); null when the model gave none",
    }),
    estimateWhy: z.string().default("").meta({ description: "What the estimate assumes" }),
    labels: z.array(z.string()).default([]).meta({
      description: "Suggested labels, only ones the project has in GitLab (#470)",
    }),
    sent: Sent,
  })
  .meta({ id: "IssueDraft" });
export type IssueDraft = z.infer<typeof IssueDraftSchema>;

export const GoalOutcomeQuerySchema = z.object({
  milestone: z.string().min(1).max(200),
});

/** Whether the sprint goal was met, as the assistant reads it (#419): a suggestion only. */
export const GoalOutcomeAdviceSchema = z
  .object({
    outcome: z.enum(["met", "partly", "not_met"]),
    why: z.string().meta({ description: "Why, in a sentence or two, from the tickets sent" }),
    sent: Sent,
  })
  .meta({ id: "GoalOutcomeAdvice" });
export type GoalOutcomeAdvice = z.infer<typeof GoalOutcomeAdviceSchema>;

/** What the assistant suggests doing for someone amber or red (#384): advice only. */
export const HealthAdviceSchema = z
  .object({
    actions: z
      .array(
        z.object({
          text: z.string().meta({ description: "A concrete action, in one sentence" }),
          why: z.string().meta({ description: "Why it helps, in one short sentence" }),
        }),
      )
      .meta({ description: "Two to four, most useful first; none changed or posted" }),
    sent: Sent,
  })
  .meta({ id: "HealthAdvice" });
export type HealthAdvice = z.infer<typeof HealthAdviceSchema>;

/** Without assistance (#237): a nudge per column, for people new to writing retro notes. */
export const RETRO_PROMPTS = {
  keep: [
    "A ticket that went well, and why",
    "Something someone did that helped you",
    "A habit worth keeping",
  ],
  change: [
    "Where you got stuck or waited, and on what",
    "A ticket that slipped: what got in the way",
    "Something that cost more time than it should have",
  ],
  try: [
    "One small change that would have helped this sprint",
    "Something to stop, start or do differently",
    "Help you'd like from the team",
  ],
} as const;

// ---------- Estimates (#341) ----------

/** The most tickets estimated at once. */
export const ESTIMATE_MAX = 30;

export const EstimateRequestSchema = z
  .object({
    refs: z.array(z.string().min(1).max(300)).min(1).max(ESTIMATE_MAX).meta({
      description:
        "Refinement's tickets to estimate; ones that already have an estimate are left out",
    }),
  })
  .meta({ id: "EstimateRequest" });

export const EstimateSuggestionsSchema = z
  .object({
    estimates: z
      .array(
        z.object({
          ref: z.string(),
          days: z
            .number()
            .meta({ description: "Suggested estimate in days (8 hours), to the half day" }),
          reason: z.string().meta({ description: "Why, in a line" }),
          options: z
            .array(
              z.object({
                days: z.number(),
                assumes: z.string().meta({ description: "What this estimate takes for granted" }),
              }),
            )
            .default([])
            .meta({
              description:
                "Two or three estimates with what each assumes (#392), smallest first; `days` is the one the model would pick. The assignee decides.",
            }),
        }),
      )
      .meta({ description: "One per ticket the model could estimate" }),
    skipped: z
      .array(z.string())
      .meta({ description: "Tickets left out: estimated already, or not in refinement" }),
    sent: Sent,
  })
  .meta({ id: "EstimateSuggestions" });
export type EstimateSuggestions = z.infer<typeof EstimateSuggestionsSchema>;
