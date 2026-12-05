import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  AssistStatusSchema,
  GOAL_CRITERIA,
  GoalCheckInputSchema,
  GoalCheckSchema,
  GoalOptionsSchema,
  keptTokens,
  type PlanningResponse,
  PlanningResponseSchema,
  TidyInputSchema,
  TidySchema,
} from "@openrituals/shared";
import type { Context } from "hono";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import { settingsOf } from "../team/health.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "../team/routes.js";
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
    'Optional JSON body `{"goal", "items": [{"ref", "assignees"}]}`: the plan as shown, saved or not; without it, the saved plan.',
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

class AssistFailure extends Error {
  constructor(
    readonly status: 401 | 403 | 404 | 429 | 502 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const COACH = `You help a software team plan a sprint. You are concise, concrete and kind.
A good sprint goal is ONE objective the team can deliver this sprint: an outcome for users or
the business (not a list of tickets), with a clear way to tell it's met, achievable with the
people and days there are, and served by the tickets chosen. Answer with JSON only.`;

const hours = (seconds: number) => Math.round((seconds / 3600) * 10) / 10;

/** The sprint as plain lines for the model, with names replaced unless the team allows them. */
export function describeSprint(
  p: PlanningResponse,
  includeNames: boolean,
  /** What's on screen, saved or not: the plan's tickets and their assignees (usernames). */
  shown?: { goal?: string | undefined; items?: { ref: string; assignees: string[] }[] | undefined },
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

export function registerAssistRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; llm: Llm | null },
) {
  /** The team's assist settings, and the model; refuses when either is missing. */
  async function ready(
    c: Context<{ Variables: AuthVariables }>,
    group: string,
    ritual: "planning" | "standups",
  ) {
    const session = c.get("session");
    if (!session || !deps.availability) {
      throw new AssistFailure(401, "unauthenticated", "Sign in with GitLab first");
    }
    const { team } = await deps.availability.directory.team(session, group);
    const { assist } = await settingsOf(deps.availability, team);
    if (!deps.llm) {
      throw new AssistFailure(503, "assist_unavailable", "No model is configured on this instance");
    }
    if (!assist[ritual]) {
      throw new AssistFailure(
        403,
        "assist_off",
        `The team hasn't turned on assistance for ${ritual} (Team settings → Assistance)`,
      );
    }
    return { llm: deps.llm, includeNames: assist.includeNames, people: team.members };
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
    const raw = await c.req.json().catch(() => null);
    const parsed = ShownPlanSchema.safeParse(raw ?? {});
    return parsed.success ? parsed.data : {};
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
      return c.json(
        { available: deps.llm !== null, model: deps.llm?.model ?? null, ...assist },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(suggestRoute, async (c) => {
    const q = c.req.valid("query");
    try {
      const { llm, includeNames } = await ready(c, q.group, "planning");
      const shown = await shownPlan(c);
      const sent = describeSprint(await plan(c, q), includeNames, shown);
      const answer = (await ask(
        llm,
        COACH,
        `${sent}\n\nSuggest 2 or 3 sprint goals for this sprint. Reply as JSON: {"options":[{"goal":"one sentence","why":"one sentence on why, from the tickets and capacity"}]}`,
        "options",
      )) as { options?: { goal?: unknown; why?: unknown }[] };
      const options = (Array.isArray(answer.options) ? answer.options : [])
        .filter((o) => o && typeof o === "object" && typeof o.goal === "string" && o.goal.trim())
        .slice(0, 3)
        .map((o) => ({ goal: String(o.goal).trim(), why: String(o.why ?? "").trim() }));
      if (!options.length)
        throw new AssistFailure(502, "model_failed", "The model suggested no goals");
      return c.json({ options, sent }, 200);
    } catch (err) {
      return fail(c, err);
    }
  });

  app.openapi(checkRoute, async (c) => {
    const q = c.req.valid("query");
    const { goal, items } = c.req.valid("json");
    try {
      const { llm, includeNames } = await ready(c, q.group, "planning");
      const sent = `${describeSprint(await plan(c, q), includeNames, { goal, items })}\n\nGoal to check: ${goal}`;
      const answer = (await ask(
        llm,
        COACH,
        `${sent}\n\nCheck this goal on each of: single_focus (one objective), outcome (an outcome, not a ticket list), verifiable (clear when it's met), achievable (with these people and days), aligned (the planned tickets serve it). Reply as JSON: {"criteria":[{"id":"single_focus","ok":true,"note":"one sentence"}, …all five…],"summary":"one or two sentences","rewrite":"a clearer goal, or null if it's already good"}`,
        "criteria",
      )) as {
        criteria?: { id?: unknown; ok?: unknown; note?: unknown }[];
        summary?: unknown;
        rewrite?: unknown;
      };
      const criteria = GOAL_CRITERIA.map((id) => {
        const got = criterionIn(answer, id);
        return { id, ok: got.ok, note: got.note ?? "The model didn't say." };
      });
      const rewrite =
        typeof answer.rewrite === "string" &&
        answer.rewrite.trim() &&
        answer.rewrite.trim() !== goal
          ? answer.rewrite.trim()
          : null;
      return c.json({ criteria, summary: String(answer.summary ?? "").trim(), rewrite, sent }, 200);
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
      const before = keptTokens(`${input.done} ${input.next} ${input.blockers}`);
      const after = keptTokens(`${out.done} ${out.next} ${out.blockers}`);
      if (before.join(" ") !== after.join(" ")) {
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
}
