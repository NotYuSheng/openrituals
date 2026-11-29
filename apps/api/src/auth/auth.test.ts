import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { GitLabClient, SessionExpiredError } from "../gitlab/client.js";
import { GitLabOAuth } from "../gitlab/oauth.js";
import { pkceChallenge, Sealer, sha256 } from "./crypto.js";
import { safeReturnTo } from "./routes.js";
import { MemorySessionStore, type Session } from "./sessions.js";

const SECRET = "test-secret-that-is-long-enough-123456";
const GITLAB = "http://gitlab.internal:8929";
const GITLAB_PUBLIC = "http://localhost:8929";
const PUBLIC = "http://localhost:8080";

/** A fake GitLab that records calls and serves the OAuth and /user endpoints. */
function fakeGitLab() {
  const calls: { url: string; body: URLSearchParams | null; auth: string | null }[] = [];
  let issued = 0;
  const valid = new Set<string>();
  const state = { refreshWorks: true, codeVerifier: "" as string };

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
    return new Response("not found", { status: 404 });
  };
  return { impl, calls, valid, state };
}

function setup(now = () => new Date("2026-12-01T09:00:00Z")) {
  const gl = fakeGitLab();
  const sessions = new MemorySessionStore();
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
    auth: {
      oauth,
      sessions,
      sealer,
      publicUrl: PUBLIC,
      cookieSecure: false,
      sessionTtlDays: 30,
      now,
    },
  });
  return { app, gl, sessions, sealer, oauth };
}

const cookieValue = (res: Response, name: string) =>
  res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${name}=`))
    ?.split(";")[0]
    ?.slice(name.length + 1);

async function signIn(t: ReturnType<typeof setup>, returnTo = "/sprint") {
  const login = await t.app.request(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`);
  const authorize = new URL(login.headers.get("location") ?? "");
  const flowCookie = cookieValue(login, "or_oauth");
  const callback = await t.app.request(
    `/auth/callback?code=good-code&state=${authorize.searchParams.get("state")}`,
    { headers: { cookie: `or_oauth=${flowCookie}` } },
  );
  return { login, authorize, callback, session: cookieValue(callback, "or_session") };
}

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
    const flowCookie = login.headers.getSetCookie().find((c) => c.startsWith("or_oauth="));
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
    const t = setup();
    const { session } = await signIn(t);
    const res = await t.app.request("/api/v1/me", { headers: { cookie: `or_session=${session}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ gitlabUserId: 3, username: "sam", name: "Sam" });
    const userCall = t.gl.calls.filter((c) => c.url === "/api/v4/user").at(-1);
    expect(userCall?.auth).toBe("Bearer access-1");
  });

  it("returns 401 for /api/v1/me without a session", async () => {
    const res = await setup().app.request("/api/v1/me");
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: "unauthenticated" });
  });

  it("rejects a callback whose state doesn't match", async () => {
    const t = setup();
    const login = await t.app.request("/auth/login");
    const res = await t.app.request("/auth/callback?code=good-code&state=forged", {
      headers: { cookie: `or_oauth=${cookieValue(login, "or_oauth")}` },
    });
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=state_mismatch`);
    expect(t.sessions.sessions.size).toBe(0);
  });

  it("rejects a callback with a tampered or missing flow cookie", async () => {
    const t = setup();
    const res = await t.app.request("/auth/callback?code=good-code&state=x", {
      headers: { cookie: "or_oauth=v1.not.real.cookie" },
    });
    expect(res.headers.get("location")).toBe(`${PUBLIC}/?signin_error=expired`);
  });

  it("reports GitLab errors without creating a session", async () => {
    const t = setup();
    const login = await t.app.request("/auth/login");
    const state = new URL(login.headers.get("location") ?? "").searchParams.get("state");
    const res = await t.app.request(`/auth/callback?code=bad-code&state=${state}`, {
      headers: { cookie: `or_oauth=${cookieValue(login, "or_oauth")}` },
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
    expect(sealer.open([v, iv, tag, `${body?.slice(0, -2)}AA`].join("."))).toBeNull();
    expect(new Sealer(`${SECRET}-other`).open(sealed)).toBeNull();
    expect(() => new Sealer("short")).toThrow();
  });
});
