import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { GitLabOAuth } from "../gitlab/oauth.js";
import { pkceChallenge, randomToken, type Sealer, sha256 } from "./crypto.js";
import type { Session, SessionStore } from "./sessions.js";
import type { TokenStore } from "./tokens.js";

export const SESSION_COOKIE = "or_session";
/** One flow cookie per sign-in attempt, so sign-ins started in two tabs don't clash. */
const flowCookie = (state: string) => `or_oauth_${state}`;
const OAUTH_TTL_S = 600;
/** Update last_seen_at at most this often per session. */
const TOUCH_EVERY_MS = 5 * 60_000;

export interface AuthDeps {
  oauth: GitLabOAuth;
  sessions: SessionStore;
  sealer: Sealer;
  publicUrl: string;
  cookieSecure: boolean;
  sessionTtlDays: number;
  now?: () => Date;
  /** Personal API tokens (#30); without a store, only browser sign-ins work. */
  tokens?: TokenStore;
}

export type AuthVariables = {
  session: Session | null;
  /** For the audit log (#32): more on what a write was, and its team when not in ?group=. */
  auditDetail?: string;
  auditGroup?: string;
  /** How it really ended, when the status alone would say otherwise (a 200 that sent nothing). */
  auditOutcome?: "done" | "drafted" | "refused" | "failed";
};

interface OAuthState {
  state: string;
  verifier: string;
  returnTo: string;
  exp: number;
}

/** Only same-origin paths, so the callback can't be used as an open redirect. */
export function safeReturnTo(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\"))
    return "/";
  return value;
}

/** Methods that only read; anything else is a write. */
const READS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Loads the session for every request: a browser sign-in from its cookie, or an API token from
 * `Authorization: Bearer` (#30). A bad token is refused (401), as is a write from a token
 * without write:drafts (403) and a token check that couldn't run (503); otherwise it never
 * fails the request.
 */
export function sessionMiddleware(
  sessions: SessionStore | null,
  /** Resolves an API token (#30) to a session acting as its person. */
  byToken?: (authorization: string | undefined) => Promise<Session | null>,
) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    c.set("session", null);
    const authorization = c.req.header("authorization");
    // A bearer token, when sent, is what the request means; it never falls back to a cookie.
    // Other Authorization headers (a proxy's Basic auth) are left alone.
    if (byToken && authorization && /^Bearer\s/i.test(authorization)) {
      let session: Session | null;
      try {
        session = await byToken(authorization);
      } catch {
        // The store or GitLab failed: not the token's fault, so not a 401 that drops it.
        return c.json(
          { error: "unavailable", message: "Couldn't check the token right now; try again" },
          503,
        );
      }
      if (!session) {
        return c.json(
          {
            error: "unauthenticated",
            message: "That token isn't valid, or its owner has no sign-in left",
          },
          401,
        );
      }
      // Set before refusing, so the audit log can say whose token was turned away (#32).
      c.set("session", session);
      if (!READS.has(c.req.method) && !session.via?.scopes.includes("write:drafts")) {
        return c.json(
          {
            error: "read_only_token",
            message: "This token can only read; writes need the write:drafts scope",
          },
          403,
        );
      }
      await next();
      return;
    }
    const id = getCookie(c, SESSION_COOKIE);
    if (sessions && id) {
      const session = await sessions.get(sha256(id)).catch(() => null);
      c.set("session", session);
      if (session && Date.now() - session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
        void sessions.touch(session.idHash).catch(() => undefined);
      }
    }
    await next();
  });
}

export function authRoutes(deps: AuthDeps) {
  const now = deps.now ?? (() => new Date());
  const app = new Hono<{ Variables: AuthVariables }>();
  const cookieBase = { httpOnly: true, secure: deps.cookieSecure, sameSite: "Lax" as const };

  app.get("/auth/login", (c) => {
    const flow: OAuthState = {
      state: randomToken(24),
      verifier: randomToken(48),
      returnTo: safeReturnTo(c.req.query("returnTo")),
      exp: now().getTime() + OAUTH_TTL_S * 1000,
    };
    setCookie(c, flowCookie(flow.state), deps.sealer.seal(JSON.stringify(flow)), {
      ...cookieBase,
      path: "/auth",
      maxAge: OAUTH_TTL_S,
    });
    return c.redirect(deps.oauth.authorizeUrl(flow.state, pkceChallenge(flow.verifier)), 302);
  });

  app.get("/auth/callback", async (c) => {
    const fail = (reason: string) =>
      c.redirect(`${deps.publicUrl}/?signin_error=${encodeURIComponent(reason)}`, 302);
    const state = c.req.query("state") ?? "";
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(state)) return fail("state_mismatch");
    const raw = getCookie(c, flowCookie(state));
    deleteCookie(c, flowCookie(state), { path: "/auth" });

    const opened = raw ? deps.sealer.open(raw) : null;
    let flow: OAuthState | null = null;
    try {
      flow = opened ? (JSON.parse(opened) as OAuthState) : null;
    } catch {
      flow = null;
    }
    if (!flow || flow.exp < now().getTime()) return fail("expired");
    if (state !== flow.state) return fail("state_mismatch");
    if (c.req.query("error")) return fail(c.req.query("error") ?? "denied");
    const code = c.req.query("code");
    if (!code) return fail("missing_code");

    try {
      const tokens = await deps.oauth.exchangeCode(code, flow.verifier, now());
      const user = await deps.oauth.currentUser(tokens.accessToken);
      const sessionId = randomToken(32);
      const ttlMs = deps.sessionTtlDays * 86_400_000;
      await deps.sessions.create({
        idHash: sha256(sessionId),
        gitlabUserId: user.id,
        username: user.username,
        name: user.name,
        avatarUrl: user.avatar_url ?? null,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        accessExpiresAt: tokens.accessExpiresAt,
        scopes: tokens.scopes ?? deps.oauth.config.scopes,
        expiresAt: new Date(now().getTime() + ttlMs),
        lastSeenAt: now(),
      });
      setCookie(c, SESSION_COOKIE, sessionId, { ...cookieBase, path: "/", maxAge: ttlMs / 1000 });
      return c.redirect(`${deps.publicUrl}${flow.returnTo}`, 302);
    } catch (err) {
      console.error("GitLab sign-in failed", err);
      return fail("gitlab_error");
    }
  });

  app.post("/auth/logout", async (c) => {
    const session = c.get("session");
    // A token acts through its owner's browser session; it must not end it (or revoke it).
    if (session?.via) {
      return c.json(
        { error: "browser_only", message: "Sign out from the browser, not with a token" },
        403,
      );
    }
    if (session) {
      await deps.sessions.delete(session.idHash);
      // Best effort and bounded (5 s each, in parallel): a slow GitLab must not block sign-out.
      await Promise.allSettled([
        deps.oauth.revoke(session.accessToken),
        ...(session.refreshToken ? [deps.oauth.revoke(session.refreshToken)] : []),
      ]);
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.body(null, 204);
  });

  return app;
}
