import type { Sprint } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { Sealer, sha256 } from "../auth/crypto.js";
import { MemorySessionStore, type Session } from "../auth/sessions.js";
import { GitLabClient } from "../gitlab/client.js";
import { GitLabOAuth } from "../gitlab/oauth.js";
import { MemoryGitLabCache } from "./cache.js";
import { GitLabSprintSource } from "./gitlab-source.js";
import { SprintService } from "./service.js";

const GITLAB = "http://gitlab.internal:8929";
const PUBLIC_GITLAB = "http://localhost:8929";

const session = (over: Partial<Session> = {}): Session => ({
  idHash: sha256("sid"),
  gitlabUserId: 3,
  username: "sam",
  name: "Sam",
  avatarUrl: null,
  accessToken: "access",
  refreshToken: "refresh",
  accessExpiresAt: new Date("2099-01-01T00:00:00Z"),
  scopes: "read_api",
  expiresAt: new Date("2099-01-01T00:00:00Z"),
  lastSeenAt: new Date(),
  ...over,
});

const workItem = (iid: number, over: Record<string, unknown> = {}) => ({
  iid: String(iid),
  title: `Ticket ${iid}`,
  state: "OPEN",
  webUrl: `${PUBLIC_GITLAB}/my-team/core/-/work_items/${iid}`,
  closedAt: null,
  namespace: { fullPath: "my-team/core" },
  workItemType: { name: "Issue" },
  widgets: [
    {
      type: "ASSIGNEES",
      assignees: {
        nodes: [
          { username: "sam", name: "Sam", avatarUrl: "/uploads/-/system/user/avatar/3/a.png" },
        ],
      },
    },
    { type: "LABELS", labels: { nodes: [{ title: "status::Review" }] } },
    { type: "START_AND_DUE_DATE", startDate: "2026-11-12", dueDate: "2026-11-18" },
    { type: "TIME_TRACKING", timeEstimate: 86400, totalTimeSpent: 28800 },
    { type: "NOTES" },
  ],
  ...over,
});

/** Fake GitLab GraphQL endpoint. `mode` switches failure behaviour. */
function fakeGitLab() {
  const state = {
    mode: "ok" as "ok" | "down" | "ratelimit" | "nogroup",
    graphqlCalls: 0,
    auth: [] as string[],
    issueQuery: "",
    closedPages: "one" as "one" | "full",
  };
  const impl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.pathname === "/api/v4/groups/my-team/issues") {
      state.issueQuery = url.search;
      const issue = (iid: number, over: object = {}) => ({
        iid,
        title: `Issue ${iid}`,
        web_url: `${PUBLIC_GITLAB}/my-team/core/-/issues/${iid}`,
        labels: ["status::Closed"],
        assignees: [],
        issue_type: "issue",
        closed_at: "2026-11-20T10:00:00.000Z",
        references: { full: `my-team/core#${iid}` },
        user_notes_count: 0,
        moved_to_id: null,
        closed_by: { username: "alex", name: "Alex", avatar_url: "/uploads/alex.png" },
        _links: { closed_as_duplicate_of: null },
        ...over,
      });
      if (state.closedPages === "full") {
        return Response.json(Array.from({ length: 100 }, (_, i) => issue(i + 1)));
      }
      return Response.json([
        issue(1),
        issue(2, { user_notes_count: 2 }),
        issue(3, { moved_to_id: 77 }),
        issue(4, { _links: { closed_as_duplicate_of: `${GITLAB}/api/v4/projects/1/issues/9` } }),
        issue(5, { closed_by: null }),
        // Imported: no closing date.
        issue(6, { closed_by: null, closed_at: null }),
        issue(7, { closed_at: "2026-11-02T10:00:00.000Z" }),
      ]);
    }
    if (url.pathname !== "/api/graphql") return new Response("nope", { status: 404 });
    state.graphqlCalls++;
    state.auth.push(new Headers(init?.headers).get("authorization") ?? "");
    if (state.mode === "down") return new Response("maintenance", { status: 503 });
    if (state.mode === "forbidden") return new Response("no", { status: 403 });
    if (state.mode === "ratelimit")
      return new Response("slow down", { status: 429, headers: { "retry-after": "30" } });
    const { query, variables } = JSON.parse(String(init?.body)) as {
      query: string;
      variables: Record<string, unknown>;
    };
    if (state.mode === "nogroup") return Response.json({ data: { group: null } });
    if (query.includes("milestones(")) {
      // Two pages: an old sprint on page 2, as in a group with many milestones.
      const p2 = variables.after === "m-cursor";
      return Response.json({
        data: {
          group: {
            milestones: {
              pageInfo: { hasNextPage: !p2, endCursor: p2 ? null : "m-cursor" },
              nodes: p2
                ? [
                    {
                      id: "gid://gitlab/Milestone/0",
                      title: "Sprint 1",
                      state: "closed",
                      startDate: "2026-10-01",
                      dueDate: "2026-10-31",
                      webPath: "/groups/my-team/-/milestones/0",
                    },
                    {
                      // Same title in the parent group.
                      id: "gid://gitlab/Milestone/9",
                      title: "Sprint 2",
                      state: "active",
                      startDate: "2026-11-01",
                      dueDate: "2026-11-30",
                      webPath: "/groups/parent/-/milestones/9",
                    },
                  ]
                : [
                    {
                      id: "gid://gitlab/Milestone/1",
                      title: "Sprint 2",
                      state: "active",
                      startDate: "2026-11-11",
                      dueDate: "2026-12-07",
                      webPath: "/groups/my-team/-/milestones/1",
                    },
                  ],
            },
          },
        },
      });
    }
    if (state.mode === "endless") {
      return Response.json({
        data: {
          group: {
            workItems: {
              pageInfo: { hasNextPage: true, endCursor: "again" },
              nodes: [workItem(99)],
            },
          },
        },
      });
    }
    // Two pages: 1–2, then 3.
    const page2 = variables.after === "cursor-1";
    return Response.json({
      data: {
        group: {
          workItems: {
            pageInfo: { hasNextPage: !page2, endCursor: page2 ? null : "cursor-1" },
            nodes: page2
              ? [workItem(3, { state: "CLOSED", closedAt: "2026-11-20T10:00:00Z", widgets: [] })]
              : [
                  workItem(1),
                  workItem(2),
                  // Belongs to the parent group's "Sprint 2" and must be filtered out of ours.
                  workItem(50, {
                    widgets: [{ type: "MILESTONE", milestone: { id: "gid://gitlab/Milestone/9" } }],
                  }),
                ],
          },
        },
      },
    });
  };
  return { impl, state };
}

function setup(now = { t: new Date("2026-12-01T09:00:00Z") }) {
  const gl = fakeGitLab();
  const sessions = new MemorySessionStore();
  const oauth = new GitLabOAuth(
    {
      url: GITLAB,
      publicUrl: PUBLIC_GITLAB,
      clientId: "c",
      clientSecret: "s",
      scopes: "read_api",
      redirectUri: "http://x/auth/callback",
    },
    gl.impl,
  );
  const client = new GitLabClient(oauth, sessions, gl.impl);
  const cache = new MemoryGitLabCache();
  const source = new GitLabSprintSource(client, PUBLIC_GITLAB);
  const service = new SprintService(
    source,
    cache,
    sessions,
    { freshForMs: 5 * 60_000, minRefreshGapMs: 10_000 },
    () => now.t,
  );
  return { gl, sessions, cache, service, now, oauth, source };
}

describe("GitLab sprint source", () => {
  it("normalises work items across pages, with absolute avatar URLs", async () => {
    const t = setup();
    const sprint = await t.source.sprint(session(), "my-team", "Sprint 2");
    expect(sprint.milestone).toMatchObject({
      title: "Sprint 2",
      startDate: "2026-11-11",
      webUrl: `${PUBLIC_GITLAB}/groups/my-team/-/milestones/1`,
    });
    expect(sprint.items.map((i) => i.ref)).toEqual([
      "my-team/core#1",
      "my-team/core#2",
      "my-team/core#3",
    ]);
    expect(sprint.items[0]).toEqual({
      ref: "my-team/core#1",
      iid: 1,
      projectPath: "my-team/core",
      title: "Ticket 1",
      type: "Issue",
      state: "open",
      webUrl: `${PUBLIC_GITLAB}/my-team/core/-/work_items/1`,
      assignees: [
        {
          username: "sam",
          name: "Sam",
          avatarUrl: `${PUBLIC_GITLAB}/uploads/-/system/user/avatar/3/a.png`,
        },
      ],
      labels: ["status::Review"],
      startDate: "2026-11-12",
      dueDate: "2026-11-18",
      timeEstimate: 86400,
      timeSpent: 28800,
      closedAt: null,
    });
    expect(sprint.items[2]).toMatchObject({
      state: "closed",
      assignees: [],
      labels: [],
      startDate: null,
      timeEstimate: 0,
    });
  });

  it("calls GitLab with the person's own token", async () => {
    const t = setup();
    await t.source.milestones(session({ accessToken: "sams-token" }), "my-team");
    expect(new Set(t.gl.state.auth)).toEqual(new Set(["Bearer sams-token"]));
  });

  it("finds tickets closed with nothing saying why, and who closed them", async () => {
    const { source, gl } = setup();
    const { found: inSprint, truncated } = await source.unexplainedClosings(session(), "my-team", {
      milestoneTitle: "Sprint 2",
    });
    expect(truncated).toBe(false);
    expect(inSprint.map((c) => [c.item.iid, c.by?.username ?? null])).toEqual([
      [1, "alex"],
      [5, null],
      [6, null],
      [7, "alex"],
    ]);
    expect(inSprint[0]).toMatchObject({
      by: { name: "Alex", avatarUrl: `${PUBLIC_GITLAB}/uploads/alex.png` },
      item: { ref: "my-team/core#1", projectPath: "my-team/core", type: "Issue", state: "closed" },
    });
    expect(gl.state.issueQuery).toContain("milestone=Sprint+2&state=closed");
    // In no sprint: only those closed since a day, so not ones with no closing date.
    const dropped = async (noMilestoneSince: string, timeZone: string) =>
      (
        await source.unexplainedClosings(session(), "my-team", { noMilestoneSince, timeZone })
      ).found.map((c) => c.item.iid);
    expect(await dropped("2026-11-11", "UTC")).toEqual([1, 5]);
    expect(gl.state.issueQuery).toContain("milestone_id=None&updated_after=2026-11-10");
    // #7 was closed at 10:00 UTC on 2 Nov: already the 3rd in Kiritimati.
    expect(await dropped("2026-11-03", "UTC")).toEqual([1, 5]);
    expect(await dropped("2026-11-03", "Pacific/Kiritimati")).toEqual([1, 5, 7]);
    gl.state.closedPages = "full";
    expect(
      (await source.unexplainedClosings(session(), "my-team", { milestoneTitle: "Sprint 2" }))
        .truncated,
    ).toBe(true);
  });

  it("reports an unknown or invisible group as not found", async () => {
    const t = setup();
    t.gl.state.mode = "nogroup";
    await expect(t.source.milestones(session(), "nope")).rejects.toMatchObject({ status: 404 });
  });

  it("reports an unknown milestone as not found", async () => {
    const t = setup();
    await expect(t.source.sprint(session(), "my-team", "Sprint 99")).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("sprint service (cache)", () => {
  it("serves fresh data from the cache and re-fetches once it is stale", async () => {
    const t = setup();
    const s = session();
    const first = await t.service.sprint(s, "my-team", "Sprint 2");
    const calls = t.gl.state.graphqlCalls;
    const second = await t.service.sprint(s, "my-team", "Sprint 2");
    expect(t.gl.state.graphqlCalls).toBe(calls);
    expect(second.sync.syncedAt).toBe(first.sync.syncedAt);

    t.now.t = new Date(t.now.t.getTime() + 6 * 60_000);
    const third = await t.service.sprint(s, "my-team", "Sprint 2");
    expect(t.gl.state.graphqlCalls).toBeGreaterThan(calls);
    expect(third.sync.syncedAt).toBe(t.now.t.toISOString());
  });

  it("refreshes on demand, but not more than once every few seconds", async () => {
    const t = setup();
    const s = session();
    await t.service.sprint(s, "my-team", "Sprint 2");
    const calls = t.gl.state.graphqlCalls;
    await t.service.sprint(s, "my-team", "Sprint 2", true);
    expect(t.gl.state.graphqlCalls).toBe(calls); // within 10 s
    t.now.t = new Date(t.now.t.getTime() + 11_000);
    await t.service.sprint(s, "my-team", "Sprint 2", true);
    expect(t.gl.state.graphqlCalls).toBeGreaterThan(calls);
  });

  it("keeps each person's cache separate", async () => {
    const t = setup();
    await t.service.sprint(session(), "my-team", "Sprint 2");
    const calls = t.gl.state.graphqlCalls;
    await t.service.sprint(
      session({ gitlabUserId: 2, username: "alex", idHash: "other" }),
      "my-team",
      "Sprint 2",
    );
    expect(t.gl.state.graphqlCalls).toBeGreaterThan(calls);
    expect(t.cache.rows.size).toBe(2);
  });

  it("serves the last good copy, marked stale, when GitLab is down or rate limiting", async () => {
    const t = setup();
    const s = session();
    const good = await t.service.sprint(s, "my-team", "Sprint 2");
    t.now.t = new Date(t.now.t.getTime() + 6 * 60_000);

    t.gl.state.mode = "down";
    const down = await t.service.sprint(s, "my-team", "Sprint 2");
    expect(down.sync).toEqual({
      syncedAt: good.sync.syncedAt,
      stale: true,
      warning: "GitLab returned 503",
    });
    expect(down.data).toEqual(good.data);

    t.now.t = new Date(t.now.t.getTime() + 11_000); // past the refresh gap
    t.gl.state.mode = "ratelimit";
    const limited = await t.service.sprint(s, "my-team", "Sprint 2");
    expect(limited.sync.warning).toBe("GitLab rate limit reached; retry in 30 s");
  });

  it("fails when GitLab is down and nothing is cached", async () => {
    const t = setup();
    t.gl.state.mode = "down";
    await expect(t.service.sprint(session(), "my-team", "Sprint 2")).rejects.toMatchObject({
      status: 503,
    });
  });

  it("shares one GitLab fetch between concurrent requests", async () => {
    const t = setup();
    const s = session();
    await Promise.all([1, 2, 3].map(() => t.service.sprint(s, "my-team", "Sprint 2")));
    // 2 milestone pages + 2 sprint pages, once
    expect(t.gl.state.graphqlCalls).toBe(4);
  });

  it("drops a person's cache and rebuilds it from GitLab with nothing lost", async () => {
    const t = setup();
    const s = session();
    const before = await t.service.sprint(s, "my-team", "Sprint 2");
    expect(await t.service.dropCache(s)).toBe(1);
    const after = await t.service.sprint(s, "my-team", "Sprint 2");
    expect(after.data).toEqual(before.data);
  });

  it("refreshes recently viewed sprints in the background with the person's session", async () => {
    const t = setup();
    const s = session();
    await t.sessions.create(s);
    await t.service.sprint(s, "my-team", "Sprint 2");
    t.now.t = new Date(t.now.t.getTime() + 6 * 60_000);
    expect(await t.service.refreshRecent()).toBe(1);
    const cached = await t.cache.get<Sprint>(3, JSON.stringify(["sprint", "my-team", "Sprint 2"]));
    expect(cached?.fetchedAt).toEqual(t.now.t);
  });

  it("skips background refresh for people without a live session", async () => {
    const t = setup();
    await t.service.sprint(session(), "my-team", "Sprint 2"); // session never stored
    t.now.t = new Date(t.now.t.getTime() + 6 * 60_000);
    expect(await t.service.refreshRecent()).toBe(0);
  });
});

describe("review fixes (sync)", () => {
  it("pages through milestones, so older sprints are found", async () => {
    const t = setup();
    const ms = await t.source.milestones(session(), "my-team");
    expect(ms.map((m) => m.title)).toEqual(["Sprint 2", "Sprint 1", "Sprint 2"]);
    await expect(t.source.sprint(session(), "my-team", "Sprint 1")).resolves.toMatchObject({
      milestone: { title: "Sprint 1", state: "closed" },
    });
  });

  it("flags a sprint cut off at the page limit instead of looking complete", async () => {
    const t = setup();
    t.gl.state.mode = "endless";
    const sprint = await t.source.sprint(session(), "my-team", "Sprint 2");
    expect(sprint.truncated).toBe(true);
    expect(sprint.items).toHaveLength(50);
  });

  it("stops refreshing a view nobody has opened for a day", async () => {
    const t = setup();
    const s = session();
    await t.sessions.create(s);
    await t.service.sprint(s, "my-team", "Sprint 2");
    let refreshed = 0;
    for (let i = 0; i < 30; i++) {
      t.now.t = new Date(t.now.t.getTime() + 60 * 60_000); // hourly ticks, no views
      refreshed += await t.service.refreshRecent();
    }
    expect(refreshed).toBeLessThanOrEqual(24);
    expect(await t.service.refreshRecent()).toBe(0);
  });

  it("still returns GitLab data when writing the cache fails", async () => {
    const t = setup();
    t.cache.put = async () => {
      throw new Error("database down");
    };
    const res = await t.service.sprint(session(), "my-team", "Sprint 2");
    expect(res.data.items).toHaveLength(3);
    expect(res.sync.stale).toBe(false);
  });
});

describe("review fixes (CodeRabbit)", () => {
  it("selects a milestone by ID, and keeps only its own tickets when titles collide", async () => {
    const t = setup();
    const ours = await t.source.sprint(session(), "my-team", "gid://gitlab/Milestone/1");
    expect(ours.milestone.id).toBe("gid://gitlab/Milestone/1");
    expect(ours.items.map((i) => i.iid)).toEqual([1, 2, 3]);
    const parents = await t.source.sprint(session(), "my-team", "gid://gitlab/Milestone/9");
    expect(parents.milestone.startDate).toBe("2026-11-01");
    expect(parents.items.map((i) => i.iid)).toContain(50);
  });

  it("doesn't call GitLab again within the refresh gap after a failure", async () => {
    const t = setup();
    const s = session();
    t.gl.state.mode = "ratelimit";
    await expect(t.service.sprint(s, "my-team", "Sprint 2", true)).rejects.toMatchObject({
      status: 429,
    });
    const calls = t.gl.state.graphqlCalls;
    await expect(t.service.sprint(s, "my-team", "Sprint 2", true)).rejects.toMatchObject({
      status: 429,
    });
    expect(t.gl.state.graphqlCalls).toBe(calls);
    t.now.t = new Date(t.now.t.getTime() + 11_000);
    t.gl.state.mode = "ok";
    await expect(t.service.sprint(s, "my-team", "Sprint 2", true)).resolves.toBeTruthy();
  });

  it("records a view even when it is served a stale copy", async () => {
    const t = setup();
    const s = session();
    await t.service.sprint(s, "my-team", "Sprint 2");
    t.now.t = new Date(t.now.t.getTime() + 6 * 60_000);
    t.gl.state.mode = "down";
    await t.service.sprint(s, "my-team", "Sprint 2");
    const row = [...t.cache.rows.values()][0];
    expect(row?.viewedAt).toEqual(t.now.t);
  });
});

describe("sprint routes", () => {
  async function appWithSession() {
    const t = setup();
    const s = session({ idHash: sha256("cookie-value") });
    await t.sessions.create(s);
    const app = createApp({
      version: "1",
      gitlabUrl: PUBLIC_GITLAB,
      defaultGroup: "my-team",
      sprints: t.service,
      auth: {
        oauth: t.oauth,
        sessions: t.sessions,
        sealer: new Sealer("routes-test-secret-long-enough-123456"),
        publicUrl: "http://x",
        cookieSecure: false,
        sessionTtlDays: 30,
      },
    });
    const get = (path: string, init: RequestInit = {}) =>
      app.request(path, { ...init, headers: { cookie: "or_session=cookie-value" } });
    return { t, app, get };
  }

  it("lists milestones and returns a sprint with sync info", async () => {
    const { get } = await appWithSession();
    const ms = await get("/api/v1/milestones?group=my-team");
    expect(ms.status).toBe(200);
    expect(await ms.json()).toMatchObject({
      group: "my-team",
      milestones: [{ title: "Sprint 2" }, { title: "Sprint 1" }, { title: "Sprint 2" }],
      sync: { stale: false },
    });

    const sp = await get("/api/v1/sprint?group=my-team&milestone=Sprint%202");
    const body = (await sp.json()) as { sprint: Sprint; sync: { syncedAt: string } };
    expect(sp.status).toBe(200);
    expect(body.sprint.items).toHaveLength(3);
    expect(body.sync.syncedAt).toBe("2026-12-01T09:00:00.000Z");
  });

  it("maps errors: 401 without a session, 404, 429 and 502 with nothing cached", async () => {
    const { t, app, get } = await appWithSession();
    expect((await app.request("/api/v1/sprint?group=my-team&milestone=x")).status).toBe(401);
    expect((await get("/api/v1/sprint?group=my-team&milestone=Sprint%2099")).status).toBe(404);
    t.gl.state.mode = "ratelimit";
    const limited = await get("/api/v1/milestones?group=other");
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ error: "rate_limited" });
    t.now.t = new Date(t.now.t.getTime() + 11_000);
    t.gl.state.mode = "down";
    expect((await get("/api/v1/milestones?group=other")).status).toBe(502);
    t.now.t = new Date(t.now.t.getTime() + 11_000);
    t.gl.state.mode = "forbidden";
    const forbidden = await get("/api/v1/milestones?group=other");
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ error: "forbidden" });
  });

  it("answers a cache drop with 503 JSON when the database is down", async () => {
    const { t, get } = await appWithSession();
    t.cache.drop = async () => {
      throw new Error("database down");
    };
    const res = await get("/api/v1/cache", { method: "DELETE" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "database_unavailable" });
  });

  it("drops the caller's cache", async () => {
    const { get } = await appWithSession();
    await get("/api/v1/sprint?group=my-team&milestone=Sprint%202");
    const res = await get("/api/v1/cache", { method: "DELETE" });
    expect(await res.json()).toEqual({ dropped: 1 });
  });

  it("advertises the default group", async () => {
    const { get } = await appWithSession();
    expect(await (await get("/api/v1/meta")).json()).toMatchObject({ defaultGroup: "my-team" });
  });
});
