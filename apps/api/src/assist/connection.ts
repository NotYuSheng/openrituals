import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  LlmTestInputSchema,
  LlmTestSchema,
  TeamLlmInputSchema,
  TeamLlmSchema,
  type TeamLlm as TeamLlmView,
} from "@openrituals/shared";
import type { Context } from "hono";
import type { Sealer } from "../auth/crypto.js";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import type { Team } from "../team/directory.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "../team/routes.js";
import type { TeamLlm } from "../team/store.js";
import { checkEndpoint, EndpointError, guardedFetch } from "./guarded-fetch.js";
import { HttpLlm, type Llm } from "./llm.js";

/** How long a test (listing the models) may take. */
const TEST_TIMEOUT_MS = 15_000;

export interface LlmConnectionDeps {
  availability: AvailabilityDeps | null;
  /** The instance's model (from the environment), used when a team sets none. */
  llm: Llm | null;
  /** Seals and opens the teams' API keys; without it, teams can't store a key. */
  sealer: Pick<Sealer, "seal" | "open"> | null;
  /** Whether teams may use endpoints on private networks (LLM_ALLOW_PRIVATE). */
  allowPrivate: boolean;
}

const query = z.object({ group: groupParam });
const getRoute = createRoute({
  method: "get",
  path: "/api/v1/assist/connection",
  tags: ["rituals"],
  summary: "The team's LLM connection for assistance (#202), leads only; the key is never shown",
  request: { query },
  responses: { 200: json(TeamLlmSchema, "The connection"), ...errors },
});
const putRoute = createRoute({
  method: "put",
  path: "/api/v1/assist/connection",
  tags: ["rituals"],
  summary: "Set the team's LLM connection (#202); leads, from a browser",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: TeamLlmInputSchema } } },
  },
  responses: { 200: json(TeamLlmSchema, "The connection as it is now"), ...errors },
});
const deleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/assist/connection",
  tags: ["rituals"],
  summary: "Clear the team's LLM connection (#202): back to the instance's; leads, from a browser",
  request: { query },
  responses: { 200: json(TeamLlmSchema, "The connection as it is now"), ...errors },
});
const testRoute = createRoute({
  method: "post",
  path: "/api/v1/assist/connection/test",
  tags: ["rituals"],
  summary:
    "Test an LLM connection (#202): lists the models the endpoint offers, or says plainly why not",
  description:
    "Leave `apiKey` out to use the team's stored key (when the endpoint is the same). Leads, from a browser.",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: LlmTestInputSchema } } },
  },
  responses: { 200: json(LlmTestSchema, "What the test found"), ...errors },
});

/** The model list's address for a provider, from the base URL people give. */
function modelsUrl(provider: TeamLlm["provider"], baseUrl: string) {
  const base = baseUrl.replace(/\/+$/, "");
  if (provider === "anthropic") return `${/\/v1$/.test(base) ? base : `${base}/v1`}/models`;
  return `${base}/models`;
}

/**
 * The model a team's assistance uses (#202): its own connection when set, else the instance's.
 * Null when there's neither.
 */
export async function llmFor(deps: LlmConnectionDeps, team: Team): Promise<Llm | null> {
  if (!deps.availability) return deps.llm;
  const c = await stored(deps.availability.store.teamLlm(team.group.id));
  if (!c) return deps.llm;
  const apiKey = c.apiKeySealed && deps.sealer ? deps.sealer.open(c.apiKeySealed) : null;
  if (c.apiKeySealed && !apiKey) {
    // Sealed with a secret the instance no longer has.
    throw new EndpointError(
      "The team's LLM key can't be read any more; enter it again in Settings",
    );
  }
  return new HttpLlm(
    {
      provider: c.provider,
      baseUrl: c.baseUrl,
      apiKey,
      model: c.model,
      timeoutMs: c.timeoutSeconds * 1000,
    },
    guardedFetch(deps.allowPrivate),
  );
}

export function registerLlmConnectionRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: LlmConnectionDeps,
) {
  /** The team, for a lead; a person's own session only (never an agent's token). */
  async function lead(c: Context<{ Variables: AuthVariables }>, group: string, write: boolean) {
    const session = c.get("session");
    if (!session || !deps.availability) return { fail: c.json(unauthenticated, 401) } as const;
    // Writes check who's a lead afresh: a demoted lead mustn't keep changing it.
    const { team, me } = await deps.availability.directory.team(session, group, {
      fresh: write,
    });
    if (!me.lead) {
      return {
        fail: c.json(
          {
            error: "forbidden",
            message: `Only Maintainers and Owners of ${team.group.path} can see or change its LLM connection`,
          },
          403,
        ),
      } as const;
    }
    if (write && session.via) {
      return {
        fail: c.json(
          { error: "browser_only", message: "Change the LLM connection from a signed-in browser" },
          403,
        ),
      } as const;
    }
    return { team, me } as const;
  }

  async function view(team: Team): Promise<TeamLlmView> {
    const c = deps.availability
      ? await stored(deps.availability.store.teamLlm(team.group.id))
      : null;
    return {
      source: c ? "team" : deps.llm ? "instance" : "none",
      team: c
        ? {
            provider: c.provider,
            baseUrl: c.baseUrl,
            model: c.model,
            timeoutSeconds: c.timeoutSeconds,
            keySet: Boolean(c.apiKeySealed),
          }
        : null,
      instance: { model: deps.llm?.model ?? null },
      allowPrivate: deps.allowPrivate,
    };
  }

  /** The key to use: the one given, none (null), or the stored one for the same endpoint. */
  async function keyFor(
    team: Team,
    given: string | null | undefined,
    baseUrl: string,
  ): Promise<string | null> {
    if (given !== undefined) return given?.trim() ? given.trim() : null;
    const c = deps.availability
      ? await stored(deps.availability.store.teamLlm(team.group.id))
      : null;
    // A stored key goes only to the endpoint it was given for.
    if (!c?.apiKeySealed || c.baseUrl !== baseUrl || !deps.sealer) return null;
    return deps.sealer.open(c.apiKeySealed);
  }

  app.openapi(getRoute, async (c) => {
    try {
      const l = await lead(c, c.req.valid("query").group, false);
      if ("fail" in l) return l.fail;
      return c.json(await view(l.team), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(putRoute, async (c) => {
    const body = c.req.valid("json");
    try {
      const l = await lead(c, c.req.valid("query").group, true);
      if ("fail" in l) return l.fail;
      const { availability } = deps;
      if (!availability) return c.json(unauthenticated, 401);
      // An endpoint it would never call is refused now, not at the first use.
      try {
        checkEndpoint(body.baseUrl, deps.allowPrivate);
      } catch (err) {
        return c.json({ error: "invalid_request", message: (err as Error).message }, 400);
      }
      // A stored key goes only to its own endpoint: a new endpoint needs the key given again,
      // rather than losing it without a word.
      const before = await stored(availability.store.teamLlm(l.team.group.id));
      if (body.apiKey === undefined && before?.apiKeySealed && before.baseUrl !== body.baseUrl) {
        return c.json(
          {
            error: "invalid_request",
            message:
              "The endpoint changed: give the API key again (or remove it), as the stored one is only sent to the endpoint it was given for",
          },
          400,
        );
      }
      const apiKey = await keyFor(l.team, body.apiKey, body.baseUrl);
      if (apiKey && !deps.sealer) {
        return c.json(
          {
            error: "invalid_request",
            message: "This instance can't store keys (no SESSION_SECRET)",
          },
          400,
        );
      }
      const host = new URL(body.baseUrl).host;
      await stored(
        availability.store.setTeamLlm(
          l.team.group.id,
          {
            provider: body.provider,
            baseUrl: body.baseUrl,
            apiKeySealed: apiKey && deps.sealer ? deps.sealer.seal(apiKey) : null,
            model: body.model,
            timeoutSeconds: body.timeoutSeconds,
          },
          l.me.gitlabUserId,
        ),
      );
      c.set("auditGroup", l.team.group.path);
      // Never the key: only whether there is one.
      c.set(
        "auditDetail",
        `LLM connection: ${body.provider} at ${host}, model ${body.model}, ${apiKey ? "with a key" : "no key"}`,
      );
      return c.json(await view(l.team), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteRoute, async (c) => {
    try {
      const l = await lead(c, c.req.valid("query").group, true);
      if ("fail" in l) return l.fail;
      if (!deps.availability) return c.json(unauthenticated, 401);
      await stored(deps.availability.store.setTeamLlm(l.team.group.id, null, l.me.gitlabUserId));
      c.set("auditGroup", l.team.group.path);
      c.set("auditDetail", "LLM connection cleared: the instance's is used");
      return c.json(await view(l.team), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(testRoute, async (c) => {
    const body = c.req.valid("json");
    try {
      const l = await lead(c, c.req.valid("query").group, true);
      if ("fail" in l) return l.fail;
      const apiKey = await keyFor(l.team, body.apiKey, body.baseUrl);
      const fetchImpl = guardedFetch(deps.allowPrivate);
      let res: Response;
      try {
        res = await fetchImpl(modelsUrl(body.provider, body.baseUrl), {
          signal: AbortSignal.timeout(Math.min(body.timeoutSeconds * 1000, TEST_TIMEOUT_MS)),
          headers:
            body.provider === "anthropic"
              ? { "anthropic-version": "2023-06-01", ...(apiKey && { "x-api-key": apiKey }) }
              : { ...(apiKey && { authorization: `Bearer ${apiKey}` }) },
        });
      } catch (err) {
        return c.json(
          { ok: false, message: `Couldn't reach it: ${(err as Error).message}`, models: [] },
          200,
        );
      }
      if (res.status === 401 || res.status === 403) {
        return c.json(
          {
            ok: false,
            message: `It refused the key (HTTP ${res.status})${apiKey ? "" : ": it needs one"}`,
            models: [],
          },
          200,
        );
      }
      if (!res.ok) {
        return c.json(
          {
            ok: false,
            message: `It answered HTTP ${res.status}; check the address (it usually ends in /v1)`,
            models: [],
          },
          200,
        );
      }
      const list = z
        .object({ data: z.array(z.object({ id: z.string() })) })
        .safeParse(await res.json().catch(() => null));
      if (!list.success) {
        return c.json(
          { ok: false, message: "It answered, but not with a list of models", models: [] },
          200,
        );
      }
      const models = list.data.data.map((m) => m.id).sort((a, b) => a.localeCompare(b));
      const has = body.model ? models.includes(body.model) : true;
      return c.json(
        {
          ok: true,
          message: `Connected: ${models.length} model${models.length === 1 ? "" : "s"} offered${body.model && !has ? `; ${body.model} isn't among them` : ""}.`,
          models,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
