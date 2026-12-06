import { z } from "zod";

/**
 * Retro board (#27). Phases run in order; cards are anonymous unless the lead shows authors
 * (then only cards written while authors are shown carry a name, #71), and
 * other people's cards stay hidden while everyone writes; votes are three per person and their
 * totals are shown once voting ends, so early votes don't steer later ones.
 */

export const RETRO_PHASES = ["last_actions", "write", "vote", "actions", "done"] as const;
export const RetroPhaseSchema = z.enum(RETRO_PHASES).meta({ id: "RetroPhase" });
export type RetroPhase = z.infer<typeof RetroPhaseSchema>;

export const PHASE_NAMES: Record<RetroPhase, string> = {
  last_actions: "Last actions",
  write: "Write",
  vote: "Vote",
  actions: "Actions",
  done: "Done",
};

export const RETRO_COLUMNS = ["keep", "change", "try"] as const;
export const RetroColumnSchema = z.enum(RETRO_COLUMNS).meta({ id: "RetroColumn" });
export type RetroColumn = z.infer<typeof RetroColumnSchema>;

export const COLUMN_NAMES: Record<RetroColumn, string> = {
  keep: "Keep",
  change: "Change",
  try: "Try",
};

/** Votes each person has in a retro. */
export const VOTES_EACH = 3;

export const RetroCardSchema = z
  .object({
    id: z.string(),
    column: RetroColumnSchema,
    text: z.string().meta({ description: "Empty for others' cards while everyone writes" }),
    hidden: z.boolean().meta({ description: "Someone else's card, not shown until voting" }),
    mine: z.boolean(),
    fact: z.boolean().meta({ description: "Added from the sprint's data" }),
    author: z.string().nullable().meta({
      description:
        "Author's name: only while authors are shown, and only on cards written while they were",
    }),
    groupedUnder: z.string().nullable().meta({ description: "The card it's grouped with" }),
    votes: z.number().int().nullable().meta({ description: "Shown once voting ends" }),
    myVotes: z.number().int(),
  })
  .meta({ id: "RetroCard" });
export type RetroCard = z.infer<typeof RetroCardSchema>;

export const RetroActionSchema = z
  .object({
    id: z.string(),
    text: z.string(),
    owner: z.string().nullable().meta({ description: "Username" }),
    cardId: z.string().nullable(),
    dueDate: z.iso.date().nullable().meta({ description: "Set as the issue's due date" }),
    status: z.enum(["proposed", "approving", "approved"]),
    issue: z
      .object({
        ref: z.string(),
        url: z.string(),
        state: z
          .enum(["open", "closed"])
          .nullable()
          .meta({ description: "Read at the next retro" }),
      })
      .nullable(),
  })
  .meta({ id: "RetroAction" });
export type RetroAction = z.infer<typeof RetroActionSchema>;

export const RetroSchema = z
  .object({
    id: z.string(),
    group: z.string(),
    milestone: z.object({ id: z.string(), title: z.string() }),
    phase: RetroPhaseSchema,
    timerEndsAt: z.iso.datetime({ offset: true }).nullable(),
    hideAuthors: z.boolean().meta({
      description:
        "Cards don't show their authors; a new retro follows the team's cadence.retroAnonymous (#279)",
    }),
    createdAt: z.iso.datetime({ offset: true }),
    version: z.number().int().meta({ description: "Changes on every update; events carry it" }),
  })
  .meta({ id: "Retro" });
export type Retro = z.infer<typeof RetroSchema>;

export const RetroStateSchema = z
  .object({
    retro: RetroSchema,
    lead: z.boolean().meta({ description: "You can change the phase, timer, groups and actions" }),
    canWrite: z.boolean().meta({ description: "Your GitLab sign-in can create issues" }),
    cards: z.array(RetroCardSchema),
    votesLeft: z.number().int(),
    actions: z.array(RetroActionSchema),
    lastActions: z.array(RetroActionSchema).meta({
      description: "Approved actions from the team's previous retro, with their issue's state now",
    }),
    facts: z.array(z.string()).meta({ description: "Suggested cards from the sprint's data" }),
    writers: z.number().int().meta({ description: "People who have added a card" }),
    people: z
      .array(z.object({ username: z.string(), name: z.string() }))
      .meta({ description: "The team, for action owners (once actions are agreed)" }),
  })
  .meta({ id: "RetroState" });
export type RetroState = z.infer<typeof RetroStateSchema>;

export const RetroListSchema = z
  .object({
    retros: z.array(RetroSchema),
  })
  .meta({ id: "RetroList" });

export const RetroChangeSchema = z
  .object({
    phase: RetroPhaseSchema.optional(),
    timerMinutes: z.number().int().min(0).max(120).optional().meta({
      description: "Start a timer for this many minutes; 0 stops it",
    }),
    hideAuthors: z.boolean().optional().meta({
      description:
        "false shows authors on cards written from now on; cards already written stay anonymous",
    }),
  })
  .meta({ id: "RetroChange" });

export const NewCardSchema = z
  .object({
    column: RetroColumnSchema,
    text: z.string().trim().min(1).max(500),
    fact: z.boolean().default(false),
    named: z.boolean().default(false).meta({
      description:
        "The writer saw authors shown; the card carries a name only if they still are when it's saved",
    }),
  })
  .meta({ id: "NewRetroCard" });

export const CardChangeSchema = z
  .object({
    text: z.string().trim().min(1).max(500).optional().meta({ description: "Your own cards only" }),
    groupedUnder: z.string().nullable().optional().meta({ description: "Leads only" }),
  })
  .meta({ id: "RetroCardChange" });

export const NewActionSchema = z
  .object({
    text: z.string().trim().min(1).max(250),
    owner: z.string().min(1).nullable().default(null),
    cardId: z.string().nullable().default(null),
    dueDate: z.iso.date().nullable().default(null),
  })
  .meta({ id: "NewRetroAction" });

export const ActionChangeSchema = z
  .object({
    text: z.string().trim().min(1).max(250).optional(),
    owner: z.string().min(1).nullable().optional(),
    dueDate: z.iso.date().nullable().optional(),
  })
  .meta({ id: "RetroActionChange" });

export const ApproveActionSchema = z
  .object({
    project: z.string().min(1).max(300).meta({
      description: "Project to create the issue in (full path)",
      example: "my-team/core",
    }),
  })
  .meta({ id: "ApproveRetroAction" });

/**
 * Facts from the sprint's health and capacity, as candidate cards: what was finished, what
 * slipped, how estimates compared with time spent.
 */
export function sprintFacts(h: {
  totals: { items: number; openItems: number; estimate: number; spent: number };
  team: { reasons: readonly { message: string }[] };
  hoursPerDay: number;
}): string[] {
  const days = (s: number) => Math.round((s / (h.hoursPerDay * 3600)) * 10) / 10;
  const done = h.totals.items - h.totals.openItems;
  const facts = [`${done} of ${h.totals.items} tickets finished`];
  if (h.totals.estimate) {
    facts.push(`${days(h.totals.estimate)} days estimated, ${days(h.totals.spent)} days logged`);
  }
  for (const r of h.team.reasons) facts.push(r.message);
  return facts;
}
