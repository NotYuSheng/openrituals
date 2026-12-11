import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiToken,
  ApiTokenCreateSchema,
  ApiTokensResponseSchema,
  CreatedApiTokenSchema,
  ErrorSchema,
  effectiveScopes,
  MAX_TOKEN_DAYS,
  MAX_TOKENS,
  TOKEN_SCOPES,
  type TokenScope,
} from "@openrituals/shared";
import type { Sql } from "postgres";
import { randomToken, sha256 } from "./crypto.js";
import type { AuthVariables } from "./routes.js";
import type { Session, SessionStore } from "./sessions.js";

/** Prefix of OpenRituals tokens, so they're recognisable (and findable by secret scanners). */
export const TOKEN_PREFIX = "or_pat_";
/** Last-used is written at most this often per token. */
const TOUCH_EVERY_MS = 60_000;

export interface StoredToken extends ApiToken {
  gitlabUserId: number;
}

export interface TokenStore {
  /** The person's live tokens (not revoked, not expired), newest first. */
  list(gitlabUserId: number, now: Date): Promise<StoredToken[]>;
  /**
   * Creates a token unless the person already has `max` live ones (then null), atomically. With
   * Never off, a token made without an expiry counts only for its first year (#523 review).
   */
  create(
    t: { gitlabUserId: number; name: string; scopes: TokenScope[]; expiresAt: Date | null },
    tokenHash: string,
    max: number,
    neverExpireAllowed?: boolean,
  ): Promise<StoredToken | null>;
  /** A live token by its hash. */
  find(tokenHash: string, now: Date): Promise<StoredToken | null>;
  touch(id: string, now: Date): Promise<void>;
  /** Revokes one of the person's tokens; false when it isn't theirs or is already gone. */
  revoke(gitlabUserId: number, id: string, now: Date): Promise<boolean>;
}

interface TokenRow {
  id: string;
  gitlab_user_id: string;
  name: string;
  scopes: string[];
  created_at: Date;
  expires_at: Date | null;
  last_used_at: Date | null;
}

const fromRow = (r: TokenRow): StoredToken => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  name: r.name,
  scopes: r.scopes.filter((s): s is TokenScope => (TOKEN_SCOPES as readonly string[]).includes(s)),
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at?.toISOString() ?? null,
  lastUsedAt: r.last_used_at?.toISOString() ?? null,
});

const COLUMNS = "id, gitlab_user_id, name, scopes, created_at, expires_at, last_used_at";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PgTokenStore implements TokenStore {
  constructor(private readonly sql: Sql) {}

  async list(gitlabUserId: number, now: Date) {
    const rows = await this.sql<TokenRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from api_tokens
      where gitlab_user_id = ${gitlabUserId} and revoked_at is null and (expires_at is null or expires_at > ${now})
      order by created_at desc`;
    return rows.map(fromRow);
  }

  async create(
    t: { gitlabUserId: number; name: string; scopes: TokenScope[]; expiresAt: Date | null },
    tokenHash: string,
    max: number,
    neverExpireAllowed?: boolean,
  ) {
    // Counted and inserted under a per-person lock, so two at once can't pass the cap.
    return this.sql.begin(async (tx) => {
      const q = tx as unknown as Sql;
      await q`select pg_advisory_xact_lock(hashtext(${`openrituals:tokens:${t.gitlabUserId}`}))`;
      const [counted] = await q<{ n: number }[]>`
        select count(*)::int as n from api_tokens
        where gitlab_user_id = ${t.gitlabUserId} and revoked_at is null
          and (expires_at > now() or (expires_at is null and (${neverExpireAllowed ?? true}
            or created_at > now() - make_interval(days => ${MAX_TOKEN_DAYS}))))`;
      if ((counted?.n ?? 0) >= max) return null;
      const [row] = await q<TokenRow[]>`
        insert into api_tokens (gitlab_user_id, name, scopes, token_hash, expires_at)
        values (${t.gitlabUserId}, ${t.name}, ${t.scopes}, ${tokenHash}, ${t.expiresAt})
        returning ${q.unsafe(COLUMNS)}`;
      return fromRow(row as TokenRow);
    });
  }

  async find(tokenHash: string, now: Date) {
    const [row] = await this.sql<TokenRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from api_tokens
      where token_hash = ${tokenHash} and revoked_at is null and (expires_at is null or expires_at > ${now})`;
    return row ? fromRow(row) : null;
  }

  async touch(id: string, now: Date) {
    await this.sql`update api_tokens set last_used_at = ${now} where id = ${id}::uuid`;
  }

  async revoke(gitlabUserId: number, id: string, now: Date) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`
      update api_tokens set revoked_at = ${now}
      where id = ${id}::uuid and gitlab_user_id = ${gitlabUserId} and revoked_at is null`;
    return res.count > 0;
  }
}

/**
 * When a token really expires (#523 review): one made without an expiry never does while the
 * instance allows it; switched off since, it gets the longest allowed from when it was made.
 */
export const expiryOf = (
  t: Pick<ApiToken, "expiresAt" | "createdAt">,
  neverExpireAllowed: boolean,
): string | null =>
  t.expiresAt ??
  (neverExpireAllowed
    ? null
    : new Date(Date.parse(t.createdAt) + MAX_TOKEN_DAYS * 86_400_000).toISOString());

/** Not expired: no expiry (#522), or one still ahead. */
const live = (expiresAt: string | null, now: Date) =>
  expiresAt === null || Date.parse(expiresAt) > now.getTime();

/** In-memory store for tests and for running without a database. */
export class MemoryTokenStore implements TokenStore {
  readonly #tokens = new Map<string, StoredToken & { hash: string; revoked: boolean }>();

  async list(gitlabUserId: number, now: Date) {
    return [...this.#tokens.values()]
      .filter((t) => t.gitlabUserId === gitlabUserId && !t.revoked && live(t.expiresAt, now))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ hash: _h, revoked: _r, ...t }) => t);
  }
  async create(
    t: { gitlabUserId: number; name: string; scopes: TokenScope[]; expiresAt: Date | null },
    tokenHash: string,
    max: number,
    neverExpireAllowed?: boolean,
  ) {
    const now = new Date();
    const counted = (await this.list(t.gitlabUserId, now)).filter((x) =>
      live(expiryOf(x, neverExpireAllowed ?? true), now),
    );
    if (counted.length >= max) return null;
    const row = {
      id: crypto.randomUUID(),
      gitlabUserId: t.gitlabUserId,
      name: t.name,
      scopes: t.scopes,
      createdAt: new Date().toISOString(),
      expiresAt: t.expiresAt?.toISOString() ?? null,
      lastUsedAt: null,
      hash: tokenHash,
      revoked: false,
    };
    this.#tokens.set(row.id, row);
    const { hash: _h, revoked: _r, ...out } = row;
    return out;
  }
  async find(tokenHash: string, now: Date) {
    const t = [...this.#tokens.values()].find((x) => x.hash === tokenHash);
    if (!t || t.revoked || !live(t.expiresAt, now)) return null;
    const { hash: _h, revoked: _r, ...out } = t;
    return out;
  }
  async touch(id: string, now: Date) {
    const t = this.#tokens.get(id);
    if (t) t.lastUsedAt = now.toISOString();
  }
  async revoke(gitlabUserId: number, id: string) {
    const t = this.#tokens.get(id);
    if (!t || t.gitlabUserId !== gitlabUserId || t.revoked) return false;
    t.revoked = true;
    return true;
  }
}

const GitLabUserJson = z.object({
  id: z.number().int(),
  username: z.string(),
  name: z.string(),
  avatar_url: z.string().nullable().optional(),
});
const PatSelfJson = z.object({ scopes: z.array(z.string()), active: z.boolean().optional() });

/**
 * GitLab tokens resolved recently, so each request doesn't ask GitLab again; short, so one
 * revoked in GitLab stops soon.
 */
const PAT_TTL_MS = 60_000;
/** At most this many GitLab tokens remembered; the oldest goes first. */
const PAT_CACHE_MAX = 500;
/** GitLab personal access tokens look like this (glpat-…); nothing else is sent to GitLab. */
const GITLAB_PAT = /^glpat-[\w-]{20,}$/;

/**
 * Resolves `Authorization: Bearer …` to a session acting as its person (#30), or null.
 * - An OpenRituals token acts through the person's most recent sign-in, like calendar feeds:
 *   never more than they can see in GitLab, and nothing once they've no sign-in left.
 * - A GitLab personal access token is used as is: read_api gives read, api gives write:drafts
 *   (write:direct only ever comes from an OpenRituals token).
 */
export function tokenResolver(deps: {
  tokens: TokenStore;
  sessions: SessionStore;
  gitlabUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** The instance's TOKENS_NEVER_EXPIRE (#522). */
  neverExpireAllowed?: boolean;
}) {
  const now = deps.now ?? (() => new Date());
  const fetchImpl = deps.fetch ?? fetch;
  const pats = new Map<string, { at: number; session: Session | null }>();

  async function viaPat(pat: string): Promise<Session | null> {
    const key = sha256(pat);
    const hit = pats.get(key);
    if (hit && now().getTime() - hit.at < PAT_TTL_MS) return hit.session;
    const call = (path: string) =>
      fetchImpl(new URL(path, deps.gitlabUrl), {
        headers: { authorization: `Bearer ${pat}` },
        signal: AbortSignal.timeout(10_000),
      });
    let session: Session | null = null;
    const [u, self] = await Promise.all([
      call("/api/v4/user"),
      call("/api/v4/personal_access_tokens/self"),
    ]);
    // Only GitLab saying no is an answer; an outage or rate limit isn't cached (it throws: 503).
    const refused = (r: Response) => r.status === 401 || r.status === 403;
    if (!u.ok && !refused(u)) throw new Error(`GitLab answered ${u.status}`);
    if (!self.ok && !refused(self)) throw new Error(`GitLab answered ${self.status}`);
    if (u.ok && self.ok) {
      const user = GitLabUserJson.parse(await u.json());
      const { scopes } = PatSelfJson.parse(await self.json());
      const writes = scopes.includes("api");
      if (writes || scopes.includes("read_api")) {
        session = {
          idHash: `gitlab-pat:${key}`,
          gitlabUserId: user.id,
          username: user.username,
          name: user.name,
          avatarUrl: user.avatar_url ?? null,
          accessToken: pat,
          refreshToken: null,
          accessExpiresAt: null,
          scopes: scopes.join(" "),
          expiresAt: new Date(now().getTime() + PAT_TTL_MS),
          lastSeenAt: now(),
          via: {
            kind: "gitlab_pat",
            name: "GitLab token",
            scopes: effectiveScopes(writes ? ["write:drafts"] : ["read"]),
          },
        };
      }
    }
    pats.delete(key);
    pats.set(key, { at: now().getTime(), session });
    // A Map keeps insertion order: drop the oldest past the limit, not the whole cache.
    while (pats.size > PAT_CACHE_MAX) pats.delete(pats.keys().next().value as string);
    return session;
  }

  return async function resolve(authorization: string | undefined): Promise<Session | null> {
    const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? "");
    if (!m) return null;
    const secret = m[1] as string;
    if (!secret.startsWith(TOKEN_PREFIX)) return GITLAB_PAT.test(secret) ? viaPat(secret) : null;
    const t = await deps.tokens.find(sha256(secret), now());
    if (!t || !live(expiryOf(t, deps.neverExpireAllowed ?? false), now())) return null;
    const signIn = await deps.sessions.latestForUser(t.gitlabUserId, now());
    if (!signIn) return null;
    if (!t.lastUsedAt || now().getTime() - Date.parse(t.lastUsedAt) > TOUCH_EVERY_MS) {
      void deps.tokens.touch(t.id, now()).catch(() => undefined);
    }
    return {
      ...signIn,
      via: { kind: "token", id: t.id, name: t.name, scopes: effectiveScopes(t.scopes) },
    };
  };
}

const json = <T>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const errors = {
  401: json(ErrorSchema, "Not signed in"),
  403: json(ErrorSchema, "Tokens are managed from a signed-in browser, not with a token"),
};

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/tokens",
  tags: ["auth"],
  summary: "Your live API tokens (the tokens themselves aren't shown again)",
  responses: { 200: json(ApiTokensResponseSchema, "Your tokens"), ...errors },
});
const createTokenRoute = createRoute({
  method: "post",
  path: "/api/v1/tokens",
  tags: ["auth"],
  summary: "Create an API token for an agent or script to act as you (shown once)",
  request: {
    body: { required: true, content: { "application/json": { schema: ApiTokenCreateSchema } } },
  },
  responses: {
    201: json(CreatedApiTokenSchema, "Created"),
    ...errors,
    400: json(ErrorSchema, "Bad input, or never expiring where the instance doesn't allow it"),
    409: json(ErrorSchema, `You already have ${MAX_TOKENS} tokens`),
  },
});
const revokeRoute = createRoute({
  method: "delete",
  path: "/api/v1/tokens/{id}",
  tags: ["auth"],
  summary: "Revoke one of your API tokens",
  request: { params: z.object({ id: z.string().min(1) }) },
  responses: {
    204: { description: "Revoked" },
    ...errors,
    404: json(ErrorSchema, "No such token"),
  },
});

const present = ({ gitlabUserId: _g, ...t }: StoredToken): ApiToken => t;

export function registerTokenRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  tokens: TokenStore | null,
  clock: () => Date = () => new Date(),
  /** Whether a token may never expire (#522): the instance's TOKENS_NEVER_EXPIRE. */
  neverExpireAllowed = false,
) {
  /** A browser session, never a token: a token can't make or see others (no escalation). */
  const browser = (session: Session | null) =>
    !session
      ? ({
          status: 401,
          body: { error: "unauthenticated", message: "Sign in with GitLab first" },
        } as const)
      : session.via
        ? ({
            status: 403,
            body: {
              error: "browser_only",
              message: "Manage API tokens from a signed-in browser, not with a token",
            },
          } as const)
        : null;

  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    const deny = browser(session);
    if (deny || !session || !tokens)
      return c.json(
        deny?.body ?? { error: "unauthenticated", message: "Sign in with GitLab first" },
        deny?.status ?? 401,
      );
    return c.json(
      {
        // As they really expire (#523 review): Never switched off since gives them a date.
        tokens: (await tokens.list(session.gitlabUserId, clock()))
          .map((t) => ({ ...t, expiresAt: expiryOf(t, neverExpireAllowed) }))
          .filter((t) => live(t.expiresAt, clock()))
          .map(present),
        neverExpireAllowed,
      },
      200,
    );
  });

  app.openapi(createTokenRoute, async (c) => {
    const session = c.get("session");
    const deny = browser(session);
    if (deny || !session || !tokens)
      return c.json(
        deny?.body ?? { error: "unauthenticated", message: "Sign in with GitLab first" },
        deny?.status ?? 401,
      );
    const input = c.req.valid("json");
    if (input.expiresInDays === null && !neverExpireAllowed) {
      return c.json(
        {
          error: "invalid_request",
          message: `On this instance a token expires within ${MAX_TOKEN_DAYS} days`,
        },
        400,
      );
    }
    c.set(
      "auditDetail",
      `${input.name} (${effectiveScopes(input.scopes).join(", ")}${input.expiresInDays === null ? "; never expires" : ""})`,
    );
    const now = clock();
    const secret = `${TOKEN_PREFIX}${randomToken(32)}`;
    const created = await tokens.create(
      {
        gitlabUserId: session.gitlabUserId,
        name: input.name,
        scopes: effectiveScopes(input.scopes),
        expiresAt:
          input.expiresInDays === null
            ? null
            : new Date(now.getTime() + input.expiresInDays * 86_400_000),
      },
      sha256(secret),
      MAX_TOKENS,
      neverExpireAllowed,
    );
    if (!created) {
      return c.json(
        { error: "too_many_tokens", message: `You have ${MAX_TOKENS} tokens; revoke one first` },
        409,
      );
    }
    return c.json({ ...present(created), token: secret }, 201);
  });

  app.openapi(revokeRoute, async (c) => {
    const session = c.get("session");
    const deny = browser(session);
    if (deny || !session || !tokens)
      return c.json(
        deny?.body ?? { error: "unauthenticated", message: "Sign in with GitLab first" },
        deny?.status ?? 401,
      );
    const ok = await tokens.revoke(session.gitlabUserId, c.req.valid("param").id, clock());
    return ok ? c.body(null, 204) : c.json({ error: "not_found", message: "No such token" }, 404);
  });
}
