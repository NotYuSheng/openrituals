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

export async function detectEdition(io: EditionIO, now: Date): Promise<GitLabEdition> {
  const detectedAt = now.toISOString();
  const result = (
    plan: GitLabPlan,
    source: GitLabEdition["source"],
    note: string | null,
    version: string | null = null,
    enterprise: boolean | null = null,
  ): GitLabEdition => ({
    version,
    enterprise,
    plan,
    source,
    detectedAt,
    features: planFeatures(plan),
    note,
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
        )
      : result("free", "probe", null, v.version, true);
  } catch (err) {
    if (err instanceof SessionExpiredError) throw err;
    return result(
      "free",
      "assumed",
      "Trying a paid feature failed, so Free is assumed",
      v.version,
      true,
    );
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A Free result from a failure is tried again sooner, so a GitLab hiccup doesn't stick. */
const ASSUMED_MS = 5 * 60 * 1000;
/** "Detect again" runs at most this often. */
const AGAIN_MS = 60 * 1000;

/** The instance's edition, kept for a day (#4: re-run on start-up, daily, and on request). */
export class EditionCache {
  #value: GitLabEdition | null = null;
  #at = 0;
  #inflight: Promise<GitLabEdition> | null = null;

  async get(detect: () => Promise<GitLabEdition>, now: Date, again = false) {
    const age = now.getTime() - this.#at;
    const ttl = again ? AGAIN_MS : this.#value?.source === "assumed" ? ASSUMED_MS : DAY_MS;
    if (this.#value && age < ttl) return this.#value;
    if (!this.#inflight) {
      this.#inflight = detect()
        .then((v) => {
          this.#value = v;
          this.#at = now.getTime();
          return v;
        })
        .finally(() => {
          this.#inflight = null;
        });
    }
    return this.#inflight;
  }
}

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
  const body = (await res.json()) as {
    data?: { group?: { iterations?: unknown } | null } | null;
    errors?: unknown[];
  };
  // CE: "Field 'iterations' doesn't exist"; unlicensed EE: "does not exist or you don't have
  // permission". Both mean not available.
  if (body.errors?.length) return false;
  if (!body.data?.group) throw new Error("Group not found");
  return Boolean(body.data.group.iterations);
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
        () =>
          detectEdition(
            {
              version: () => gitlab.json(session, "/api/v4/version"),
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
