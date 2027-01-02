import { z } from "zod";
import { ACTION_ANSWERS, ActionCardSchema } from "./prep.js";
import type { SprintItem } from "./sprints.js";
import { hasBlockers } from "./standup.js";

/**
 * Retro board (#27). Phases run in order; cards are anonymous unless the lead shows authors
 * (then only cards written while authors are shown carry a name, #71), and
 * other people's cards stay hidden while everyone writes; votes are three per person and their
 * totals are shown once voting ends, so early votes don't steer later ones.
 */

export const RETRO_PHASES = ["last_actions", "write", "vote", "actions", "done"] as const;
export const RetroPhaseSchema = z.enum(RETRO_PHASES).meta({ id: "RetroPhase" });
export type RetroPhase = z.infer<typeof RetroPhaseSchema>;

/**
 * The order of a retro's first two steps (#374): last retro's actions then Write, or Write first
 * (written on your own before the session) and last retro's actions together at its start.
 */
export const RETRO_ORDERS = ["last_actions_first", "write_first"] as const;
export const RetroOrderSchema = z.enum(RETRO_ORDERS).meta({ id: "RetroOrder" });
export type RetroOrder = z.infer<typeof RetroOrderSchema>;

/**
 * How a retro moves between its steps (#413): free, each step a tab anyone opens (for a team
 * in one room or on a shared screen), or lead, where the lead moves everyone's screen.
 */
export const RetroStepsSchema = z.enum(["free", "lead"]).meta({ id: "RetroSteps" });
export type RetroSteps = z.infer<typeof RetroStepsSchema>;

/**
 * The steps in the order this retro goes through them (#374). A retro that decides each card
 * together agrees its actions at Decide (#398), so it has no Actions step; dot votes keep it,
 * where the totals show.
 */
export function retroPhases(
  order: RetroOrder = "last_actions_first",
  voting: RetroVoting = "dots",
): readonly RetroPhase[] {
  const all: readonly RetroPhase[] =
    order === "write_first" ? ["write", "last_actions", "vote", "actions", "done"] : RETRO_PHASES;
  return voting === "decide" ? all.filter((p) => p !== "actions") : all;
}

/**
 * Whether a step is done before the sprint session, on your own, or in it, together (#376):
 * only Write, when the team writes first.
 */
export function phaseWhen(phase: RetroPhase, order: RetroOrder = "last_actions_first") {
  return order === "write_first" && phase === "write" ? ("before" as const) : ("session" as const);
}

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
    hidden: z.boolean().meta({
      description:
        "Someone else's card, not shown until voting, unless the retro shows cards while writing (#394)",
    }),
    mine: z.boolean(),
    fact: z.boolean().meta({ description: "Added from the sprint's data" }),
    author: z.string().nullable().meta({
      description:
        "Author's name: only while authors are shown, and only on cards written while they were",
    }),
    authorAvatarUrl: z.string().nullable().default(null).meta({
      description: "The author's GitLab picture, with the name and only when it's shown (#382)",
    }),
    groupedUnder: z.string().nullable().meta({ description: "The card it's grouped with" }),
    votes: z.number().int().nullable().meta({ description: "Shown once voting ends" }),
    myVotes: z.number().int(),
    decision: z.enum(["agree", "disagree"]).nullable().default(null).meta({
      description:
        "The team's decision on it (#345), recorded by a lead when the team decides each card; null until decided",
    }),
  })
  .meta({ id: "RetroCard" });
export type RetroCard = z.infer<typeof RetroCardSchema>;

export const ACTION_REVIEWS = ["done", "forward", "dropped"] as const;
export type ActionReview = (typeof ACTION_REVIEWS)[number];

export const ReviewActionSchema = z
  .object({
    review: z.enum(ACTION_REVIEWS).nullable().meta({
      description:
        "done, forward (added to this retro's proposed actions) or dropped; null clears it",
    }),
    decision: z.enum(["agree", "disagree"]).nullable().optional().meta({
      description:
        "At Decide (#458), for an action brought forward: agree commits to it again (it stays brought forward), disagree drops it, null leaves it undecided (still brought forward). Required there; review is then implied.",
    }),
  })
  .meta({ id: "ReviewAction" });

/** What someone said before the retro about one of the last one's actions (#594). */
export const RetroActionAnswerSchema = z
  .object({
    person: z
      .object({ username: z.string(), name: z.string(), avatarUrl: z.string().nullable() })
      .nullable()
      .meta({ description: "null for someone who has left the team" }),
    answer: z.enum(ACTION_ANSWERS),
    note: z.string(),
  })
  .meta({ id: "RetroActionAnswer" });
export type RetroActionAnswer = z.infer<typeof RetroActionAnswerSchema>;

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
    review: z.enum(ACTION_REVIEWS).nullable().default(null).meta({
      description:
        "At the next retro, what became of it (#368): done, brought forward or dropped; null until a lead says",
    }),
    decided: z.enum(["agree", "disagree"]).nullable().default(null).meta({
      description:
        "Brought forward, then at the next retro's Decide (#458): committed to (agree) or dropped (disagree); null until decided there",
    }),
    carriedFrom: z.string().nullable().default(null).meta({
      description: "The last retro's action this one was brought forward from (#368)",
    }),
    carriedOverFrom: z.string().nullable().default(null).meta({
      description: "Among lastActions: the sprint whose retro it had been carried over from (#594)",
    }),
    answers: z.array(RetroActionAnswerSchema).default([]).meta({
      description:
        "Among lastActions: what people said about it beforehand (#594), by name in every retro, its owner's first",
    }),
    from: z
      .object({
        title: z.string(),
        ...ActionCardSchema.shape,
        // Without them in a copy kept for offline from before (#598 review).
        text: ActionCardSchema.shape.text.default(""),
        author: ActionCardSchema.shape.author.default(null),
      })
      .nullable()
      .default(null)
      .meta({
        description:
          "For last retro's actions: the card it came from (#368), through any carrying over (#597)",
      }),
  })
  .meta({ id: "RetroAction" });
export type RetroAction = z.infer<typeof RetroActionSchema>;

export const RetroSchema = z
  .object({
    id: z.string(),
    group: z.string(),
    milestone: z.object({ id: z.string(), title: z.string() }),
    phase: RetroPhaseSchema,
    timerEndsAt: z.iso.datetime({ offset: true }).nullable().meta({
      description: "When a running timer ends; null when paused or not set",
    }),
    timerPausedLeft: z.number().int().nullable().default(null).meta({
      description: "Seconds left on a paused timer (#281); null when it isn't paused",
    }),
    timerTotal: z.number().int().nullable().default(null).meta({
      description: "The timer's length in seconds, for its progress (#281); null with no timer",
    }),
    hideAuthors: z.boolean().meta({
      description:
        "Cards don't show their authors; a new retro follows the team's cadence.retroAnonymous (#279)",
    }),
    voting: z.enum(["dots", "decide"]).default("dots").meta({
      description: "How the vote step goes (#345), from the team's cadence.retroVoting",
    }),
    cardsWhileWriting: z.enum(["hidden", "shown"]).default("hidden").meta({
      description:
        "Others' cards while writing (#394): from the team's cadence.retroCardsWhileWriting when it opened; a lead can change it",
    }),
    order: RetroOrderSchema.default("last_actions_first").meta({
      description:
        "The order of the first two steps (#374), from the team's cadence.retroOrder when it opened",
    }),
    steps: RetroStepsSchema.default("free").meta({
      description:
        "How it moves between steps (#413), from the team's cadence.retroSteps when it opened: free (each step's actions work until it's committed) or lead (only on the step the lead moved it to)",
    }),
    createdAt: z.iso.datetime({ offset: true }),
    version: z.number().int().meta({ description: "Changes on every update; events carry it" }),
  })
  .meta({ id: "Retro" });
export type Retro = z.infer<typeof RetroSchema>;

/** A ticket behind a sprint fact (#284). */
export const RetroFactTicketSchema = z
  .object({
    ref: z.string(),
    title: z.string(),
    url: z.string(),
    note: z.string().meta({ description: "What about it, e.g. its status or estimate and time" }),
  })
  .meta({ id: "RetroFactTicket" });

/** A fact from the sprint's data, with the tickets behind it (#284). */
export const RetroFactSchema = z
  .object({
    text: z.string(),
    tickets: z.array(RetroFactTicketSchema),
    more: z.number().int().default(0).meta({
      description: "Tickets behind it that aren't listed (only so many are)",
    }),
  })
  .meta({ id: "RetroFact" });
export type RetroFact = z.infer<typeof RetroFactSchema>;

/** Someone behind a standup in the sprint data (#459). */
const RetroDataPersonSchema = z.object({
  username: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
});

/** A ticket, or a standup, behind something worth talking about (#459). */
export const RetroDataItemSchema = z
  .object({
    ref: z.string().nullable().meta({ description: "The ticket; null for a standup" }),
    title: z.string(),
    url: z.string().nullable(),
    note: z
      .string()
      .meta({ description: "What about it: its estimate and time, its status, or what was said" }),
    date: z.iso.date().nullable().default(null).meta({ description: "A standup's day" }),
    person: RetroDataPersonSchema.nullable()
      .default(null)
      .meta({ description: "A standup's author" }),
  })
  .meta({ id: "RetroDataItem" });
export type RetroDataItem = z.infer<typeof RetroDataItemSchema>;

/** Something in the sprint worth talking about (#459), as a question, with what's behind it. */
export const RetroTopicSchema = z
  .object({
    kind: z.enum(["over_estimate", "added", "unfinished", "rough_days", "blockers", "health"]),
    question: z.string(),
    fact: z.string().meta({ description: "As a card's What, when a card is started from it" }),
    items: z.array(RetroDataItemSchema),
    total: z
      .number()
      .int()
      .meta({ description: "How many are behind it; only so many are listed" }),
  })
  .meta({ id: "RetroTopic" });
export type RetroTopic = z.infer<typeof RetroTopicSchema>;

/** The sprint in a few numbers (#459). */
export const RetroSummarySchema = z
  .object({
    planned: z
      .number()
      .int()
      .meta({ description: "Tickets planned (all in the sprint, without a plan to go by)" }),
    finished: z.number().int().meta({ description: "Of those planned, finished" }),
    added: z.number().int().nullable().meta({
      description: "Tickets added after the sprint started; null without a plan to compare with",
    }),
    carrying: z.number().int().meta({ description: "Tickets still open" }),
    estimatedDays: z.number().nullable().meta({ description: "Null when nothing was estimated" }),
    loggedDays: z.number(),
  })
  .meta({ id: "RetroSummary" });
export type RetroSummary = z.infer<typeof RetroSummarySchema>;

/** The sprint's data for the retro (#459): numbers, and only what stands out. */
export const RetroSprintDataSchema = z
  .object({
    summary: RetroSummarySchema,
    topics: z.array(RetroTopicSchema),
  })
  .meta({ id: "RetroSprintData" });
export type RetroSprintData = z.infer<typeof RetroSprintDataSchema>;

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
    facts: z.array(z.string()).meta({
      description: "Suggested cards from the sprint's data (the same as factDetails' texts)",
    }),
    factDetails: z.array(RetroFactSchema).default([]).meta({
      description: "Each fact with the tickets behind it (#284)",
    }),
    sprintData: z
      .object({ everyone: RetroSprintDataSchema, mine: RetroSprintDataSchema })
      .nullable()
      .default(null)
      .meta({
        description:
          "The sprint's data while cards are written (#459): for the whole team, and for your own tickets and standups",
      }),
    writers: z.number().int().meta({ description: "People who have added a card" }),
    waitsFor: z
      .object({ id: z.string(), milestone: z.object({ id: z.string(), title: z.string() }) })
      .nullable()
      .default(null)
      .meta({
        description:
          "The earlier sprint's retro, while it isn't committed and its milestone is still open (#457): this one takes no cards until then. Null when nothing is in the way",
      }),
    people: z
      .array(
        z.object({
          username: z.string(),
          name: z.string(),
          avatarUrl: z.string().nullable().default(null),
        }),
      )
      .meta({
        description:
          "The team, with pictures: at the Last actions step (whose last retro's actions are, #368) and once actions are agreed (owners)",
      }),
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
    reopen: z.boolean().optional().meta({
      description:
        "Needed, as true, to move a finished retro back to a step (#607); otherwise that's refused (409 `finished`)",
    }),
    timerMinutes: z.number().int().min(0).max(120).optional().meta({
      description: "Start a timer for this many minutes; 0 stops it",
    }),
    timer: z.enum(["pause", "resume", "stop"]).optional().meta({
      description: "Pause a running timer, resume a paused one, or stop it (#281)",
    }),
    timerTotalMinutes: z.number().int().min(1).max(120).optional().meta({
      description:
        "Change a running or paused timer's length (#283); the time used still counts, so the time left becomes the new length less it",
    }),
    timerAdjustSeconds: z.number().int().min(-600).max(600).optional().meta({
      description: "Add (or, negative, take away) seconds on a running or paused timer (#281)",
    }),
    hideAuthors: z.boolean().optional().meta({
      description:
        "false shows authors on cards written from now on; cards already written stay anonymous",
    }),
    cardsWhileWriting: z.enum(["hidden", "shown"]).optional().meta({
      description: "Show or hide others' cards while writing (#394), for this retro",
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
    text: z.string().trim().min(1).max(500).optional().meta({
      description:
        "Your own cards while writing; at Decide, deciding together (#398), a lead may refine any",
    }),
    groupedUnder: z.string().nullable().optional().meta({ description: "Leads only" }),
    decision: z.enum(["agree", "disagree"]).nullable().optional().meta({
      description:
        "The team's decision on it (#345), when it decides each card; null clears it. Leads only, while voting or agreeing actions",
    }),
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

/** Committing to a retro's actions and finishing it (#398). */
export const CommitRetroSchema = z
  .object({
    project: z.string().min(1).max(300).optional().meta({
      description:
        "Project to file each action's issue in (full path), when the team files them (cadence.retroActionIssues)",
      example: "my-team/core",
    }),
  })
  .meta({ id: "CommitRetro" });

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
  return sprintFactDetails(h, [], (i) => i.state).map((f) => f.text);
}

/** At most this many tickets are listed under a fact. */
const FACT_TICKETS = 8;

/**
 * The sprint's facts with the tickets behind each (#284): the unfinished tickets; those whose
 * logged time is furthest from their estimate; and the tickets behind each Health reason.
 * `status` names a ticket's status (from the team's labels).
 */
export function sprintFactDetails(
  h: {
    totals: { items: number; openItems: number; estimate: number; spent: number };
    team: { reasons: readonly { message: string; refs?: readonly string[] }[] };
    hoursPerDay: number;
  },
  items: readonly Pick<
    SprintItem,
    "ref" | "title" | "webUrl" | "state" | "timeEstimate" | "timeSpent" | "labels"
  >[],
  status: (i: Pick<SprintItem, "state" | "labels">) => string,
): RetroFact[] {
  const days = (s: number) => Math.round((s / (h.hoursPerDay * 3600)) * 10) / 10;
  const dayText = (s: number) => `${days(s)} ${days(s) === 1 ? "day" : "days"}`;
  const ticket = (i: (typeof items)[number], note: string) => ({
    ref: i.ref,
    title: i.title,
    url: i.webUrl,
    note,
  });
  const listed = (all: ReturnType<typeof ticket>[]) => ({
    tickets: all.slice(0, FACT_TICKETS),
    more: Math.max(0, all.length - FACT_TICKETS),
  });
  const done = h.totals.items - h.totals.openItems;
  const facts: RetroFact[] = [
    {
      text: `${done} of ${h.totals.items} tickets finished`,
      ...listed(
        items
          .filter((i) => i.state === "open")
          .map((i) => ticket(i, `not finished: ${status(i).toLowerCase()}`)),
      ),
    },
  ];
  if (h.totals.estimate) {
    facts.push({
      text: `${days(h.totals.estimate)} days estimated, ${days(h.totals.spent)} days logged`,
      // Furthest from their estimate first, either way; time logged with no estimate counts too.
      ...listed(
        items
          .filter((i) => i.timeSpent !== i.timeEstimate)
          .sort(
            (a, b) =>
              Math.abs(b.timeEstimate - b.timeSpent) - Math.abs(a.timeEstimate - a.timeSpent),
          )
          .map((i) =>
            ticket(
              i,
              i.timeEstimate
                ? `${dayText(i.timeEstimate)} estimated, ${dayText(i.timeSpent)} logged`
                : `no estimate, ${dayText(i.timeSpent)} logged`,
            ),
          ),
      ),
    });
  }
  const byRef = new Map(items.map((i) => [i.ref, i]));
  for (const r of h.team.reasons) {
    facts.push({
      text: r.message,
      ...listed(
        (r.refs ?? [])
          .map((ref) => byRef.get(ref))
          .filter((i): i is (typeof items)[number] => Boolean(i))
          .map((i) => ticket(i, status(i))),
      ),
    });
  }
  return facts;
}

/** A ticket took "far longer" than estimated (#459): half as long again, and half a day more. */
const OVER_RATIO = 1.5;
const OVER_MIN_DAYS = 0.5;
/** At most this many things are listed under a topic. */
const TOPIC_ITEMS = 12;

/**
 * The sprint's data for the retro (#459): a few numbers, then only what stands out, each as a
 * question with the tickets or standups behind it. Run once for the team and once for one
 * person's own tickets and standups. Nothing here says who didn't post a standup.
 */
export function retroSprintData(input: {
  items: readonly Pick<
    SprintItem,
    "ref" | "title" | "webUrl" | "state" | "timeEstimate" | "timeSpent" | "labels"
  >[];
  /** The tickets planned when the sprint started (a committed plan); null when not known. */
  planned: ReadonlySet<string> | null;
  standups: readonly {
    date: string;
    rag: "green" | "amber" | "red" | null;
    blockers: string;
    notWorking: boolean;
    person: { username: string; name: string; avatarUrl: string | null };
  }[];
  hoursPerDay: number;
  status: (i: Pick<SprintItem, "ref" | "state" | "labels">) => string;
  /** Health's warnings for the sprint, with the tickets behind each (from before #459). */
  health?: readonly { message: string; refs?: readonly string[] }[];
  /** Only one person's (Mine): a warning with none of their tickets behind it is left out. */
  own?: boolean;
  /** An anonymous retro: standups are listed without their author. */
  anonymous?: boolean;
}): RetroSprintData {
  const { items, planned } = input;
  const days = (s: number) => Math.round((s / (input.hoursPerDay * 3600)) * 10) / 10;
  const dayText = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
  const ticket = (i: (typeof items)[number], note: string): RetroDataItem => ({
    ref: i.ref,
    title: i.title,
    url: i.webUrl,
    note,
    date: null,
    person: null,
  });
  const plannedItems = planned ? items.filter((i) => planned.has(i.ref)) : items;
  // Planned tickets moved out of the sprint still count as planned (#467 review); a person's
  // own count can't see them (their assignees aren't known), so it counts what's left.
  const added = planned ? items.filter((i) => !planned.has(i.ref)) : null;
  const open = items.filter((i) => i.state === "open");
  const estimate = items.reduce((n, i) => n + i.timeEstimate, 0);
  const summary: RetroSummary = {
    planned:
      planned && !input.own ? Math.max(planned.size, plannedItems.length) : plannedItems.length,
    finished: plannedItems.filter((i) => i.state === "closed").length,
    added: added ? added.length : null,
    carrying: open.length,
    estimatedDays: estimate ? days(estimate) : null,
    loggedDays: days(items.reduce((n, i) => n + i.timeSpent, 0)),
  };
  const topics: RetroTopic[] = [];
  const topic = (t: Omit<RetroTopic, "items" | "total">, all: RetroDataItem[]) => {
    if (all.length) topics.push({ ...t, items: all.slice(0, TOPIC_ITEMS), total: all.length });
  };
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

  const over = items
    .filter(
      (i) =>
        i.timeEstimate > 0 &&
        i.timeSpent >= i.timeEstimate * OVER_RATIO &&
        days(i.timeSpent - i.timeEstimate) >= OVER_MIN_DAYS,
    )
    .sort((a, b) => b.timeSpent / b.timeEstimate - a.timeSpent / a.timeEstimate);
  topic(
    {
      kind: "over_estimate",
      question: "What made these take much longer than estimated?",
      fact: `${n(over.length, "ticket", "tickets")} took at least half as long again as estimated`,
    },
    over.map((i) =>
      ticket(i, `${dayText(days(i.timeEstimate))} estimated, ${dayText(days(i.timeSpent))} logged`),
    ),
  );
  if (added) {
    topic(
      {
        kind: "added",
        question: "What came in after the sprint started, and what did it push aside?",
        fact: `${n(added.length, "ticket was", "tickets were")} added after the sprint started`,
      },
      added.map((i) =>
        ticket(i, i.state === "closed" ? "finished" : input.status(i).toLowerCase()),
      ),
    );
  }
  topic(
    {
      kind: "unfinished",
      question: "What kept these from being finished?",
      fact: `${n(open.length, "ticket wasn't", "tickets weren't")} finished`,
    },
    open.map((i) => ticket(i, input.status(i).toLowerCase())),
  );
  const said = (b: string) => b.trim().slice(0, 300);
  const who = (p: (typeof input.standups)[number]["person"]) =>
    input.anonymous ? { name: "Someone", person: null } : { name: p.name, person: p };
  const rough = input.standups
    .filter((u) => !u.notWorking && (u.rag === "amber" || u.rag === "red"))
    .sort((a, b) => a.date.localeCompare(b.date));
  topic(
    {
      kind: "rough_days",
      question: "What made these days hard, and would what was asked for have helped?",
      fact: `${n(rough.length, "standup", "standups")} said due dates were at risk (amber or red)`,
    },
    rough.map((u) => ({
      ref: null,
      title: `${who(u.person).name}: ${u.rag}`,
      url: null,
      note: said(u.blockers)
        ? `What would help: ${said(u.blockers)}`
        : "Nothing said about what would help",
      date: u.date,
      person: who(u.person).person,
    })),
  );
  // Blockers said on other days (amber and red ones are above), each said once per person.
  const seen = new Set<string>();
  const blockers = input.standups
    // Green or not said (#467 review): amber and red are above.
    .filter(
      (u) =>
        !u.notWorking &&
        u.rag !== "amber" &&
        u.rag !== "red" &&
        // "None" isn't a blocker (#564).
        hasBlockers(u.blockers),
    )
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((u) => {
      const key = `${u.person.username}\n${said(u.blockers).toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  topic(
    {
      kind: "blockers",
      question: "What got in the way, and is it gone now?",
      fact: `${n(blockers.length, "blocker was", "blockers were")} raised in standups`,
    },
    blockers.map((u) => ({
      ref: null,
      title: who(u.person).name,
      url: null,
      note: said(u.blockers),
      date: u.date,
      person: who(u.person).person,
    })),
  );
  // Health's warnings, as before #459 (#467 review): each a question over its tickets.
  const byRef = new Map(items.map((i) => [i.ref, i]));
  for (const w of input.health ?? []) {
    const behind = (w.refs ?? []).flatMap((ref) => {
      const i = byRef.get(ref);
      return i ? [ticket(i, input.status(i).toLowerCase())] : [];
    });
    if (input.own && !behind.length) continue;
    const text = w.message.replace(/[.!]\s*$/, "");
    topics.push({
      kind: "health",
      question: `Health warned: ${text}. What was behind it?`,
      fact: `Health warned: ${text}`,
      items: behind.slice(0, TOPIC_ITEMS),
      total: behind.length,
    });
  }
  return { summary, topics };
}

/** A card's longest text, as the API takes it. */
const CARD_MAX = 500;

/**
 * A card started from a fact (#284): What is the fact and its tickets ("and N more" when not all
 * are listed); So what and Now what are the person's. Kept within a card's 500 characters by
 * listing fewer tickets.
 */
export function factCard(
  fact: Pick<RetroFact, "text" | "tickets"> & { more?: number },
  shortRef: (ref: string) => string = (r) => r,
): string {
  const refs = fact.tickets.map((t) => shortRef(t.ref));
  const card = (n: number) => {
    const left = refs.length - n + (fact.more ?? 0);
    const list = [...refs.slice(0, n), ...(left > 0 ? [`and ${left} more`] : [])];
    const what = list.length ? `${fact.text} (${list.join(", ")})` : fact.text;
    return `What: ${what}\nSo what: \nNow what: `;
  };
  for (let n = refs.length; n > 0; n--) {
    const text = card(n);
    if (text.length <= CARD_MAX) return text;
  }
  return card(0).slice(0, CARD_MAX);
}

/** A retro timer as stored (#281): running (endsAt), paused (pausedLeft), or none. */
export interface RetroTimer {
  endsAt: string | null;
  pausedLeft: number | null;
  total: number | null;
}

export const NO_TIMER: RetroTimer = { endsAt: null, pausedLeft: null, total: null };

/** Seconds left now: from a running timer's end, or a paused one's; null with no timer. */
export function timerLeft(t: RetroTimer, now: number): number | null {
  if (t.pausedLeft !== null) return t.pausedLeft;
  if (!t.endsAt) return null;
  return Math.max(0, Math.round((Date.parse(t.endsAt) - now) / 1000));
}

/**
 * The timer after a lead's change (#281). Starting sets a fresh length; pause keeps the time
 * left; resume carries on from it; stop clears it; a nudge moves the time left (never below
 * zero) and grows the length if it goes past it. A change that doesn't apply (pausing a paused
 * timer) leaves it as it is.
 */
export function timerAfter(
  t: RetroTimer,
  change: {
    minutes?: number;
    action?: "pause" | "resume" | "stop";
    adjustSeconds?: number;
    /** A new length for a running or paused timer (#283). */
    totalMinutes?: number;
  },
  now: number,
): RetroTimer {
  let next = { ...t };
  const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
  if (change.minutes !== undefined) {
    next =
      change.minutes === 0
        ? { ...NO_TIMER }
        : {
            endsAt: at(change.minutes * 60),
            pausedLeft: null,
            total: change.minutes * 60,
          };
  }
  if (change.action === "stop") next = { ...NO_TIMER };
  // Only a timer with time left pauses: one that has run out stays "Time's up".
  if (change.action === "pause" && next.endsAt && (timerLeft(next, now) ?? 0) > 0) {
    next = { ...next, endsAt: null, pausedLeft: timerLeft(next, now) ?? 0 };
  }
  if (change.action === "resume" && next.pausedLeft !== null) {
    next = { ...next, endsAt: at(next.pausedLeft), pausedLeft: null };
  }
  if (change.totalMinutes !== undefined) {
    const left = timerLeft(next, now);
    const paused = next.pausedLeft !== null;
    // A timer that has run out stays "Time's up": a new length doesn't restart it.
    if (left !== null && (paused || left > 0)) {
      const total = change.totalMinutes * 60;
      const used = Math.max(0, (next.total ?? left) - left);
      const moved = Math.max(0, total - used);
      next =
        paused && moved > 0
          ? { ...next, pausedLeft: moved, total }
          : // Running, or shorter than the time used: it runs out ("Time's up" at none left).
            { endsAt: at(moved), pausedLeft: null, total };
    }
  }
  if (change.adjustSeconds) {
    const left = timerLeft(next, now);
    if (left !== null) {
      const moved = Math.max(0, left + change.adjustSeconds);
      next = {
        ...next,
        ...(next.pausedLeft !== null ? { pausedLeft: moved } : { endsAt: at(moved) }),
        total: Math.max(next.total ?? 0, moved),
      };
    }
  }
  return next;
}

/**
 * A card's text as added (#286): a What / So what / Now what line left empty is dropped, so a
 * card never shows a bare "Now what:".
 */
export function withoutEmptyParts(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*(what|so what|now what)\s*:\s*$/i.test(line))
    .join("\n")
    .trim();
}

/**
 * What each retro step is, what it's for and what to do in it (#289), shown under the steps,
 * with a suggested timebox in minutes for the timer (none once it's done).
 */
export const PHASE_GUIDE: Record<
  RetroPhase,
  { what: string; why: string; everyone: string; lead: string; minutes: number | null }
> = {
  last_actions: {
    what: "Look back at the actions the team agreed at the last retro.",
    why: "So what was agreed actually happens, and the same problems don't come back.",
    everyone: "Say how your actions went, and talk about the ones that aren't done.",
    lead: "Go through each action and mark it Done, Bring forward (it joins this retro's actions) or Drop; move to Write when the team has had its say.",
    minutes: 5,
  },
  write: {
    what: "Everyone writes cards under Keep, Change and Try.",
    why: "To gather what happened this sprint from everyone before discussing any of it.",
    everyone:
      "One point per card: What happened, So what (what it meant), Now what (what to do next).",
    lead: "Start the timer; move to Vote when people have written what they want to.",
    minutes: 7,
  },
  vote: {
    what: `Everyone reads all the cards and gives ${VOTES_EACH} votes.`,
    why: "To pick the few things worth acting on, rather than trying to fix everything.",
    everyone: `Read the cards, then put your ${VOTES_EACH} votes on what matters most to you.`,
    lead: "Group cards that say the same thing; move to Actions when the votes are in.",
    minutes: 3,
  },
  actions: {
    what: "Turn the top-voted cards into actions.",
    why: "A retro is only worth it if something changes next sprint.",
    everyone: "Propose concrete actions for the top cards, each with an owner and a due date.",
    lead: "Agree two or three; approve each to create its GitLab issue, then move to Done.",
    minutes: 10,
  },
  done: {
    what: "The retro is over.",
    why: "The actions are committed, and the next retro checks each one happened.",
    everyone: "Work on your actions; the next retro goes through how each went.",
    lead: "Check at the next retro that each action happened.",
    minutes: null,
  },
};

/** How a team's retro votes (#345). */
export type RetroVoting = "dots" | "decide";

/** A step's name, as the team runs it (#345): Vote, or Decide when the team decides each card. */
export const phaseName = (phase: RetroPhase, voting: RetroVoting = "dots") =>
  phase === "vote" && voting === "decide" ? "Decide" : PHASE_NAMES[phase];

/** A step's guidance, as the team runs it (#345). */
export function phaseGuide(
  phase: RetroPhase,
  voting: RetroVoting = "dots",
  order: RetroOrder = "last_actions_first",
  /** The retro shows everyone's cards while writing (#394). */
  othersShown = false,
) {
  const g = withCards(byVoting(phase, voting), phase, othersShown);
  if (order !== "write_first") return g;
  // Written on your own before the session; last retro's actions together at its start (#374).
  const next = phaseName("vote", voting);
  if (phase === "write") {
    return {
      ...g,
      what: "Everyone writes cards under Keep, Change and Try, on their own before the session.",
      lead: "Start the timer if writing in the session; move to Last actions when people have written what they want to.",
    };
  }
  if (phase === "last_actions") {
    return {
      ...g,
      what: "At the start of the session, go through the actions the team agreed at the last retro, together.",
      lead: `Go through each action and mark it Done, Bring forward (it joins this retro's actions) or Drop; move to ${next} when the team has had its say.`,
    };
  }
  if (phase === "done") {
    return {
      ...g,
      why: "Approved actions are GitLab issues, and the next retro's session starts with them.",
      lead: "Open the next retro before its session, so everyone can write first; the session then checks that each action happened.",
    };
  }
  return g;
}

/** The Write step's word on others' cards, as this retro has them (#394). */
function withCards(g: ReturnType<typeof byVoting>, phase: RetroPhase, othersShown: boolean) {
  if (phase !== "write") return g;
  const said = othersShown
    ? "Everyone's cards show as they're written."
    : "Others' cards stay hidden until voting.";
  // Said here only, so the step's text and the board never disagree.
  return { ...g, everyone: `${g.everyone} ${said}` };
}

function byVoting(phase: RetroPhase, voting: RetroVoting) {
  if (voting !== "decide") return PHASE_GUIDE[phase];
  if (phase === "vote") {
    return {
      what: "Go through the cards together, face to face, and decide each one.",
      why: "So the team agrees, out loud, which changes it backs before anyone commits to them.",
      everyone:
        "Someone presents each card, and the actions brought forward from the last retro; say whether the team should act on it and why, and help sharpen its words. Dropping one is useful too: say what you'd do instead. Take on the actions you can.",
      lead: "Present each card, refine its words with the team (Edit), group the ones that say the same thing, and press Commit or Drop; each committed card's Now what becomes its action, its writer's; brought-forward actions are committed or dropped the same way; then commit and finish.",
      minutes: PHASE_GUIDE.vote.minutes === null ? null : 15,
    };
  }
  if (phase === "write") {
    return {
      ...PHASE_GUIDE.write,
      lead: "Start the timer; move to Decide when people have written what they want to.",
    };
  }
  if (phase === "actions") {
    return {
      ...PHASE_GUIDE.actions,
      what: "Turn the cards the team agreed into actions.",
      everyone: "Propose concrete actions for the agreed cards, each with an owner and a due date.",
    };
  }
  return PHASE_GUIDE[phase];
}
