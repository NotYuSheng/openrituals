import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  AssistStatusSchema,
  addDays,
  COLUMN_NAMES,
  EstimateRequestSchema,
  EstimateSuggestionsSchema,
  GOAL_CRITERIA,
  GoalAnswerSchema,
  GoalCheckInputSchema,
  GoalCheckSchema,
  type GoalOption,
  GoalOptionsSchema,
  type GoalOutcome,
  GoalOutcomeAdviceSchema,
  GoalOutcomeQuerySchema,
  type GoalQuestion,
  HealthAdviceQuerySchema,
  HealthAdviceSchema,
  HealthResponseSchema,
  IssueDraftInputSchema,
  IssueDraftSchema,
  IssueTemplatesSchema,
  keepsTokens,
  MilestonesResponseSchema,
  type PlanningResponse,
  PlanningResponseSchema,
  PRODUCT_GOAL_CRITERIA,
  ProductGoalCheckInputSchema,
  ProductGoalCheckSchema,
  ProjectLabelsSchema,
  plannedDue,
  RefineMessageInputSchema,
  RefineMessageSchema,
  RefinementSchema,
  RetroCardRefineInputSchema,
  RetroCardRefineSchema,
  RetroGroupsSchema,
  RetroNotesSchema,
  RetroStateSchema,
  refineMax,
  SessionStateSchema,
  SprintResponseSchema,
  TidyInputSchema,
  TidySchema,
} from "@openrituals/shared";
import type { Context } from "hono";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import { settingsOf } from "../team/health.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "../team/routes.js";
import { labelScope } from "../team/templates.js";
import { type LlmConnectionDeps, llmFor } from "./connection.js";
import { EndpointError } from "./guarded-fetch.js";
import { jsonIn, type Llm } from "./llm.js";

/**
 * Ritual assistance routes (#145). Each gathers what it needs through the public API as the
 * caller (so it never sees more than they can), sends it to the instance's model, and answers
 * with the suggestion and exactly what was sent. Nothing is written anywhere.
 */

const ErrorBody = z.object({ error: z.string(), message: z.string() });
const failures = {
  ...errors,
  502: json(ErrorBody, "The model failed or answered something unusable"),
  503: json(ErrorBody, "No model is configured on this instance"),
};
/** What the page shows, saved or not: the goal and the tickets with their assignees. */
const ShownPlanSchema = z.object({
  goal: z.string().max(1000).optional(),
  /** Answers to the coach's questions (#225). */
  answers: z.array(GoalAnswerSchema).max(6).optional(),
  items: z
    .array(z.object({ ref: z.string().min(1).max(300), assignees: z.array(z.string()).max(10) }))
    .max(300)
    .optional(),
});

const planQuery = z.object({
  group: groupParam,
  milestone: z.string().min(1),
  today: z.iso.date().optional(),
});

const estimatesRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/estimates",
  tags: ["rituals"],
  summary: "Suggest estimates for refinement's tickets without one, all at once (LLM, #341)",
  description:
    "The model sees each ticket's title, labels and description, and finished tickets from the sprint with the time spent on them, to calibrate. Nothing is written: apply the ones you keep with POST /api/v1/sessions/refinement/estimates.",
  request: {
    query: planQuery,
    body: { required: true, content: { "application/json": { schema: EstimateRequestSchema } } },
  },
  responses: { 200: json(EstimateSuggestionsSchema, "A suggestion per ticket"), ...failures },
});

const statusRoute = createRoute({
  method: "get",
  path: "/api/v1/assist",
  tags: ["rituals"],
  summary: "Whether ritual assistance (an LLM) is available here and on for the team",
  request: { query: z.object({ group: groupParam }) },
  responses: { 200: json(AssistStatusSchema, "Status"), ...errors },
});

const suggestRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/goal/suggest",
  tags: ["rituals"],
  summary: "Suggest two or three sprint goals from the sprint's tickets and capacity (LLM)",
  description:
    'Optional JSON body `{"goal", "items": [{"ref", "assignees"}], "answers": [{"id", "question", "answer"}]}`: the plan as shown, saved or not (without it, the saved plan), and answers to questions it asked (#225). When something it needs is missing, it answers with `questions` (and no options) first.',
  request: { query: planQuery },
  responses: { 200: json(GoalOptionsSchema, "Goals to choose from"), ...failures },
});

const checkRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/goal/check",
  tags: ["rituals"],
  summary: "Check a sprint goal: one focus, an outcome, verifiable, achievable, aligned (LLM)",
  request: {
    query: planQuery,
    body: { required: true, content: { "application/json": { schema: GoalCheckInputSchema } } },
  },
  responses: { 200: json(GoalCheckSchema, "The check, and a rewrite if it helps"), ...failures },
});

const productGoalRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/product-goal/check",
  tags: ["rituals"],
  summary:
    "Check a product goal (#263): an outcome, one goal, measurable, months away, guiding sprint goals (LLM); nothing is saved",
  request: {
    query: z.object({ group: groupParam }),
    body: {
      required: true,
      content: { "application/json": { schema: ProductGoalCheckInputSchema } },
    },
  },
  responses: {
    200: json(ProductGoalCheckSchema, "The check, and a rewrite if it helps"),
    ...failures,
  },
});

const tidyRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/standup/tidy",
  tags: ["rituals"],
  summary: "Suggest a clearer version of a standup, keeping every reference and mention (LLM)",
  request: {
    query: z.object({ group: groupParam }),
    body: { required: true, content: { "application/json": { schema: TidyInputSchema } } },
  },
  responses: { 200: json(TidySchema, "The tidied text, not saved"), ...failures },
});

const refineRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/message/refine",
  tags: ["rituals"],
  summary:
    "Suggest a clearer version of a reply, comment or team conversation message, keeping every reference and mention (#507, LLM)",
  request: {
    query: z.object({ group: groupParam }),
    body: {
      required: true,
      content: { "application/json": { schema: RefineMessageInputSchema } },
    },
  },
  responses: { 200: json(RefineMessageSchema, "The refined text, not posted"), ...failures },
});

const retroNotesRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/retro/notes",
  tags: ["rituals"],
  summary:
    "Draft your own retro notes from your sprint (#237): your standups and your tickets, sent to the team's model; nothing is posted (LLM)",
  request: {
    query: z.object({ group: groupParam, retro: z.string().min(1).max(100) }),
  },
  responses: { 200: json(RetroNotesSchema, "Draft cards, for you alone"), ...failures },
});

const retroCardRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/retro/card",
  tags: ["rituals"],
  summary:
    "Suggest a clearer retro card (#277): only its text and column are sent, keeping every reference and mention; nothing is added (LLM)",
  request: {
    query: z.object({ group: groupParam }),
    body: {
      required: true,
      content: { "application/json": { schema: RetroCardRefineInputSchema } },
    },
  },
  responses: { 200: json(RetroCardRefineSchema, "The clearer card, not added"), ...failures },
});

const retroGroupsRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/retro/groups",
  tags: ["rituals"],
  summary:
    "Suggest groups of retro cards that say the same thing (#372), at the Decide step: only the cards' texts and columns are sent, never who wrote them; nothing is grouped (LLM, Maintainers and Owners)",
  request: {
    query: z.object({
      group: groupParam,
      retro: z.string().min(1).max(100),
      fresh: z.enum(["true", "false"]).optional().meta({
        description:
          "true asks the model again; otherwise the same cards' last answer (10 minutes) is used",
      }),
    }),
  },
  responses: { 200: json(RetroGroupsSchema, "Suggested groups, not made"), ...failures },
});

const healthAdviceRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/health",
  tags: ["team"],
  summary:
    "Suggest what to do for someone amber or red on Health (#384): only their sprint is sent; nothing is changed or posted (LLM; leads, or the person themselves)",
  request: {
    query: HealthAdviceQuerySchema.extend({ group: groupParam }),
  },
  responses: { 200: json(HealthAdviceSchema, "Suggested actions, not taken"), ...failures },
});

const issueDraftRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/issue-draft",
  tags: ["team"],
  summary:
    "Draft a new ticket from a note (#438), following one of the project's issue templates: a title and description to edit; nothing is created (LLM; any member; the team's planning assistance)",
  request: {
    query: z.object({ group: groupParam }),
    body: { required: true, content: { "application/json": { schema: IssueDraftInputSchema } } },
  },
  responses: { 200: json(IssueDraftSchema, "A draft, not created"), ...failures },
});

/** At most this many of a project's labels are sent to pick from. */
const MAX_DRAFT_LABELS = 150;

/** Turns a note into a ticket that follows the team's template (#438). */
const ISSUE_DRAFTER = `You help someone on a software team write a new ticket for their project's issue tracker.
From their note, write a short, specific title (under 80 characters) and a description in Markdown.
When a template is given, follow it: keep its headings, checklists and order; fill each part from the note; where the note says nothing for a part, keep the template's prompt there rather than making something up. Drop HTML comments from the template.
Use only what the note says. NEVER invent facts, people, numbers, dates or tickets; name tickets exactly as written in the note.
Also suggest an estimate in days of work (8 hours a day; halves allowed), with one short sentence on what it assumes, and calibrate it on the finished tickets given, if any.
And pick the labels that fit from the project's labels listed: only names from that list, exactly as written, none you make up; none when none fit. Pick at most one from a scoped set (labels sharing a prefix before "::").
Answer with JSON only.`;

const goalOutcomeRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/goal-outcome",
  tags: ["rituals"],
  summary:
    "Suggest whether the sprint goal was met, at the Review (#419): the goal and the sprint's tickets, done and not, are sent; nothing is changed (LLM; leads; the team's planning assistance)",
  request: { query: GoalOutcomeQuerySchema.extend({ group: groupParam }) },
  responses: {
    200: json(GoalOutcomeAdviceSchema, "A suggested outcome, not recorded"),
    ...failures,
  },
});

/** Judges whether a sprint goal was met, from what was and wasn't done (#419). */
const GOAL_JUDGE = `You help a software team decide, at its sprint review, whether its sprint goal was met. A sprint goal is an outcome, not a list of tickets: judge whether the outcome it describes was reached, from the tickets done and not done.
"met": the outcome was reached, even if some tickets weren't done. "partly": part of it was reached. "not_met": it wasn't reached.
Use only the facts given. NEVER invent tickets, people or numbers; name tickets exactly as written. Say why in one or two short sentences.
Answer with JSON only.`;

/** Suggests what to do for one person whose sprint is at risk (#384). */
const HEALTH_COACH = `You help a software team's lead, or the person themselves, decide what to do when one person's sprint is at risk. You are concise, concrete and kind; never blaming.
Suggest two to four actions, most useful first, each one sentence a person can do this week: for example move a named ticket to the next sprint or to someone with days left, split one, unblock one or swap in ready work, agree a new due date, follow up with whoever a ticket waits on, or check in when what they reported doesn't match the tickets.
Use only the facts given. NEVER invent tickets, people, numbers or dates; name tickets exactly as written. Give each action a short reason from those facts.
Answer with JSON only.`;

/** Where a window of three starts so it holds index `i` (or the first three without one). */
const all3 = (i: number, n: number) =>
  i < 0 ? 0 : Math.min(Math.max(0, i - 1), Math.max(0, n - 3));

/** Finds retro cards that say the same thing (#372). */
const GROUPER = `You help a team run a sprint retrospective. Below are its cards, numbered, each with its column (Keep, Change or Try).
Find cards that say the same thing, or nearly: duplicates, or the same problem or idea in other words. Group only those; cards that are merely about a similar topic stay apart. A card can be grouped with cards in other columns.
Each card is in one group at most. A group has at least two cards. Leave out cards that go with no other. Give each group one short sentence saying what they have in common, in words: never mention the card numbers, which the team doesn't see.
Answer with JSON only.`;

/** What each retro column is for, as the model is told it (#277). */
const RETRO_COLUMN_MEANING = {
  keep: "Keep: something that went well and is worth keeping",
  change: "Change: something that went badly or got in the way",
  try: "Try: something new the team could do better next sprint",
} as const;

/**
 * How a good retro card reads (#286): the What / So what / Now what debrief (W³, Liberating
 * Structures). What is an observable fact, So what its effect on the team or the work, Now what
 * the next step. Shared by Refine and Help me write my notes.
 */
export const W3_CARD = `Write the card in three short lines, exactly these labels:
What: what happened, as an observable fact (specific, not "things were slow");
So what: what it meant: its effect on the team, the work or the sprint;
Now what: the next step (for Keep: what to keep doing; for Change: what to change; for Try: what to try).
One point per card. Blameless: about the work and the process, never a person's fault. Plain words.`;

const CARD_COACH = `You help someone write one card for a sprint retrospective. Rewrite their note as a clear card.
${W3_CARD}
- Use only what the note says, keeping the writer's meaning and voice. NEVER add facts, numbers, tickets, people or dates that aren't in the note.
- If the note doesn't say a part, leave that line's text empty (e.g. "Now what: ") for the writer to fill in; never make it up.
- If the note has several points, keep the main one.
- Keep every reference (#12, !34, core#5, my-team/core#5) and mention (@name) exactly as written.
Answer with JSON only.`;

class AssistFailure extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 429 | 502 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const PRODUCT_COACH = `You help a software team write its product goal. You are concise, concrete and kind.
A good product goal (Scrum Guide) is:
- a future state of the product: an OUTCOME for its users or the business, not a list of features;
- ONE goal at a time, the long-term objective every sprint goal serves;
- MEASURABLE or at least observable: the team can tell when it's met;
- months of work: bigger than a sprint, smaller and more concrete than a vision.
Answer only with JSON.`;

const ESTIMATOR = `You estimate software tickets for a team, in days of 8 hours of work. Be realistic, not optimistic: include testing and review. Use the finished tickets, and how long they really took, to calibrate. When a ticket is vague, say so in its reason and estimate for what is written.`;

const COACH = `You help a software team plan a sprint. You are concise, concrete and kind.
A good sprint goal (Scrum Guide) is:
- ONE objective for the sprint: why the team works together, not on separate tickets;
- an OUTCOME (value delivered, or something learned), never a list of tickets or activities;
- ATTAINABLE with the people and days there are; too big and it stops focusing anyone;
- FLEXIBLE on scope: tickets can be traded and the goal still met;
- CLEAR when it's met, and in service of the product's direction.
Bad: "Finish core#5, core#6 and the parser". Good: "Our focus is reliable imports; it matters
because customers lose data on retries; we'll know when a 10k-row import survives a network drop."
Answer with JSON only.`;

/** What makes a label say how much a ticket matters (priority::P1, P1, priority-high, …). */
const PRIORITY = /^(priority|prio)([:/_ -]|$)|(^|[:/_ -])p[0-4]([:/_ -]|$)/i;

const hours = (seconds: number) => Math.round((seconds / 3600) * 10) / 10;

/** The sprint as plain lines for the model, with names replaced unless the team allows them. */
export function describeSprint(
  p: PlanningResponse,
  includeNames: boolean,
  /** What's on screen, saved or not: the plan's tickets and their assignees (usernames). */
  shown?: { goal?: string | undefined; items?: { ref: string; assignees: string[] }[] | undefined },
  /** What the coach knows beyond the plan (#225): the product's direction, last sprint, answers. */
  context: { productGoal?: string; lastSprint?: string | null; answers?: string[] } = {},
): string {
  const alias = new Map<string, string>();
  const names = new Map<string, string>([
    ...p.candidates.flatMap((c) => c.assignees.map((a) => [a.username, a.name] as const)),
    ...p.checks.people.map((x) => [x.username, x.name] as const),
  ]);
  const who = (username: string) => {
    if (includeNames) return names.get(username) ?? username;
    if (!alias.has(username)) alias.set(username, `Person ${alias.size + 1}`);
    return alias.get(username) as string;
  };
  const items = shown?.items ?? p.items;
  const planned = new Map(items.map((i) => [i.ref, i.assignees] as const));
  const goal = shown?.goal ?? p.goal;
  // Planned tickets first, so a long sprint never pushes them out of the list.
  const relevant = p.candidates
    .filter((c) => planned.has(c.ref) || c.inSprint || c.carryOver)
    .sort((a, b) => Number(planned.has(b.ref)) - Number(planned.has(a.ref)));
  const LIMIT = 60;
  const tickets = relevant.slice(0, LIMIT).map((c) => {
    const flags = [
      planned.has(c.ref) ? "planned" : "candidate",
      c.carryOver ? "carried over" : null,
      c.remaining ? `${hours(c.remaining)} h left` : "no estimate",
      c.labels.length ? `labels: ${c.labels.slice(0, 6).join(", ")}` : null,
    ].filter(Boolean);
    const usernames = planned.get(c.ref) ?? c.assignees.map((a) => a.username);
    const people = usernames.map(who).join(", ");
    return `- ${c.ref} ${c.title} (${flags.join(", ")}${people ? `; ${people}` : ""})`;
  });
  if (relevant.length > LIMIT) tickets.push(`- …and ${relevant.length - LIMIT} more not listed`);
  const capacity = p.checks.people.map(
    (x) =>
      `- ${who(x.username)}: ${x.availableDays ?? "?"} days available, ${x.plannedDays} days planned (as last saved)`,
  );
  return [
    context.productGoal
      ? `Product goal (what the product is working towards): ${context.productGoal}`
      : "Product goal: not set.",
    ...(context.lastSprint ? [context.lastSprint] : []),
    // Each answer indented under its bullet, so a line in it can't pass for a section (#319).
    ...(context.answers?.length
      ? [
          "The lead said:",
          ...context.answers.map((a) => `- ${a.trim().replace(/\s*\n\s*/g, "\n  ")}`),
        ]
      : []),
    `Sprint: ${p.milestone.title} (${p.milestone.startDate ?? "?"} to ${p.milestone.dueDate ?? "?"}), ${p.workingDays ?? "?"} working days.`,
    goal ? `Current goal: ${goal}` : "No goal yet.",
    "Tickets:",
    ...(tickets.length ? tickets : ["- none yet"]),
    "Capacity:",
    ...(capacity.length ? capacity : ["- unknown"]),
  ].join("\n");
}

/**
 * Text with team members' names and @mentions swapped for aliases (Person 1, @person1), and
 * the way back, for teams that don't send names (#145).
 */
export function aliasNames(people: readonly { username: string; name: string }[]): {
  hide: (t: string) => string;
  show: (t: string) => string;
} {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rows = people.map((p, i) => ({ ...p, alias: `Person ${i + 1}`, handle: `person${i + 1}` }));
  return {
    hide: (t) =>
      rows.reduce(
        (acc, r) =>
          acc
            .replace(new RegExp(`@${esc(r.username)}(?![\\w-])`, "gi"), `@${r.handle}`)
            .replace(new RegExp(`\\b${esc(r.name)}\\b`, "g"), r.alias),
        t,
      ),
    show: (t) =>
      [...rows]
        .reverse()
        .reduce(
          (acc, r) =>
            acc
              .replace(new RegExp(`@${r.handle}(?!\\d)`, "g"), `@${r.username}`)
              .replace(new RegExp(`${r.alias}(?!\\d)`, "g"), r.name),
          t,
        ),
  };
}

/** Names as the team chose (#145): replaced for the model and put back in what it says. */
const namesFor = (includeNames: boolean, people: readonly { username: string; name: string }[]) =>
  includeNames ? { hide: (t: string) => t, show: (t: string) => t } : aliasNames(people);

/**
 * A goal check's answer, for people (#263): each criterion's verdict, the summary, and a
 * rewrite only if it says something new. All with real names back in, never "Person 2".
 */
export function goalReply<I extends string>(
  answer: { criteria?: unknown; summary?: unknown; rewrite?: unknown },
  ids: readonly I[],
  goal: string,
  names: { hide: (t: string) => string; show: (t: string) => string },
  max: number,
): { criteria: { id: I; ok: boolean; note: string }[]; summary: string; rewrite: string | null } {
  const criteria = ids.map((id) => {
    const got = criterionIn(answer, id);
    return { id, ok: got.ok, note: names.show(got.note ?? "The model didn't say.") };
  });
  // What the model saw was the goal with names hidden: an echo of that is no rewrite.
  const raw = typeof answer.rewrite === "string" ? answer.rewrite.trim() : "";
  const shown = names.show(raw).slice(0, max);
  const rewrite = raw && raw !== names.hide(goal) && shown !== goal ? shown : null;
  return { criteria, summary: names.show(String(answer.summary ?? "").trim()), rewrite };
}

/** "single focus", "Single-Focus" → "single_focus". */
const key = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_");
const yes = (v: unknown) =>
  v === true || ["yes", "true", "pass", "passed", "met", "ok"].includes(key(v));

/**
 * One criterion from a model's check, however it shaped it: a list of {id|criterion|name,
 * ok|pass|met, note|reason}, an object keyed by criterion, or keys at the top level.
 */
export function criterionIn(answer: unknown, id: string): { ok: boolean; note: string | null } {
  const a = (answer ?? {}) as Record<string, unknown>;
  const list = a.criteria ?? a.checks ?? a.results;
  let found: Record<string, unknown> | undefined;
  if (Array.isArray(list)) {
    found = list.find(
      (x) =>
        x &&
        key(
          (x as Record<string, unknown>).id ??
            (x as Record<string, unknown>).criterion ??
            (x as Record<string, unknown>).name,
        ) === id,
    ) as Record<string, unknown> | undefined;
  } else if (list && typeof list === "object") {
    const v = (list as Record<string, unknown>)[id];
    found =
      typeof v === "object" && v
        ? (v as Record<string, unknown>)
        : v !== undefined
          ? { ok: v }
          : undefined;
  } else if (a[id] !== undefined) {
    const v = a[id];
    found = typeof v === "object" && v ? (v as Record<string, unknown>) : { ok: v };
  }
  if (!found) return { ok: false, note: null };
  const note = found.note ?? found.reason ?? found.explanation ?? found.comment;
  return {
    ok: yes(found.ok ?? found.pass ?? found.passed ?? found.met ?? found.result),
    note: typeof note === "string" && note.trim() ? note.trim() : null,
  };
}

/**
 * What the goal coach asks before suggesting (#225), when it would otherwise guess: the
 * product's direction (no product goal set), what matters most (no ticket says its priority),
 * and anything fixed in time. Each once: an answer, by its id, settles it.
 */
export function goalQuestions(
  p: PlanningResponse,
  productGoal: string,
  answers: readonly { id: string }[],
  items?: readonly { ref: string }[],
): GoalQuestion[] {
  const answered = new Set(answers.map((a) => a.id));
  const out: GoalQuestion[] = [];
  if (!productGoal.trim() && !answered.has("product")) {
    out.push({
      id: "product",
      question: "What is the product working towards right now?",
      choices: [],
    });
  }
  const planned = new Set((items ?? p.items).map((i) => i.ref));
  const pool = p.candidates.filter((t) => planned.has(t.ref) || t.inSprint || t.carryOver);
  const tickets = pool.length ? pool : p.candidates;
  const prioritised = tickets.some((t) => t.labels.some((l) => PRIORITY.test(l)));
  if (!prioritised && !answered.has("focus")) {
    // Choices from what the tickets have in common: their labels, most used first; else the
    // carried-over and planned tickets themselves.
    const counts = new Map<string, number>();
    for (const t of tickets) for (const l of t.labels) counts.set(l, (counts.get(l) ?? 0) + 1);
    const labels = [...counts].sort((a, b) => b[1] - a[1]).map(([l]) => l);
    const choices = (
      labels.length
        ? labels
        : tickets.filter((t) => t.carryOver || planned.has(t.ref)).map((t) => `${t.ref} ${t.title}`)
    ).slice(0, 4);
    out.push({
      id: "focus",
      question: "None of the tickets says how much it matters. What matters most this sprint?",
      choices,
    });
  }
  if (!answered.has("fixed")) {
    out.push({
      id: "fixed",
      question: "Is anything fixed in time this sprint: a release, a demo, a deadline?",
      choices: ["Nothing fixed"],
    });
  }
  // Only worth asking when something important is unknown; a fixed date alone isn't a reason.
  return out.some((q) => q.id !== "fixed") ? out : [];
}

export function registerAssistRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: LlmConnectionDeps,
) {
  /** The team's assist settings, and the model; refuses when either is missing. */
  async function ready(
    c: Context<{ Variables: AuthVariables }>,
    group: string,
    ritual: "planning" | "standups" | "retros" | "health" | "messages",
  ) {
    const session = c.get("session");
    if (!session || !deps.availability) {
      throw new AssistFailure(401, "unauthenticated", "Sign in with GitLab first");
    }
    const { team, me } = await deps.availability.directory.team(session, group);
    const { assist, planning } = await settingsOf(deps.availability, team);
    if (!assist[ritual]) {
      throw new AssistFailure(
        403,
        "assist_off",
        `The team hasn't turned on assistance for ${ritual} (Team settings → Assistance)`,
      );
    }
    // The team's own connection when it has one (#202), else the instance's. Only a problem
    // with the connection itself is the model's; storage failures stay what they are.
    const llm = await llmFor(deps, team).catch((err: unknown) => {
      if (err instanceof EndpointError) throw new AssistFailure(502, "model_failed", err.message);
      throw err;
    });
    if (!llm) {
      throw new AssistFailure(503, "assist_unavailable", "No model is configured on this instance");
    }
    return {
      llm,
      includeNames: assist.includeNames,
      people: team.members,
      productGoal: planning.productGoal,
      /** Who's asking, from the same lookup (#384). */
      me,
    };
  }

  /** The plan, through the public API as the caller. */
  async function plan(c: Context<{ Variables: AuthVariables }>, q: z.infer<typeof planQuery>) {
    const params = new URLSearchParams({
      group: q.group,
      milestone: q.milestone,
      ...(q.today && { today: q.today }),
    });
    const headers: Record<string, string> = {};
    for (const h of ["cookie", "authorization"]) {
      const v = c.req.header(h);
      if (v) headers[h] = v;
    }
    const res = await app.request(`/api/v1/plans?${params}`, { headers });
    if (!res.ok) {
      // The plan's own answer: a lapsed sign-in stays a 401, a missing sprint a 404.
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        message?: string;
      } | null;
      const status = [401, 403, 404, 429, 503].includes(res.status)
        ? (res.status as 401 | 403 | 404 | 429 | 503)
        : 502;
      throw new AssistFailure(
        status,
        body?.error ?? "plan_unavailable",
        body?.message ?? `The plan answered ${res.status}`,
      );
    }
    return PlanningResponseSchema.parse(await res.json());
  }

  /** The plan as it is on screen (sent by the page), saved or not; none: as saved. */
  async function shownPlan(c: Context<{ Variables: AuthVariables }>) {
    const raw = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    // The plan as shown and the answers are read apart, so a bad answer never drops the plan:
    // each answer that doesn't fit is left out on its own.
    const { answers: rawAnswers, ...rest } = raw;
    const parsed = ShownPlanSchema.omit({ answers: true }).safeParse(rest);
    const answers = (Array.isArray(rawAnswers) ? rawAnswers : [])
      .flatMap((a) => {
        const ok = GoalAnswerSchema.safeParse(a);
        return ok.success ? [ok.data] : [];
      })
      .slice(0, 6);
    return { ...(parsed.success ? parsed.data : {}), answers };
  }

  /** Another route's answer, as the caller, or its own error (a lapsed sign-in stays a 401). */
  async function required(c: Context<{ Variables: AuthVariables }>, path: string) {
    const headers: Record<string, string> = {};
    for (const h of ["cookie", "authorization"]) {
      const v = c.req.header(h);
      if (v) headers[h] = v;
    }
    const res = await app.request(path, { headers });
    const body = (await res.json().catch(() => null)) as {
      error?: string;
      message?: string;
    } | null;
    if (!res.ok) {
      const status = [401, 403, 404, 429, 503].includes(res.status)
        ? (res.status as 401 | 403 | 404 | 429 | 503)
        : 502;
      throw new AssistFailure(
        status,
        body?.error ?? "unavailable",
        body?.message ?? `It answered ${res.status}`,
      );
    }
    return body as unknown;
  }

  /** Another route's answer, as the caller; null when it can't be had (it's only context). */
  async function internal(c: Context<{ Variables: AuthVariables }>, path: string) {
    const headers: Record<string, string> = {};
    for (const h of ["cookie", "authorization"]) {
      const v = c.req.header(h);
      if (v) headers[h] = v;
    }
    const res = await Promise.resolve(app.request(path, { headers })).catch(() => null);
    return res?.ok ? ((await res.json().catch(() => null)) as unknown) : null;
  }

  /**
   * The sprint before this one, in a line (#225): its goal, and planned vs delivered from its
   * session's numbers. Null when there's none or it can't be read.
   */
  // The last-sprint line, per person, group and sprint, for a few minutes: it changes slowly and
  // takes three requests to work out.
  const lastSprintCache = new Map<string, { at: number; line: string | null }>();
  async function lastSprint(
    c: Context<{ Variables: AuthVariables }>,
    group: string,
    p: PlanningResponse,
    milestones: Promise<unknown>,
  ): Promise<string | null> {
    const key = `${c.get("session")?.gitlabUserId}|${group}|${p.milestone.id}`;
    const hit = lastSprintCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.line;
    const list = MilestonesResponseSchema.safeParse(await milestones);
    if (!list.success) return null;
    // Sprints have both dates (a release milestone usually doesn't); the one that ended last
    // before this one started, counting one that ends the day this starts.
    const start = p.milestone.startDate ?? p.milestone.dueDate;
    const prev = list.data.milestones
      .filter(
        (m) =>
          m.id !== p.milestone.id &&
          m.startDate &&
          m.dueDate &&
          start &&
          m.dueDate <= start &&
          m.startDate < start,
      )
      .sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? ""))[0];
    if (!prev) {
      lastSprintCache.set(key, { at: Date.now(), line: null });
      return null;
    }
    const q = new URLSearchParams({ group, milestone: prev.id });
    const [session, plan] = await Promise.all([
      internal(c, `/api/v1/sessions?${q}`).then((v) => SessionStateSchema.safeParse(v)),
      internal(c, `/api/v1/plans?${q}`).then((v) => PlanningResponseSchema.safeParse(v)),
    ]);
    const d = session.success ? session.data.delivery : null;
    const parts = [
      plan.success && plan.data.goal ? `goal "${plan.data.goal}"` : "no goal recorded",
      d
        ? `delivered ${d.delivered} of ${d.planned} planned tickets` +
          (d.added ? `, ${d.added} added during it (${d.addedDelivered} delivered)` : "") +
          (d.dropped ? `, ${d.dropped} dropped` : "") +
          (d.pastDue ? `, ${d.pastDue} went past due` : "")
        : null,
    ].filter(Boolean);
    const carried = p.candidates.filter((t) => t.carryOver).length;
    const line = `Last sprint (${prev.title}): ${parts.join("; ")}.${carried ? ` ${carried} ticket(s) carried over into this one.` : ""}`;
    if (lastSprintCache.size > 1000) lastSprintCache.clear();
    lastSprintCache.set(key, { at: Date.now(), line });
    return line;
  }

  async function ask(
    llm: Llm,
    system: string,
    user: string,
    /** A key the answer must have (an example object the model wrote first isn't it). */
    expected: string,
  ): Promise<unknown> {
    let reply = "";
    try {
      reply = await llm.complete([
        { role: "system", content: system },
        { role: "user", content: user },
      ]);
      return jsonIn(reply, expected);
    } catch (err) {
      // The reply's start, for whoever runs the instance (it holds no secrets, only the answer).
      console.warn("Assistance failed:", (err as Error).message, reply.slice(0, 600));
      throw new AssistFailure(
        502,
        "model_failed",
        `The model couldn't help just now: ${(err as Error).message}`,
      );
    }
  }

  const fail = (c: Context, err: unknown) => {
    if (err instanceof AssistFailure) {
      return c.json({ error: err.code, message: err.message }, err.status);
    }
    // A reply in a shape we didn't expect: the model's doing, not GitLab's.
    if (err instanceof TypeError) {
      return c.json(
        { error: "model_failed", message: "The model's answer wasn't in the expected shape" },
        502,
      );
    }
    const f = plainFail(err);
    return c.json(f.body, f.status);
  };

  app.openapi(statusRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps.availability) return c.json(unauthenticated, 401);
    try {
      const { team } = await deps.availability.directory.team(session, c.req.valid("query").group);
      const { assist } = await settingsOf(deps.availability, team);
      // A connection that can't be used (an unreadable key) says why; storage failures are 503s.
      let problem: string | null = null;
      const llm = await llmFor(deps, team).catch((err: unknown) => {
        if (!(err instanceof EndpointError)) throw err;
        problem = err.message;
        return null;
      });
      return c.json(
        { available: llm !== null, model: llm?.model ?? null, problem, ...assist },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(estimatesRoute, async (c) => {
    const q = c.req.valid("query");
    const { refs } = c.req.valid("json");
    try {
      const { llm, includeNames, people, me } = await ready(c, q.group, "planning");
      const g = new URLSearchParams({ group: q.group, milestone: q.milestone });
      // Only refinement's tickets, as the caller reads them (#341); a lead's any, anyone
      // else's only their own (#392), as for setting them.
      const r = RefinementSchema.parse(await required(c, `/api/v1/sessions/refinement?${g}`));
      const wanted = new Set(refs);
      const mine = (t: (typeof r.tickets)[number]) =>
        t.assignees.some((a) => a.username.toLowerCase() === me.username.toLowerCase());
      const tickets = r.tickets.filter(
        (t) => wanted.has(t.ref) && t.estimate === 0 && (me.lead || mine(t)),
      );
      const skipped = refs.filter((ref) => !tickets.some((t) => t.ref === ref));
      if (!tickets.length) {
        throw new AssistFailure(
          404,
          "not_found",
          "None of those tickets is in refinement without an estimate",
        );
      }
      // Calibration: this sprint's finished tickets, with the time spent on them.
      // The route answers { sprint, sync }.
      const sprint = (await internal(c, `/api/v1/sprint?${g}`)) as {
        sprint?: {
          items?: {
            ref: string;
            title: string;
            state: string;
            timeEstimate: number;
            timeSpent: number;
          }[];
        };
      } | null;
      const done = (sprint?.sprint?.items ?? [])
        .filter((i) => i.state === "closed" && i.timeSpent > 0)
        .slice(0, 15);
      const hide = includeNames ? (t: string) => t : aliasNames(people).hide;
      const days = (sec: number) => Math.round((sec / 3600 / 8) * 10) / 10;
      const sent = [
        "A day is 8 hours of work.",
        done.length
          ? [
              "Finished recently, with the time they took:",
              ...done.map(
                (i) =>
                  `- ${i.ref} ${hide(i.title)}: estimated ${days(i.timeEstimate)} d, took ${days(i.timeSpent)} d`,
              ),
            ].join("\n")
          : "No finished tickets with time logged to compare with.",
        "Tickets to estimate:",
        ...tickets.map((t) =>
          [
            `## ${t.ref} ${hide(t.title)}`,
            // Labels can name people too (owner::Alex).
            t.labels.length ? `Labels: ${t.labels.map(hide).join(", ")}` : "",
            hide(t.description.slice(0, 1500)) || "(no description)",
          ]
            .filter(Boolean)
            .join("\n"),
        ),
      ].join("\n\n");
      const answer = (await ask(
        llm,
        ESTIMATOR,
        `${sent}\n\nEstimate each ticket in days, to the half day. The person doing the work decides, so give two or three options for each, smallest first, each with what it assumes (for example reusing something that exists, or building it new); then the one you would pick. Reply as JSON: {"estimates":[{"ref":"the ticket reference exactly as listed","options":[{"days":1,"assumes":"what this takes for granted, in one short sentence"},{"days":3,"assumes":"…"}],"days":1.5,"reason":"why you'd pick it, in one short sentence"}]}`,
        "estimates",
      )) as { estimates?: Record<string, unknown>[] };
      const asked = new Set(tickets.map((t) => t.ref));
      const seen = new Set<string>();
      const estimates = (Array.isArray(answer.estimates) ? answer.estimates : []).flatMap((e) => {
        const ref = String(e?.ref ?? "").trim();
        const n = Number(e?.days);
        if (!asked.has(ref) || seen.has(ref) || !Number.isFinite(n) || n <= 0) return [];
        seen.add(ref);
        // To the half day, between half a day and 20.
        const half = (x: number) => Math.min(20, Math.max(0.5, Math.round(x * 2) / 2));
        const d = half(n);
        // Options (#392): each a different number of days, smallest first, at most three.
        const options = (Array.isArray(e?.options) ? e.options : [])
          .flatMap((o) => {
            const x = Number((o as { days?: unknown })?.days);
            const assumes = String((o as { assumes?: unknown })?.assumes ?? "")
              .trim()
              .slice(0, 200);
            return Number.isFinite(x) && x > 0 && assumes ? [{ days: half(x), assumes }] : [];
          })
          .filter((o, k, all) => all.findIndex((x) => x.days === o.days) === k)
          .sort((a, b) => a.days - b.days);
        // At most three, always keeping the one it would pick, with its neighbours.
        const at = Math.max(
          0,
          all3(
            options.findIndex((o) => o.days === d),
            options.length,
          ),
        );
        const kept = options.slice(at, at + 3);
        return [
          {
            ref,
            days: d,
            reason: String(e?.reason ?? "")
              .trim()
              .slice(0, 300),
            options: kept,
          },
        ];
      });
      if (!estimates.length) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model gave no usable estimates; try again",
        );
      }
      // Asked about but not estimated by the model: said too.
      const missed = tickets.map((t) => t.ref).filter((ref) => !seen.has(ref));
      return c.json({ estimates, skipped: [...skipped, ...missed], sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(suggestRoute, async (c) => {
    const q = c.req.valid("query");
    try {
      const { llm, includeNames, productGoal, people } = await ready(c, q.group, "planning");
      const shown = await shownPlan(c);
      // The milestone list alongside the plan, for the last-sprint line.
      const milestones = internal(
        c,
        `/api/v1/milestones?${new URLSearchParams({ group: q.group })}`,
      );
      const p = await plan(c, q);
      const answers = shown.answers ?? [];
      // What it needs and doesn't know: asked first, all at once, before anything is sent.
      const questions = goalQuestions(p, productGoal, answers, shown.items);
      if (questions.length) return c.json({ options: [], questions, sent: "" }, 200);
      // Free text (answers, goals) can name people: aliased too, unless the team sends names.
      const hide = includeNames ? (t: string) => t : aliasNames(people).hide;
      const last = await lastSprint(c, q.group, p, milestones);
      const sent = describeSprint(p, includeNames, shown, {
        productGoal: hide(productGoal),
        lastSprint: last && hide(last),
        answers: answers.map((a) => hide(`${a.question} ${a.answer}`)),
      });
      const answer = (await ask(
        llm,
        COACH,
        `${sent}\n\nSuggest 2 or 3 sprint goals for this sprint, each serving the product goal and fitting the capacity. Reply as JSON: {"options":[{"goal":"Our focus is …, one sentence, an outcome","why":"why it matters now, one sentence","measure":"we'll know it's met when …, one sentence","serves":["the ticket references that serve it, copied exactly as listed"]}]}`,
        "options",
      )) as { options?: Record<string, unknown>[] };
      // Only tickets that are really there; a short reference (core#1) for the full one.
      const refs = p.candidates.map((t) => t.ref);
      const full = (r: string) =>
        refs.includes(r)
          ? r
          : refs.find((x) => x.endsWith(`/${r}`) || x.split("/").slice(-1)[0] === r);
      const options: GoalOption[] = (Array.isArray(answer.options) ? answer.options : [])
        .filter((o) => o && typeof o === "object" && typeof o.goal === "string" && o.goal.trim())
        .slice(0, 3)
        .map((o) => ({
          goal: String(o.goal).trim(),
          why: String(o.why ?? "").trim(),
          // Shown after "Met when:", so the model's own lead-in goes.
          measure: String(o.measure ?? "")
            .trim()
            .replace(
              /^(we('|’)ll|we will) know (it('|’)s met |it is met |it('|’)s done )?when\s*/i,
              "",
            )
            .replace(/^\w/, (ch) => ch.toUpperCase()),
          // Only tickets that are really there.
          serves: [
            ...new Set(
              (Array.isArray(o.serves) ? o.serves : [])
                .map((r) => full(String(r).trim()))
                .filter((r): r is string => Boolean(r)),
            ),
          ].slice(0, 30),
        }));
      if (!options.length)
        throw new AssistFailure(502, "model_failed", "The model suggested no goals");
      return c.json({ options, questions: [], sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(checkRoute, async (c) => {
    const q = c.req.valid("query");
    const { goal, items, answers } = c.req.valid("json");
    try {
      const { llm, includeNames, productGoal, people } = await ready(c, q.group, "planning");
      const names = namesFor(includeNames, people);
      const hide = names.hide;
      // The coach's answers (#225), so "aligned" is judged with the direction the lead gave.
      const sent = `${describeSprint(
        await plan(c, q),
        includeNames,
        { goal, items },
        {
          productGoal: hide(productGoal),
          answers: (answers ?? []).map((a) => hide(`${a.question} ${a.answer}`)),
        },
      )}\n\nGoal to check: ${hide(goal)}`;
      const answer = (await ask(
        llm,
        COACH,
        `${sent}\n\nCheck this goal on each of: single_focus (one objective), outcome (an outcome, not a ticket list), verifiable (clear when it's met), achievable (with these people and days), flexible (tickets could be traded and it still be met), aligned (the planned tickets serve it, and it serves the product goal if there is one). Reply as JSON: {"criteria":[{"id":"single_focus","ok":true,"note":"one sentence"}, …all six…],"summary":"one or two sentences","rewrite":"a clearer goal, or null if it's already good"}`,
        "criteria",
      )) as {
        criteria?: { id?: unknown; ok?: unknown; note?: unknown }[];
        summary?: unknown;
        rewrite?: unknown;
      };
      return c.json({ ...goalReply(answer, GOAL_CRITERIA, goal, names, 1000), sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(productGoalRoute, async (c) => {
    const { group } = c.req.valid("query");
    const { goal } = c.req.valid("json");
    try {
      // The goal coach's switch: the product goal is what sprint goals serve.
      const { llm, includeNames, people } = await ready(c, group, "planning");
      const names = namesFor(includeNames, people);
      const sent = `Product goal to check: ${names.hide(goal)}`;
      const answer = (await ask(
        llm,
        PRODUCT_COACH,
        `${sent}\n\nCheck it on each of: outcome (an outcome for users or the business, not a list of features), single_focus (one goal, not several), measurable (the team could tell when it's met), horizon (months of work: bigger than one sprint, smaller than a vision), guides (it helps the team choose each sprint's goal). Reply as JSON: {"criteria":[{"id":"outcome","ok":true,"note":"one sentence"}, …all five…],"summary":"one or two sentences","rewrite":"a clearer product goal in one sentence, or null if it's already good"}`,
        "criteria",
      )) as { criteria?: unknown; summary?: unknown; rewrite?: unknown };
      return c.json({ ...goalReply(answer, PRODUCT_GOAL_CRITERIA, goal, names, 500), sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(tidyRoute, async (c) => {
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { llm, includeNames, people } = await ready(c, group, "standups");
      // Without names: aliases out, real names back in the answer.
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      const asking = input.rag === "amber" || input.rag === "red";
      const sent = [
        `Done: ${names.hide(input.done) || "(empty)"}`,
        `Next: ${names.hide(input.next) || "(empty)"}`,
        `${asking ? "What would help" : "Blockers"}: ${names.hide(input.blockers) || "(empty)"}`,
        input.rag ? `Due dates: ${input.rag}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const answer = (await ask(
        llm,
        `You tidy a developer's standup update. Make each part clear and short: fix typos, turn fragments into short sentences, keep the person's voice. NEVER add facts, tickets, people or dates that aren't there. Keep every reference (#12, !34, core#5, my-team/core#5) and mention (@name) exactly as written. Leave an empty part empty. Answer with JSON only.`,
        `${sent}\n\nReply as JSON: {"done":"…","next":"…","blockers":"…"${asking ? ',"missing":["what the ask doesn\'t say yet, from: what is at risk, what is needed, from whom, by when"]' : ""}}`,
        "done",
      )) as { done?: unknown; next?: unknown; blockers?: unknown; missing?: unknown };
      const out = {
        done: typeof answer.done === "string" ? names.show(answer.done.trim()) : input.done,
        next: typeof answer.next === "string" ? names.show(answer.next.trim()) : input.next,
        blockers:
          typeof answer.blockers === "string" ? names.show(answer.blockers.trim()) : input.blockers,
      };
      // Every reference and mention kept exactly, and nothing new: otherwise no suggestion.
      if (
        !keepsTokens(
          `${input.done} ${input.next} ${input.blockers}`,
          `${out.done} ${out.next} ${out.blockers}`,
        )
      ) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model changed a reference or mention, so its suggestion was dropped; try again",
        );
      }
      const missing =
        asking && Array.isArray(answer.missing)
          ? answer.missing
              .filter((m): m is string => typeof m === "string")
              .map(names.show)
              .slice(0, 4)
          : [];
      return c.json({ ...out, missing, sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(refineRoute, async (c) => {
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { llm, includeNames, people } = await ready(c, group, "messages");
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      const what =
        input.kind === "team"
          ? "a message to the whole team"
          : "a reply or comment on a teammate's standup update";
      const sent = names.hide(input.text);
      const answer = (await ask(
        llm,
        `You refine ${what} written by a developer. Make it clear, friendly and concise: fix typos and grammar, tighten wording, keep the person's voice, meaning and Markdown. NEVER add facts, tickets, people, dates or promises that aren't there. Keep every reference (#12, !34, core#5, my-team/core#5) and mention (@name) exactly as written. Answer with JSON only.`,
        `${sent}\n\nReply as JSON: {"text":"…"}`,
        "text",
      )) as { text?: unknown };
      if (typeof answer.text !== "string" || !answer.text.trim()) {
        throw new AssistFailure(502, "model_failed", "The model gave no text; try again");
      }
      const text = names.show(answer.text.trim());
      // Too long to post where it's for (#508 review): no suggestion.
      if (text.length > refineMax(input.kind)) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model's version is longer than this message may be; try again",
        );
      }
      // Every reference and mention kept exactly, and nothing new: otherwise no suggestion.
      if (!keepsTokens(input.text, text)) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model changed a reference or mention, so its suggestion was dropped; try again",
        );
      }
      return c.json({ text, sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(retroCardRoute, async (c) => {
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { llm, includeNames, people } = await ready(c, group, "retros");
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      const sent = `${RETRO_COLUMN_MEANING[input.column]}\nNote: ${names.hide(input.text)}`;
      const answer = (await ask(
        llm,
        CARD_COACH,
        `${sent}\n\nReply as JSON: {"text":"the card"}`,
        "text",
      )) as { text?: unknown };
      const text = typeof answer.text === "string" ? names.show(answer.text.trim()) : "";
      if (!text) {
        throw new AssistFailure(502, "model_failed", "The model gave no card; try again");
      }
      // Never cut short: a card is at most 500 characters, as when it's added.
      if (text.length > 500) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model's card was longer than 500 characters; try again",
        );
      }
      // Every reference and mention kept, and nothing new: otherwise no suggestion.
      if (!keepsTokens(input.text, text)) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model changed a reference or mention, so its suggestion was dropped; try again",
        );
      }
      return c.json({ text, sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  // The model's last answer for the same cards (#372), so each lead's page load and reload at
  // Decide isn't another paid call; Check again asks afresh.
  const groupAnswers = new Map<string, { at: number; groups: unknown }>();
  app.openapi(retroGroupsRoute, async (c) => {
    const { group, retro, fresh } = c.req.valid("query");
    try {
      const { llm, includeNames, people } = await ready(c, group, "retros");
      const state = RetroStateSchema.safeParse(
        await required(
          c,
          `/api/v1/retros/${encodeURIComponent(retro)}?group=${encodeURIComponent(group)}`,
        ),
      );
      if (!state.success) {
        throw new AssistFailure(502, "unavailable", "The retro couldn't be read");
      }
      const { lead, cards, retro: r } = state.data;
      if (!lead) {
        throw new AssistFailure(403, "forbidden", "Only Maintainers and Owners group cards");
      }
      if (r.phase !== "vote") {
        throw new AssistFailure(400, "wrong_phase", "Cards are grouped at the Decide step");
      }
      // The cards that can still be grouped: not under another. Numbered, so the model
      // never sees an ID, and nobody's name: the text only.
      const open = cards.filter((x) => !x.groupedUnder && !x.hidden);
      if (open.length < 2) return c.json({ groups: [], sent: "" }, 200);
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      // One line per card, so a line inside a card never reads as another card.
      const sent = open
        .map(
          (x, i) =>
            `${i + 1}. [${COLUMN_NAMES[x.column]}] ${names.hide(x.text).replace(/\s+/g, " ").trim().slice(0, 300)}`,
        )
        .join("\n");
      const key = `${retro}\n${sent}`;
      const kept = groupAnswers.get(key);
      let raw: unknown;
      if (fresh !== "true" && kept && Date.now() - kept.at < 10 * 60_000) {
        raw = kept.groups;
      } else {
        const answer = (await ask(
          llm,
          GROUPER,
          `${sent}\n\nReply as JSON: {"groups":[{"cards":[1,4],"why":"one sentence"}]}`,
          "groups",
        )) as { groups?: unknown };
        raw = answer.groups;
        if (groupAnswers.size > 200) groupAnswers.clear();
        groupAnswers.set(key, { at: Date.now(), groups: raw });
      }
      const groups: { head: string; cards: string[]; why: string }[] = [];
      const used = new Set<number>();
      for (const g of Array.isArray(raw) ? raw : []) {
        const list = (g as { cards?: unknown }).cards;
        const why = (g as { why?: unknown }).why;
        // Only cards that exist, once each across all suggestions ("4" counts as 4).
        const nums = [
          ...new Set(
            (Array.isArray(list) ? list : [])
              .map((n) => (typeof n === "string" && n.trim() ? Number(n) : n))
              .filter(
                (n): n is number =>
                  typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= open.length,
              ),
          ),
        ].filter((n) => !used.has(n));
        const members = nums.map((n) => open[n - 1] as (typeof open)[number]);
        // One with cards under it already leads (at most one such card in a group); else one
        // already decided, so grouping keeps what the team said (agreed first).
        const parents = members.filter((m) => cards.some((x) => x.groupedUnder === m.id));
        const decided =
          members.find((m) => m.decision === "agree") ??
          members.find((m) => m.decision === "disagree");
        const head = parents[0] ?? decided ?? members[0];
        const under = members.filter((m) => m !== head && !parents.includes(m));
        if (!head || under.length === 0) continue;
        for (const n of nums) {
          const m = open[n - 1];
          if (m === head || under.includes(m as (typeof open)[number])) used.add(n);
        }
        groups.push({
          head: head.id,
          cards: under.map((m) => m.id),
          // The numbers are the model's own; a reason that names them means nothing on screen.
          why:
            typeof why === "string" && !/\bcards?\s*#?\d/i.test(why)
              ? names.show(why.trim()).slice(0, 300)
              : "",
        });
      }
      return c.json({ groups: groups.slice(0, 20), sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(healthAdviceRoute, async (c) => {
    const { group, milestone, username, today } = c.req.valid("query");
    try {
      const { llm, includeNames, people, me } = await ready(c, group, "health");
      // A lead, or the person themselves: it's about one person's work.
      const self = me.username.toLowerCase() === username.toLowerCase();
      if (!me.lead && !self) {
        throw new AssistFailure(
          403,
          "forbidden",
          "Only Maintainers and Owners, or the person themselves, can ask",
        );
      }
      const q = new URLSearchParams({ group, milestone, ...(today && { today }) });
      const read = HealthResponseSchema.safeParse(await required(c, `/api/v1/health?${q}`));
      if (!read.success) throw new AssistFailure(502, "unavailable", "Health couldn't be read");
      const h = read.data;
      const p = h.people.find((x) => x.username.toLowerCase() === username.toLowerCase());
      if (!p) throw new AssistFailure(404, "not_found", `${username} isn't in this sprint`);
      // Someone outside the group isn't on the team's cards, nor among the names hidden.
      if (!p.inGroup) {
        throw new AssistFailure(400, "invalid_request", `${p.name} isn't in ${group}`);
      }
      if (p.level === "green") {
        throw new AssistFailure(400, "invalid_request", `${p.name} is green: nothing to suggest`);
      }
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      const days = (sec: number) => Math.round((sec / 3600 / h.hoursPerDay) * 10) / 10;
      // All their open tickets (an overloaded person's are often fine on their own), the ones
      // Health flags first, as it orders them; a sprint that can't be read leaves Health's.
      const sprint = await required(
        c,
        `/api/v1/sprint?${new URLSearchParams({ group, milestone })}`,
      )
        .then((v) => SprintResponseSchema.safeParse(v))
        .catch(() => null);
      const flagged = new Map(h.tickets.map((t) => [t.ref, t]));
      const theirs = (sprint?.success ? sprint.data.sprint.items : [])
        .filter((i) => i.state === "open" && i.assignees.some((a) => a.username === p.username))
        .map((i) => ({
          ref: i.ref,
          title: i.title,
          dueDate: i.dueDate,
          remaining: Math.max(0, i.timeEstimate - i.timeSpent),
          shared: i.assignees.length - 1,
        }));
      const health = h.tickets
        .filter((t) => t.assignees.some((a) => a.username === p.username))
        .map((t) => ({
          ref: t.ref,
          title: t.title,
          dueDate: t.dueDate,
          remaining: t.remaining,
          shared: t.assignees.length - 1,
        }));
      const tickets = [...health, ...theirs.filter((t) => !flagged.has(t.ref))].slice(0, 15);
      const sent = [
        `Sprint: ${h.milestone.title}${h.range ? `, ${h.range.from} to ${h.range.to}` : ""}; today ${h.today}.`,
        `Person: ${names.hide(p.name)}. The tickets say ${p.level}: ${p.reasons.map((r) => names.hide(r.message)).join("; ")}.`,
        p.reported
          ? `They reported ${p.reported.level}${p.reported.note ? `: "${names.hide(p.reported.note.replace(/\s*\n\s*/g, " "))}"` : ""}.`
          : "They haven't reported how their sprint is going.",
        `Capacity: ${p.availableDays ?? "unknown"} days available in the sprint, ${p.daysLeft ?? "unknown"} left from today; ${days(p.remaining)} days of estimated work left on ${p.openItems} open tickets.`,
        tickets.length
          ? [
              "Their open tickets:",
              ...tickets.map((t) => {
                const f = flagged.get(t.ref);
                const state = f
                  ? `${f.level}; ${f.reasons.map((r) => names.hide(r.message)).join("; ")}`
                  : "fine on its own";
                return `- ${t.ref} ${names.hide(t.title)}: ${state}; due ${plannedDue(t, h.settings.planning.dueDateMeans) ?? "none"}; ${days(t.remaining)} days of estimate left${t.shared > 0 ? `; shared with ${t.shared} other${t.shared > 1 ? "s" : ""}` : ""}.`;
              }),
            ].join("\n")
          : "No open tickets of theirs could be read.",
      ].join("\n");
      const answer = (await ask(
        llm,
        HEALTH_COACH,
        `${sent}\n\nReply as JSON: {"actions":[{"text":"one action","why":"why, in one short sentence"}]}`,
        "actions",
      )) as { actions?: unknown };
      // A ticket or merge request named that wasn't sent is made up: that action goes. Exact,
      // or a short form of one sent (core#12 or #12 for my-team/core#12).
      const REF = /(?:[\w.-]+\/)*[\w.-]*[#!]\d+/g;
      const sentRefs = new Set(sent.match(REF) ?? []);
      const isSent = (r: string) =>
        sentRefs.has(r) ||
        [...sentRefs].some((x) =>
          r.startsWith("#") || r.startsWith("!") ? x.endsWith(r) : x.endsWith(`/${r}`),
        );
      const known = (t: string) => (t.match(REF) ?? []).every(isSent);
      const actions = (Array.isArray(answer.actions) ? answer.actions : [])
        .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === "object")
        .filter(
          (a): a is { text: string; why?: unknown } =>
            typeof a.text === "string" && a.text.trim() !== "",
        )
        .map((a) => ({
          text: a.text.trim(),
          why: typeof a.why === "string" ? a.why.trim() : "",
        }))
        .filter((a) => known(a.text) && known(a.why))
        .slice(0, 4)
        .map((a) => ({
          text: names.show(a.text).slice(0, 300),
          why: names.show(a.why).slice(0, 300),
        }));
      if (!actions.length) {
        throw new AssistFailure(
          502,
          "model_failed",
          "The model gave no usable suggestion; try again",
        );
      }
      return c.json({ actions, sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(issueDraftRoute, async (c) => {
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { llm, includeNames, people } = await ready(c, group, "planning");
      // The template as GitLab has it, read as the person (and only from the team's projects).
      let template = "";
      if (body.template) {
        const read = IssueTemplatesSchema.safeParse(
          await required(
            c,
            `/api/v1/issue-templates?${new URLSearchParams({ group, project: body.project, name: body.template })}`,
          ),
        );
        const t = read.success ? read.data.templates.find((x) => x.name === body.template) : null;
        if (!t) {
          throw new AssistFailure(
            404,
            "not_found",
            `${body.project} has no template "${body.template}"`,
          );
        }
        template = t.content;
      }
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      // The project's labels (#470), for the model to pick from; none known, none suggested.
      const read = ProjectLabelsSchema.safeParse(
        await internal(
          c,
          `/api/v1/project-labels?${new URLSearchParams({ group, project: body.project })}`,
        ),
      );
      const labels = read.success ? read.data.labels.slice(0, MAX_DRAFT_LABELS) : [];
      // Calibration (#470): the sprint's finished tickets, with the time they took.
      const sprint = body.milestone
        ? ((await internal(
            c,
            `/api/v1/sprint?${new URLSearchParams({ group, milestone: body.milestone })}`,
          )) as {
            sprint?: {
              items?: {
                ref: string;
                title: string;
                state: string;
                timeEstimate: number;
                timeSpent: number;
              }[];
            };
          } | null)
        : null;
      const done = (sprint?.sprint?.items ?? [])
        .filter((i) => i.state === "closed" && i.timeSpent > 0)
        .slice(0, 15);
      const days = (sec: number) => Math.round((sec / 3600 / 8) * 10) / 10;
      const sent = [
        `Project: ${body.project}`,
        `Note: ${names.hide(body.note)}`,
        template
          ? `Template "${body.template}":\n${names.hide(template.slice(0, 6000))}`
          : "No template: write a plain description with what the note says.",
        labels.length
          ? [
              "The project's labels:",
              ...labels.map(
                (l) =>
                  `- ${names.hide(l.name)}${l.description ? `: ${names.hide(l.description.slice(0, 120))}` : ""}`,
              ),
            ].join("\n")
          : "The project has no labels to pick from.",
        done.length
          ? [
              "Finished recently, with the time they took (a day is 8 hours):",
              ...done.map(
                (i) =>
                  `- ${names.hide(i.title)}: estimated ${days(i.timeEstimate)} d, took ${days(i.timeSpent)} d`,
              ),
            ].join("\n")
          : "No finished tickets with time logged to compare with.",
      ].join("\n\n");
      const answer = (await ask(
        llm,
        ISSUE_DRAFTER,
        `${sent}\n\nReply as JSON: {"title":"the title","description":"the description, in Markdown","estimateDays":1.5,"estimateWhy":"what the estimate assumes","labels":["a label from the list"]}`,
        "title",
      )) as {
        title?: unknown;
        description?: unknown;
        estimateDays?: unknown;
        estimateWhy?: unknown;
        labels?: unknown;
      };
      const title = typeof answer.title === "string" ? answer.title.trim() : "";
      const description = typeof answer.description === "string" ? answer.description.trim() : "";
      // A ticket named that wasn't in the note or the template is made up: not used. Only
      // references with a project count (core#12, my-team/core!3), not "step #1" or a colour;
      // a longer or shorter form of one sent is the same ticket (#438 review).
      const REF = /(?<![\w#/])(?:[\w.-]+\/)*[\w.-]+[#!]\d+\b/g;
      const sentRefs = [...new Set(sent.match(REF) ?? [])];
      const same = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
      const known = (t: string) =>
        (t.match(REF) ?? []).every((r) => sentRefs.some((x) => same(r, x)));
      if (!title || !description || !known(title) || !known(description)) {
        throw new AssistFailure(502, "model_failed", "The model gave no usable draft; try again");
      }
      // Only labels the project has (#470): one made up is dropped, and so is a second from the
      // same scoped set (GitLab would keep only one).
      const have = new Map(labels.map((l) => [l.name.toLowerCase(), l.name]));
      const picked: string[] = [];
      for (const raw of Array.isArray(answer.labels) ? answer.labels : []) {
        if (typeof raw !== "string") continue;
        const name = have.get(names.show(raw).trim().toLowerCase());
        if (!name || picked.includes(name)) continue;
        const scope = labelScope(name);
        if (scope && picked.some((x) => labelScope(x) === scope)) continue;
        picked.push(name);
      }
      // Half days, from half a day to four weeks; anything else isn't an estimate.
      const est = typeof answer.estimateDays === "number" ? answer.estimateDays : Number.NaN;
      const estimateDays =
        Number.isFinite(est) && est > 0
          ? Math.min(20, Math.max(0.5, Math.round(est * 2) / 2))
          : null;
      return c.json(
        {
          title: names.show(title).slice(0, 255),
          description: names.show(description).slice(0, 20000),
          estimateDays,
          estimateWhy:
            estimateDays !== null && typeof answer.estimateWhy === "string"
              ? names.show(answer.estimateWhy.trim()).slice(0, 300)
              : "",
          labels: picked.slice(0, 10),
          sent,
        },
        200,
      );
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(goalOutcomeRoute, async (c) => {
    const { group, milestone } = c.req.valid("query");
    try {
      const { llm, includeNames, people, me } = await ready(c, group, "planning");
      // The outcome is a lead's to record, so it's a lead's to ask about.
      if (!me.lead) {
        throw new AssistFailure(403, "forbidden", "Only Maintainers and Owners can ask");
      }
      const read = SessionStateSchema.safeParse(
        await required(c, `/api/v1/sessions?${new URLSearchParams({ group, milestone })}`),
      );
      if (!read.success) throw new AssistFailure(502, "unavailable", "The sprint couldn't be read");
      const s = read.data;
      if (!s.goal) {
        throw new AssistFailure(400, "invalid_request", `${s.milestone.title} has no sprint goal`);
      }
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      const days = (sec: number) => Math.round((sec / 3600 / 8) * 10) / 10;
      // As the team decided each at the Review; "close" on an open ticket may be finished work
      // not yet closed in GitLab, so it's said as it is.
      const DECIDED = {
        move: "the team is moving it to the next sprint",
        backlog: "the team is sending it back to the backlog",
        close: "the team is closing it",
      };
      const RECOMMENDED = {
        move: "moving it to the next sprint",
        backlog: "sending it back to the backlog",
        close: "closing it",
      };
      const inIt = s.tickets.filter((t) => t.inMilestone);
      // A done ticket the team sends back (it didn't meet its criteria) isn't done (#420 review).
      const sentBack = (t: (typeof s.tickets)[number]) =>
        t.state === "closed" && Boolean(s.decisions[t.ref]);
      const done = inIt.filter((t) => t.state === "closed" && !sentBack(t)).slice(0, 40);
      const open = inIt.filter((t) => t.state === "open" || sentBack(t)).slice(0, 40);
      const out = s.tickets.filter((t) => t.planned && !t.inMilestone).slice(0, 20);
      const line = (t: (typeof s.tickets)[number]) =>
        `- ${t.ref} ${names.hide(t.title)}${t.planned ? "" : " (added during the sprint)"}; ${t.estimate > 0 ? `${days(t.estimate)} days estimated` : "no estimate"}`;
      const sent = [
        `Sprint: ${s.milestone.title}.`,
        `Sprint goal: ${names.hide(s.goal)}`,
        s.delivery.basis === "plan"
          ? `Committed: ${s.delivery.planned} tickets; ${s.delivery.delivered} of them done.`
          : `No plan was committed; the sprint has ${s.delivery.planned} tickets, ${s.delivery.delivered} of them done.`,
        done.length ? ["Done:", ...done.map(line)].join("\n") : "Done: none.",
        open.length
          ? [
              "Not done:",
              ...open.map((t) => {
                const d = s.decisions[t.ref];
                const r = s.review.recommendations?.[t.ref];
                return [
                  line(t),
                  sentBack(t) ? "closed, but the team found it not done" : null,
                  d ? DECIDED[d] : null,
                  r ? `its developer recommends ${RECOMMENDED[r.decision]}` : null,
                  r?.reason ? `and says: "${names.hide(r.reason)}"` : null,
                ]
                  .filter(Boolean)
                  .join("; ");
              }),
            ].join("\n")
          : "Not done: none.",
        ...(out.length ? [["Taken out of the sprint:", ...out.map(line)].join("\n")] : []),
      ].join("\n");
      const answer = (await ask(
        llm,
        GOAL_JUDGE,
        `${sent}\n\nReply as JSON: {"outcome":"met" or "partly" or "not_met","why":"why, in one or two short sentences"}`,
        "outcome",
      )) as { outcome?: unknown; why?: unknown };
      const outcome = answer.outcome;
      const why = typeof answer.why === "string" ? answer.why.trim() : "";
      // A ticket named that wasn't sent is made up: the answer isn't used.
      const REF = /(?:[\w.-]+\/)*[\w.-]*[#!]\d+/g;
      const sentRefs = new Set(sent.match(REF) ?? []);
      const known = (t: string) =>
        (t.match(REF) ?? []).every(
          (r) =>
            sentRefs.has(r) ||
            [...sentRefs].some((x) =>
              r.startsWith("#") || r.startsWith("!") ? x.endsWith(r) : x.endsWith(`/${r}`),
            ),
        );
      if (
        (outcome !== "met" && outcome !== "partly" && outcome !== "not_met") ||
        !why ||
        !known(why)
      ) {
        throw new AssistFailure(502, "model_failed", "The model gave no usable answer; try again");
      }
      return c.json(
        { outcome: outcome as GoalOutcome, why: names.show(why).slice(0, 400), sent },
        200,
      );
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(retroNotesRoute, async (c) => {
    const { group, retro } = c.req.valid("query");
    const session = c.get("session");
    try {
      const { llm, includeNames, people } = await ready(c, group, "retros");
      if (!session || !deps.availability) {
        throw new AssistFailure(401, "unauthenticated", "Sign in with GitLab first");
      }
      const g = encodeURIComponent(group);
      // The retro and its sprint, as the caller sees them.
      const state = RetroStateSchema.safeParse(
        await required(c, `/api/v1/retros/${encodeURIComponent(retro)}?group=${g}`),
      );
      if (!state.success)
        throw new AssistFailure(502, "model_failed", "The retro couldn't be read");
      const milestone = state.data.retro.milestone;
      const q = new URLSearchParams({ group, milestone: milestone.id });
      // Both are needed to say anything true about the sprint: their errors are said as such.
      const [list, sprint] = await Promise.all([
        required(c, `/api/v1/milestones?group=${g}`).then((v) =>
          MilestonesResponseSchema.safeParse(v),
        ),
        required(c, `/api/v1/sessions?${q}`).then((v) => SessionStateSchema.safeParse(v)),
      ]);
      const m = list.success ? list.data.milestones.find((x) => x.id === milestone.id) : undefined;
      // Only this person's own data: their standups and the tickets they're on (#237).
      const { team } = await deps.availability.directory.team(session, group);
      // The sprint's days; without a start, the month before its end (as the session does).
      const today = new Date().toISOString().slice(0, 10);
      const to = m?.dueDate ?? today;
      const from = m?.startDate ?? addDays(to, -31);
      const mine = (await stored(deps.availability.store.standups(team.group.id, from, to)))
        .filter((u) => u.gitlabUserId === session.gitlabUserId && !u.notWorking)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-30);
      const tickets = (sprint.success ? sprint.data.tickets : [])
        .filter((t) => t.assignees.some((a) => a.username === session.username))
        .slice(0, 40);
      if (!mine.length && !tickets.length) {
        throw new AssistFailure(
          404,
          "nothing_to_go_on",
          "There's nothing of yours in this sprint to draft from (no standups or tickets)",
        );
      }
      const names = includeNames
        ? { hide: (t: string) => t, show: (t: string) => t }
        : aliasNames(people);
      const clip = (t: string) => names.hide(t.replace(/\s+/g, " ").trim()).slice(0, 300);
      const sent = [
        `Sprint: ${names.hide(milestone.title)} (${from} to ${to})`,
        "My standups:",
        ...(mine.length
          ? mine.map(
              (u) =>
                `- ${u.date}${u.rag ? ` [${u.rag}]` : ""}: done: ${clip(u.done) || "-"}; next: ${clip(u.next) || "-"}; ${u.rag === "amber" || u.rag === "red" ? "asked for" : "blockers"}: ${clip(u.blockers) || "-"}`,
            )
          : ["- none"]),
        "My tickets:",
        ...(tickets.length
          ? tickets.map((t) => {
              const flags = [
                t.state === "closed" ? "done" : t.outcome === "partly" ? "partly done" : "not done",
                t.pastDue ? "slipped past its due date" : null,
                t.blocked ? "blocked" : null,
                t.planned ? null : "added during the sprint",
              ].filter(Boolean);
              return `- ${t.ref} ${clip(t.title)} (${flags.join(", ")})`;
            })
          : ["- none"]),
      ].join("\n");
      const answer = (await ask(
        llm,
        `You help one developer draft their own notes for a sprint retrospective, from their own sprint. Write in the first person, concrete, kind and honest, each note under 400 characters.\n${W3_CARD}\nUse only what's in their standups and tickets: NEVER invent events, people or numbers; if they don't show what something meant or what to do next, leave that line's text empty for them to fill in. Keep ticket references (core#5, my-team/core#5) and names exactly as written. Three columns: keep (what went well), change (what went badly or got in the way), try (what we could do better next sprint). One to three notes each; fewer if there's little to go on. Answer with JSON only.`,
        `${sent}\n\nReply as JSON: {"keep":["…"],"change":["…"],"try":["…"]}`,
        "keep",
      )) as Record<string, unknown>;
      const col = (k: "keep" | "change" | "try") =>
        (Array.isArray(answer[k]) ? answer[k] : [])
          .filter((x): x is string => typeof x === "string" && x.trim() !== "")
          .map((x) => names.show(x.trim()))
          // Never cut short (#286): a draft longer than a card can be is left out.
          .filter((x) => x.length <= 500)
          .slice(0, 3);
      return c.json({ keep: col("keep"), change: col("change"), try: col("try"), sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });
}
