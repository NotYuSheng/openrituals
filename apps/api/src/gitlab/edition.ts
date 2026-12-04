import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ErrorSchema,
  type GitLabEdition,
  GitLabEditionSchema,
  type GitLabPlan,
  planFeatures,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { type GitLabClient, SessionExpiredError } from "./client.js";

/**
 * GitLab edition detection (#101), as worked out in spike #4 (docs/gitlab-free-api.md):
 * 1. `GET /api/v4/version`; Community Edition is always Free.
 * 2. Enterprise Edition reports its `plan` on recent versions: use it.
 * 3. Older Enterprise Edition has no `plan`: try a paid feature (iterations) on the team.
 * 4. Anything failing or unclear: Free, which always works.
 */

const VersionSchema = z.object({
  version: z.string(),
  enterprise: z.boolean().optional(),
  plan: z.string().optional(),
});

/** Plan names GitLab has used, current and legacy, on self-managed and trials. */
const PLAN_NAMES: Record<string, GitLabPlan> = {
  free: "free",
  premium: "premium",
  premium_trial: "premium",
  silver: "premium",
  ultimate: "ultimate",
  ultimate_trial: "ultimate",
  gold: "ultimate",
  opensource: "ultimate",
};

export interface EditionIO {
  version: () => Promise<unknown>;
  /** Tries iterations on the team's group; null when no group is known. */
  iterations: (() => Promise<boolean>) | null;
}

/**
 * How widely a result holds: the whole instance (from /version alone), one group (found by
 * trying a paid feature on it), or not at all (that try failed, perhaps only for this person).
 */
export type EditionScope = "instance" | "group" | "none";
export interface Detected {
  edition: GitLabEdition;
  scope: EditionScope;
}

export async function detectEdition(io: EditionIO, now: Date): Promise<Detected> {
  const detectedAt = now.toISOString();
  const result = (
    plan: GitLabPlan,
    source: GitLabEdition["source"],
    note: string | null,
    version: string | null = null,
    enterprise: boolean | null = null,
    scope: EditionScope = "instance",
  ): Detected => ({
    edition: {
      version,
      enterprise,
      plan,
      source,
      detectedAt,
      features: planFeatures(plan),
      note,
    },
    scope,
  });

  let v: z.infer<typeof VersionSchema>;
  try {
    v = VersionSchema.parse(await io.version());
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    return result("free", "assumed", "GitLab's version couldn't be read, so Free is assumed");
  }
  // Very old versions have no `enterprise` field; their version ends in "-ee" instead.
  const enterprise = v.enterprise ?? v.version.endsWith("-ee");
  if (!enterprise) return result("free", "community", null, v.version, false);

  if (v.plan !== undefined) {
    const plan = PLAN_NAMES[v.plan.toLowerCase()];
    return plan
      ? result(plan, "plan", null, v.version, true)
      : result(
          "free",
          "assumed",
          `GitLab reported the plan "${v.plan}", which OpenRituals doesn't know, so Free is assumed`,
          v.version,
          true,
        );
  }

  if (!io.iterations) {
    return result(
      "free",
      "assumed",
      "This GitLab doesn't report its plan; choose a team so its paid features can be checked",
      v.version,
      true,
      "group",
    );
  }
  try {
    return (await io.iterations())
      ? result(
          "premium",
          "probe",
          "Found by trying iterations, as this GitLab doesn't report its plan; Ultimate-only features aren't checked",
          v.version,
          true,
          "group",
        )
      : result("free", "probe", null, v.version, true, "group");
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    return result(
      "free",
      "assumed",
      "Trying a paid feature failed, so Free is assumed",
      v.version,
      true,
      "none",
    );
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Free result from a failure is tried again sooner, so a GitLab hiccup doesn't stick. */
const ASSUMED_MS = 5 * 60 * 1000;
/** "Detect again" runs at most this often. */
const AGAIN_MS = 60 * 1000;

/**
 * The edition, kept for a day (#4: re-run on start-up, daily, and on request). Results from
 * /version alone hold for the whole instance; results from trying a paid feature hold only
 * for that group, and a failed try isn't kept, as it may be one person's access.
 */
export class EditionCache {
  readonly #kept = new Map<string, { value: GitLabEdition; at: number }>();
  readonly #inflight = new Map<string, Promise<Detected>>();

  #fresh(key: string, now: Date, again: boolean) {
    const k = this.#kept.get(key);
    if (!k) return null;
    const ttl = again ? AGAIN_MS : k.value.source === "assumed" ? ASSUMED_MS : DAY_MS;
    return now.getTime() - k.at < ttl ? k.value : null;
  }

  async get(
    group: string | undefined,
    detect: () => Promise<Detected>,
    now: Date,
    again = false,
  ): Promise<GitLabEdition> {
    const key = `group:${group ?? ""}`;
    const hit = this.#fresh("instance", now, again) ?? this.#fresh(key, now, again);
    if (hit) return hit;
    const joined = this.#inflight.get(key);
    if (joined) {
      // Another person's detection: if it fails for them (say their session expired), run
      // this person's own rather than passing their error on.
      return joined.then((d) => d.edition).catch(() => this.#run(key, detect, now));
    }
    const run = detect().finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, run);
    return this.#keep(key, await run, now);
  }

  async #run(key: string, detect: () => Promise<Detected>, now: Date) {
    return this.#keep(key, await detect(), now);
  }

  #keep(key: string, d: Detected, now: Date) {
    if (d.scope === "instance") this.#kept.set("instance", { value: d.edition, at: now.getTime() });
    if (d.scope === "group") this.#kept.set(key, { value: d.edition, at: now.getTime() });
    return d.edition;
  }
}

/** GitLab's answer when a group has no iterations: the field or the licence is missing. */
const NOT_AVAILABLE = /doesn't exist|does not exist|don't have permission|not have permission/i;

/** True when the group answers an iterations query; false when the field or feature is missing. */
async function probeIterations(gitlab: GitLabClient, session: Session, group: string) {
  const res = await gitlab.fetch(session, "/api/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      query: "query($p: ID!) { group(fullPath: $p) { iterations(first: 1) { nodes { id } } } }",
      variables: { p: group },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitLab GraphQL returned ${res.status}`);
  return iterationsAnswer(await res.json());
}

/**
 * Reads the iterations probe's answer. CE: "Field 'iterations' doesn't exist"; unlicensed EE:
 * "does not exist or you don't have permission". Both mean not available. Any other error
 * (rate limit, server error) or a missing group is a failed try, not an answer, so it throws.
 */
export function iterationsAnswer(raw: unknown): boolean {
  const body = raw as {
    data?: { group?: { iterations?: unknown } | null } | null;
    errors?: { message?: unknown }[];
  };
  if (body.errors?.length) {
    const messages = body.errors.map((e) => String(e.message ?? ""));
    if (messages.every((m) => NOT_AVAILABLE.test(m))) return false;
    throw new Error(`GitLab GraphQL error: ${messages.join("; ")}`);
  }
  if (!body.data?.group) throw new Error("Group not found");
  return Boolean(body.data.group.iterations);
}

/** GET /api/v4/version, given up on after 15 seconds so a stalled GitLab can't hold requests. */
async function readVersion(gitlab: GitLabClient, session: Session): Promise<unknown> {
  const res = await gitlab.fetch(session, "/api/v4/version", {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitLab /version returned ${res.status}`);
  return res.json();
}

const GroupQuery = z.object({
  group: z
    .string()
    .min(1)
    .optional()
    .meta({ description: "A team's group, used to try paid features on older GitLab" }),
});

const json = <T>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const editionRoute = createRoute({
  method: "get",
  path: "/api/v1/gitlab/edition",
  tags: ["system"],
  summary: "The GitLab edition and which paid features it has (detected at most daily)",
  request: { query: GroupQuery },
  responses: {
    200: json(GitLabEditionSchema, "The edition; Free whenever detection is unclear"),
    401: json(ErrorSchema, "Not signed in, or the GitLab session has expired"),
  },
});

const detectRoute = createRoute({
  method: "post",
  path: "/api/v1/gitlab/edition/detect",
  tags: ["system"],
  summary: "Detect the edition again (at most once a minute; otherwise the last result)",
  request: { query: GroupQuery },
  responses: {
    200: json(GitLabEditionSchema, "The edition"),
    401: json(ErrorSchema, "Not signed in, or the GitLab session has expired"),
  },
});

export function registerEditionRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  gitlab: GitLabClient | null,
  now: () => Date = () => new Date(),
  cache = new EditionCache(),
) {
  /** The edition as the person sees it; null when their session has expired. */
  const edition = async (session: Session, group: string | undefined, again: boolean) => {
    if (!gitlab) return null;
    try {
      return await cache.get(
        group,
        () =>
          detectEdition(
            {
              version: () => readVersion(gitlab, session),
              iterations: group ? () => probeIterations(gitlab, session, group) : null,
            },
            now(),
          ),
        now(),
        again,
      );
    } catch (err) {
      if (err instanceof SessionExpiredError) return null;
      throw err;
    }
  };
  const UNAUTHENTICATED = { error: "unauthenticated", message: "Sign in with GitLab first" };

  app.openapi(editionRoute, async (c) => {
    const session = c.get("session");
    const found = session && (await edition(session, c.req.valid("query").group, false));
    return found ? c.json(found, 200) : c.json(UNAUTHENTICATED, 401);
  });
  app.openapi(detectRoute, async (c) => {
    const session = c.get("session");
    const found = session && (await edition(session, c.req.valid("query").group, true));
    return found ? c.json(found, 200) : c.json(UNAUTHENTICATED, 401);
  });
}
