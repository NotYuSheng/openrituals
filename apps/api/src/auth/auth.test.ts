import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { GitLabClient, SessionExpiredError } from "../gitlab/client.js";
import { GitLabOAuth } from "../gitlab/oauth.js";
import { pkceChallenge, Sealer, sha256 } from "./crypto.js";
import { safeReturnTo } from "./routes.js";
import { MemorySessionStore, type Session } from "./sessions.js";
import { expiryOf, MemoryTokenStore, tokenResolver } from "./tokens.js";

const SECRET = "test-secret-that-is-long-enough-123456";
const GITLAB = "http://gitlab.internal:8929";
const GITLAB_PUBLIC = "http://localhost:8929";
const PUBLIC = "http://localhost:8080";

/** A fake GitLab that records calls and serves the OAuth and /user endpoints. */
function fakeGitLab() {
  const calls: { url: string; body: URLSearchParams | null; auth: string | null }[] = [];
  let issued = 0;
  const valid = new Set<string>();
  const state = { refreshWorks: true, codeVerifier: "" as string, patOutage: false };

  const impl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const body = init?.body instanceof URLSearchParams ? init.body : null;
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url: url.pathname, body, auth });

    if (url.pathname === "/oauth/token") {
      const grant = body?.get("grant_type");
      if (grant === "authorization_code") {
        if (body?.get("code") !== "good-code") return new Response("{}", { status: 400 });
        state.codeVerifier = body?.get("code_verifier") ?? "";
      }
      if (grant === "refresh_token" && !state.refreshWorks)
        return new Response("{}", { status: 400 });
      issued++;
      valid.add(`access-${issued}`);
      return Response.json({
        access_token: `access-${issued}`,
        refresh_token: `refresh-${issued}`,
        expires_in: 7200,
        scope: "openid read_api",
      });
    }
    if (url.pathname === "/oauth/revoke") {
      valid.delete(body?.get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    // GitLab personal access tokens (#30): glpat-read-0123456789abcdefghij can read, glpat-api-0123456789abcdefghijk can write.
    if (url.pathname === "/api/v4/personal_access_tokens/self" && state.patOutage) {
      return new Response("bad gateway", { status: 502 });
    }
    if (url.pathname === "/api/v4/personal_access_tokens/self") {
      const pat = auth?.replace("Bearer ", "");
      if (pat === "glpat-read-0123456789abcdefghij")
        return Response.json({ scopes: ["read_api"], active: true });
      if (pat === "glpat-api-0123456789abcdefghijk")
        return Response.json({ scopes: ["api"], active: true });
      return new Response("{}", { status: 401 });
    }
    if (url.pathname === "/api/v4/user" && /^Bearer glpat-(read|api)-/.test(auth ?? "")) {
      return Response.json({ id: 3, username: "sam", name: "Sam", avatar_url: null });
    }
    if (url.pathname === "/api/v4/user") {
      if (!auth || !valid.has(auth.replace("Bearer ", "")))
        return new Response("{}", { status: 401 });
      return Response.json({
        id: 3,
        username: "sam",
        name: "Sam",
        avatar_url: null,
        web_url: `${GITLAB_PUBLIC}/sam`,
      });
    }
    if (url.pathname === "/api/v4/version") {
      if (!auth || !valid.has(auth.replace("Bearer ", "")))
        return new Response("{}", { status: 401 });
      return Response.json({ version: "19.6.2", revision: "abc", enterprise: false, plan: "free" });
    }
    if (url.pathname === "/api/v4/groups") {
      if (!auth || !valid.has(auth.replace("Bearer ", "")))
        return new Response("{}", { status: 401 });
      return Response.json([
        { id: 5, full_path: "my-team", full_name: "My team" },
        { id: 6, full_path: "my-team/app", full_name: "My team / App" },
      ]);
    }
    return new Response("not found", { status: 404 });
  };
  return { impl, calls, valid, state };
}

// The sign-ins below are dated 1 Dec 2026 and last 30 days: the sessions' own clock stays there
// too, or they'd all have expired by January (#577).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T09:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(now = () => new Date("2026-12-01T09:00:00Z"), tokensNeverExpire = false) {
  const gl = fakeGitLab();
  const sessions = new MemorySessionStore();
  const tokens = new MemoryTokenStore();
  const sealer = new Sealer(SECRET);
  const oauth = new GitLabOAuth(
    {
      url: GITLAB,
      publicUrl: GITLAB_PUBLIC,
      clientId: "client-id",
      clientSecret: "client-secret",
      scopes: "openid profile email read_api",
      redirectUri: `${PUBLIC}/auth/callback`,
    },
    gl.impl,
  );
  const app = createApp({
    version: "1.0.0",
    gitlabUrl: GITLAB_PUBLIC,
    fetch: gl.impl,
    tokensNeverExpire,
    auth: {
      oauth,
      sessions,
      sealer,
      publicUrl: PUBLIC,
      cookieSecure: false,
      sessionTtlDays: 30,
      now,
      tokens,
    },
  });
  return { app, gl, sessions, sealer, oauth, tokens };
}

const cookieValue = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0]
    ?.slice(name.length + 1);

/** The flow cookie is named after the state, so tests carry "name=value" as a whole. */
const flowCookiePair = (res: Response) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith("or_oauth_"))
    ?.split(";")[0];

async function signIn(t: ReturnType<typeof setup>, returnTo = "/sprint") {
  const login = await t.app.request(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  const authorize = new URL(login.headers.get("location") ?? "");
  const callback = await t.app.request(
    `/auth/callback?code=good-code&state=${authorize.searchParams.get("state")}`,
    { headers: { cookie: flowCookiePair(login) ?? "" } },
  );
  return { login, authorize, callback, session: cookieValue(callback, "or_session") };
}

describe("API tokens (#30)", () => {
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
  async function withToken(scopes: string[], expiresInDays = 30) {
    const t = setup();
    const { session } = await signIn(t);
    const cookie = { cookie: `or_session=${session}` };
    const res = await t.app.request("/api/v1/tokens", {
      method: "POST",
      headers: { ...cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Laptop agent", scopes, expiresInDays }),
    });
    return {
      t,
      cookie,
      res,
      created: (await res.clone().json()) as { id: string; token: string; scopes: string[] },
    };
  }

  it("creates a token shown once, lists it without the secret, and acts as the person", async () => {
    const { t, cookie, res, created } = await withToken(["write:drafts"]);
    expect(res.status).toBe(201);
    expect(created.token).toMatch(/^or_pat_[A-Za-z0-9_-]{40,}$/);
    // read always; write:drafts as asked.
    expect(created.scopes).toEqual(["read", "write:drafts"]);
    const list = await (await t.app.request("/api/v1/tokens", { headers: cookie })).json();
    expect(list.tokens).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(created.token);
    const me = await t.app.request("/api/v1/me", { headers: bearer(created.token) });
    expect(me.status).toBe(200);
    expect((await me.json()).username).toBe("sam");
    // Last used is recorded.
    const after = await (await t.app.request("/api/v1/tokens", { headers: cookie })).json();
    expect(after.tokens[0].lastUsedAt).not.toBeNull();
  });

  it("keeps read tokens to reading, and tokens away from managing tokens", async () => {
    const { t, created } = await withToken(["read"]);
    const write = await t.app.request("/api/v1/tokens", {
      method: "POST",
      headers: { ...bearer(created.token), "content-type": "application/json" },
      body: JSON.stringify({ name: "x", scopes: ["read"] }),
    });
    expect(write.status).toBe(403);
    expect((await write.json()).error).toBe("read_only_token");
    const writer = await withToken(["write:direct"]);
    const list = await writer.t.app.request("/api/v1/tokens", {
      headers: bearer(writer.created.token),
    });
    expect(list.status).toBe(403);
    expect((await list.json()).error).toBe("browser_only");
    // write:direct implies write:drafts.
    expect(writer.created.scopes).toEqual(["read", "write:drafts", "write:direct"]);
  });

  it("stops working once revoked, expired, or its owner has no sign-in left", async () => {
    const { t, cookie, created } = await withToken(["read"]);
    expect((await t.app.request("/api/v1/me", { headers: bearer(created.token) })).status).toBe(
      200,
    );
    expect(
      (await t.app.request(`/api/v1/tokens/${created.id}`, { method: "DELETE", headers: cookie }))
        .status,
    ).toBe(204);
    expect((await t.app.request("/api/v1/me", { headers: bearer(created.token) })).status).toBe(
      401,
    );
    expect((await t.app.request("/api/v1/me", { headers: bearer("or_pat_made-up") })).status).toBe(
      401,
    );

    // Expired: a token for one day, read two days later.
    let clock = new Date("2026-12-01T09:00:00Z");
    const t2 = setup(() => clock);
    const { session } = await signIn(t2);
    const made = await (
      await t2.app.request("/api/v1/tokens", {
        method: "POST",
        headers: { cookie: `or_session=${session}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "short", scopes: ["read"], expiresInDays: 1 }),
      })
    ).json();
    expect((await t2.app.request("/api/v1/me", { headers: bearer(made.token) })).status).toBe(200);
    clock = new Date("2026-12-03T09:00:00Z");
    expect((await t2.app.request("/api/v1/me", { headers: bearer(made.token) })).status).toBe(401);

    // No sign-in left: the person signed out everywhere.
    const { t: t3, created: c3 } = await withToken(["read"]);
    for (const id of t3.sessions.sessions.keys()) await t3.sessions.delete(id);
    expect((await t3.app.request("/api/v1/me", { headers: bearer(c3.token) })).status).toBe(401);
  });

  it("accepts a GitLab personal access token: read_api reads, api can't write outward", async () => {
    const t = setup();
    const me = await t.app.request("/api/v1/me", {
      headers: bearer("glpat-read-0123456789abcdefghij"),
    });
    expect(me.status).toBe(200);
    expect((await me.json()).username).toBe("sam");
    const write = await t.app.request("/api/v1/tokens", {
      method: "POST",
      headers: { ...bearer("glpat-read-0123456789abcdefghij"), "content-type": "application/json" },
      body: JSON.stringify({ name: "x", scopes: ["read"] }),
    });
    expect((await write.json()).error).toBe("read_only_token");
    // api: past the read-only guard, but still no token management.
    const api = await t.app.request("/api/v1/tokens", {
      headers: bearer("glpat-api-0123456789abcdefghijk"),
    });
    expect((await api.json()).error).toBe("browser_only");
    expect(
      (await t.app.request("/api/v1/me", { headers: bearer("glpat-unknown-0123456789abcdefghij") }))
        .status,
    ).toBe(401);
  });

  it("never signs its owner out, and leaves other Authorization headers alone", async () => {
    const { t, cookie, created } = await withToken(["write:direct"]);
    const out = await t.app.request("/auth/logout", {
      method: "POST",
      headers: bearer(created.token),
    });
    expect(out.status).toBe(403);
    // The browser session is still there and still works.
    expect((await t.app.request("/api/v1/me", { headers: cookie })).status).toBe(200);
    expect(t.gl.calls.filter((c) => c.url === "/oauth/revoke")).toHaveLength(0);
    // A proxy's Basic auth beside the cookie: the cookie session is used, as before.
    const basic = await t.app.request("/api/v1/me", {
      headers: { ...cookie, authorization: "Basic dXNlcjpwYXNz" },
    });
    expect(basic.status).toBe(200);
  });

  it("asks GitLab only about GitLab-shaped tokens, and doesn't cache an outage", async () => {
    const t = setup();
    const before = t.gl.calls.length;
    expect((await t.app.request("/api/v1/me", { headers: bearer("made-up-token") })).status).toBe(
      401,
    );
    expect(t.gl.calls.length).toBe(before); // not sent to GitLab
    t.gl.state.patOutage = true;
    const down = await t.app.request("/api/v1/me", {
      headers: bearer("glpat-read-0123456789abcdefghij"),
    });
    expect(down.status).toBe(503);
    t.gl.state.patOutage = false;
    // Not remembered as invalid: it works once GitLab is back.
    expect(
      (await t.app.request("/api/v1/me", { headers: bearer("glpat-read-0123456789abcdefghij") }))
        .status,
    ).toBe(200);
  });

  it("refuses bad input and more than 20 tokens", async () => {
    const t = setup();
    const { session } = await signIn(t);
    const post = (body: unknown) =>
      t.app.request("/api/v1/tokens", {
        method: "POST",
        headers: { cookie: `or_session=${session}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({ name: "", scopes: ["read"] })).status).toBe(400);
    expect((await post({ name: "x", scopes: [] })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["admin"] })).status).toBe(400);
    expect((await post({ name: "x", scopes: ["read"], expiresInDays: 400 })).status).toBe(400);
    for (let i = 0; i < 20; i++)
      expect((await post({ name: `t${i}`, scopes: ["read"] })).status).toBe(201);
    expect((await post({ name: "one more", scopes: ["read"] })).status).toBe(409);
  });

  it("stops a never-expiring token a year on once the instance switches Never off (#523 review)", async () => {
    // The same database, read by an instance that allows Never and then by one that doesn't.
    let at = new Date("2026-12-01T09:00:00Z");
    const on = setup(() => at, true);
    const { session } = await signIn(on);
    const cookie = { cookie: `or_session=${session}` };
    const made = await (
      await on.app.request("/api/v1/tokens", {
        method: "POST",
        headers: { ...cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "Agent", scopes: ["read"], expiresInDays: null }),
      })
    ).json();
    const off = createApp({
      version: "1",
      gitlabUrl: GITLAB_PUBLIC,
      fetch: on.gl.impl,
      tokensNeverExpire: false,
      auth: {
        oauth: on.oauth,
        sessions: on.sessions,
        sealer: on.sealer,
        publicUrl: PUBLIC,
        cookieSecure: false,
        sessionTtlDays: 30,
        now: () => at,
        tokens: on.tokens,
      },
    });
    const bearer = { authorization: `Bearer ${made.token}` };
    expect((await off.request("/api/v1/me", { headers: bearer })).status).toBe(200);
    const listed = await (await off.request("/api/v1/tokens", { headers: cookie })).json();
    const year = Date.parse(made.createdAt) + 365 * 86_400_000;
    expect(listed.tokens[0].expiresAt).toBe(new Date(year).toISOString());
    // A year on, with a sign-in still there: refused where Never is off, fine where it's on.
    const signedIn = {
      latestForUser: async () => ({ gitlabUserId: 3, username: "sam" }),
    } as unknown as Parameters<typeof tokenResolver>[0]["sessions"];
    const resolve = (allowed: boolean) =>
      tokenResolver({
        tokens: on.tokens,
        sessions: signedIn,
        gitlabUrl: GITLAB,
        now: () => new Date(year + 1000),
        neverExpireAllowed: allowed,
      })(`Bearer ${made.token}`);
    expect(await resolve(false)).toBeNull();
    expect(await resolve(true)).not.toBeNull();
    // Still fine where Never is allowed (sign-ins permitting).
    expect((await on.tokens.find(sha256(made.token), at))?.id).toBe(made.id);
  });

  it("makes a token that never expires only where the instance allows it (#522)", async () => {
    const make = async (allowed: boolean) => {
      const t = setup(undefined, allowed);
      const { session } = await signIn(t);
      const cookie = { cookie: `or_session=${session}` };
      const res = await t.app.request("/api/v1/tokens", {
        method: "POST",
        headers: { ...cookie, "content-type": "application/json" },
        body: JSON.stringify({ name: "Agent", scopes: ["write:direct"], expiresInDays: null }),
      });
      const list = await (await t.app.request("/api/v1/tokens", { headers: cookie })).json();
      return { t, cookie, res, list };
    };
    // Off (the default): refused, and Never isn't offered.
    const off = await make(false);
    expect(off.res.status).toBe(400);
    expect((await off.res.json()).message).toBe("On this instance a token expires within 365 days");
    expect(off.list).toEqual({ tokens: [], neverExpireAllowed: false });

    const on = await make(true);
    expect(on.res.status).toBe(201);
    const made = await on.res.json();
    expect(made).toMatchObject({
      expiresAt: null,
      scopes: ["read", "write:drafts", "write:direct"],
    });
    expect(on.list.neverExpireAllowed).toBe(true);
    expect(on.list.tokens[0].expiresAt).toBeNull();
    const bearer = { authorization: `Bearer ${made.token}` };
    expect((await on.t.app.request("/api/v1/me", { headers: bearer })).status).toBe(200);
    // Live however far ahead (a sign-in is still needed to act, as for any token).
    expect((await on.t.tokens.find(sha256(made.token), new Date("2036-01-01")))?.id).toBe(made.id);
    // Switched off later (#523 review): it counts 365 days from when it was made.
    expect(expiryOf(made, false)).toBe(
      new Date(Date.parse(made.createdAt) + 365 * 86_400_000).toISOString(),
    );
    expect(expiryOf(made, true)).toBeNull();
    // Revoked: stops at once.
    expect(
      (
        await on.t.app.request(`/api/v1/tokens/${made.id}`, {
          method: "DELETE",
          headers: on.cookie,
        })
      ).status,
    ).toBe(204);
    expect((await on.t.app.request("/api/v1/me", { headers: bearer })).status).toBe(401);
  });
});

describe("GitLab edition", () => {
  it("is read with the person's token, kept, and detected again on request", async () => {
    const t = setup();
    const { session } = await signIn(t);
    const headers = { cookie: `or_session=${session}` };
    const res = await t.app.request("/api/v1/gitlab/edition?group=my-team", { headers });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      version: "19.6.2",
      plan: "free",
      source: "community",
      features: { iterations: false },
    });
    await t.app.request("/api/v1/gitlab/edition", { headers });
    expect(t.gl.calls.filter((c) => c.url === "/api/v4/version")).toHaveLength(1);
    // Detect again within a minute: the last result, no new call.
    const again = await t.app.request("/api/v1/gitlab/edition/detect", { method: "POST", headers });
    expect(again.status).toBe(200);
    expect(t.gl.calls.filter((c) => c.url === "/api/v4/version")).toHaveLength(1);
  });
});

describe("GitLab sign-in", () => {
  it("redirects to GitLab's browser URL with PKCE and a state cookie", async () => {
    const t = setup();
    const { login, authorize } = await signIn(t);
    expect(login.status).toBe(302);
    expect(authorize.origin + authorize.pathname).toBe(`${GITLAB_PUBLIC}/oauth/authorize`);
    expect(authorize.searchParams.get("client_id")).toBe("client-id");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${PUBLIC}/auth/callback`);
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("scope")).toBe("openid profile email read_api");
    const flowCookie = login.headers.getSetCookie().find((c) => c.startsWith("or_oauth_"));
    expect(flowCookie).toMatch(/HttpOnly/);
    expect(flowCookie).toMatch(/Path=\/auth/);
  });

  it("completes the flow: exchanges the code server-side, stores an encrypted session, redirects back", async () => {
    const t = setup();
    const { authorize, callback, session } = await signIn(t);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${PUBLIC}/sprint`);
    expect(session).toBeTruthy();

    // PKCE: the verifier sent to GitLab matches the challenge sent to the browser.
    expect(pkceChallenge(t.gl.state.codeVerifier)).toBe(
      authorize.searchParams.get("code_challenge"),
    );
    // Token exchange goes to the server-side URL with the client secret.
    const tokenCall = t.gl.calls.find((c) => c.url === "/oauth/token");
    expect(tokenCall?.body?.get("client_secret")).toBe("client-secret");

    const stored = await t.sessions.get(sha256(session ?? ""));
    expect(stored?.username).toBe("sam");
    expect(stored?.accessToken).toBe("access-1");
    // The browser cookie is not the stored key.
    expect(t.sessions.sessions.has(session ?? "")).toBe(false);
  });

  it("serves /api/v1/me by calling GitLab with the person's own token", async () => {
    // The real clock: /me checks the token against the time now, so a token issued at a
    // fixed date would look expired once that date has passed, and be refreshed.
    const t = setup(() => new Date());
    const { session } = await signIn(t);
    const res = await t.app.request("/api/v1/me", { headers: { cookie: `or_session=${session}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ gitlabUserId: 3, username: "sam", name: "Sam" });
    const userCall = t.gl.calls.filter((c) => c.url === "/api/v4/user").at(-1);
    expect(userCall?.auth).toBe("Bearer access-1");
  });

  it("lists the groups you belong to, read from GitLab as you", async () => {
    const t = setup(() => new Date());
    const { session } = await signIn(t);
    const res = await t.app.request("/api/v1/groups", {
      headers: { cookie: `or_session=${session}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      groups: [
        { path: "my-team", name: "My team" },
        { path: "my-team/app", name: "My team / App" },
      ],
    });
    const call = t.gl.calls.filter((c) => c.url.startsWith("/api/v4/groups")).at(-1);
    expect(call?.auth).toBe("Bearer access-1");
    expect((await setup().app.request("/api/v1/groups")).status).toBe(401);
  });

  it("returns 401 for /api/v1/me without a session", async () => {
    const res = await setup().app.request("/api/v1/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "unauthenticated" });
  });

  it("rejects a callback whose state matches no sign-in in progress", async () => {
    const t = setup();
    const login = await t.app.request("/auth/login");
    const res = await t.app.request("/auth/callback?code=good-code&state=forged-state-value-123", {
      headers: { cookie: flowCookiePair(login) ?? "" },
    });
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=expired`);
    const bad = await t.app.request("/auth/callback?code=good-code&state=<script>");
    expect(bad.headers.get("location")).toBe(`${PUBLIC}/?signin_error=state_mismatch`);
    expect(t.sessions.sessions.size).toBe(0);
  });

  it("rejects a callback with a tampered or missing flow cookie", async () => {
    const t = setup();
    const res = await t.app.request(
      "/auth/callback?code=good-code&state=abcdefghijklmnopqrstuvwx",
      {
        headers: { cookie: "or_oauth_abcdefghijklmnopqrstuvwx=v1.not.real.cookie" },
      },
    );
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=expired`);
  });

  it("reports GitLab errors without creating a session", async () => {
    const t = setup();
    const login = await t.app.request("/auth/login");
    const state = new URL(login.headers.get("location") ?? "").searchParams.get("state");
    const res = await t.app.request(`/auth/callback?code=bad-code&state=${state}`, {
      headers: { cookie: flowCookiePair(login) ?? "" },
    });
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=gitlab_error`);
    expect(t.sessions.sessions.size).toBe(0);
  });

  it("signs out: deletes the session, revokes tokens, clears the cookie", async () => {
    const t = setup();
    const { session } = await signIn(t);
    const res = await t.app.request("/auth/logout", {
      method: "POST",
      headers: { cookie: `or_session=${session}` },
    });
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().join()).toMatch(/or_session=;/);
    expect(t.sessions.sessions.size).toBe(0);
    expect(t.gl.valid.has("access-1")).toBe(false);
    const me = await t.app.request("/api/v1/me", { headers: { cookie: `or_session=${session}` } });
    expect(me.status).toBe(401);
  });

  it("advertises sign-in in /api/v1/meta", async () => {
    const res = await setup().app.request("/api/v1/meta");
    expect(await res.json()).toMatchObject({ signIn: { gitlab: true } });
  });
});

describe("GitLab client token refresh", () => {
  const base = (over: Partial<Session> = {}): Session => ({
    idHash: "h",
    gitlabUserId: 3,
    username: "sam",
    name: "Sam",
    avatarUrl: null,
    accessToken: "access-0",
    refreshToken: "refresh-0",
    accessExpiresAt: new Date("2026-12-01T09:00:30Z"),
    scopes: "read_api",
    expiresAt: new Date("2027-01-01T00:00:00Z"),
    lastSeenAt: new Date("2026-12-01T08:00:00Z"),
    ...over,
  });

  it("refreshes a token that is about to expire and saves the new one", async () => {
    const t = setup();
    const store = new MemorySessionStore();
    const session = base();
    await store.create(session);
    const client = new GitLabClient(t.oauth, store, t.gl.impl);
    const res = await client.fetch(session, "/api/v4/user", {}, new Date("2026-12-01T09:00:00Z"));
    expect(res.status).toBe(200);
    expect((await store.get("h"))?.accessToken).toBe("access-1");
    expect((await store.get("h"))?.refreshToken).toBe("refresh-1");
  });

  it("retries once with a refresh when GitLab says 401", async () => {
    const t = setup();
    const store = new MemorySessionStore();
    const session = base({ accessExpiresAt: new Date("2027-01-01T00:00:00Z") }); // looks valid, but revoked
    await store.create(session);
    const client = new GitLabClient(t.oauth, store, t.gl.impl);
    const res = await client.fetch(session, "/api/v4/user");
    expect(res.status).toBe(200);
    expect(session.accessToken).toBe("access-1");
  });

  it("signals an expired session when GitLab refuses the refresh", async () => {
    const t = setup();
    t.gl.state.refreshWorks = false;
    const store = new MemorySessionStore();
    const session = base();
    await store.create(session);
    const client = new GitLabClient(t.oauth, store, t.gl.impl);
    await expect(
      client.fetch(session, "/api/v4/user", {}, new Date("2026-12-01T09:00:00Z")),
    ).rejects.toBeInstanceOf(SessionExpiredError);
  });
});

describe("review fixes", () => {
  const session = (over: Partial<Session> = {}): Session => ({
    idHash: "h",
    gitlabUserId: 3,
    username: "sam",
    name: "Sam",
    avatarUrl: null,
    accessToken: "access-0",
    refreshToken: "refresh-0",
    accessExpiresAt: new Date("2026-12-01T09:00:30Z"),
    scopes: "read_api",
    expiresAt: new Date("2027-01-01T00:00:00Z"),
    lastSeenAt: new Date("2026-12-01T08:00:00Z"),
    ...over,
  });

  it("refreshes once when two requests need a new token at the same time", async () => {
    const t = setup();
    const store = new MemorySessionStore();
    await store.create(session());
    const client = new GitLabClient(t.oauth, store, t.gl.impl);
    const now = new Date("2026-12-01T09:00:00Z");
    // Each request loads its own copy of the session, as the middleware does.
    const [a, b] = await Promise.all([
      client.fetch((await store.get("h", now)) as Session, "/api/v4/user", {}, now),
      client.fetch((await store.get("h", now)) as Session, "/api/v4/user", {}, now),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(t.gl.calls.filter((c) => c.url === "/oauth/token")).toHaveLength(1);
  });

  it("adopts tokens another replica already rotated instead of signing out", async () => {
    const t = setup();
    t.gl.state.refreshWorks = false; // our refresh token was already used elsewhere
    const store = new MemorySessionStore();
    await store.create(session());
    t.gl.valid.add("access-from-replica");
    const stale = (await store.get("h", new Date("2026-12-01T09:00:00Z"))) as Session;
    await store.updateTokens("h", {
      accessToken: "access-from-replica",
      refreshToken: "refresh-from-replica",
      accessExpiresAt: new Date("2026-12-01T11:00:00Z"),
    });
    const client = new GitLabClient(t.oauth, store, t.gl.impl);
    const res = await client.fetch(stale, "/api/v4/user", {}, new Date("2026-12-01T09:00:00Z"));
    expect(res.status).toBe(200);
    expect(stale.accessToken).toBe("access-from-replica");
  });

  it("answers /api/v1/me with a JSON 502 when GitLab fails", async () => {
    const t = setup();
    const { session: id } = await signIn(t);
    const down: typeof fetch = async () => new Response("maintenance", { status: 503 });
    const app = createApp({
      version: "1",
      gitlabUrl: GITLAB_PUBLIC,
      fetch: down,
      auth: {
        oauth: t.oauth,
        sessions: t.sessions,
        sealer: t.sealer,
        publicUrl: PUBLIC,
        cookieSecure: false,
        sessionTtlDays: 30,
      },
    });
    const res = await app.request("/api/v1/me", { headers: { cookie: `or_session=${id}` } });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: "gitlab_unavailable",
      message: "GitLab returned 503",
    });
  });

  it("lets sign-ins started in two tabs both complete", async () => {
    const t = setup();
    const loginA = await t.app.request("/auth/login");
    const loginB = await t.app.request("/auth/login");
    const stateA = new URL(loginA.headers.get("location") ?? "").searchParams.get("state");
    const both = [flowCookiePair(loginA), flowCookiePair(loginB)].join("; ");
    const res = await t.app.request(`/auth/callback?code=good-code&state=${stateA}`, {
      headers: { cookie: both },
    });
    expect(res.headers.get("location")).toBe(`${PUBLIC}/`);
    expect(t.sessions.sessions.size).toBe(1);
  });

  it("records activity at most every few minutes", async () => {
    const t = setup();
    const { session: id } = await signIn(t);
    const stored = [...t.sessions.sessions.values()][0] as Session;
    stored.lastSeenAt = new Date(Date.now() - 10 * 60_000);
    await t.app.request("/api/v1/meta", { headers: { cookie: `or_session=${id}` } });
    expect(Date.now() - stored.lastSeenAt.getTime()).toBeLessThan(5_000);
  });
});

describe("helpers", () => {
  it("keeps returnTo on this origin", () => {
    expect(safeReturnTo("/sprint?x=1")).toBe("/sprint?x=1");
    expect(safeReturnTo("https://evil.example")).toBe("/");
    expect(safeReturnTo("//evil.example")).toBe("/");
    expect(safeReturnTo("/\\evil.example")).toBe("/");
    expect(safeReturnTo(undefined)).toBe("/");
  });

  it("seals and opens, and detects tampering or another secret", () => {
    const sealer = new Sealer(SECRET);
    const sealed = sealer.seal("glpat-secret");
    expect(sealed).not.toContain("glpat-secret");
    expect(sealer.open(sealed)).toBe("glpat-secret");
    const [v, iv, tag, body] = sealed.split(".");
    // Change the first character for certain (overwriting with fixed text could be a no-op).
    const first = body?.[0] === "A" ? "B" : "A";
    expect(sealer.open([v, iv, tag, `${first}${body?.slice(1)}`].join("."))).toBeNull();
    expect(new Sealer(`${SECRET}-other`).open(sealed)).toBeNull();
    expect(() => new Sealer("short")).toThrow();
  });
});
