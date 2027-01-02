import { LEGACY_TIME_OFF_TYPES, WHATS_NEW } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import type { Llm } from "../assist/llm.js";
import { PENDING_MS, sweepAttachments, UNLINKED_MS } from "../attachments.js";
import { Sealer, sha256 } from "../auth/crypto.js";
import { MemorySessionStore, type Session } from "../auth/sessions.js";
import { MemoryTokenStore } from "../auth/tokens.js";
import { GitLabClient } from "../gitlab/client.js";
import { GitLabError, GitLabOAuth } from "../gitlab/oauth.js";
import { buildTools } from "../mcp.js";
import { MemoryGitLabCache } from "../sprints/cache.js";
import type { GitLabSprintSource } from "../sprints/gitlab-source.js";
import { SprintService } from "../sprints/service.js";
import { MemoryObjectStore, type ObjectStore } from "../storage.js";
import { membersFrom, TeamDirectory } from "./directory.js";
import { MemoryDraftStore } from "./drafts.js";
import { FetchIcsError } from "./fetch-ics.js";
import { pushEndpointProblem, remindStandups } from "./push.js";
import { sendReminders } from "./reminders.js";
import { MemoryRetroBus } from "./retro-bus.js";
import { MemoryRetroStore } from "./retro-store.js";
import { standupService } from "./standup.js";
import { MemoryAvailabilityStore, MissingReplyError } from "./store.js";

const GITLAB = "http://gitlab.internal:8929";

// The sample team: Sam and Alex are Developers, Jordan is a Maintainer (a lead).
const PEOPLE = {
  sam: { id: 3, name: "Sam", level: 30 },
  alex: { id: 2, name: "Alex", level: 30 },
  jordan: { id: 4, name: "Jordan", level: 40 },
  outsider: { id: 9, name: "Outsider", level: 0 },
  mallory: { id: 66, name: "Mallory", level: 50 },
} as const;
type Who = keyof typeof PEOPLE;

const member = (username: Who, over: Record<string, unknown> = {}) => ({
  id: PEOPLE[username].id,
  username,
  name: PEOPLE[username].name,
  state: "active",
  avatar_url: null,
  access_level: PEOPLE[username].level,
  ...over,
});

function fakeGitLab() {
  // myTeamId: a new group can take my-team's path after it is renamed to my-team-renamed.
  // parentHidden: members of my-team/other can't see my-team (a private parent group).
  const state = {
    calls: 0,
    down: false,
    jordanLevel: 40,
    hugeGroup: false,
    myTeamId: 5,
    parentHidden: false,
    removeJordan: false,
    // Comments posted on tickets, as path → bodies.
    notes: [] as { path: string; body: string }[],
    // Milestones closed (#448), by ID.
    milestonesClosed: [] as string[],
    // Issue templates (#438), by project path: name → content.
    templates: {
      "my-team/core": {
        Bug: "## What happened\n\n## Steps to reproduce\n\n<!-- what you did -->\n",
        Task: "## What\n\n## Done when\n\n- [ ] ",
      },
    } as Record<string, Record<string, string>>,
    // A ticket's history, newest first, by its notes path (#408).
    history: {} as Record<
      string,
      {
        system: boolean;
        body: string;
        created_at: string;
        author: { username: string; name: string };
      }[]
    >,
    // Issues created from retro actions, and the state GitLab reports for them.
    issues: [] as { path: string; body: Record<string, unknown> }[],
    issueState: "opened",
    issueDue: undefined as string | null | undefined,
    // Alex's GitLab picture, for tests that show it (#382).
    alexAvatar: null as string | null,
    // Title lookups (#221): how many were asked; my-team/app answers with this status.
    titleCalls: 0,
    appStatus: 404,
    // Refinement (#238): a ticket's fields beyond the description, by iid; label changes made.
    issueFields: {} as Record<number, Record<string, unknown>>,
    // Estimates set (#341): the path and its duration.
    estimates: [] as string[],
    labelPuts: [] as { path: string; body: Record<string, unknown> }[],
    // Sprints created (#175), and what GitLab answers: 201, or a refusal.
    milestonesMade: [] as Record<string, unknown>[],
    milestoneStatus: 201,
  };
  const impl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    state.calls++;
    // A ticket's description (#236): its task list is the acceptance criteria.
    if (/\/issues\/\d+\/reset_time_estimate$/.test(url.pathname) && init?.method === "POST") {
      state.estimates.push(`${url.pathname}`);
      return Response.json({ time_estimate: 0 });
    }
    // A project, read directly when an issue is created in it (#349).
    if (
      url.pathname === "/api/v4/projects/my-team%2Fcore" &&
      (!init?.method || init.method === "GET")
    ) {
      return Response.json({ id: 11, path_with_namespace: "my-team/core" });
    }
    // A project's labels, its own and its groups' (#470).
    const projectLabels = /^\/api\/v4\/projects\/([^/]+)\/labels$/.exec(url.pathname);
    if (projectLabels) {
      return Response.json(
        decodeURIComponent(projectLabels[1] ?? "") === "my-team/core"
          ? [
              { name: "bug", description: "Something broken" },
              { name: "type::bug", description: null },
              { name: "type::feature", description: null },
              { name: "Priority::1", description: null },
            ]
          : [],
      );
    }
    // The group's labels (#349): two priorities and a bug label.
    if (url.pathname === "/api/v4/groups/5/labels") {
      return Response.json([
        { name: "bug" },
        { name: "Priority::2" },
        { name: "Priority::1" },
        { name: "Priority-ish" },
      ]);
    }
    if (/\/issues\/\d+\/time_estimate$/.test(url.pathname) && init?.method === "POST") {
      state.estimates.push(`${url.pathname}?${url.searchParams}`);
      return Response.json({ time_estimate: 1 });
    }
    const issue = /^\/api\/v4\/projects\/my-team%2Fcore\/issues\/(\d+)$/.exec(url.pathname);
    if (issue && init?.method === "PUT") {
      state.labelPuts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      return Response.json({});
    }
    if (issue && (!init?.method || init.method === "GET")) {
      const iid = Number(issue[1]);
      return Response.json({
        id: 1000 + iid,
        title: `Ticket ${iid}`,
        web_url: `${GITLAB}/my-team/core/-/issues/${iid}`,
        state: "opened",
        labels: [],
        assignees: [],
        time_stats: { time_estimate: 0 },
        description:
          "Why: retries lose rows.\n\n- [x] Retries keep every row\n- [ ] Times out after 30 s",
        ...state.issueFields[iid],
      });
    }
    // Referenced tickets' titles (#221): my-team/core has issues 1 and 2 and merge request 7.
    const listed = /^\/api\/v4\/projects\/([^/]+)\/(issues|merge_requests)$/.exec(url.pathname);
    if ((!init?.method || init.method === "GET") && listed && url.searchParams.has("iids[]")) {
      state.titleCalls++;
      const project = decodeURIComponent(listed[1] ?? "");
      if (project === "my-team/app") return new Response("{}", { status: state.appStatus });
      if (project !== "my-team/core") return new Response("{}", { status: 404 });
      const all =
        listed[2] === "issues"
          ? [
              { iid: 1, title: "Fix the parser retries", state: "opened" },
              { iid: 2, title: "Load test harness", state: "closed" },
            ]
          : [{ iid: 7, title: "Parser retries", state: "merged" }];
      const iids = url.searchParams.getAll("iids[]").map(Number);
      return Response.json(all.filter((i) => iids.includes(i.iid)));
    }
    if (init?.method === "POST" && /^\/api\/v4\/projects\/[^/]+\/issues$/.test(url.pathname)) {
      state.issues.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      const iid = 40 + state.issues.length;
      return Response.json(
        {
          iid,
          project_id: 11,
          web_url: `${GITLAB}/my-team/core/-/issues/${iid}`,
          references: { full: `my-team/core#${iid}` },
        },
        { status: 201 },
      );
    }
    if (/^\/api\/v4\/projects\/11\/issues\/\d+$/.test(url.pathname)) {
      return Response.json({
        state: state.issueState,
        ...(state.issueDue !== undefined && { due_date: state.issueDue }),
      });
    }
    if (init?.method === "POST" && url.pathname === "/api/v4/groups/5/milestones") {
      if (state.milestoneStatus !== 201) {
        return Response.json(
          { message: { title: ["has already been taken"] } },
          { status: state.milestoneStatus },
        );
      }
      state.milestonesMade.push(JSON.parse(String(init.body)));
      return Response.json({ id: 90, iid: 3 }, { status: 201 });
    }
    const closing = /^\/api\/v4\/groups\/(?:5|my-team)\/milestones\/(\d+)$/.exec(url.pathname);
    if (closing && init?.method === "PUT") {
      if (JSON.parse(String(init.body)).state_event === "close") {
        state.milestonesClosed.push(closing[1] as string);
      }
      return Response.json({ id: Number(closing[1]), state: "closed" });
    }
    const tmpl = /^\/api\/v4\/projects\/([^/]+)\/templates\/issues(?:\/([^/]+))?$/.exec(
      url.pathname,
    );
    if (tmpl && (!init?.method || init.method === "GET")) {
      const all = state.templates[decodeURIComponent(tmpl[1] ?? "")] ?? {};
      if (!tmpl[2]) return Response.json(Object.keys(all).map((name) => ({ key: name, name })));
      const content = all[decodeURIComponent(tmpl[2])];
      return content === undefined
        ? new Response("{}", { status: 404 })
        : Response.json({ name: decodeURIComponent(tmpl[2]), content });
    }
    // A review asked for again (#516): system notes on !41.
    const notes = /^\/api\/v4\/projects\/11\/merge_requests\/(\d+)\/notes$/.exec(url.pathname);
    if (notes && (!init?.method || init.method === "GET")) {
      const note = (body: string, at: string, system = true) => ({ system, body, created_at: at });
      if (notes[1] === "41")
        return Response.json([
          note("requested review from @sam and removed approval", "2026-11-22T08:00:00Z"),
          note("requested review from @samuel", "2026-11-22T09:00:00Z"),
          note("requested review from @sam", "2026-11-22T10:00:00Z", false),
          note("requested review from @alex and @sam", "2026-11-10T08:00:00Z"),
        ]);
      return Response.json([]);
    }
    if (
      (!init?.method || init.method === "GET") &&
      /\/(issues|merge_requests)\/\d+\/notes$/.test(url.pathname)
    ) {
      return Response.json(state.history[url.pathname] ?? []);
    }
    if (init?.method === "POST" && /\/(issues|merge_requests)\/\d+\/notes$/.test(url.pathname)) {
      state.notes.push({ path: url.pathname, body: JSON.parse(String(init.body)).body });
      return Response.json({ id: 1 }, { status: 201 });
    }
    if (state.down) return new Response("maintenance", { status: 503 });
    // The person's merge requests in my-team (#112), by scope and state.
    if (url.pathname === "/api/v4/groups/5/projects") {
      return Response.json([
        { path_with_namespace: "my-team/core" },
        { path_with_namespace: "my-team/infra" },
      ]);
    }
    const reviewers = /^\/api\/v4\/projects\/11\/merge_requests\/(\d+)\/reviewers$/.exec(
      url.pathname,
    );
    if (reviewers) {
      const sam = (state: string, at: string) => [
        { user: { id: 4 }, state: "approved", created_at: "2026-11-01T00:00:00Z" },
        { user: { id: 3 }, state, created_at: at },
      ];
      if (reviewers[1] === "40") return Response.json(sam("unreviewed", "2026-11-18T08:00:00Z"));
      // First asked on the 10th; asked again yesterday (a note says so, below).
      if (reviewers[1] === "41")
        return Response.json(sam("review_started", "2026-11-10T08:00:00Z"));
      if (reviewers[1] === "42") return Response.json(sam("approved", "2026-11-17T08:00:00Z"));
    }
    if (url.pathname === "/api/v4/groups/5/merge_requests") {
      const mr = (iid: number, title: string, st: string) => ({
        iid,
        title,
        web_url: `${GITLAB}/my-team/core/-/merge_requests/${iid}`,
        state: st,
        references: { full: `my-team/core!${iid}` },
        updated_at: "2026-11-22T10:00:00Z",
      });
      // Review requests (#516): Sam reviews Alex's !40 (asked on the 18th), Jordan's draft !41
      // (asked yesterday, review started) and Alex's !42 (approved).
      if (url.searchParams.get("reviewer_id") === "3") {
        expect(url.searchParams.get("state")).toBe("opened");
        // Oldest first, so the longest asked are never the ones cut.
        expect(url.searchParams.get("order_by")).toBe("created_at");
        expect(url.searchParams.get("sort")).toBe("asc");
        const by = (id: number, username: string, name: string) => ({ id, username, name });
        const rq = (iid: number, title: string, author: ReturnType<typeof by>, more = {}) => ({
          ...mr(iid, title, "opened"),
          project_id: 11,
          author,
          draft: false,
          has_conflicts: false,
          blocking_discussions_resolved: true,
          ...more,
        });
        return Response.json([
          rq(42, "Cache headers", by(2, "alex", "Alex"), { updated_at: "2026-11-22T12:00:00Z" }),
          rq(41, "Draft: retry", by(4, "jordan", "Jordan"), { draft: true }),
          rq(40, "Parser fix", by(2, "alex", "Alex"), {
            has_conflicts: true,
            blocking_discussions_resolved: false,
          }),
        ]);
      }
      const scope = url.searchParams.get("scope");
      const st = url.searchParams.get("state");
      if (scope === "created_by_me" && st === "opened")
        return Response.json([mr(34, "Parser retry", "opened")]);
      if (scope === "assigned_to_me" && st === "opened")
        return Response.json([mr(34, "Parser retry", "opened"), mr(35, "Docs", "opened")]);
      if (scope === "created_by_me" && st === "merged") {
        expect(url.searchParams.get("merged_after")).toBe("2026-11-20T09:00:00.000Z");
        return Response.json([mr(30, "Old fix", "merged")]);
      }
      return Response.json([]);
    }
    if (url.pathname === "/api/v4/groups/my-team")
      return Response.json({ id: state.myTeamId, full_path: "my-team", name: "My Team" });
    // my-team/other's full path is "My-Team/other": its top-level group is looked up by that.
    if (url.pathname === "/api/v4/groups/My-Team") {
      if (state.parentHidden) return new Response("forbidden", { status: 403 });
      return Response.json({ id: state.myTeamId, full_path: "my-team", name: "My Team" });
    }
    // Calendar feeds look the group up by ID, so a rename doesn't break them.
    if (url.pathname === "/api/v4/groups/5")
      return Response.json({ id: 5, full_path: "my-team", name: "My Team" });
    if (url.pathname === "/api/v4/groups/my-team-renamed")
      return Response.json({ id: 5, full_path: "my-team-renamed", name: "My Team" });
    if (url.pathname === "/api/v4/groups/99/members/all")
      return Response.json([member("mallory"), member("sam"), member("jordan")]);
    // Someone else's top-level group, with Sam added as a member and Mallory as Owner.
    if (url.pathname === "/api/v4/groups/mallory-grp")
      return Response.json({ id: 66, full_path: "mallory-grp", name: "Mallory" });
    if (url.pathname === "/api/v4/groups/66/members/all")
      return Response.json([member("mallory"), member("sam")]);
    // A sibling team in the same organisation: Alex only.
    if (url.pathname === "/api/v4/groups/my-team%2Fother")
      return Response.json({ id: 7, full_path: "My-Team/other", name: "Other" });
    if (url.pathname === "/api/v4/groups/7/members/all")
      return Response.json([member("alex"), member("jordan")]);
    if (url.pathname === "/api/v4/groups/5/members/all") {
      if (state.hugeGroup) {
        const page = Number(url.searchParams.get("page"));
        return Response.json([member("sam")], { headers: { "x-next-page": String(page + 1) } });
      }
      // Two pages, a bot, a blocked user, and Jordan listed twice (inherited + direct).
      if (state.removeJordan) return Response.json([member("sam"), member("alex")]);
      if (url.searchParams.get("page") === "2") {
        return Response.json([member("jordan", { access_level: 30 })]);
      }
      return Response.json(
        [
          member("sam"),
          member("jordan", { access_level: state.jordanLevel }),
          member("alex", { avatar_url: state.alexAvatar }),
          { ...member("alex"), id: 50, username: "project_7_bot_1a2b", name: "Bot" },
          { ...member("alex"), id: 51, username: "gone", name: "Gone", state: "blocked" },
        ],
        { headers: { "x-next-page": "2" } },
      );
    }
    return new Response("not found", { status: 404 });
  };
  return { impl, state };
}

const session = (who: Who): Session => ({
  idHash: sha256(`sid-${who}`),
  gitlabUserId: PEOPLE[who].id,
  username: who,
  name: PEOPLE[who].name,
  avatarUrl: null,
  accessToken: `token-${who}`,
  refreshToken: null,
  accessExpiresAt: null,
  // Jordan's sign-in can write (the api scope); everyone else's can only read.
  scopes: who === "jordan" ? "read_api api" : "read_api",
  expiresAt: new Date("2099-01-01T00:00:00Z"),
  lastSeenAt: new Date(),
});

async function setup(
  opts: {
    llm?: Llm;
    llmAllowPrivate?: boolean;
    requireTickets?: boolean;
    objects?: ObjectStore;
  } = {},
) {
  const gl = fakeGitLab();
  const retroStore = new MemoryRetroStore();
  const sessions = new MemorySessionStore();
  for (const who of Object.keys(PEOPLE) as Who[]) await sessions.create(session(who));
  const oauth = new GitLabOAuth(
    {
      url: GITLAB,
      publicUrl: GITLAB,
      clientId: "c",
      clientSecret: "s",
      scopes: "read_api",
      redirectUri: "http://x/auth/callback",
    },
    gl.impl,
  );
  const client = new GitLabClient(oauth, sessions, gl.impl);
  const store = new MemoryAvailabilityStore(LEGACY_TIME_OFF_TYPES);
  const clock = { t: 1_000_000 };
  const directory = new TeamDirectory(client, () => clock.t, membersFrom(store));
  // Push messages the fake sender "sent"; endpoints containing "gone" are dead.
  const pushed: { endpoint: string; payload: { title: string; url: string } }[] = [];
  const pushSender = {
    publicKey: "BPUBLICKEY-for-tests-0123456789",
    send: async (sub: { endpoint: string }, payload: { title: string; url: string }) => {
      if (sub.endpoint.includes("gone")) return "gone" as const;
      pushed.push({ endpoint: sub.endpoint, payload });
      return "sent" as const;
    },
  };
  // Chat messages the fake webhook received.
  const chat: { url: string; body: { text: string } }[] = [];
  const postWebhook = async (url: string, body: unknown) => {
    if (url.includes("broken")) throw new Error("The chat webhook answered HTTP 404");
    chat.push({ url, body: body as { text: string } });
  };
  // Calls the fake Slack Web API received (#543): xoxb-bad… tokens are refused, and the
  // channel CNOTIN000 is one the app wasn't invited to.
  const slackCalls: { method: string; token: string; body: Record<string, unknown> }[] = [];
  const slack = async (method: string, token: string, body: Record<string, unknown>) => {
    slackCalls.push({ method, token, body });
    if (token.startsWith("xoxb-bad")) return { ok: false, error: "invalid_auth" };
    if (token.startsWith("xoxb-down")) throw new Error("Slack took too long to answer");
    if (method === "auth.test") return { ok: true, team: "Sample Workspace" };
    if (body.channel === "CNOTIN000") return { ok: false, error: "not_in_channel" };
    return { ok: true, ts: "1700000000.000100" };
  };
  const secrets = new Sealer("team-test-secret-long-enough-1234567");
  // Holiday feeds the fake fetcher can serve, by URL.
  const feeds = new Map<string, string>();
  const fetchIcs = async (url: string) => {
    const body = feeds.get(url);
    if (body === undefined) throw new FetchIcsError("The calendar address returned HTTP 404");
    return body;
  };
  // Sprint 2, Mon 16 – Fri 27 Nov 2026: Sam has 2 days estimated, a ticket shared with Jordan,
  // and someone outside the group has one.
  const H = 3600;
  const ticket = (iid: number, assignees: string[], timeEstimate: number, timeSpent = 0) => ({
    workItemId: `gid://gitlab/WorkItem/${iid}`,
    ref: `my-team/core#${iid}`,
    iid,
    projectPath: "my-team/core",
    title: `Ticket ${iid}`,
    type: "Issue",
    state: "open" as const,
    webUrl: "",
    assignees: assignees.map((username) => ({ username, name: username, avatarUrl: null })),
    labels: [],
    startDate: null,
    dueDate: null,
    timeEstimate,
    timeSpent,
    closedAt: null,
  });
  const sprint2 = {
    id: "gid://gitlab/Milestone/1",
    title: "Sprint 2",
    state: "active" as const,
    startDate: "2026-11-16",
    dueDate: "2026-11-27",
    webUrl: null,
  };
  // Milestones GitLab has; a test can add one after the list was cached.
  const milestones = [sprint2];
  // Writes the planning flow made, and the backlog it plans from.
  const writes: { id: string; change: unknown }[] = [];
  // core#7 is marked ready for a sprint (#239).
  const backlog = [{ ...ticket(7, [], 9 * 8 * H), labels: ["Workflow::Ready"] }];
  // planning.backlogCut hides the backlog (as if past its cap); onWrite runs during a write.
  const planning = {
    backlogCut: false,
    onWrite: async () => {},
    description: "Sprint notes by hand",
    // Tickets (by iid) the sprint shows as closed, on 28 Nov.
    closed: [] as number[],
    starts: {} as Record<string, string>,
    busy: false,
    groupLabels: [] as string[],
    /** Labels by iid, for the sprint's tickets. */
    labels: {} as Record<number, string[]>,
    closings: (
      _inSprint: boolean,
    ): { item: object; by: { username: string; name: string; avatarUrl: null } | null }[] => [],
  };
  // Open tickets by assignee across the group (#273): one waiting outside any sprint and quiet
  // for 11 days, one waiting in Sprint 2 and changed 2 days ago, one in progress.
  const assignedTickets = [
    {
      ...ticket(8, ["sam"], 8 * H),
      labels: ["Status::Waiting"],
      dueDate: "2026-11-03",
      updatedAt: "2026-11-12T10:00:00.000Z",
      milestone: null,
    },
    {
      ...ticket(10, ["sam"], 0),
      labels: ["waiting"],
      updatedAt: "2026-11-21T10:00:00.000Z",
      milestone: { id: sprint2.id, title: sprint2.title },
    },
    {
      ...ticket(1, ["sam"], 16 * H, 4 * H),
      labels: ["doing"],
      updatedAt: "2026-11-01T10:00:00.000Z",
      milestone: { id: sprint2.id, title: sprint2.title },
    },
  ];
  const source = {
    assigned: async (_s: Session, _g: string, username: string) => ({
      items: assignedTickets.filter((t) => t.assignees.some((x) => x.username === username)),
      truncated: false,
    }),
    milestones: async () => [...milestones],
    backlog: async () => ({
      items: planning.backlogCut ? [] : backlog.map((b) => ({ ...b })),
      truncated: planning.backlogCut,
    }),
    groupLabels: async () => planning.groupLabels,
    unexplainedClosings: async (_s: Session, _g: string, where: object) => ({
      found: planning.closings("milestoneTitle" in where),
      truncated: false,
    }),
    // Issues' start dates (#355), by ref; one that isn't set is null, "?" one unreadable.
    startDates: async (_s: Session, refs: string[]) =>
      new Map(
        refs.filter((r) => planning.starts[r] !== "?").map((r) => [r, planning.starts[r] ?? null]),
      ),
    workItemsByRef: async (_s: Session, refs: string[]) =>
      backlog.filter((b) => refs.includes(b.ref)).map((b) => ({ ...b })),
    setMilestoneDescription: async (_s: Session, _m: unknown, update: (d: string) => string) => {
      planning.description = update(planning.description);
    },
    updateWorkItem: async (_s: Session, id: string, change: unknown) => {
      if (id.endsWith("/2")) throw new Error("GitLab refused it");
      if (planning.busy) throw new GitLabError("GitLab GraphQL returned 503", 503);
      await planning.onWrite();
      writes.push({ id, change });
    },
    // Labels by name (#335), recorded under the ticket's ref.
    changeLabels: async (_s: Session, ref: string, change: unknown) => {
      writes.push({ id: ref, change: { labels: change } });
    },
    sprint: async (_s: Session, group: string, milestoneId?: string) =>
      // Sprint 1 (added by some tests) left core#9 open.
      milestoneId === "gid://gitlab/Milestone/0"
        ? {
            group,
            milestone: { ...sprint2, id: milestoneId, title: "Sprint 1" },
            items: [ticket(9, ["alex"], 8 * H)],
            truncated: false,
          }
        : {
            group,
            // As the milestone is now, if a test changed it.
            milestone: milestones.find((m) => m.id === sprint2.id) ?? sprint2,
            items: [
              {
                ...ticket(1, ["sam"], 16 * H, 4 * H),
                startDate: "2026-11-17",
                dueDate: "2026-11-27",
              },
              ticket(2, ["sam", "jordan"], 8 * H),
              ticket(3, ["contractor"], 8 * H),
            ]
              .map((i) => ({ ...i, labels: planning.labels[i.iid] ?? i.labels }))
              .map((i) =>
                planning.closed.includes(i.iid)
                  ? { ...i, state: "closed" as const, closedAt: "2026-11-28T10:00:00.000Z" }
                  : i,
              ),
            truncated: false,
          },
  } as unknown as GitLabSprintSource;
  const sprints = new SprintService(
    source,
    new MemoryGitLabCache(),
    sessions,
    undefined,
    () => new Date(clock.t),
  );
  const app = createApp({
    ...(opts.llm && { llm: opts.llm }),
    ...(opts.objects && { objects: opts.objects, attachmentMaxMb: 25 }),
    // Restricted unless a test asks: the refusals are what most tests check.
    llmAllowPrivate: opts.llmAllowPrivate ?? false,
    version: "1",
    gitlabUrl: GITLAB,
    now: () => new Date("2026-11-23T09:00:00Z"),
    gitlab: client,
    sprints,
    retros: { store: retroStore, bus: new MemoryRetroBus() },
    push: pushSender,
    availability: { directory, store, fetchIcs, postWebhook, slack, secrets, push: pushSender },
    auth: {
      oauth,
      sessions,
      sealer: new Sealer("team-test-secret-long-enough-1234567"),
      publicUrl: "http://x",
      cookieSecure: false,
      sessionTtlDays: 30,
      tokens: new MemoryTokenStore(),
    },
  });
  const as = (who: Who) => {
    const headers = { cookie: `or_session=sid-${who}`, "content-type": "application/json" };
    return {
      get: (path: string) => app.request(path, { headers }),
      send: (method: string, path: string, body?: unknown) =>
        app.request(path, {
          method,
          headers,
          ...(body !== undefined && { body: JSON.stringify(body) }),
        }),
    };
  };
  // Posting updates written ahead on their day (#214), as the worker does.
  const standups = standupService({
    availability: { directory, store, fetchIcs, postWebhook, slack, secrets, push: pushSender },
    sprints,
    gitlab: client,
    gitlabUrl: GITLAB,
    drafts: new MemoryDraftStore(),
  });
  // Most tests post updates without picking tickets: the rule (#491) is on only where a test
  // asks for it, as teams have it by default.
  if (!opts.requireTickets) {
    await store.setSettings(gl.state.myTeamId, { standup: { requireTickets: false } }, 0);
  }
  return {
    gl,
    store,
    sessions,
    standups,
    clock,
    as,
    app,
    feeds,
    milestones,
    chat,
    slackCalls,
    writes,
    planning,
    backlog,
    pushed,
    pushSender,
    retroStore,
  };
}

const RANGE = "group=my-team&from=2026-11-16&to=2026-11-29";
const exam = (gitlabUserId: number, over: Record<string, unknown> = {}) => ({
  gitlabUserId,
  kind: "exam",
  startDate: "2026-11-18",
  endDate: "2026-11-18",
  ...over,
});

describe("availability API", () => {
  it("leaves out accounts the team says aren't people; they still use OpenRituals (#132)", async () => {
    const { as } = await setup();
    const people = async (who: Who) =>
      (await (await as(who).get(`/api/v1/availability?${RANGE}`)).json()).people.map(
        (p: { username: string }) => p.username,
      );
    expect(
      (
        await as("sam").send("PATCH", "/api/v1/team-settings?group=my-team", {
          members: { notPeople: ["alex"] },
        })
      ).status,
    ).toBe(403); // leads only
    const set = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      members: { notPeople: ["Alex"] },
    });
    expect(set.status).toBe(200);
    expect((await set.json()).settings.members.notPeople).toEqual(["Alex"]);
    // Leads choose from the group's accounts (#68): the one left out is still listed, marked.
    const listed = (
      await (await as("jordan").get("/api/v1/team-settings/accounts?group=my-team")).json()
    ).accounts as { username: string; notPerson: boolean }[];
    // Everyone in the team can see it (#298); only leads change it.
    expect((await as("sam").get("/api/v1/team-settings/accounts?group=my-team")).status).toBe(200);
    expect(listed.find((a) => a.username === "alex")).toMatchObject({ notPerson: true });
    expect(listed.find((a) => a.username === "sam")).toMatchObject({ notPerson: false });
    // At once, for everyone (cached teams are dropped), any case.
    expect(await people("jordan")).toEqual(["jordan", "sam"]);
    expect(await people("sam")).toEqual(["jordan", "sam"]);
    // Alex isn't locked out of the team.
    const alex = await as("alex").get(`/api/v1/availability?${RANGE}`);
    expect(alex.status).toBe(200);
    expect((await alex.json()).me).toMatchObject({ lead: false });
    // Bad or repeated usernames are refused.
    for (const bad of [["not a name"], ["sam", "SAM"]]) {
      expect(
        (
          await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
            members: { notPeople: bad },
          })
        ).status,
      ).toBe(400);
    }
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      members: { notPeople: [] },
    });
    expect(await people("sam")).toEqual(["alex", "jordan", "sam"]);
  });

  it("says whether a team has been set up yet (#299)", async () => {
    // (Saving a setting setup covers also sets it up: see readTeamSettings' tests.)
    const { as } = await setup({ requireTickets: true });
    const read = async (who: Who) =>
      (await (await as(who).get("/api/v1/team-settings?group=my-team")).json()) as {
        configured: boolean;
        editable: boolean;
      };
    // On the defaults: a lead is offered setup, others see it isn't set up.
    expect(await read("jordan")).toMatchObject({ configured: false, editable: true });
    expect(await read("sam")).toMatchObject({ configured: false, editable: false });
    // A session agenda saved from a sprint session doesn't set the team up.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      session: { agenda: [{ id: "review", title: "Review", minutes: 30, steps: [] }] },
    });
    expect((await read("jordan")).configured).toBe(false);
    // Finishing setup does, even with every step skipped; only leads.
    expect(
      (
        await as("sam").send("PATCH", "/api/v1/team-settings?group=my-team", {
          setup: { done: true },
        })
      ).status,
    ).toBe(403);
    const done = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      setup: { done: true },
    });
    expect((await done.json()).configured).toBe(true);
    expect((await read("sam")).configured).toBe(true);
  });

  it("gives people roles from GitLab or as a lead sets them; stakeholders leave the team (#298)", async () => {
    const { as } = await setup();
    const accounts = async () =>
      (await (await as("jordan").get("/api/v1/team-settings/accounts?group=my-team")).json())
        .accounts as {
        username: string;
        roles: string[];
        rolesFrom: string;
        gitlabRole: string;
        defaultRoles: string[];
      }[];
    const people = async () =>
      (await (await as("jordan").get(`/api/v1/availability?${RANGE}`)).json()).people.map(
        (p: { username: string }) => p.username,
      );
    // From GitLab: a Maintainer leads (product owner and facilitator); Developers develop.
    const before = await accounts();
    expect(before.find((a) => a.username === "jordan")).toMatchObject({
      roles: ["product_owner", "facilitator"],
      rolesFrom: "gitlab",
      gitlabRole: "Maintainer",
    });
    expect(before.find((a) => a.username === "sam")).toMatchObject({
      roles: ["developer"],
      gitlabRole: "Developer",
    });
    // Only leads set roles; Alex made a stakeholder leaves the team's people, still a member.
    const patch = (who: Who, roles: Record<string, string[]>) =>
      as(who).send("PATCH", "/api/v1/team-settings?group=my-team", { members: { roles } });
    expect((await patch("sam", { alex: ["stakeholder"] })).status).toBe(403);
    expect(
      (await patch("jordan", { alex: ["stakeholder"], sam: ["developer", "facilitator"] })).status,
    ).toBe(200);
    const after = await accounts();
    expect(after.find((a) => a.username === "alex")).toMatchObject({
      roles: ["stakeholder"],
      rolesFrom: "team",
      defaultRoles: ["developer"],
    });
    expect(after.find((a) => a.username === "sam")?.roles).toEqual(["facilitator", "developer"]);
    expect(await people()).toEqual(["jordan", "sam"]);
    expect((await as("alex").get(`/api/v1/availability?${RANGE}`)).status).toBe(200);
    // A role that isn't one is refused.
    expect((await patch("jordan", { sam: ["boss"] })).status).toBe(400);
    // A change names only the people it changes: another's stand; [] goes back to GitLab's.
    expect((await patch("jordan", { Sam: [] })).status).toBe(200);
    const merged = await accounts();
    expect(merged.find((a) => a.username === "sam")).toMatchObject({
      roles: ["developer"],
      rolesFrom: "gitlab",
    });
    expect(merged.find((a) => a.username === "alex")?.roles).toEqual(["stakeholder"]);
    // A stakeholder with tickets (Sam has two) isn't listed in capacity as an outside assignee,
    // and their tickets still count.
    await patch("jordan", { sam: ["stakeholder"] });
    const cap = await (
      await as("jordan").get(
        "/api/v1/capacity?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23",
      )
    ).json();
    expect(cap.people.map((p: { username: string }) => p.username)).not.toContain("sam");
    expect(cap.totals.items).toBe(3);
  });

  it("lists the group's people with default patterns, leaving out bots and blocked users", async () => {
    const { as } = await setup();
    const res = await as("sam").get(`/api/v1/availability?${RANGE}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.group).toEqual({ id: 5, path: "my-team", name: "My Team" });
    expect(body.me).toEqual({ gitlabUserId: 3, lead: false });
    expect(body.people.map((p: { username: string }) => p.username)).toEqual([
      "alex",
      "jordan",
      "sam",
    ]);
    // Jordan is listed twice by GitLab; the higher role wins.
    expect(body.people[1]).toMatchObject({ lead: true, pattern: [1, 1, 1, 1, 1, 0, 0] });
    expect(body.people[0]).toMatchObject({ lead: false, patternSet: false });
    expect(body.timeOff).toEqual([]);
  });

  it("lets anyone add their own time off, and returns it in range", async () => {
    const { as } = await setup();
    const created = await as("sam").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(3, { portion: "am", reachable: true, note: "Maths paper" }),
    );
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      gitlabUserId: 3,
      kind: "exam",
      portion: "am",
      reachable: true,
      note: "Maths paper",
      createdBy: 3,
    });
    const list = await (await as("alex").get(`/api/v1/availability?${RANGE}`)).json();
    expect(list.timeOff).toHaveLength(1);
    const outside = await (
      await as("alex").get("/api/v1/availability?group=my-team&from=2026-12-01&to=2026-12-05")
    ).json();
    expect(outside.timeOff).toHaveLength(0);
  });

  it("only lets leads add, change or remove other people's time off", async () => {
    const { as } = await setup();
    const denied = await as("sam").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(2),
    );
    expect(denied.status).toBe(403);
    expect((await denied.json()).error).toBe("forbidden");

    const byLead = await as("jordan").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(2),
    );
    expect(byLead.status).toBe(201);
    const { id } = await byLead.json();

    const samEdits = await as("sam").send(
      "PUT",
      `/api/v1/availability/time-off/${id}?group=my-team`,
      exam(2, { kind: "leave" }),
    );
    expect(samEdits.status).toBe(403);
    const samDeletes = await as("sam").send(
      "DELETE",
      `/api/v1/availability/time-off/${id}?group=my-team`,
    );
    expect(samDeletes.status).toBe(403);

    // Alex can manage the entry a lead added for them.
    const alexEdits = await as("alex").send(
      "PUT",
      `/api/v1/availability/time-off/${id}?group=my-team`,
      exam(2, { kind: "leave", endDate: "2026-11-20" }),
    );
    expect(alexEdits.status).toBe(200);
    expect(await alexEdits.json()).toMatchObject({ kind: "leave", createdBy: 4 });

    // But can't hand it over to someone else.
    const moved = await as("alex").send(
      "PUT",
      `/api/v1/availability/time-off/${id}?group=my-team`,
      exam(3),
    );
    expect(moved.status).toBe(403);

    expect(
      (await as("alex").send("DELETE", `/api/v1/availability/time-off/${id}?group=my-team`)).status,
    ).toBe(204);
    expect(
      (await as("alex").send("DELETE", `/api/v1/availability/time-off/${id}?group=my-team`)).status,
    ).toBe(404);
  });

  it("refuses people outside the group, and entries for non-members", async () => {
    const { as } = await setup();
    const outsider = await as("outsider").get(`/api/v1/availability?${RANGE}`);
    expect(outsider.status).toBe(403);
    expect((await outsider.json()).error).toBe("not_a_member");

    const forStranger = await as("jordan").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(9),
    );
    expect(forStranger.status).toBe(404);
    expect(
      (await as("sam").get("/api/v1/availability?group=nope&from=2026-11-16&to=2026-11-17")).status,
    ).toBe(404);
  });

  it("sets working patterns for yourself, or for others as a lead", async () => {
    const { as } = await setup();
    const parttime = { days: [1, 1, 1, 0.5, 0, 0, 0] };
    expect(
      (await as("sam").send("PUT", "/api/v1/availability/patterns/3?group=my-team", parttime))
        .status,
    ).toBe(200);
    expect(
      (await as("sam").send("PUT", "/api/v1/availability/patterns/2?group=my-team", parttime))
        .status,
    ).toBe(403);
    expect(
      (await as("jordan").send("PUT", "/api/v1/availability/patterns/2?group=my-team", parttime))
        .status,
    ).toBe(200);
    const body = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    const sam = body.people.find((p: { username: string }) => p.username === "sam");
    expect(sam).toMatchObject({ pattern: parttime.days, patternSet: true });

    const bad = await as("sam").send("PUT", "/api/v1/availability/patterns/3?group=my-team", {
      days: [1, 1, 1, 1, 0.7, 0, 0],
    });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("invalid_request");
  });

  it("sets a pattern from a date, so past sprints keep theirs (#315)", async () => {
    const { as } = await setup();
    const capacity = async () =>
      (
        await (
          await as("jordan").get(
            "/api/v1/capacity?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23",
          )
        ).json()
      ).people.find((p: { username: string }) => p.username === "sam") as {
        usualDays: number;
      };
    const put = (body: object) =>
      as("sam").send("PUT", "/api/v1/availability/patterns/3?group=my-team", body);
    // Sprint 2 (16–27 Nov) at Mon–Fri: 10 days.
    expect((await capacity()).usualDays).toBe(10);
    // The first pattern applies from the start, whatever date it's given.
    const first = await put({ days: [1, 1, 1, 1, 1, 0, 0], from: "2026-12-08" });
    expect((await first.json()).changes).toEqual([{ from: null, days: [1, 1, 1, 1, 1, 0, 0] }]);
    // Three days a week from the next sprint: Sprint 2 keeps its ten.
    const next = await put({ days: [1, 1, 1, 0, 0, 0, 0], from: "2026-12-08" });
    expect(next.status).toBe(200);
    expect((await next.json()).changes).toEqual([
      { from: null, days: [1, 1, 1, 1, 1, 0, 0] },
      { from: "2026-12-08", days: [1, 1, 1, 0, 0, 0, 0] },
    ]);
    expect((await capacity()).usualDays).toBe(10);
    // From the middle of the sprint: its second week counts at three days.
    await put({ days: [1, 1, 1, 0, 0, 0, 0], from: "2026-11-23" });
    expect((await capacity()).usualDays).toBe(8);
    // Availability lists them, the pattern being the range's first day's.
    const body = await (
      await as("sam").get("/api/v1/availability?group=my-team&from=2026-11-16&to=2026-11-29")
    ).json();
    expect(body.people.find((p: { username: string }) => p.username === "sam")).toMatchObject({
      pattern: [1, 1, 1, 1, 1, 0, 0],
      changes: [
        { from: null, days: [1, 1, 1, 1, 1, 0, 0] },
        { from: "2026-11-23", days: [1, 1, 1, 0, 0, 0, 0] },
      ],
    });
    // Without a date: from the start, past sprints too.
    await put({ days: [1, 1, 1, 0, 0, 0, 0] });
    expect((await capacity()).usualDays).toBe(6);
    // A bad date is refused.
    expect((await put({ days: [1, 1, 1, 0, 0, 0, 0], from: "8 Dec" })).status).toBe(400);
  });

  it("validates input with the standard error body", async () => {
    const { as } = await setup();
    const reversed = await as("sam").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(3, { endDate: "2026-11-01" }),
    );
    expect(reversed.status).toBe(400);
    expect(await reversed.json()).toMatchObject({
      error: "invalid_request",
      message: expect.stringContaining("end date"),
    });
    expect(
      (await as("sam").get("/api/v1/availability?group=my-team&from=2026-11-16&to=2026-11-01"))
        .status,
    ).toBe(400);
    expect(
      (await as("sam").get("/api/v1/availability?group=my-team&from=2026-01-01&to=2026-12-31"))
        .status,
    ).toBe(400);
  });

  it("needs a signed-in person", async () => {
    const { app } = await setup();
    expect((await app.request(`/api/v1/availability?${RANGE}`)).status).toBe(401);
  });

  it("caches membership briefly, then asks GitLab again", async () => {
    const { as, gl, clock } = await setup();
    await as("sam").get(`/api/v1/availability?${RANGE}`);
    const after = gl.state.calls;
    await as("sam").get(`/api/v1/availability?${RANGE}`);
    expect(gl.state.calls).toBe(after);
    clock.t += 61_000;
    await as("sam").get(`/api/v1/availability?${RANGE}`);
    expect(gl.state.calls).toBeGreaterThan(after);
  });

  it("keeps calendars apart between organisations, so a group owner elsewhere can't edit them", async () => {
    const { as } = await setup();
    const real = await as("sam").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(3),
    );
    const { id } = await real.json();

    // Mallory owns her own group and added Sam to it, so she is a "lead" there…
    const mallory = await (
      await as("mallory").get(
        "/api/v1/availability?group=mallory-grp&from=2026-11-16&to=2026-11-29",
      )
    ).json();
    // …but she sees none of Sam's real time off,
    expect(mallory.timeOff).toEqual([]);
    // can't delete it,
    expect(
      (await as("mallory").send("DELETE", `/api/v1/availability/time-off/${id}?group=mallory-grp`))
        .status,
    ).toBe(404);
    // and what she sets for Sam stays in her group.
    await as("mallory").send("PUT", "/api/v1/availability/patterns/3?group=mallory-grp", {
      days: [0, 0, 0, 0, 0, 0, 0],
    });
    await as("mallory").send(
      "POST",
      "/api/v1/availability/time-off?group=mallory-grp",
      exam(3, { kind: "leave" }),
    );
    const mine = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    const sam = mine.people.find((p: { username: string }) => p.username === "sam");
    expect(sam.patternSet).toBe(false);
    expect(mine.timeOff.map((t: { kind: string }) => t.kind)).toEqual(["exam"]);
  });

  it("shares one calendar across teams of the same organisation", async () => {
    const { as } = await setup();
    await as("alex").send("POST", "/api/v1/availability/time-off?group=my-team", exam(2));
    const other = await (
      await as("alex").get(
        "/api/v1/availability?group=my-team%2Fother&from=2026-11-16&to=2026-11-29",
      )
    ).json();
    expect(other.timeOff).toHaveLength(1);
  });

  it("answers the same for a missing entry and one outside your team", async () => {
    const { as } = await setup();
    const { id } = await (
      await as("sam").send("POST", "/api/v1/availability/time-off?group=my-team", exam(3))
    ).json();
    // Jordan leads the sibling team, where Sam isn't a member.
    const hidden = await as("jordan").send(
      "DELETE",
      `/api/v1/availability/time-off/${id}?group=my-team%2Fother`,
    );
    const missing = await as("jordan").send(
      "DELETE",
      "/api/v1/availability/time-off/00000000-0000-0000-0000-000000000000?group=my-team%2Fother",
    );
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toEqual(await missing.json());
  });

  it("checks roles afresh before a write", async () => {
    const { as, gl } = await setup();
    await as("jordan").get(`/api/v1/availability?${RANGE}`); // cached as a lead
    gl.state.jordanLevel = 30; // demoted in GitLab
    const res = await as("jordan").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(2),
    );
    expect(res.status).toBe(403);
  });

  it("refuses groups larger than it reads, instead of dropping members", async () => {
    const { as, gl } = await setup();
    gl.state.hugeGroup = true;
    const res = await as("sam").get(`/api/v1/availability?${RANGE}`);
    expect(res.status).toBe(502);
    expect((await res.json()).message).toMatch(/more than 5000 members/);
  });

  it("reports GitLab outages as 502 and storage failures as 503", async () => {
    const { as, gl, store } = await setup();
    gl.state.down = true;
    expect((await as("sam").get(`/api/v1/availability?${RANGE}`)).status).toBe(502);
    gl.state.down = false;
    store.timeOff = async () => {
      throw new Error("connection refused");
    };
    const res = await as("sam").get(`/api/v1/availability?${RANGE}`);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("database_unavailable");
  });
});

const ics = (...events: [string, string][]) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...events.flatMap(([date, name]) => [
      "BEGIN:VEVENT",
      `DTSTART;VALUE=DATE:${date.replaceAll("-", "")}`,
      `SUMMARY:${name}`,
      "END:VEVENT",
    ]),
    "END:VCALENDAR",
  ].join("\r\n");

const FEED = "https://holidays.example.com/public.ics";

describe("availability across group renames (#55)", () => {
  it("keeps a subgroup's data apart until its organisation is known, then merges it", async () => {
    const { as, gl, clock } = await setup();
    gl.state.parentHidden = true;
    await as("alex").send("POST", "/api/v1/availability/time-off?group=my-team%2Fother", exam(2));
    const other = "/api/v1/availability?group=my-team%2Fother&from=2026-11-16&to=2026-11-29";
    expect((await (await as("alex").get(other)).json()).timeOff).toHaveLength(1);
    // Not yet known to be part of my-team, so my-team doesn't see it.
    expect((await (await as("alex").get(`/api/v1/availability?${RANGE}`)).json()).timeOff).toEqual(
      [],
    );
    // Someone who can see my-team opens the subgroup: it joins the organisation's calendar.
    gl.state.parentHidden = false;
    clock.t += 120_000;
    expect((await (await as("jordan").get(other)).json()).timeOff).toHaveLength(1);
    expect(
      (await (await as("alex").get(`/api/v1/availability?${RANGE}`)).json()).timeOff,
    ).toHaveLength(1);
    // From now on, people who can't see my-team share it too.
    gl.state.parentHidden = true;
    clock.t += 120_000;
    expect((await (await as("alex").get(other)).json()).timeOff).toHaveLength(1);
  });

  it("follows the renamed group, and gives a new group at the old path nothing", async () => {
    const { as, gl, clock } = await setup();
    const res = await as("sam").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(3),
    );
    expect(res.status).toBe(201);
    // my-team (ID 5) becomes my-team-renamed; Mallory creates a new my-team (ID 99), adds Sam.
    gl.state.myTeamId = 99;
    clock.t += 120_000;
    const squat = await (await as("mallory").get(`/api/v1/availability?${RANGE}`)).json();
    expect(squat.timeOff).toEqual([]);
    const sam = PEOPLE.sam.id;
    expect(
      (await as("mallory").send("POST", "/api/v1/availability/time-off?group=my-team", exam(sam)))
        .status,
    ).toBe(201);
    // The real team finds its data under the new path, without Mallory's entry.
    const real = await (
      await as("jordan").get(
        "/api/v1/availability?group=my-team-renamed&from=2026-11-16&to=2026-11-29",
      )
    ).json();
    expect(real.timeOff).toHaveLength(1);
    expect(real.timeOff[0].createdBy).toBe(sam);
    // And Mallory's group still sees only its own.
    const again = await (await as("mallory").get(`/api/v1/availability?${RANGE}`)).json();
    expect(again.timeOff.map((t: { createdBy: number }) => t.createdBy)).toEqual([
      PEOPLE.mallory.id,
    ]);
  });
});

describe("holiday calendars", () => {
  it("lets a lead import from a file, and takes holidays off everyone's days", async () => {
    const { as } = await setup();
    const res = await as("jordan").send(
      "POST",
      "/api/v1/availability/holiday-calendars?group=my-team",
      {
        name: "Public holidays",
        ics: ics(["2026-11-18", "Founders' Day"], ["2027-01-01", "New Year's Day"]),
      },
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.calendar).toMatchObject({
      name: "Public holidays",
      group: "my-team",
      url: null,
      holidays: 2,
      firstDate: "2026-11-18",
      lastDate: "2027-01-01",
      editable: true,
    });
    expect(body.skipped).toEqual({ recurring: 0, invalid: 0 });

    const view = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(view.holidays).toEqual([
      { date: "2026-11-18", name: "Founders' Day", off: "all", calendarId: body.calendar.id },
    ]);
  });

  it("lets a lead add holidays by hand, whole or half (#599)", async () => {
    const { as } = await setup();
    const G = "group=my-team";
    const put = (who: Who, date: string, body: object) =>
      as(who).send("PUT", `/api/v1/availability/holidays/${date}?${G}`, body);
    const calendars = async (who: Who = "sam") =>
      (await (await as(who).get(`/api/v1/availability/holiday-calendars?${G}`)).json()).calendars;
    expect((await put("sam", "2026-11-25", { name: "Eve", off: "pm" })).status).toBe(403);
    expect((await put("jordan", "2026-11-25", { name: "Eve", off: "noon" })).status).toBe(400);
    expect((await put("jordan", "25 Nov", { name: "Eve", off: "pm" })).status).toBe(400);
    expect((await put("jordan", "2026-11-26", { name: "Big day", off: "all" })).status).toBe(204);
    expect((await put("jordan", "2026-11-25", { name: "Eve", off: "am" })).status).toBe(204);
    expect((await put("jordan", "2026-11-25", { name: "Eve", off: "pm" })).status).toBe(204); // changed
    expect(await calendars()).toMatchObject([
      {
        source: "hand",
        holidays: 2,
        editable: false,
        days: [
          { date: "2026-11-25", name: "Eve", off: "pm" },
          { date: "2026-11-26", name: "Big day", off: "all" },
        ],
      },
    ]);
    const [cal] = await calendars("jordan");
    expect(cal.editable).toBe(true);
    const refresh = await as("jordan").send(
      "POST",
      `/api/v1/availability/holiday-calendars/${cal.id}/refresh?${G}`,
    );
    expect(refresh.status).toBe(400);
    const avail = await (
      await as("sam").get(`/api/v1/availability?${G}&from=2026-11-25&to=2026-11-26`)
    ).json();
    expect(avail.holidays.map((h: { off: string }) => h.off)).toEqual(["pm", "all"]);
    // On the Calendar, in words.
    const events = (
      await (await as("sam").get(`/api/v1/calendar?${G}&from=2026-11-25&to=2026-11-26`)).json()
    ).events.filter((e: { kind: string }) => e.kind === "holiday");
    expect(events.map((e: { title: string }) => e.title)).toEqual([
      "Eve (afternoon off)",
      "Big day",
    ]);
    // Removed one by one, the calendar goes with its last.
    const remove = (who: Who, date: string) =>
      as(who).send("DELETE", `/api/v1/availability/holidays/${date}?${G}`);
    expect((await remove("sam", "2026-11-25")).status).toBe(403);
    expect((await remove("jordan", "2026-11-25")).status).toBe(204);
    expect((await calendars())[0].days).toHaveLength(1);
    await remove("jordan", "2026-11-26");
    expect(await calendars()).toEqual([]);
  });

  it("only lets leads import, refresh or remove calendars", async () => {
    const { as, feeds, gl } = await setup();
    feeds.set(FEED, ics(["2026-11-18", "Founders' Day"]));
    const path = "/api/v1/availability/holiday-calendars?group=my-team";
    expect((await as("sam").send("POST", path, { name: "x", url: FEED })).status).toBe(403);
    const created = await (await as("jordan").send("POST", path, { name: "x", url: FEED })).json();
    const id = created.calendar.id;
    const listed = await (await as("sam").get(path)).json();
    expect(listed.calendars).toHaveLength(1);
    // Feed addresses can hold a secret: only people who can change the calendar see them.
    expect(listed.calendars[0]).toMatchObject({ editable: false, source: "url", url: null });
    const forLead = await (await as("jordan").get(path)).json();
    expect(forLead.calendars[0]).toMatchObject({ editable: true, url: FEED });
    // Demoted a moment ago, still cached as a lead: the address is checked against GitLab.
    gl.state.jordanLevel = 30;
    const demoted = await (await as("jordan").get(path)).json();
    expect(demoted.calendars[0]).toMatchObject({ editable: false, url: null });
    gl.state.jordanLevel = 40;
    const one = `/api/v1/availability/holiday-calendars/${id}`;
    expect((await as("sam").send("POST", `${one}/refresh?group=my-team`)).status).toBe(403);
    expect((await as("sam").send("DELETE", `${one}?group=my-team`)).status).toBe(403);
    expect((await as("outsider").get(path)).status).toBe(403);
  });

  it("refreshes a calendar from its address, replacing its holidays", async () => {
    const { as, feeds } = await setup();
    feeds.set(FEED, ics(["2026-11-18", "Founders' Day"]));
    const path = "/api/v1/availability/holiday-calendars?group=my-team";
    const { calendar } = await (
      await as("jordan").send("POST", path, { name: "x", url: FEED })
    ).json();
    feeds.set(FEED, ics(["2026-11-19", "Moved Day"], ["2026-11-20", "Extra Day"]));
    const res = await as("jordan").send(
      "POST",
      `/api/v1/availability/holiday-calendars/${calendar.id}/refresh?group=my-team`,
    );
    expect(res.status).toBe(200);
    expect((await res.json()).calendar.holidays).toBe(2);
    const view = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(view.holidays.map((h: { date: string }) => h.date)).toEqual([
      "2026-11-19",
      "2026-11-20",
    ]);
  });

  it("applies a parent group's calendar to teams below it, but only the parent can change it", async () => {
    const { as } = await setup();
    const { calendar } = await (
      await as("jordan").send("POST", "/api/v1/availability/holiday-calendars?group=my-team", {
        name: "Organisation holidays",
        ics: ics(["2026-11-18", "Founders' Day"]),
      })
    ).json();
    // my-team/other sits below my-team: its availability shows the holiday.
    const view = await (
      await as("alex").get(
        "/api/v1/availability?group=my-team%2Fother&from=2026-11-16&to=2026-11-29",
      )
    ).json();
    expect(view.holidays).toHaveLength(1);
    const list = await (
      await as("jordan").get("/api/v1/availability/holiday-calendars?group=my-team%2Fother")
    ).json();
    expect(list.calendars[0]).toMatchObject({ group: "my-team", editable: false });
    // Jordan leads my-team/other too, but the calendar is changed from my-team.
    const del = await as("jordan").send(
      "DELETE",
      `/api/v1/availability/holiday-calendars/${calendar.id}?group=my-team%2Fother`,
    );
    expect(del.status).toBe(404);
  });

  it("doesn't let another organisation's calendar reach this one", async () => {
    const { as } = await setup();
    await as("mallory").send("POST", "/api/v1/availability/holiday-calendars?group=mallory-grp", {
      name: "Fake holidays",
      ics: ics(["2026-11-17", "Everyone off"]),
    });
    const view = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(view.holidays).toEqual([]);
  });

  it("removes a calendar and its holidays", async () => {
    const { as } = await setup();
    const { calendar } = await (
      await as("jordan").send("POST", "/api/v1/availability/holiday-calendars?group=my-team", {
        name: "x",
        ics: ics(["2026-11-18", "Founders' Day"]),
      })
    ).json();
    const one = `/api/v1/availability/holiday-calendars/${calendar.id}?group=my-team`;
    expect((await as("jordan").send("DELETE", one)).status).toBe(204);
    expect((await as("jordan").send("DELETE", one)).status).toBe(404);
    const view = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(view.holidays).toEqual([]);
  });

  it("explains files and addresses it can't use", async () => {
    const { as } = await setup();
    const path = "/api/v1/availability/holiday-calendars?group=my-team";
    const notIcs = await as("jordan").send("POST", path, { name: "x", ics: "hello" });
    expect(notIcs.status).toBe(422);
    expect((await notIcs.json()).error).toBe("invalid_calendar");
    const empty = await as("jordan").send("POST", path, { name: "x", ics: ics() });
    expect(empty.status).toBe(422);
    const missing = await as("jordan").send("POST", path, { name: "x", url: FEED });
    expect(missing.status).toBe(422);
    expect((await missing.json()).message).toContain("404");
    const http = await as("jordan").send("POST", path, {
      name: "x",
      url: "http://example.com/a.ics",
    });
    expect(http.status).toBe(400);
  });

  it("can't refresh an uploaded file", async () => {
    const { as } = await setup();
    const { calendar } = await (
      await as("jordan").send("POST", "/api/v1/availability/holiday-calendars?group=my-team", {
        name: "x",
        ics: ics(["2026-11-18", "Founders' Day"]),
      })
    ).json();
    const res = await as("jordan").send(
      "POST",
      `/api/v1/availability/holiday-calendars/${calendar.id}/refresh?group=my-team`,
    );
    expect(res.status).toBe(400);
  });

  it("follows a group rename, and gives a new group at the old path nothing", async () => {
    const { as, gl, clock } = await setup();
    await as("jordan").send("POST", "/api/v1/availability/holiday-calendars?group=my-team", {
      name: "Public holidays",
      ics: ics(["2026-11-18", "Founders' Day"]),
    });
    // my-team (ID 5) is renamed, and someone creates a new my-team (ID 99) with Mallory as Owner.
    gl.state.myTeamId = 99;
    clock.t += 120_000;
    const squat = await (await as("mallory").get(`/api/v1/availability?${RANGE}`)).json();
    expect(squat.holidays).toEqual([]);
    const squatList = await (
      await as("mallory").get("/api/v1/availability/holiday-calendars?group=my-team")
    ).json();
    expect(squatList.calendars).toEqual([]);
    // Opening the renamed group finds its calendar again, still editable by its lead.
    const renamed = await (
      await as("jordan").get("/api/v1/availability/holiday-calendars?group=my-team-renamed")
    ).json();
    expect(renamed.calendars[0]).toMatchObject({ group: "my-team-renamed", editable: true });
    const view = await (
      await as("sam").get(
        "/api/v1/availability?group=my-team-renamed&from=2026-11-16&to=2026-11-29",
      )
    ).json();
    expect(view.holidays).toHaveLength(1);
  });
});

describe("capacity API", () => {
  const url = (extra = "") =>
    `/api/v1/capacity?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1${extra}`;

  it("puts available days against estimated and spent work, per person", async () => {
    const { as } = await setup();
    await as("sam").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(3),
      startDate: "2026-11-18",
      endDate: "2026-11-20",
    });
    await as("jordan").send("POST", "/api/v1/availability/holiday-calendars?group=my-team", {
      name: "Public holidays",
      ics: ics(["2026-11-26", "Founders' Day"]),
    });
    const res = await as("alex").get(url("&today=2026-11-23"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      range: { from: "2026-11-16", to: "2026-11-27" },
      today: "2026-11-23",
      hoursPerDay: 8,
      truncated: false,
    });
    const by = Object.fromEntries(body.people.map((p: { username: string }) => [p.username, p]));
    // Sam: 10 days, less 3 days' exams and the holiday; 4 left from Monday 23rd.
    expect(by.sam).toMatchObject({
      inGroup: true,
      usualDays: 10,
      availableDays: 6,
      daysLeft: 4,
      estimate: 20 * 3600,
      spent: 4 * 3600,
      remaining: 16 * 3600,
      items: 2,
    });
    expect(by.jordan).toMatchObject({ availableDays: 9, estimate: 4 * 3600 });
    expect(by.contractor).toMatchObject({ inGroup: false, availableDays: null });
    expect(body.totals).toMatchObject({ availableDays: 24, estimate: 32 * 3600, items: 3 });
  });

  it("needs a group member, signed in", async () => {
    const { as, app } = await setup();
    expect((await app.request(url())).status).toBe(401);
    expect((await as("outsider").get(url())).status).toBe(403);
  });
});

describe("health API", () => {
  const url = (extra = "") =>
    `/api/v1/health?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1${extra}`;

  it("reads the sprint as GitLab has it now when asked (#582)", async () => {
    const { as, clock, milestones } = await setup();
    const title = async (extra = "") =>
      (await (await as("sam").get(url(`&today=2026-11-23${extra}`))).json()).milestone.title;
    const before = await title();
    milestones[0] = { ...milestones[0], title: "Renamed" } as never;
    clock.t += 30_000;
    expect(await title()).toBe(before);
    expect(await title("&refresh=true")).toBe("Renamed");
  });

  it("computes RAG per person, team and ticket under the team's settings", async () => {
    const { as } = await setup();
    // Sam: ticket 1 has 1.5 days left, ticket 2 a share of 0.5; 5 days left from Monday 23rd.
    const res = await as("sam").get(url("&today=2026-11-23"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.rag).toMatchObject({ amberLoad: 1, redLoad: 1.5 });
    const sam = body.people.find((p: { username: string }) => p.username === "sam");
    expect(sam).toMatchObject({ level: "green", reasons: [], daysLeft: 5 });
    expect(body.team.level).toBe("green");

    // A lead tightens the load threshold: 2 days of work in 5 now counts as amber for Sam.
    const put = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      rag: { amberLoad: 0.3, redLoad: 3 },
    });
    expect(put.status).toBe(200);
    const after = await (await as("sam").get(url("&today=2026-11-23"))).json();
    const sam2 = after.people.find((p: { username: string }) => p.username === "sam");
    expect(sam2.level).toBe("amber");
    expect(sam2.reasons[0]).toMatchObject({ rule: "overloaded" });
  });

  it("sets each person's reported RAG against the computed one", async () => {
    const { as } = await setup();
    const report = (
      who: "sam" | "jordan",
      body: unknown,
      milestone = "gid%3A%2F%2Fgitlab%2FMilestone%2F1",
    ) => as(who).send("PUT", `/api/v1/health/report?group=my-team&milestone=${milestone}`, body);
    const saved = await report("sam", { level: "green", note: "On track" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ level: "green", note: "On track" });
    expect((await report("sam", { level: "purple" })).status).toBe(400);
    expect(
      (await report("sam", { level: "red" }, "gid%3A%2F%2Fgitlab%2FMilestone%2F999")).status,
    ).toBe(404);
    const body = await (await as("jordan").get(url("&today=2026-11-23"))).json();
    const by = Object.fromEntries(
      body.people.map((p: { username: string; reported: unknown }) => [p.username, p.reported]),
    );
    expect(by.sam).toMatchObject({ level: "green", note: "On track" });
    expect(by.jordan).toBeNull();
  });

  it("accepts a report for a milestone created after the list was cached", async () => {
    const { as, clock, milestones } = await setup();
    await as("sam").get("/api/v1/milestones?group=my-team");
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/3",
      title: "Sprint 3",
    } as never);
    clock.t += 30_000;
    const res = await as("sam").send(
      "PUT",
      "/api/v1/health/report?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F3",
      { level: "green" },
    );
    expect(res.status).toBe(200);
  });

  it("counts work still open after the sprint as overload", async () => {
    const { as } = await setup();
    // After the sprint ends nobody has days left, so any open work is overload.
    const body = await (await as("sam").get(url("&today=2026-12-01"))).json();
    expect(body.team.level).toBe("red");
    expect(body.team.reasons.map((r: { rule: string }) => r.rule)).toContain("overloaded");
  });

  it("lets only leads change settings, filling defaults and validating", async () => {
    const { as } = await setup();
    const path = "/api/v1/team-settings?group=my-team";
    const got = await (await as("sam").get(path)).json();
    expect(got).toMatchObject({ editable: false, settings: { rag: { amberOverdueTickets: 1 } } });
    expect((await as("sam").send("PATCH", path, { rag: { amberLoad: 1.2 } })).status).toBe(403);
    expect(
      (await as("jordan").send("PATCH", path, { rag: { amberLoad: 2, redLoad: 1 } })).status,
    ).toBe(400);
    await as("jordan").send("PATCH", path, { rag: { amberLoad: 0.5, redLoad: 3 } });
    // A later change to one field keeps the others as saved.
    const saved = await (
      await as("jordan").send("PATCH", path, { rag: { redBlocked: false } })
    ).json();
    expect(saved.settings.rag).toMatchObject({ redBlocked: false, amberLoad: 0.5, redLoad: 3 });
    // Checked against what's saved: amber 2 is fine now that red is 3.
    expect((await as("jordan").send("PATCH", path, { rag: { amberLoad: 2 } })).status).toBe(200);
    // Status lists too: changing one keeps the others as saved.
    await as("jordan").send("PATCH", path, { statusLabels: { in_progress: ["wip"] } });
    const one = await (
      await as("jordan").send("PATCH", path, { statusLabels: { blocked: ["on-hold"] } })
    ).json();
    expect(one.settings.statusLabels).toMatchObject({ in_progress: ["wip"], blocked: ["on-hold"] });
    expect(one.settings.rag).toMatchObject({ amberLoad: 2, redLoad: 3, redBlocked: false });
    // A label under two statuses, or a setting that no longer exists, is refused.
    expect(
      (await as("jordan").send("PATCH", path, { statusLabels: { done: ["WIP"] } })).status,
    ).toBe(400);
    expect((await as("jordan").send("PATCH", path, { rag: { blockedLabels: ["x"] } })).status).toBe(
      400,
    );
    expect((await (await as("jordan").get(path)).json()).editable).toBe(true);
    expect((await as("outsider").get(path)).status).toBe(403);
  });
});

describe("calendar API", () => {
  it("lists sprint dates, ticket dates, time off and holidays for a range", async () => {
    const { as } = await setup();
    await as("alex").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(2),
      note: "private",
    });
    const res = await as("sam").get("/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-11-30");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events.map((e: { kind: string; start: string }) => `${e.start} ${e.kind}`)).toEqual(
      [
        "2026-11-16 sprint",
        "2026-11-17 start",
        "2026-11-18 time_off",
        "2026-11-27 ritual",
        "2026-11-27 ritual",
        "2026-11-27 due",
      ],
    );
    expect(JSON.stringify(body)).not.toContain("private");
    const mine = await (
      await as("sam").get(
        "/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-11-30&person=alex",
      )
    ).json();
    // Sprints and rituals are the team's: they stay when one person is picked.
    expect(mine.events.map((e: { kind: string }) => e.kind)).toEqual([
      "sprint",
      "time_off",
      "ritual",
      "ritual",
    ]);
    expect(
      (await as("sam").get("/api/v1/calendar?group=my-team&from=2026-11-01&to=2027-01-31")).status,
    ).toBe(400);
  });

  it("serves a private .ics feed by token, without a sign-in cookie, until revoked", async () => {
    const { as, app } = await setup();
    const created = await as("sam").send("POST", "/api/v1/calendar/feeds?group=my-team", {
      kind: "me",
    });
    expect(created.status).toBe(201);
    const feed = await created.json();
    expect(feed.url).toMatch(/^http:\/\/x\/api\/v1\/calendar\/feed\/[A-Za-z0-9_-]+\.ics$/);
    const path = new URL(feed.url).pathname;

    const res = await app.request(path); // no cookie
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    const ics = await res.text();
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("SUMMARY:Due: Ticket 1 (sam)");
    expect(ics).toContain("X-WR-CALNAME:OpenRituals: Sam · My Team");
    // The team's rituals, linked to their pages (#361).
    expect(ics).toContain("SUMMARY:Retro: Sprint 2");
    expect(ics).toContain("SUMMARY:Sprint session: Sprint 2");
    expect(ics).toContain("URL:http://x/rituals/retro?group=my-team");

    // Listed (without the address), marked used, and revocable.
    const list = await (await as("sam").get("/api/v1/calendar/feeds?group=my-team")).json();
    expect(list.feeds).toHaveLength(1);
    expect(list.feeds[0].lastUsedAt).not.toBeNull();
    expect(JSON.stringify(list)).not.toContain(path.split("/").pop());
    expect(
      (await as("jordan").send("DELETE", `/api/v1/calendar/feeds/${feed.id}?group=my-team`)).status,
    ).toBe(404);
    expect(
      (await as("sam").send("DELETE", `/api/v1/calendar/feeds/${feed.id}?group=my-team`)).status,
    ).toBe(204);
    expect((await app.request(path)).status).toBe(404);
    expect(
      (await app.request("/api/v1/calendar/feed/not-a-real-token-at-all-0000.ics")).status,
    ).toBe(404);
  });

  it("lists retros, sessions and refinement meetings by the team's cadence (#361)", async () => {
    const { as } = await setup();
    const rituals = async (q = "") =>
      (
        await (
          await as("sam").get(`/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-12-31${q}`)
        ).json()
      ).events
        .filter((e: { kind: string }) => e.kind === "ritual")
        .map((e: { start: string; ritual: string; title: string; url: string | null }) => [
          e.start,
          e.ritual,
          e.title,
          e.url,
        ]);
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      cadence: { sessionDay: "first", retroDay: "first", refinementDay: "mid" },
    });
    const m = "gid%3A%2F%2Fgitlab%2FMilestone%2F1";
    // The middle of 16–27 Nov is Sat 21 Nov: the Friday before. Each links to its page, on its
    // sprint. The asker's today decides what is still to come.
    expect(await rituals("&today=2026-11-19")).toEqual([
      [
        "2026-11-20",
        "refinement",
        "Refinement meeting: Sprint 2",
        `http://x/rituals/refinement?group=my-team&milestone=${m}`,
      ],
      [
        "2026-11-30",
        "retro",
        "Retro: Sprint 2",
        `http://x/rituals/retro?group=my-team&milestone=${m}`,
      ],
      [
        "2026-11-30",
        "session",
        "Sprint session: Sprint 2",
        `http://x/rituals?group=my-team&milestone=${m}`,
      ],
    ]);
    // Without one, the team's today (23 Nov here): that refinement meeting has passed, and
    // nothing records that it took place.
    expect((await rituals()).map((r: string[]) => r[1])).toEqual(["retro", "session"]);
    // A lead moves the session to 1 Dec at 07:00 in Singapore (still 30 Nov in UTC). The team
    // has no time zone, so the asker's decides, as on Today; the same-day retro moves with it.
    await as("jordan").send("PATCH", `/api/v1/sessions?group=my-team&milestone=${m}`, {
      scheduledAt: "2026-11-30T23:00:00.000Z",
    });
    expect(
      (await rituals("&today=2026-11-23&timeZone=Asia%2FSingapore")).map(
        (r: string[]) => `${r[0]} ${r[1]}`,
      ),
    ).toEqual(["2026-12-01 retro", "2026-12-01 session"]);
    // Once the sprint's retro is open, its link opens that retro.
    const retro = (
      await (
        await as("jordan").send("POST", "/api/v1/retros?group=my-team", {
          milestone: "gid://gitlab/Milestone/1",
        })
      ).json()
    ).retro as { id: string };
    expect((await rituals()).find((r: string[]) => r[1] === "retro")?.[3]).toBe(
      `http://x/rituals/retro?group=my-team&retro=${retro.id}`,
    );
    // The session is run today (23 Nov) and stopped: it stays on the day it was held, though
    // the timer is cleared and the scheduled day is later.
    const session = `/api/v1/sessions?group=my-team&milestone=${m}`;
    await as("jordan").send("PATCH", session, { current: 0, notes: "Ran it" });
    await as("jordan").send("PATCH", session, { current: -1 });
    expect(
      (await rituals("&today=2026-11-24")).find((r: string[]) => r[1] === "session")?.[0],
    ).toBe("2026-11-23");
  });

  it("lets members add team events, and only their author or a lead change them (#111)", async () => {
    const { as, app } = await setup();
    const base = "/api/v1/calendar/events?group=my-team";
    const release = { title: "Release 2.4", startDate: "2026-11-20", endDate: "2026-11-20" };

    // Any member adds one; outsiders can't.
    const created = await as("sam").send("POST", base, { ...release, note: "Freeze at noon" });
    expect(created.status).toBe(201);
    const ev = await created.json();
    expect(ev).toMatchObject({
      title: "Release 2.4",
      note: "Freeze at noon",
      createdBy: { gitlabUserId: 3, name: "Sam" },
      editable: true,
    });
    expect((await as("outsider").send("POST", base, release)).status).toBe(403);

    // Validation: no title, end before start, longer than a month.
    expect((await as("sam").send("POST", base, { ...release, title: " " })).status).toBe(400);
    expect((await as("sam").send("POST", base, { ...release, endDate: "2026-11-19" })).status).toBe(
      400,
    );
    expect((await as("sam").send("POST", base, { ...release, endDate: "2026-12-25" })).status).toBe(
      400,
    );
    // A date Postgres can't hold is a 400, not a storage failure.
    expect(
      (await as("sam").send("POST", base, { ...release, startDate: "0000-01-01" })).status,
    ).toBe(400);

    // On the calendar for everyone, with the note and who may change it; also in a person's view.
    const cal = "/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-11-30";
    const forAlex = await (await as("alex").get(cal)).json();
    expect(
      forAlex.events.some(
        (e: { kind: string; title: string }) => e.kind === "event" && e.title === "Release 2.4",
      ),
    ).toBe(true);
    expect(forAlex.teamEvents).toEqual([expect.objectContaining({ id: ev.id, editable: false })]);
    expect((await (await as("jordan").get(cal)).json()).teamEvents[0].editable).toBe(true);
    const alexOnly = await (await as("sam").get(`${cal}&person=alex`)).json();
    expect(alexOnly.events.map((e: { kind: string }) => e.kind)).toContain("event");

    // Another member can't change it; its author and a lead can.
    const path = `/api/v1/calendar/events/${ev.id}?group=my-team`;
    expect((await as("alex").send("PUT", path, { ...release, title: "Mine now" })).status).toBe(
      403,
    );
    expect((await as("alex").send("DELETE", path)).status).toBe(403);
    const moved = await as("sam").send("PUT", path, {
      ...release,
      startDate: "2026-11-23",
      endDate: "2026-11-24",
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({
      startDate: "2026-11-23",
      endDate: "2026-11-24",
      note: null,
    });
    const renamed = await as("jordan").send("PUT", path, { ...release, title: "Release 2.4.1" });
    expect(await renamed.json()).toMatchObject({
      title: "Release 2.4.1",
      createdBy: { name: "Sam" },
    });

    // Feeds carry the title, never the note.
    await as("sam").send("PUT", path, { ...release, note: "secret plan" });
    const feed = await (
      await as("alex").send("POST", "/api/v1/calendar/feeds?group=my-team", { kind: "team" })
    ).json();
    const ics = await (await app.request(new URL(feed.url).pathname)).text();
    expect(ics).toContain("SUMMARY:Release 2.4");
    expect(ics).not.toContain("secret plan");

    // Unknown IDs and removal.
    expect(
      (await as("jordan").send("DELETE", "/api/v1/calendar/events/nope?group=my-team")).status,
    ).toBe(404);
    expect((await as("jordan").send("DELETE", path)).status).toBe(204);
    expect((await (await as("sam").get(cal)).json()).teamEvents).toEqual([]);
    expect((await as("sam").send("DELETE", path)).status).toBe(404);
  });

  it("takes an event for half a day, and lets a lead say nobody works during it (#601)", async () => {
    const { as, app } = await setup();
    const base = "/api/v1/calendar/events?group=my-team";
    const day = { startDate: "2026-11-18", endDate: "2026-11-18" };
    const cal = "/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-11-30";
    const titles = async () =>
      (await (await as("alex").get(cal)).json()).events
        .filter((e: { title: string }) => /Offsite/.test(e.title))
        .map((e: { kind: string; title: string }) => [e.kind, e.title]);
    const holidays = async () =>
      (
        await (
          await as("alex").get("/api/v1/availability?group=my-team&from=2026-11-16&to=2026-11-30")
        ).json()
      ).holidays.filter((h: { name: string }) => h.name === "Offsite");

    // A member's event for an afternoon takes nobody's time.
    const ev = await (
      await as("sam").send("POST", base, { ...day, title: "Offsite", portion: "pm" })
    ).json();
    expect(ev).toMatchObject({ portion: "pm", nobodyWorks: false, editable: true });
    expect(await titles()).toEqual([["event", "Offsite (afternoon)"]]);
    expect(await holidays()).toEqual([]);

    // Saying nobody works is a lead's, for a new event and one that's there.
    const path = `/api/v1/calendar/events/${ev.id}?group=my-team`;
    const off = { ...day, title: "Offsite", nobodyWorks: true };
    expect((await as("sam").send("POST", base, off)).status).toBe(403);
    expect((await as("sam").send("PUT", path, off)).status).toBe(403);
    // The half is kept when it isn't sent.
    const set = await as("jordan").send("PUT", path, off);
    expect(await set.json()).toMatchObject({ portion: "pm", nobodyWorks: true });

    // Half a day off for everyone, and once on the calendar, as the event.
    expect(await holidays()).toEqual([
      { date: "2026-11-18", name: "Offsite", off: "pm", calendarId: `event:${ev.id}` },
    ]);
    expect(await titles()).toEqual([["event", "Offsite (afternoon, nobody works)"]]);
    const feed = await (
      await as("alex").send("POST", "/api/v1/calendar/feeds?group=my-team", { kind: "team" })
    ).json();
    const ics = await (await app.request(new URL(feed.url).pathname)).text();
    expect(ics.match(/SUMMARY:Offsite/g)).toHaveLength(1);

    // Its author can't change or remove it now; a lead can.
    expect((await (await as("sam").get(cal)).json()).teamEvents[0].editable).toBe(false);
    expect((await as("sam").send("PUT", path, { ...day, title: "Offsite" })).status).toBe(403);
    expect((await as("sam").send("DELETE", path)).status).toBe(403);
    expect((await as("jordan").send("DELETE", path)).status).toBe(204);
    expect(await holidays()).toEqual([]);
  });

  it("stops a feed when its owner leaves the group", async () => {
    const { as, app, gl } = await setup();
    const feed = await (
      await as("jordan").send("POST", "/api/v1/calendar/feeds?group=my-team", { kind: "team" })
    ).json();
    const path = new URL(feed.url).pathname;
    const ics = await (await app.request(path)).text();
    expect(ics).toContain("X-WR-CALNAME:OpenRituals: My Team (team)");
    gl.state.removeJordan = true;
    expect((await app.request(path)).status).toBe(410);
  });
});

describe("standup API", () => {
  const post = (
    as: Awaited<ReturnType<typeof setup>>["as"],
    who: Who,
    body: unknown,
    date = "2026-11-23",
  ) =>
    // Done and Doing next are required (#157): filled unless a test says otherwise.
    as(who).send("PUT", `/api/v1/standups/mine?group=my-team&date=${date}`, {
      done: "Work",
      next: "More work",
      ...(body as Record<string, unknown>),
    });

  it("keeps each ticket's tags: last update, doing next, or both (#404)", async () => {
    const { as } = await setup();
    const res = await post(as, "sam", {
      milestone: "gid://gitlab/Milestone/1",
      tickets: ["my-team/core#1", "my-team/core#2"],
      // core#1 both, core#2 next; a tag on a ticket not listed is dropped.
      doneTickets: ["my-team/core#1", "my-team/core#9"],
      nextTickets: ["my-team/core#1", "my-team/core#2", "my-team/core#2"],
      rag: "green",
    });
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { doneTickets: string[]; nextTickets: string[] };
    expect(saved.doneTickets).toEqual(["my-team/core#1"]);
    expect(saved.nextTickets).toEqual(["my-team/core#1", "my-team/core#2"]);
    // Set to none: kept as none. Not said (an older client): null, shown from the text.
    const none = await post(as, "sam", {
      tickets: ["my-team/core#1"],
      doneTickets: [],
      nextTickets: [],
      rag: "green",
    });
    expect(await none.json()).toMatchObject({ doneTickets: [], nextTickets: [] });
    const unsaid = await post(as, "sam", { tickets: ["my-team/core#1"], rag: "green" });
    expect(await unsaid.json()).toMatchObject({ doneTickets: null, nextTickets: null });
  });

  it("saves a standup, sets the reported RAG, and records posted, off and missed days", async () => {
    const { as } = await setup();
    await as("alex").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(2),
      startDate: "2026-11-19",
      endDate: "2026-11-20",
    });
    const res = await post(as, "sam", {
      milestone: "gid://gitlab/Milestone/1",
      tickets: ["my-team/core#1"],
      done: "Finished the parser",
      next: "Tests",
      blockers: "Waiting on review",
      rag: "amber",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ rag: "amber", tickets: ["my-team/core#1"] });
    await post(as, "jordan", { notWorking: true, done: "ignored", rag: "red" });

    const feed = await (
      await as("alex").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    expect(feed.days).toEqual([
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-23",
    ]);
    const marks = Object.fromEntries(
      feed.people.map((p: { username: string; marks: string[] }) => [p.username, p.marks]),
    );
    expect(marks.sam).toEqual(["missed", "missed", "missed", "missed", "posted"]);
    expect(marks.alex).toEqual(["missed", "missed", "off", "off", "due"]);
    expect(marks.jordan?.at(-1)).toBe("not_working");
    const jordan = feed.entries.find((e: { gitlabUserId: number }) => e.gitlabUserId === 4);
    expect(jordan).toMatchObject({ notWorking: true, done: "", rag: null });

    // Health shows the standup's answer as Sam's reported RAG.
    const health = await (
      await as("sam").get(
        "/api/v1/health?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23",
      )
    ).json();
    const sam = health.people.find((p: { username: string }) => p.username === "sam");
    expect(sam.reported).toMatchObject({ level: "amber", note: "Waiting on review" });
  });

  it("keeps a note written in Health when the standup has no blockers", async () => {
    const { as } = await setup();
    const m = "gid%3A%2F%2Fgitlab%2FMilestone%2F1";
    await as("sam").send("PUT", `/api/v1/health/report?group=my-team&milestone=${m}`, {
      level: "amber",
      note: "Waiting on infra access",
    });
    await post(as, "sam", { milestone: "gid://gitlab/Milestone/1", rag: "green" });
    const health = await (
      await as("sam").get(`/api/v1/health?group=my-team&milestone=${m}&today=2026-11-23`)
    ).json();
    const sam = health.people.find((p: { username: string }) => p.username === "sam");
    expect(sam.reported).toMatchObject({ level: "green", note: "Waiting on infra access" });
  });

  it("posts or changes a past day within the team's days back, keeping Health on the newest (#452)", async () => {
    const { as } = await setup();
    const m = "gid://gitlab/Milestone/1";
    const reported = async () =>
      (
        await (
          await as("sam").get(
            `/api/v1/health?group=my-team&milestone=${encodeURIComponent(m)}&today=2026-11-23`,
          )
        ).json()
      ).people.find((p: { username: string }) => p.username === "sam").reported;
    await post(as, "sam", { milestone: m, rag: "green", blockers: "" });
    // Last Thursday, forgotten: posted now, without changing what today's update said.
    const late = await post(
      as,
      "sam",
      { milestone: m, rag: "red", blockers: "Stuck" },
      "2026-11-19",
    );
    expect(late.status).toBe(200);
    expect(await late.json()).toMatchObject({ date: "2026-11-19", rag: "red", ahead: false });
    expect((await reported()).level).toBe("green");
    // Changed again: still that day's.
    await post(as, "sam", { milestone: m, rag: "amber", done: "Fixed" }, "2026-11-19");
    const feed = await (
      await as("alex").get("/api/v1/standups?group=my-team&today=2026-11-19")
    ).json();
    expect(
      feed.entries.filter((e: { gitlabUserId: number }) => e.gitlabUserId === 3),
    ).toMatchObject([{ date: "2026-11-19", done: "Fixed", rag: "amber" }]);
    // With no newer update in the sprint, a past one is what Health shows.
    await post(as, "alex", { milestone: m, rag: "amber" }, "2026-11-20");
    const alex = (
      await (
        await as("alex").get(
          `/api/v1/health?group=my-team&milestone=${encodeURIComponent(m)}&today=2026-11-23`,
        )
      ).json()
    ).people.find((p: { username: string }) => p.username === "alex").reported;
    expect(alex.level).toBe("amber");
    // Moved off the sprint, it's no longer what Health shows (#453 review).
    await post(as, "alex", { milestone: null, rag: "amber" }, "2026-11-20");
    const moved = (
      await (
        await as("alex").get(
          `/api/v1/health?group=my-team&milestone=${encodeURIComponent(m)}&today=2026-11-23`,
        )
      ).json()
    ).people.find((p: { username: string }) => p.username === "alex").reported;
    expect(moved ?? null).toBeNull();
    // Never shared: a day gone by isn't news.
    const shared = await post(as, "sam", { rag: "green", share: { chat: true } }, "2026-11-18");
    expect(shared.status).toBe(400);
    expect((await shared.json()).message).toMatch(/isn't posted to chat/);
    // Older than 14 days (the default) is refused, saying the limit. Without a time zone the
    // window counts from the earliest date on Earth (the 22nd at 09:00 UTC), never shorter.
    const old = await post(as, "sam", { rag: "green" }, "2026-11-07");
    expect(old.status).toBe(400);
    expect((await old.json()).message).toMatch(/up to 14 days back/);
    expect((await post(as, "sam", { rag: "green" }, "2026-11-08")).status).toBe(200);
    // Drafts for those days too, not further.
    const draft = (date: string) =>
      as("sam").send("PUT", `/api/v1/standups/mine/draft?group=my-team&date=${date}`, {
        tickets: [],
        done: "Half",
        next: "",
        blockers: "",
        notes: "",
        rag: null,
      });
    expect((await draft("2026-11-12")).status).toBe(200);
    expect((await draft("2026-10-01")).status).toBe(400);
    // As posting judges it: with a time zone, from that today.
    const tzDraft = (date: string) =>
      as("sam").send(
        "PUT",
        `/api/v1/standups/mine/draft?group=my-team&date=${date}&tz=Europe%2FLondon`,
        { tickets: [], done: "Half", next: "", blockers: "", notes: "", rag: null },
      );
    expect((await tzDraft("2026-11-09")).status).toBe(200);
    expect((await tzDraft("2026-11-08")).status).toBe(400);
    // A team that posts for today only.
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          standup: { backfillDays: 0 },
        })
      ).status,
    ).toBe(200);
    const none = await post(as, "sam", { rag: "green" }, "2026-11-20");
    expect(none.status).toBe(400);
    expect((await none.json()).message).toMatch(/today only/);
    expect((await draft("2026-11-12")).status).toBe(400);
    expect((await tzDraft("2026-11-22")).status).toBe(400);
    expect((await tzDraft("2026-11-23")).status).toBe(200);
    expect((await post(as, "sam", { rag: "green" })).status).toBe(200);
  });

  it("replaces the day's standup, and refuses other days and missing answers", async () => {
    const { as } = await setup();
    await post(as, "sam", { rag: "green", done: "first" });
    await post(as, "sam", { rag: "green", done: "second" });
    const feed = await (
      await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    expect(feed.entries.map((e: { done: string }) => e.done)).toEqual(["second"]);
    // Further back than the team's days back (14).
    expect((await post(as, "sam", { rag: "green" }, "2026-11-01")).status).toBe(400);
    // With a time zone, that zone's today: 09:00 UTC is still the 23rd in London…
    const tz = (zone: string, date: string) =>
      as("sam").send(
        "PUT",
        `/api/v1/standups/mine?group=my-team&date=${date}&tz=${encodeURIComponent(zone)}`,
        { done: "Work", next: "More work", rag: "green" },
      );
    expect((await tz("Europe/London", "2026-11-23")).status).toBe(200);
    // …so the 24th is ahead there (written ahead, not posted), though it's today east of UTC.
    expect(await (await tz("Europe/London", "2026-11-24")).json()).toMatchObject({
      ahead: true,
    });
    expect((await tz("Mars/Olympus", "2026-11-23")).status).toBe(400);
    expect((await post(as, "sam", { done: "no answer" })).status).toBe(400);
    expect((await post(as, "outsider", { rag: "green" })).status).toBe(403);
  });
});

describe("sharing standups", () => {
  const integrations = "/api/v1/team-integrations?group=my-team";
  const HOOK = "https://chat.example.com/hooks/T000/B000/secret";

  it("keeps the chat webhook to leads, and posts a standup there when asked", async () => {
    const { as, chat } = await setup();
    expect((await as("sam").send("PATCH", integrations, { chatWebhookUrl: HOOK })).status).toBe(
      403,
    );
    expect(
      (await as("jordan").send("PATCH", integrations, { chatWebhookUrl: "http://x.example/h" }))
        .status,
    ).toBe(400);
    expect((await as("jordan").send("PATCH", integrations, { chatWebhookUrl: HOOK })).status).toBe(
      200,
    );
    expect(await (await as("sam").get(integrations)).json()).toMatchObject({
      chat: { configured: true, url: null },
      comments: { available: false },
      editable: false,
    });
    expect((await (await as("jordan").get(integrations)).json()).chat.url).toBe(HOOK);

    const res = await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      next: "More work",
      tickets: ["my-team/core#1"],
      done: "Parser",
      rag: "amber",
      share: { chat: true },
    });
    const body = await res.json();
    expect(body.shared).toEqual({ chat: { ok: true, error: null, draftId: null }, comments: [] });
    expect(chat).toHaveLength(1);
    expect(chat[0]?.url).toBe(HOOK);
    expect(chat[0]?.body.text).toBe(
      // The ticket links to GitLab (#112), with its tag (#404): picked, named nowhere.
      `*Sam* · standup, Mon 23 Nov · due dates: Amber\nTickets: <${GITLAB}/my-team/core/-/issues/1|my-team/core#1> (last update)\nDone: Parser\nNext: More work`,
    );
  });

  it("posts nowhere unless asked, and reports a chat that fails without losing the standup", async () => {
    const { as, chat } = await setup();
    await as("jordan").send("PATCH", integrations, { chatWebhookUrl: "https://broken.example/h" });
    const quiet = await (
      await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
        done: "Work",
        next: "More work",
        rag: "green",
      })
    ).json();
    expect(quiet.shared).toEqual({ chat: null, comments: [] });
    const failed = await as("sam").send(
      "PUT",
      "/api/v1/standups/mine?group=my-team&date=2026-11-23",
      { done: "Work", next: "More work", rag: "green", share: { chat: true } },
    );
    expect(failed.status).toBe(200);
    // Members get a plain message: the detail can name the webhook's host.
    expect((await failed.json()).shared.chat).toEqual({
      ok: false,
      error: "The chat post failed; ask a lead to check the team's chat settings",
      draftId: null,
    });
    const lead = await (
      await as("jordan").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
        done: "Work",
        next: "More work",
        rag: "green",
        share: { chat: true },
      })
    ).json();
    expect(lead.shared.chat.error).toBe("The chat webhook answered HTTP 404");
    expect(chat).toHaveLength(0);
  });

  it("posts through a Slack app instead of the webhook, and never returns its token (#543)", async () => {
    const { as, chat, slackCalls, store, gl } = await setup();
    const TOKEN = "xoxb-123-456-abcdef";
    await as("jordan").send("PATCH", integrations, { chatWebhookUrl: HOOK });
    // Only leads; a token Slack refuses isn't saved; a channel without a token can't start.
    expect(
      (
        await as("sam").send("PATCH", integrations, {
          slack: { botToken: TOKEN, channel: "C0123ABCD" },
        })
      ).status,
    ).toBe(403);
    const refused = await as("jordan").send("PATCH", integrations, {
      slack: { botToken: "xoxb-bad-1", channel: "C0123ABCD" },
    });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toMatch(/Slack doesn't accept that bot token/);
    // Slack unreachable isn't the token's fault.
    expect(
      (
        await as("jordan").send("PATCH", integrations, {
          slack: { botToken: "xoxb-down-1", channel: "C0123ABCD" },
        })
      ).status,
    ).toBe(502);
    expect(
      (await as("jordan").send("PATCH", integrations, { slack: { channel: "C0123ABCD" } })).status,
    ).toBe(400);
    expect(
      (
        await as("jordan").send("PATCH", integrations, {
          slack: { botToken: "abc", channel: "C1" },
        })
      ).status,
    ).toBe(400);
    expect((await as("jordan").send("PATCH", integrations, {})).status).toBe(400);

    const saved = await as("jordan").send("PATCH", integrations, {
      slack: { botToken: TOKEN, channel: "#team-standups" },
    });
    expect(saved.status).toBe(200);
    const view = await saved.json();
    expect(view).toMatchObject({
      chat: { configured: true, kind: "slack", url: HOOK },
      slack: {
        available: true,
        configured: true,
        channel: "team-standups",
        workspace: "Sample Workspace",
      },
    });
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    // Encrypted at rest.
    const stored = await store.slackApp(gl.state.myTeamId);
    expect(stored?.token).not.toContain(TOKEN);
    // Members see only that chat is set up, and how.
    const member = await (await as("sam").get(integrations)).json();
    expect(member).toMatchObject({
      chat: { configured: true, kind: "slack", url: null },
      slack: { configured: true, channel: null, workspace: null },
    });
    expect(JSON.stringify(member)).not.toContain(TOKEN);

    // The channel changes without giving the token again.
    expect(
      (await as("jordan").send("PATCH", integrations, { slack: { channel: "C0123ABCD" } })).status,
    ).toBe(200);
    const res = await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Parser",
      next: "More work",
      rag: "green",
      share: { chat: true },
    });
    expect((await res.json()).shared.chat).toEqual({ ok: true, error: null, draftId: null });
    expect(chat).toHaveLength(0);
    const post = slackCalls.at(-1);
    expect(post).toMatchObject({ method: "chat.postMessage", token: TOKEN });
    expect(post?.body).toMatchObject({ channel: "C0123ABCD", unfurl_links: false });
    expect(String(post?.body.text)).toMatch(/^\*Sam\* · standup, Mon 23 Nov/);

    // Removed, posts go to the webhook again.
    const removed = await (await as("jordan").send("PATCH", integrations, { slack: null })).json();
    expect(removed).toMatchObject({ chat: { kind: "webhook" }, slack: { configured: false } });
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Parser",
      next: "More work",
      rag: "green",
      share: { chat: true },
    });
    expect(chat).toHaveLength(1);
  });

  it("reports a refused Slack post plainly, with Slack's reason for leads (#543)", async () => {
    const { as } = await setup();
    await as("jordan").send("PATCH", integrations, {
      slack: { botToken: "xoxb-123-456-abcdef", channel: "CNOTIN000" },
    });
    const post = async (who: Who) =>
      (
        await (
          await as(who).send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
            done: "Work",
            next: "More work",
            rag: "green",
            share: { chat: true },
          })
        ).json()
      ).shared.chat;
    expect((await post("sam")).error).toBe(
      "The chat post failed; ask a lead to check the team's chat settings",
    );
    expect((await post("jordan")).error).toMatch(/The Slack app isn't in that channel/);
  });

  it("comments on the picked tickets only with a sign-in that can write", async () => {
    const { as, gl } = await setup();
    const post = (who: Who) =>
      as(who).send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
        next: "More work",
        tickets: ["my-team/core#1", "not a ref"],
        done: "Reviewed",
        rag: "green",
        share: { comment: true },
      });
    const sam = await (await post("sam")).json();
    expect(sam.shared.comments[0]).toMatchObject({ ref: "my-team/core#1", ok: false });
    expect(sam.shared.comments[0].error).toContain("api scope");
    expect(gl.state.notes).toHaveLength(0);

    const jordan = await (await post("jordan")).json();
    expect(jordan.shared.comments).toEqual([
      { ref: "my-team/core#1", ok: true, error: null, draftId: null },
      {
        ref: "not a ref",
        ok: false,
        error: "Not a ticket or merge request reference",
        draftId: null,
      },
    ]);
    expect(gl.state.notes).toEqual([
      {
        path: "/api/v4/projects/my-team%2Fcore/issues/1/notes",
        body: expect.stringContaining("- **Done:** Reviewed"),
      },
    ]);
  });
});

describe("pinned messages (#520)", () => {
  const C = "/api/v1/team-conversation?group=my-team";
  const pin = (id: string) => `/api/v1/team-conversation/messages/${id}/pin?group=my-team`;

  it("pins for the whole team across sprints, newest first, and unpins", async () => {
    const { as } = await setup();
    const post = async (text: string, milestone: string | null = null) =>
      (
        await (
          await as("alex").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
            text,
            milestone,
          })
        ).json()
      ).id as string;
    const files = await post("Files to review", "gid://gitlab/Milestone/1");
    const demo = await post("How to run the demo", "gid://gitlab/Milestone/2");
    const first = await as("sam").send("PUT", pin(files));
    expect(first.status).toBe(200);
    expect((await first.json()).pinned).toMatchObject({ by: 3 });
    expect((await as("jordan").send("PUT", pin(demo))).status).toBe(200);
    // Pinning again keeps the first pin.
    const again = await (await as("alex").send("PUT", pin(files))).json();
    expect(again.pinned.by).toBe(3);

    // Seen from sprint 1: both pins, newest first, though the demo message is sprint 2's.
    const convo = await (await as("alex").get(`${C}&milestone=gid://gitlab/Milestone/1`)).json();
    expect(convo.canPin).toBe(true);
    expect(convo.pinned.map((m: { id: string }) => m.id)).toEqual([demo, files]);
    expect(convo.messages.map((m: { id: string }) => m.id)).toEqual([files]);
    expect(convo.people.map((p: { username: string }) => p.username).sort()).toEqual([
      "alex",
      "jordan",
      "sam",
    ]);

    const off = await as("alex").send("DELETE", pin(demo));
    expect(off.status).toBe(200);
    expect((await off.json()).pinned).toBeNull();
    // A deleted message takes its pin with it.
    expect(
      (await as("alex").send("DELETE", `/api/v1/team-conversation/messages/${files}?group=my-team`))
        .status,
    ).toBe(204);
    expect((await (await as("alex").get(C)).json()).pinned).toEqual([]);
    expect((await as("sam").send("PUT", pin("00000000-0000-4000-8000-000000000000"))).status).toBe(
      404,
    );
    expect((await as("outsider").send("PUT", pin(demo))).status).toBe(403);
  });

  it("lets only leads pin when the team says so, and holds at most 25", async () => {
    const { as } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 26; i++) {
      ids.push(
        (
          await (
            await as("alex").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
              text: `Note ${i}`,
            })
          ).json()
        ).id,
      );
    }
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          standup: { pinning: "leads" },
        })
      ).status,
    ).toBe(200);
    const refused = await as("sam").send("PUT", pin(ids[0] as string));
    expect(refused.status).toBe(403);
    expect((await refused.json()).message).toBe("In this team, only leads pin messages");
    expect((await (await as("sam").get(C)).json()).canPin).toBe(false);
    for (const id of ids.slice(0, 25))
      expect((await as("jordan").send("PUT", pin(id))).status).toBe(200);
    const full = await as("jordan").send("PUT", pin(ids[25] as string));
    expect(full.status).toBe(400);
    expect((await full.json()).message).toContain("25 pinned messages");
  });
});

describe("remind me (#518)", () => {
  const R = "/api/v1/reminders?group=my-team";
  const at = (iso: string) => ({ dueAt: iso });

  it("sets reminders on an update, a reply and a message, lists them, and cancels them", async () => {
    const { as } = await setup();
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "**Parser** retry",
      next: "Load test",
      rag: "green",
    });
    const reply = await (
      await as("alex").send("POST", "/api/v1/standups/responses?group=my-team", {
        owner: 3,
        date: "2026-11-23",
        kind: "reply",
        text: "Can you review the [logs](https://example.com/x) by Friday?",
      })
    ).json();
    const message = await (
      await as("alex").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
        text: "Files to review for the demo",
      })
    ).json();
    const set = (item: unknown, when = "2026-11-23T12:00:00Z") =>
      as("jordan").send("POST", R, { item, ...at(when) });

    const onUpdate = await set({ kind: "update", username: "sam", date: "2026-11-23" });
    expect(onUpdate.status).toBe(201);
    expect(await onUpdate.json()).toMatchObject({
      kind: "update",
      owner: { username: "sam", name: "Sam" },
      excerpt: "Parser retry · Load test",
      url: "/rituals/standup/update?group=my-team&person=sam&date=2026-11-23",
    });
    const onReply = await set({ kind: "response", id: reply.id }, "2026-11-24T09:00:00Z");
    expect(onReply.status).toBe(201);
    expect((await onReply.json()).excerpt).toBe("Can you review the logs by Friday?");
    const onMessage = await set({ kind: "message", id: message.id }, "2026-11-23T10:00:00Z");
    expect(onMessage.status).toBe(201);
    expect(await onMessage.json()).toMatchObject({
      kind: "message",
      owner: { username: "alex" },
      url: `/conversation?group=my-team&message=${message.id}`,
    });

    // Only Jordan's, soonest first.
    const mine = (await (await as("jordan").get("/api/v1/reminders")).json()).reminders;
    expect(mine.map((r: { kind: string }) => r.kind)).toEqual(["message", "update", "response"]);
    expect((await (await as("sam").get("/api/v1/reminders")).json()).reminders).toEqual([]);

    // Refused: a time gone, too far ahead, nothing there, someone else's, an outsider.
    expect((await set({ kind: "message", id: message.id }, "2026-11-23T08:00:00Z")).status).toBe(
      400,
    );
    expect((await set({ kind: "message", id: message.id }, "2028-01-01T00:00:00Z")).status).toBe(
      400,
    );
    expect((await set({ kind: "update", username: "alex", date: "2026-11-23" })).status).toBe(404);
    expect(
      (await set({ kind: "message", id: "00000000-0000-4000-8000-000000000000" })).status,
    ).toBe(404);
    expect(
      (
        await as("outsider").send("POST", R, {
          item: { kind: "message", id: message.id },
          ...at("2026-11-23T12:00:00Z"),
        })
      ).status,
    ).toBe(403);
    const first = mine[0].id;
    expect((await as("sam").send("DELETE", `/api/v1/reminders/${first}`)).status).toBe(404);
    expect((await as("jordan").send("DELETE", `/api/v1/reminders/${first}`)).status).toBe(204);
    expect((await (await as("jordan").get("/api/v1/reminders")).json()).reminders).toHaveLength(2);
  });

  it("comes back as a notification when due, once, and not for an item deleted meanwhile", async () => {
    const { as, store } = await setup();
    const post = async (text: string) =>
      (
        await (
          await as("alex").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
            text: `${text} @jordan`,
          })
        ).json()
      ).id as string;
    const kept = await post("Please review the files");
    const gone = await post("Never mind this one");
    for (const id of [kept, gone]) {
      expect(
        (
          await as("jordan").send("POST", R, {
            item: { kind: "message", id },
            ...at("2026-11-23T10:00:00Z"),
          })
        ).status,
      ).toBe(201);
    }
    expect(
      (await as("alex").send("DELETE", `/api/v1/team-conversation/messages/${gone}?group=my-team`))
        .status,
    ).toBe(204);
    // Not yet; then once.
    expect(await sendReminders(store, new Date("2026-11-23T09:59:00Z"), null)).toBe(0);
    expect(await sendReminders(store, new Date("2026-11-23T10:00:30Z"), null)).toBe(1);
    expect(await sendReminders(store, new Date("2026-11-23T10:05:00Z"), null)).toBe(0);
    const list = (await (await as("jordan").get("/api/v1/notifications")).json()).notifications;
    // The reminder, beside the mention of the same message (never folded into it).
    expect(list.map((n: { kind: string }) => n.kind)).toEqual(["reminder", "team_mention"]);
    expect(list[0]).toMatchObject({
      actor: { name: "OpenRituals" },
      message: kept,
      text: "Please review the files @jordan",
    });
    expect((await (await as("jordan").get("/api/v1/reminders")).json()).reminders).toEqual([]);
  });

  it("holds at most 50 each, and drops a reminder for someone who has left the team", async () => {
    const { as, store } = await setup();
    const id = (
      await (
        await as("alex").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
          text: "Review please",
        })
      ).json()
    ).id as string;
    const set = (minute: number) =>
      as("jordan").send("POST", R, {
        item: { kind: "message", id },
        ...at(`2026-11-23T10:${String(minute).padStart(2, "0")}:00Z`),
      });
    for (let i = 0; i < 50; i++) expect((await set(i)).status).toBe(201);
    const full = await set(55);
    expect(full.status).toBe(400);
    expect((await full.json()).message).toContain("50 reminders already");
    // Jordan leaves: the team as last seen no longer has them, so nothing is sent.
    // Seen after the last reminder, not in the same millisecond (that counts as before it).
    await new Promise((r) => setTimeout(r, 5));
    await store.saveRoster({
      groupId: 5,
      groupPath: "my-team",
      scope: "top:5",
      members: [
        { gitlabUserId: 2, username: "alex", name: "Alex", lead: false },
        { gitlabUserId: 3, username: "sam", name: "Sam", lead: false },
      ],
    });
    expect(await sendReminders(store, new Date("2026-11-23T11:00:00Z"), null)).toBe(0);
    expect((await (await as("jordan").get("/api/v1/reminders")).json()).reminders).toEqual([]);
    // That team as seen before a new reminder: Jordan may have joined since, so it's sent.
    await new Promise((r) => setTimeout(r, 5));
    expect((await set(58)).status).toBe(201);
    expect(await sendReminders(store, new Date("2026-11-23T11:00:00Z"), null)).toBe(1);
  });
});

describe("review requests (#516)", () => {
  it("lists the merge requests waiting for your review, then those you've reviewed", async () => {
    const { as } = await setup();
    const res = await as("sam").get("/api/v1/reviews/mine?group=my-team");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.truncated).toBe(false);
    expect(
      body.items.map(
        (i: { ref: string; state: string; waitingOnYou: boolean }) =>
          `${i.ref} ${i.state} ${i.waitingOnYou}`,
      ),
    ).toEqual([
      "my-team/core!40 unreviewed true",
      "my-team/core!41 review_started true",
      "my-team/core!42 approved false",
    ]);
    expect(body.items[0]).toMatchObject({
      title: "Parser fix",
      author: { gitlabUserId: 2, username: "alex", name: "Alex" },
      requestedAt: "2026-11-18T08:00:00.000Z",
      conflicts: true,
      unresolvedThreads: true,
      draft: false,
      webUrl: `${GITLAB}/my-team/core/-/merge_requests/40`,
    });
    expect(body.items[1].draft).toBe(true);
    // Asked again: the latest request (a system note naming Sam), not the first.
    expect(body.items[1].requestedAt).toBe("2026-11-22T08:00:00.000Z");
    // Nobody asked Alex: an empty list. Outsiders are refused.
    expect(
      (await (await as("alex").get("/api/v1/reviews/mine?group=my-team")).json()).items,
    ).toEqual([]);
    expect((await as("outsider").get("/api/v1/reviews/mine?group=my-team")).status).toBe(403);
  });
});

describe("standup references (#112)", () => {
  it("lists your merge requests to pick (open, or just merged, once each) and the group's projects", async () => {
    const { as } = await setup();
    const res = await as("sam").get("/api/v1/standups/references?group=my-team");
    expect(res.status).toBe(200);
    expect(
      (await res.json()).mergeRequests.map(
        (m: { ref: string; state: string }) => `${m.ref} ${m.state}`,
      ),
    ).toEqual(["my-team/core!34 opened", "my-team/core!35 opened", "my-team/core!30 merged"]);
    const refs = await (await as("sam").get("/api/v1/standups/references?group=my-team")).json();
    expect(refs.projects).toEqual(["my-team/core", "my-team/infra"]);
    expect((await as("outsider").get("/api/v1/standups/references?group=my-team")).status).toBe(
      403,
    );
  });

  it("comments on picked merge requests too, and links references in chat posts", async () => {
    const { as, gl, chat } = await setup();
    await as("jordan").send("PATCH", "/api/v1/team-integrations?group=my-team", {
      chatWebhookUrl: "https://chat.example/hook",
    });
    const res = await as("jordan").send(
      "PUT",
      "/api/v1/standups/mine?group=my-team&date=2026-11-23",
      {
        next: "More work",
        tickets: ["my-team/core#1", "my-team/core!34"],
        done: "Merged !34, closed #1, infra!7 next; see `#99`",
        rag: "green",
        share: { chat: true, comment: true },
      },
    );
    const body = await res.json();
    expect(body.shared.comments.map((c: { ok: boolean }) => c.ok)).toEqual([true, true]);
    expect(gl.state.notes.map((n) => n.path)).toEqual([
      "/api/v4/projects/my-team%2Fcore/issues/1/notes",
      "/api/v4/projects/my-team%2Fcore/merge_requests/34/notes",
    ]);
    const text = chat[0]?.body.text ?? "";
    expect(text).toContain(`<${GITLAB}/my-team/core/-/merge_requests/34|!34>`);
    expect(text).toContain(`<${GITLAB}/my-team/core/-/issues/1|#1>`);
    // A short project name resolves against the group's projects, as in the app.
    expect(text).toContain(`<${GITLAB}/my-team/infra/-/merge_requests/7|infra!7>`);
    // In code, it stays as written.
    expect(text).toContain("`#99`");
  });
});

describe("API tokens, drafts and approvals (#30, #31)", () => {
  async function agentSetup() {
    const t = await setup();
    await t.as("jordan").send("PATCH", "/api/v1/team-integrations?group=my-team", {
      chatWebhookUrl: "https://chat.example/hook",
    });
    const token = async (scopes: string[]) =>
      (
        await (
          await t.as("jordan").send("POST", "/api/v1/tokens", { name: "claude-code", scopes })
        ).json()
      ).token as string;
    const withToken = (tok: string, method: string, path: string, body?: unknown) =>
      t.app.request(path, {
        method,
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
    const standup = (tok: string) =>
      withToken(tok, "PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
        next: "More work",
        tickets: ["my-team/core#1"],
        done: "Reviewed",
        rag: "green",
        share: { chat: true, comment: true },
      });
    return { ...t, token, withToken, standup };
  }

  it("turns an agent's chat post and ticket comments into drafts for its person", async () => {
    const { as, gl, chat, token, withToken, standup } = await agentSetup();
    const tok = await token(["write:drafts"]);
    const res = await standup(tok);
    expect(res.status).toBe(200); // the standup itself is saved
    const shared = (await res.json()).shared;
    expect(shared.chat).toMatchObject({ ok: false, error: null, draftId: expect.any(String) });
    expect(shared.comments[0]).toMatchObject({
      ref: "my-team/core#1",
      draftId: expect.any(String),
    });
    // Nothing reached people or GitLab.
    expect(chat).toHaveLength(0);
    expect(gl.state.notes).toHaveLength(0);

    const inbox = await (await as("jordan").get("/api/v1/drafts")).json();
    expect(
      inbox.drafts.map(
        (d: { kind: string; agent: string; editable: boolean }) =>
          `${d.kind} ${d.agent} ${d.editable}`,
      ),
    ).toEqual([
      expect.stringMatching(/^(chat_post|ticket_comment) claude-code true$/),
      expect.stringMatching(/^(chat_post|ticket_comment) claude-code true$/),
    ]);
    // The agent can see its drafts, but never approve, edit or reject them.
    expect((await withToken(tok, "GET", "/api/v1/drafts")).status).toBe(200);
    const chatDraft = shared.chat.draftId;
    expect((await withToken(tok, "POST", `/api/v1/drafts/${chatDraft}/approve`)).status).toBe(403);
    expect(
      (await withToken(tok, "PATCH", `/api/v1/drafts/${chatDraft}`, { text: "x" })).status,
    ).toBe(403);
    // Someone else can't see or decide them.
    expect((await (await as("sam").get("/api/v1/drafts")).json()).drafts).toEqual([]);
    expect((await as("sam").send("POST", `/api/v1/drafts/${chatDraft}/approve`)).status).toBe(404);
  });

  it("doesn't send drafts made from an update deleted since (#203)", async () => {
    const { as, gl, chat, token, standup } = await agentSetup();
    const shared = (await (await standup(await token(["write:drafts"]))).json()).shared;
    expect(
      (await as("jordan").send("DELETE", "/api/v1/standups/mine?group=my-team&date=2026-11-23"))
        .status,
    ).toBe(204);
    for (const id of [shared.chat.draftId, shared.comments[0].draftId]) {
      const res = await (await as("jordan").send("POST", `/api/v1/drafts/${id}/approve`)).json();
      expect(res).toMatchObject({
        status: "failed",
        result: "The standup it was drafted from has been deleted",
      });
    }
    expect(chat).toHaveLength(0);
    expect(gl.state.notes).toHaveLength(0);
  });

  it("lets the person edit, approve (sent as them, once) or reject a draft", async () => {
    const { as, gl, chat, token, standup } = await agentSetup();
    const shared = (await (await standup(await token(["write:drafts"]))).json()).shared;
    const chatId = shared.chat.draftId;
    const commentId = shared.comments[0].draftId;

    const edited = await as("jordan").send("PATCH", `/api/v1/drafts/${chatId}`, {
      text: "Sprint check: all green",
    });
    expect((await edited.json()).preview).toBe("Sprint check: all green");
    const approved = await (
      await as("jordan").send("POST", `/api/v1/drafts/${chatId}/approve`)
    ).json();
    expect(approved).toMatchObject({ status: "approved", result: "Posted to the team chat" });
    expect(chat.map((m) => m.body.text)).toEqual(["Sprint check: all green"]);
    // Sent once: a second approval is refused.
    expect((await as("jordan").send("POST", `/api/v1/drafts/${chatId}/approve`)).status).toBe(409);

    // An edited comment can't sneak in a quick action.
    await as("jordan").send("PATCH", `/api/v1/drafts/${commentId}`, { text: "Looks done\n/close" });
    const c = await (await as("jordan").send("POST", `/api/v1/drafts/${commentId}/approve`)).json();
    expect(c.status).toBe("approved");
    expect(gl.state.notes).toEqual([
      { path: "/api/v4/projects/my-team%2Fcore/issues/1/notes", body: "Looks done\n\\/close" },
    ]);

    // Rejecting sends nothing.
    const again = (await (await standup(await token(["write:drafts"]))).json()).shared;
    const r = await (
      await as("jordan").send("POST", `/api/v1/drafts/${again.chat.draftId}/reject`)
    ).json();
    expect(r.status).toBe("rejected");
    expect(chat).toHaveLength(1);
    const decided = await (await as("jordan").get("/api/v1/drafts?status=all")).json();
    expect(decided.drafts.map((d: { status: string }) => d.status).sort()).toEqual([
      "approved",
      "approved",
      "pending",
      "rejected",
    ]);
  });

  it("drafts even write:direct until the team allows direct writes, set from a browser only", async () => {
    const { as, chat, token, withToken, standup } = await agentSetup();
    const direct = await token(["write:direct"]);
    const first = (await (await standup(direct)).json()).shared;
    expect(first.chat.draftId).toEqual(expect.any(String));
    expect(chat).toHaveLength(0);
    // A token can't switch on direct writes, even a lead's.
    const sneaky = await withToken(direct, "PATCH", "/api/v1/team-settings?group=my-team", {
      agents: {
        writes: {
          chat_post: "direct",
          ticket_comment: "direct",
          gitlab_issue: "direct",
          gitlab_change: "direct",
        },
      },
    });
    expect(sneaky.status).toBe(403);
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          agents: {
            writes: {
              chat_post: "direct",
              ticket_comment: "direct",
              gitlab_issue: "direct",
              gitlab_change: "direct",
            },
          },
        })
      ).status,
    ).toBe(200);
    const second = (await (await standup(direct)).json()).shared;
    expect(second.chat).toEqual({ ok: true, error: null, draftId: null });
    expect(chat).toHaveLength(1);
    // write:drafts still drafts when direct writes are allowed.
    const drafted = (await (await standup(await token(["write:drafts"]))).json()).shared;
    expect(drafted.chat.draftId).toEqual(expect.any(String));
  });

  it("follows the team's choice for each kind of write: at once, drafted or not allowed", async () => {
    const { as, gl, chat, token, withToken, standup } = await agentSetup();
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          agents: { writes: { chat_post: "direct", ticket_comment: "off" } },
        })
      ).status,
    ).toBe(200);
    // Only the kinds given change.
    const settings = (await (await as("jordan").get("/api/v1/team-settings?group=my-team")).json())
      .settings;
    expect(settings.agents.writes).toEqual({
      chat_post: "direct",
      ticket_comment: "off",
      gitlab_issue: "draft",
      gitlab_change: "draft",
      gitlab_milestone: "draft",
    });
    const direct = (await (await standup(await token(["write:direct"]))).json()).shared;
    expect(direct.chat).toEqual({ ok: true, error: null, draftId: null });
    expect(chat).toHaveLength(1);
    expect(direct.comments[0]).toEqual({
      ref: "my-team/core#1",
      ok: false,
      error: "This team doesn't let agents comment on tickets",
      draftId: null,
    });
    // write:drafts still drafts the chat post; "not allowed" saves no draft for anyone.
    const drafted = (await (await standup(await token(["write:drafts"]))).json()).shared;
    expect(drafted.chat.draftId).toEqual(expect.any(String));
    expect(drafted.comments[0].draftId).toBeNull();
    expect(gl.state.notes).toHaveLength(0);
    const kinds = (await (await as("jordan").get("/api/v1/drafts")).json()).drafts.map(
      (d: { kind: string }) => d.kind,
    );
    expect(kinds).toEqual(["chat_post"]);
    // A token can't change it, and an unknown mode or kind is refused.
    const tok = await token(["write:direct"]);
    expect(
      (
        await withToken(tok, "PATCH", "/api/v1/team-settings?group=my-team", {
          agents: { writes: { ticket_comment: "direct" } },
        })
      ).status,
    ).toBe(403);
    for (const bad of [{ chat_post: "sometimes" }, { emails: "direct" }]) {
      expect(
        (
          await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
            agents: { writes: bad },
          })
        ).status,
      ).toBe(400);
    }
  });

  it("won't send a waiting standup comment once the team keeps standups off tickets (#133)", async () => {
    const { as, gl, token, standup } = await agentSetup();
    const shared = (await (await standup(await token(["write:drafts"]))).json()).shared;
    const id = shared.comments[0].draftId;
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { ticketComments: false },
    });
    const res = await (await as("jordan").send("POST", `/api/v1/drafts/${id}/approve`)).json();
    expect(res).toMatchObject({
      status: "failed",
      result: "This team doesn't add standups to its tickets any more",
    });
    expect(gl.state.notes).toHaveLength(0);
  });

  it("won't send a waiting draft once the team stops agents doing that kind", async () => {
    const { as, chat, token, standup } = await agentSetup();
    const id = (await (await standup(await token(["write:drafts"]))).json()).shared.chat.draftId;
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      agents: { writes: { chat_post: "off" } },
    });
    const res = await (await as("jordan").send("POST", `/api/v1/drafts/${id}/approve`)).json();
    expect(res).toMatchObject({
      status: "failed",
      result: "This team doesn't let agents post to its chat any more",
    });
    expect(chat).toHaveLength(0);
    // The log says it failed, though the answer was a 200.
    const [entry] = (await (await as("jordan").get("/api/v1/audit?group=my-team")).json()).entries;
    expect(entry).toMatchObject({ status: 200, outcome: "failed" });
    expect(entry.detail).toContain(
      "failed, This team doesn't let agents post to its chat any more",
    );
  });

  it("follows the team's standup days, and people's own (#133)", async () => {
    const { as } = await setup();
    const feed = async () =>
      (await (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")).json())
        .people as {
        username: string;
        standupDays: boolean[];
        ownDays: boolean;
        marks: string[];
      }[];
    const MWF = [true, false, true, false, true, false, false];
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          standup: { days: MWF, time: "09:30", timeZone: "Asia/Singapore", mode: "meeting" },
        })
      ).status,
    ).toBe(200);
    // A meeting needs a time; a made-up zone is refused.
    for (const bad of [{ mode: "meeting", time: null }, { timeZone: "Mars/Olympus" }]) {
      expect(
        (await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", { standup: bad }))
          .status,
      ).toBe(400);
    }
    const sam = (await feed()).find((p) => p.username === "sam");
    expect(sam).toMatchObject({ standupDays: MWF, ownDays: false });
    // Tue and Thu aren't standup days: off, never missed. A post on one keeps its column.
    const record = await (
      await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    const tue = record.days.indexOf("2026-11-17");
    expect(record.people.find((p: { username: string }) => p.username === "sam").marks[tue]).toBe(
      "off",
    );
    expect(record.me).toMatchObject({ standupDays: MWF, ownDays: false });
    // Sam sets his own; Alex can't set Sam's; Jordan (a lead) can.
    const none = Array(7).fill(false);
    expect(
      (await as("sam").send("PUT", "/api/v1/standups/days?group=my-team", { days: none })).status,
    ).toBe(200);
    expect(
      (
        await as("alex").send("PUT", "/api/v1/standups/days?group=my-team&person=sam", {
          days: null,
        })
      ).status,
    ).toBe(403);
    expect((await feed()).find((p) => p.username === "sam")).toMatchObject({
      standupDays: none,
      ownDays: true,
    });
    expect((await feed()).find((p) => p.username === "sam")?.marks.includes("missed")).toBe(false);
    const back = await as("jordan").send("PUT", "/api/v1/standups/days?group=my-team&person=sam", {
      days: null,
    });
    expect(await back.json()).toEqual({ standupDays: MWF, ownDays: false });
  });

  it("keeps standups and capacity to developers when the team says so (#313)", async () => {
    const { as } = await setup();
    const settings = (members: object) =>
      as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", { members });
    const feed = async () =>
      (await (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")).json())
        .people as {
        username: string;
        standupDays: boolean[];
        ownDays: boolean;
        works: boolean;
        marks: string[];
      }[];
    const capacity = async () =>
      (
        await (
          await as("jordan").get(
            "/api/v1/capacity?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23",
          )
        ).json()
      ).people as {
        username: string;
        inGroup: boolean;
        counted: boolean;
        availableDays: number | null;
      }[];
    const weekdays = [true, true, true, true, true, false, false];
    const none = Array(7).fill(false);
    // Off (the default): Jordan, a Maintainer (product owner and facilitator), is asked too.
    expect((await feed()).find((p) => p.username === "jordan")?.standupDays).toEqual(weekdays);
    expect((await capacity()).map((p) => p.username)).toContain("jordan");
    // Only leads change it.
    expect(
      (
        await as("sam").send("PATCH", "/api/v1/team-settings?group=my-team", {
          members: { developersOnly: true },
        })
      ).status,
    ).toBe(403);
    expect((await settings({ developersOnly: true })).status).toBe(200);
    // On: Jordan isn't asked for standups (never missed) or counted in capacity; Sam is.
    const jordan = (await feed()).find((p) => p.username === "jordan");
    expect(jordan).toMatchObject({ standupDays: none, ownDays: false });
    expect(jordan?.marks.includes("missed")).toBe(false);
    expect((await feed()).find((p) => p.username === "sam")?.standupDays).toEqual(weekdays);
    // Still in the group, their days not counted (listed only when they have work).
    const people = await capacity();
    const jordanCap = people.find((p) => p.username === "jordan");
    if (jordanCap) {
      expect(jordanCap).toMatchObject({ inGroup: true, counted: false, availableDays: null });
    }
    expect(people.find((p) => p.username === "sam")).toMatchObject({
      inGroup: true,
      counted: true,
    });
    // The feed says so, so the days setting can.
    expect(jordan).toMatchObject({ works: false });
    expect((await feed()).find((p) => p.username === "sam")).toMatchObject({ works: true });
    // Days Jordan chooses still stand.
    const tue = [false, true, false, false, false, false, false];
    const own = await as("jordan").send("PUT", "/api/v1/standups/days?group=my-team", {
      days: tue,
    });
    expect(await own.json()).toEqual({ standupDays: tue, ownDays: true });
    // Back to the team's: none, while the setting is on.
    const back = await as("jordan").send("PUT", "/api/v1/standups/days?group=my-team", {
      days: null,
    });
    expect(await back.json()).toEqual({ standupDays: none, ownDays: false });
    // Made a developer too, Jordan is asked and counted again.
    await settings({ roles: { jordan: ["product_owner", "developer"] } });
    expect((await feed()).find((p) => p.username === "jordan")?.standupDays).toEqual(weekdays);
    expect((await capacity()).find((p) => p.username === "jordan")).toMatchObject({
      inGroup: true,
      counted: true,
    });
  });

  it("gives each person's standups over a sprint: expected, posted, missed (#321)", async () => {
    const { as, store } = await setup();
    const sam = 3;
    for (const date of ["2026-11-16", "2026-11-17", "2026-11-19"]) {
      await store.saveStandup(5, {
        gitlabUserId: sam,
        date,
        milestone: "gid://gitlab/Milestone/1",
        tickets: [],
        done: `Done on ${date}`,
        next: "Next",
        blockers: "",
        rag: "green",
        notWorking: false,
      });
    }
    const get = (q: string) => as("jordan").get(`/api/v1/standups/history?group=my-team&${q}`);
    const res = await get("milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-20");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      milestone: { id: "gid://gitlab/Milestone/1", title: "Sprint 2" },
      from: "2026-11-16",
      to: "2026-11-27",
    });
    // Mon–Thu before today (the 20th, still to come): the 18th missed.
    expect(body.people.find((p: { username: string }) => p.username === "sam")).toMatchObject({
      expected: 4,
      posted: 3,
      missed: 1,
      missedDays: ["2026-11-18"],
      firstStandup: "2026-11-16",
    });
    // Counted from the team's first standup (the 16th), for someone who's never posted too.
    expect(body.countedFrom).toBe("2026-11-16");
    expect(body.people.find((p: { username: string }) => p.username === "alex")).toMatchObject({
      expected: 4,
      missed: 4,
      firstStandup: null,
    });
    expect(body.entries).toBeUndefined();
    // With entries: what they wrote, oldest first, for reading back.
    const full = await (
      await get("from=2026-11-16&to=2026-11-20&today=2026-11-20&entries=true")
    ).json();
    expect(full.entries.map((e: { date: string }) => e.date)).toEqual([
      "2026-11-16",
      "2026-11-17",
      "2026-11-19",
    ]);
    expect(full.responses).toEqual([]);
    // A range or a sprint is needed; a sprint must exist.
    expect((await get("today=2026-11-20")).status).toBe(400);
    expect((await get("milestone=nope&today=2026-11-20")).status).toBe(400);
    expect((await get("from=2026-11-20&to=2026-11-16")).status).toBe(400);
  });

  it("imports standups back-dated, with replies and reactions, telling nobody (#322)", async () => {
    const { as, store } = await setup();
    const url = "/api/v1/standups/import?group=my-team";
    const body = {
      standups: [
        {
          person: "sam",
          date: "2026-11-16",
          postedAt: "2026-11-16T01:55:00Z",
          milestone: "gid://gitlab/Milestone/1",
          done: "Set up the load test",
          next: "Run checks",
          rag: "green",
          replies: [
            {
              key: "a",
              author: "jordan",
              text: "Share the findings?",
              createdAt: "2026-11-16T03:00:00Z",
            },
            { key: "b", author: "sam", text: "Here they are", replyTo: "a" },
          ],
          reactions: [
            { author: "jordan", emoji: "👍" },
            { author: "jordan", emoji: "👀", on: "b" },
          ],
        },
        {
          person: "sam",
          date: "2026-11-17",
          done: "Ran checks",
          next: "Fix",
          rag: "amber",
          // A reply without a key; one by someone not in the team, and a reaction on it.
          replies: [
            { author: "jordan", text: "Keyless" },
            { key: "m", author: "mallory", text: "Not here" },
          ],
          reactions: [{ author: "jordan", emoji: "👍", on: "m" }],
        },
        { person: "sam", date: "2026-11-17", done: "Twice", next: "x", rag: "green" },
        { person: "mallory", date: "2026-11-17", done: "Not here", next: "x", rag: "green" },
      ],
    };
    // Leads only.
    expect((await as("sam").send("POST", url, body)).status).toBe(403);
    // A dry run says what would happen and changes nothing.
    const dry = await (await as("jordan").send("POST", url, { ...body, dryRun: true })).json();
    expect(dry).toMatchObject({ dryRun: true, imported: 2, replies: 3, reactions: 2, left: 2 });
    expect(await store.standups(5, "2026-11-16", "2026-11-17")).toEqual([]);
    const res = await as("jordan").send("POST", url, body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      dryRun: false,
      imported: 2,
      replaced: 0,
      replies: 3,
      reactions: 2,
      left: 2,
      unknownPeople: ["mallory"],
      skipped: [
        { person: "sam", date: "2026-11-17", reason: "duplicate" },
        { person: "mallory", date: "2026-11-17", reason: "not_in_team" },
      ],
    });
    const [first] = (await store.standups(5, "2026-11-16", "2026-11-16")) as Standup[];
    expect(first).toMatchObject({
      done: "Set up the load test",
      postedAt: expect.stringMatching(/^2026-11-16T01:55/),
    });
    const responses = await store.standupResponses(5, "2026-11-16", "2026-11-16");
    const reply = responses.find((r) => r.text === "Here they are");
    const ask = responses.find((r) => r.text === "Share the findings?");
    expect(reply?.replyTo).toBe(ask?.id);
    expect(responses.find((r) => r.text === "👀")?.on).toBe(reply?.id);
    // Nobody was told.
    expect(await store.notifications(3, 10)).toEqual([]);
    // Again: nothing twice (keyless replies too), and a dry run says so first.
    const dryAgain = await (await as("jordan").send("POST", url, { ...body, dryRun: true })).json();
    expect(dryAgain).toMatchObject({ imported: 0, replies: 0, reactions: 0 });
    const again = await (await as("jordan").send("POST", url, body)).json();
    expect(again).toMatchObject({ imported: 0, replies: 0, reactions: 0 });
    expect(
      (await store.standupResponses(5, "2026-11-17", "2026-11-17")).filter(
        (r) => r.text === "Keyless",
      ),
    ).toHaveLength(1);
    expect(again.skipped.filter((x: { reason: string }) => x.reason === "exists")).toHaveLength(2);
    const replaced = await (
      await as("jordan").send("POST", url, {
        standups: [{ person: "sam", date: "2026-11-17", done: "Changed", next: "y", rag: "red" }],
        existing: "replace",
      })
    ).json();
    expect(replaced).toMatchObject({ replaced: 1 });
    expect((await store.standups(5, "2026-11-17", "2026-11-17"))[0]).toMatchObject({
      done: "Changed",
      rag: "red",
    });
    // Refused as a post would be: a word for an emoji, no RAG on a working day, a key twice or
    // one that isn't there, a reply too long; nothing is written.
    const one = (over: object) => ({
      standups: [
        { person: "sam", date: "2026-11-20", done: "x", next: "y", rag: "green", ...over },
      ],
    });
    for (const bad of [
      one({ reactions: [{ author: "jordan", emoji: "thumbsup" }] }),
      one({ rag: null }),
      one({
        replies: [
          { key: "a", author: "jordan", text: "1" },
          { key: "a", author: "jordan", text: "2" },
        ],
      }),
      one({ reactions: [{ author: "jordan", emoji: "👍", on: "nope" }] }),
      one({ replies: [{ author: "jordan", text: "x".repeat(5001) }] }),
    ]) {
      expect((await as("jordan").send("POST", url, bad)).status).toBe(400);
    }
    expect(await store.standups(5, "2026-11-20", "2026-11-20")).toEqual([]);
    // Recorded in the audit log.
    const { entries } = await (await as("jordan").get("/api/v1/audit?group=my-team")).json();
    expect(entries.some((e: { detail: string | null }) => e.detail?.includes("replaced 1"))).toBe(
      true,
    );
  });

  it("gives the team conversation a page at a time, reaching back to a linked message (#538)", async () => {
    const { as, store } = await setup();
    const M = "gid://gitlab/Milestone/1";
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const added = await store.addTeamMessage(5, {
        author: 2,
        milestone: M,
        text: `Note ${i}`,
        replyTo: null,
        createdAt: `2026-11-2${i}T09:00:00.000Z`,
      });
      ids.push(added?.id ?? "");
    }
    const answer = await store.addTeamMessage(5, {
      author: 3,
      milestone: M,
      text: "Answer to 2",
      replyTo: ids[1] ?? null,
      createdAt: "2026-11-27T09:00:00.000Z",
    });
    const read = async (q: Record<string, string>) => {
      const res = await as("sam").get(
        `/api/v1/team-conversation?${new URLSearchParams({ group: "my-team", ...q })}`,
      );
      const body = await res.json();
      return {
        status: res.status,
        milestone: body.milestone,
        texts: body.messages?.map((m: { text: string }) => m.text),
        start: body.start as string,
        hasOlder: body.hasOlder,
      };
    };
    const first = await read({ milestone: M, limit: "2" });
    expect(first).toMatchObject({ texts: ["Note 4", "Note 5"], hasOlder: true });
    // The ones before, each with its answers.
    const older = await read({ milestone: M, limit: "2", before: first.start });
    expect(older).toMatchObject({ texts: ["Note 2", "Note 3", "Answer to 2"], hasOlder: true });
    expect((await read({ milestone: M, limit: "2", from: older.start })).texts).toHaveLength(5);
    // An answer reaches back to its thread, in its own sprint whichever was asked for.
    expect(
      await read({ milestone: "gid://gitlab/Milestone/9", limit: "1", message: answer?.id ?? "" }),
    ).toMatchObject({ milestone: M, hasOlder: true, texts: expect.arrayContaining(["Note 2"]) });
    // Neither, as before: everything. A cursor that isn't one is refused.
    expect(await read({ milestone: M })).toMatchObject({ hasOlder: false });
    expect((await read({ milestone: M })).texts).toHaveLength(6);
    expect((await read({ before: "yesterday" })).status).toBe(400);
  });

  it("pages the conversation by message, with what answers quote (#623)", async () => {
    const { as } = await setup();
    const path = "/api/v1/team-conversation/messages";
    const post = async (who: Who, text: string, replyTo: string | null = null) =>
      (await as(who).send("POST", `${path}?group=my-team`, { text, replyTo })).json();
    const first = await post("jordan", "First");
    const second = await post("sam", "Second");
    const answer = await post("sam", "Answer", first.id);
    const deeper = await post("alex", "Answer to the answer", answer.id);
    // In the first's thread, quoting the one it answers.
    expect(answer).toMatchObject({ replyTo: first.id, quotes: first.id });
    expect(deeper).toMatchObject({ replyTo: first.id, quotes: answer.id });
    const read = async (q: Record<string, string>) => {
      const body = await (
        await as("sam").get(
          `/api/v1/team-conversation?${new URLSearchParams({ group: "my-team", ...q })}`,
        )
      ).json();
      const texts = (x: { text: string }[]) => x.map((m) => m.text);
      return { ...body, texts: texts(body.messages), quotedTexts: texts(body.quoted) };
    };
    const page = await read({ by: "message", limit: "2" });
    expect(page).toMatchObject({
      texts: ["Answer", "Answer to the answer"],
      quotedTexts: ["First"],
      hasOlder: true,
    });
    // Whoever wrote what's quoted is named too.
    expect(page.people.map((p: { username: string }) => p.username)).toContain("jordan");
    expect(await read({ by: "message", limit: "2", before: page.start })).toMatchObject({
      texts: ["First", "Second"],
      quotedTexts: [],
      hasOlder: false,
    });
    // Back to a message, and no further: not to its thread.
    expect((await read({ by: "message", limit: "1", message: second.id })).texts).toEqual([
      "Second",
      "Answer",
      "Answer to the answer",
    ]);
    // By thread, as before.
    expect(await read({ limit: "1" })).toMatchObject({ texts: ["Second"], quotedTexts: [] });
    // What was quoted is deleted: its answer still says it answered one that's gone.
    await as("sam").send("DELETE", `${path}/${answer.id}?group=my-team`);
    const left = await read({ by: "message" });
    expect(left.messages.at(-1)).toMatchObject({ replyTo: first.id, quotes: answer.id });
    expect(left.quotedTexts).toEqual([]);
    const late = await as("sam").send("POST", `${path}?group=my-team`, {
      text: "Too late",
      replyTo: answer.id,
    });
    expect(late.status).toBe(404);
    expect((await late.json()).message).toContain("has been deleted");
    // So too for the first of a thread (#624 review).
    await as("jordan").send("DELETE", `${path}/${first.id}?group=my-team`);
    expect((await read({ by: "message" })).messages.at(-1)).toMatchObject({
      replyTo: null,
      quotes: answer.id,
    });
  });

  it("keeps a team conversation: messages, answers, mentions, reactions (#323)", async () => {
    const { as, store } = await setup();
    const q = "?group=my-team";
    const M = "gid://gitlab/Milestone/1";
    const post = (who: Who, body: object) =>
      as(who).send("POST", `/api/v1/team-conversation/messages${q}`, body);
    const list = async (milestone?: string) =>
      (
        await (
          await as("sam").get(
            `/api/v1/team-conversation${q}${milestone ? `&milestone=${encodeURIComponent(milestone)}` : ""}`,
          )
        ).json()
      ).messages as {
        id: string;
        text: string;
        replyTo: string | null;
        reactions: { emoji: string; authors: number[] }[];
      }[];
    // Jordan writes to the team, mentioning Sam.
    const first = await post("jordan", { text: "Retros by Thursday, @sam", milestone: M });
    expect(first.status).toBe(201);
    const note = await first.json();
    expect(note).toMatchObject({ author: 4, milestone: M, replyTo: null });
    const samNotes = await store.notifications(3, 10);
    expect(samNotes).toMatchObject([{ kind: "team_mention", message: note.id }]);
    // Sam answers; Alex answers Sam's answer: both under Jordan's note, and each author told.
    const answer = await (await post("sam", { text: "On it", replyTo: note.id })).json();
    expect(answer).toMatchObject({ replyTo: note.id, milestone: M });
    const deeper = await (await post("alex", { text: "Me too", replyTo: answer.id })).json();
    expect(deeper.replyTo).toBe(note.id);
    expect((await store.notifications(4, 10)).map((n) => n.kind)).toEqual(["team_reply"]);
    expect((await store.notifications(3, 10)).map((n) => n.kind)).toEqual([
      "team_reply",
      "team_mention",
    ]);
    expect((await list(M)).map((m) => m.text)).toEqual([
      "Retros by Thursday, @sam",
      "On it",
      "Me too",
    ]);
    expect(await list("gid://gitlab/Milestone/99")).toEqual([]);
    // Only its author edits; an edit tells only who it newly mentions.
    const path = `/api/v1/team-conversation/messages/${note.id}${q}`;
    expect((await as("sam").send("PATCH", path, { text: "x" })).status).toBe(403);
    expect(
      (await as("jordan").send("PATCH", path, { text: "Retros by Thursday, @sam @alex" })).status,
    ).toBe(200);
    expect((await store.notifications(2, 10)).map((n) => n.kind)).toEqual(["team_mention"]);
    expect(await store.notifications(3, 10)).toHaveLength(2);
    // Reactions: the team's emoji only, once each, taken back.
    const react = (who: Who, emoji: string, on = true) =>
      as(who).send("PUT", `/api/v1/team-conversation/messages/${note.id}/reactions${q}`, {
        emoji,
        on,
      });
    expect((await react("sam", "👍")).status).toBe(200);
    expect((await react("sam", "👍")).status).toBe(200);
    expect((await react("sam", "🦄")).status).toBe(400);
    expect((await list(M))[0]?.reactions).toEqual([{ emoji: "👍", authors: [3] }]);
    await react("sam", "👍", false);
    expect((await list(M))[0]?.reactions).toEqual([]);
    // The history reads it back with the standups.
    const day = note.createdAt.slice(0, 10);
    const history = await (
      await as("jordan").get(
        `/api/v1/standups/history${q}&from=${day}&to=${day}&today=${day}&entries=true`,
      )
    ).json();
    expect(history.messages.map((m: { text: string }) => m.text)).toContain("On it");
    // Delete: yours, or anyone's as a lead; answers stay, answering the team.
    const answerPath = `/api/v1/team-conversation/messages/${answer.id}${q}`;
    expect((await as("alex").send("DELETE", answerPath)).status).toBe(403);
    expect((await as("jordan").send("DELETE", path)).status).toBe(204);
    const left = await list(M);
    expect(left.map((m) => m.text)).toEqual(["On it", "Me too"]);
    expect(left.every((m) => m.replyTo === null)).toBe(true);
    // Its notifications went with it.
    expect((await store.notifications(3, 10)).map((n) => n.kind)).toEqual(["team_reply"]);
    // Imported, back-dated, telling nobody, and only once.
    const imp = {
      messages: [
        {
          key: "mid",
          author: "jordan",
          text: "Mid-sprint check, @sam",
          createdAt: "2026-11-29T08:05:00Z",
          milestone: M,
          reactions: [{ author: "alex", emoji: "👍" }],
          // Pinned as it was (#521 review).
          pinned: { by: "sam", at: "2026-11-29T09:00:00Z" },
        },
        {
          key: "ans",
          author: "sam",
          text: "Thanks",
          createdAt: "2026-11-30T01:00:00Z",
          replyTo: "mid",
        },
      ],
    };
    const before = (await store.notifications(3, 10)).length;
    const r1 = await (await as("jordan").send("POST", `/api/v1/standups/import${q}`, imp)).json();
    expect(r1).toMatchObject({ messages: 2 });
    const r2 = await (await as("jordan").send("POST", `/api/v1/standups/import${q}`, imp)).json();
    expect(r2).toMatchObject({ messages: 0 });
    expect((await store.notifications(3, 10)).length).toBe(before);
    const imported = (await list(M)).filter((m) => m.text.startsWith("Mid") || m.text === "Thanks");
    expect(imported[0]?.reactions).toEqual([{ emoji: "👍", authors: [2] }]);
    expect(imported[1]?.replyTo).toBe(imported[0]?.id);
    expect(imported[0]?.pinned).toEqual({ by: 3, at: "2026-11-29T09:00:00.000Z" });
    expect(imported[1]?.pinned).toBeNull();
    // Answers before what they answer, in any order: still threaded, in its sprint; times in UTC.
    const out = await (
      await as("jordan").send("POST", `/api/v1/standups/import${q}`, {
        messages: [
          {
            key: "a2",
            author: "alex",
            text: "Answer to an answer",
            createdAt: "2026-12-01T03:00:00+08:00",
            replyTo: "a1",
          },
          {
            key: "a1",
            author: "sam",
            text: "First answer",
            createdAt: "2026-12-01T02:00:00Z",
            replyTo: "top",
          },
          {
            key: "top",
            author: "jordan",
            text: "Top",
            createdAt: "2026-12-01T01:00:00Z",
            milestone: M,
          },
        ],
      })
    ).json();
    expect(out).toMatchObject({ messages: 3 });
    const thread = (await list(M)).filter((m) =>
      ["Top", "First answer", "Answer to an answer"].includes(m.text),
    );
    const topId = thread.find((m) => m.text === "Top")?.id;
    expect(thread.filter((m) => m.text !== "Top").every((m) => m.replyTo === topId)).toBe(true);
    // Each quotes exactly what it answers (#624 review).
    const exact = Object.fromEntries(
      (await store.teamMessages(5, {})).map((m) => [m.text, { id: m.id, quotes: m.quotes }]),
    );
    expect(exact["First answer"]?.quotes).toBe(topId);
    expect(exact["Answer to an answer"]?.quotes).toBe(exact["First answer"]?.id);
    const offset = (await store.teamMessages(5, {})).find((m) => m.text === "Answer to an answer");
    expect(offset?.createdAt).toBe("2026-11-30T19:00:00.000Z");
    // An answer is in its message's sprint, whatever sprint is sent.
    const elsewhere = await (
      await post("sam", {
        text: "Late answer",
        replyTo: topId,
        milestone: "gid://gitlab/Milestone/99",
      })
    ).json();
    expect(elsewhere.milestone).toBe(M);
    // A message in no sprint shows in every sprint's conversation.
    await post("jordan", { text: "Housekeeping, any sprint" });
    expect((await list("gid://gitlab/Milestone/99")).map((m) => m.text)).toEqual([
      "Housekeeping, any sprint",
    ]);
  });

  it("sorts open issues into the backlog or blocked, written as labels (#335)", async () => {
    const { as, writes, backlog } = await setup();
    // Two more open issues: one new, one with no labels.
    backlog.push(
      {
        ...backlog[0],
        workItemId: "gid://gitlab/WorkItem/11",
        ref: "my-team/core#11",
        iid: 11,
        title: "New one",
        labels: ["status::New"],
      },
      {
        ...backlog[0],
        workItemId: "gid://gitlab/WorkItem/12",
        ref: "my-team/core#12",
        iid: 12,
        title: "Bare",
        labels: [],
      },
    );
    const url =
      "/api/v1/plans?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23";
    const placeOfRef = (body: { candidates: { ref: string; place: string }[] }, ref: string) =>
      body.candidates.find((c) => c.ref === ref)?.place;
    // Not sorting (no backlog label): everything is in the backlog, and sorting is refused.
    const off = await (await as("jordan").get(url)).json();
    expect(off.sortLabels).toBeNull();
    expect(placeOfRef(off, "my-team/core#11")).toBe("backlog");
    const items = off.items;
    expect(
      (
        await as("jordan").send("PUT", url, {
          goal: "",
          items,
          sorting: [{ ref: "my-team/core#11", to: "backlog" }],
        })
      ).status,
    ).toBe(400);
    // The team sorts: unsorted until sorted; Ready counts as sorted.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: {
        backlogLabel: "status::In Refinement",
        unsortedLabels: ["status::New"],
        blockedLabel: "status::Blocked",
      },
    });
    const on = await (await as("jordan").get(url)).json();
    expect(on.sortLabels).toMatchObject({
      backlog: "status::In Refinement",
      blocked: "status::Blocked",
    });
    expect(placeOfRef(on, "my-team/core#11")).toBe("unsorted");
    expect(placeOfRef(on, "my-team/core#12")).toBe("unsorted");
    expect(placeOfRef(on, "my-team/core#7")).toBe("backlog");
    // Sorted and saved: previewed as label changes, nothing written yet.
    const saved = await (
      await as("jordan").send("PUT", url, {
        goal: "",
        items,
        sorting: [
          { ref: "my-team/core#11", to: "backlog" },
          { ref: "my-team/core#12", to: "blocked" },
        ],
      })
    ).json();
    expect(saved.sorting).toHaveLength(2);
    expect(saved.changes.filter((c: { kind: string }) => c.kind === "label")).toEqual([
      expect.objectContaining({
        ref: "my-team/core#11",
        from: "Unsorted (status::New)",
        to: "Backlog (status::In Refinement)",
      }),
      expect.objectContaining({
        ref: "my-team/core#12",
        from: "Unsorted",
        to: "Blocked (status::Blocked)",
      }),
    ]);
    expect(writes.filter((w) => "labels" in (w.change as object))).toEqual([]);
    // A ticket sorted twice, or not there, is refused.
    expect(
      (
        await as("jordan").send("PUT", url, {
          goal: "",
          items,
          sorting: [{ ref: "my-team/core#99", to: "backlog" }],
        })
      ).status,
    ).toBe(400);
    // Written: the labels go with the plan.
    const commit = url.replace("/plans?", "/plans/commit?");
    const res = await as("jordan").send("POST", commit, { overrideReason: "testing sorting" });
    expect(res.status).toBe(200);
    expect(writes.filter((w) => "labels" in (w.change as object))).toEqual([
      {
        id: "my-team/core#11",
        change: { labels: { add: ["status::In Refinement"], remove: ["status::New"] } },
      },
      { id: "my-team/core#12", change: { labels: { add: ["status::Blocked"], remove: [] } } },
    ]);
    // Written: the sorting is cleared, so GitLab's labels say where each issue is from now on.
    expect((await (await as("jordan").get(url)).json()).sorting).toEqual([]);
    // Contradictory labels are refused.
    const bad = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { blockedLabel: "on-hold" },
    });
    expect(bad.status).toBe(400);
  });

  it("changes a planned ticket's label to To Do, as GitLab spells it (#631)", async () => {
    const { as, writes, backlog, planning, clock } = await setup();
    backlog[0] = {
      ...(backlog[0] as (typeof backlog)[number]),
      workItemId: "gid://gitlab/WorkItem/7",
      labels: ["status::Backlog"],
    } as (typeof backlog)[number];
    planning.groupLabels = ["bug", "status::To Do"];
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { backlogLabel: "status::Backlog", unsortedLabels: ["status::New"] },
    });
    const url =
      "/api/v1/plans?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23";
    const now = await (await as("jordan").get(url)).json();
    const ref = "my-team/core#7";
    const saved = await (
      await as("jordan").send("PUT", url, {
        goal: "",
        items: [
          ...now.items,
          { ref, assignees: ["sam"], startDate: null, dueDate: null, dropFirst: false },
        ],
      })
    ).json();
    expect(
      saved.changes.find((c: { ref: string; kind: string }) => c.ref === ref && c.kind === "label"),
    ).toMatchObject({ from: "Backlog (status::Backlog)", to: "To Do (status::To Do)" });
    const commit = url.replace("/plans?", "/plans/commit?");
    await as("jordan").send("POST", commit, { overrideReason: "testing labels" });
    expect(writes.filter((w) => w.id === ref)).toEqual([
      { id: ref, change: { labels: { add: ["status::To Do"], remove: ["status::Backlog"] } } },
    ]);
    // Taken out: its label goes first, so it isn't lost when the rest fails (core#2 always does).
    planning.labels[2] = ["status::To Do"];
    clock.t += 6 * 60_000;
    writes.length = 0;
    await as("jordan").send("PUT", url, {
      goal: "",
      items: now.items.filter((i: { ref: string }) => i.ref !== "my-team/core#2"),
    });
    const failed = await (
      await as("jordan").send("POST", commit, { overrideReason: "testing labels" })
    ).json();
    expect(failed.results).toContainEqual(
      expect.objectContaining({ ref: "my-team/core#2", ok: false }),
    );
    expect(writes).toContainEqual({
      id: "my-team/core#2",
      change: { labels: { add: ["status::Backlog"], remove: ["status::To Do"] } },
    });
  });

  it("shows referenced tickets' titles, read as the reader (#221)", async () => {
    const { as, gl } = await setup();
    const titles = async (refs: string) =>
      (
        await as("sam").get(`/api/v1/refs/titles?group=my-team&refs=${encodeURIComponent(refs)}`)
      ).json();
    const first = await titles(
      "my-team/core#1,my-team/core#2,my-team/core!7,my-team/core#99,my-team/app#1,not a ref",
    );
    expect(first.refs).toEqual(
      expect.arrayContaining([
        { ref: "my-team/core#1", title: "Fix the parser retries", state: "opened" },
        { ref: "my-team/core#2", title: "Load test harness", state: "closed" },
        { ref: "my-team/core!7", title: "Parser retries", state: "merged" },
      ]),
    );
    // Unknown, unseen or not a reference: left out, and not to be asked again.
    expect(first.refs).toHaveLength(3);
    expect(first.unresolved).toEqual([]);
    // One request per project and kind: core issues, core merge requests, app issues.
    expect(gl.state.titleCalls).toBe(3);
    // Asked again within the minute: from the cache, not GitLab.
    await titles("my-team/core#1,my-team/core!7");
    expect(gl.state.titleCalls).toBe(3);
    // GitLab busy (a rate limit, an error): said so, not taken as "none", and not remembered.
    gl.state.appStatus = 429;
    expect((await titles("my-team/app#2")).unresolved).toEqual(["my-team/app#2"]);
    gl.state.appStatus = 503;
    expect((await titles("my-team/app#2")).unresolved).toEqual(["my-team/app#2"]);
    // A sign-in GitLab no longer takes: the answer says so (sign in again), not "no titles".
    gl.state.appStatus = 401;
    expect(
      (
        await as("sam").get(
          `/api/v1/refs/titles?group=my-team&refs=${encodeURIComponent("my-team/app#3")}`,
        )
      ).status,
    ).toBe(401);
    // Too many at once is refused.
    const many = Array.from({ length: 51 }, (_, i) => `my-team/core#${i + 1}`).join(",");
    expect(
      (await as("sam").get(`/api/v1/refs/titles?group=my-team&refs=${encodeURIComponent(many)}`))
        .status,
    ).toBe(400);
  });

  it("is over for getting ready once a retro on its own day is finished (#581)", async () => {
    const { as } = await setup();
    const G = "group=my-team";
    // The retro on the sprint's last day; the session on the next sprint's first.
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroDay: "last", sessionDay: "first" },
    });
    const kind = async () =>
      (await (await as("sam").get(`/api/v1/prep?${G}&today=2026-11-27`)).json()).ritual?.kind;
    expect(await kind()).toBe("retro");
    const { retro } = await (
      await as("jordan").send("POST", `/api/v1/retros?${G}`, {
        milestone: "gid://gitlab/Milestone/1",
      })
    ).json();
    expect(await kind()).toBe("retro");
    await as("jordan").send("PATCH", `/api/v1/retros/${retro.id}?${G}`, { phase: "done" });
    expect(await kind()).toBe("session");
  });

  it("opens the checklist by each person's own working days (#579)", async () => {
    const { as } = await setup();
    const prep = async (who: "sam" | "jordan", today: string) =>
      (await as(who).get(`/api/v1/prep?group=my-team&today=${today}`)).json();
    // Sam's away Wed 25 Nov to the session on Fri 27: two days before they go, not while away.
    const res = await as("sam").send("POST", "/api/v1/availability/time-off?group=my-team", {
      gitlabUserId: 3,
      kind: "leave",
      startDate: "2026-11-25",
      endDate: "2026-11-27",
    });
    expect(res.status).toBe(201);
    expect(await prep("sam", "2026-11-23")).toMatchObject({ from: "2026-11-21", shown: true });
    expect(await prep("jordan", "2026-11-23")).toMatchObject({ from: "2026-11-25", shown: false });
    // Their last working day before it (#581), when Today starts to warn.
    expect((await prep("sam", "2026-11-23")).lastDay).toBe("2026-11-24");
    expect((await prep("jordan", "2026-11-23")).lastDay).toBe("2026-11-26");
    // Jordan goes from weekdays to Mondays only on the 25th: each day by the pattern it has.
    for (const body of [
      { days: [1, 1, 1, 1, 1, 0, 0] },
      { days: [1, 0, 0, 0, 0, 0, 0], from: "2026-11-25" },
    ]) {
      const set = "/api/v1/availability/patterns/4?group=my-team";
      expect((await as("jordan").send("PUT", set, body)).status).toBe(200);
    }
    expect(await prep("jordan", "2026-11-23")).toMatchObject({ from: "2026-11-21", shown: true });
  });

  it("gives each person a checklist to get ready for the next ritual (#204)", async () => {
    const { as } = await setup();
    const prep = async (who: "sam" | "jordan", today: string) =>
      (await as(who).get(`/api/v1/prep?group=my-team&today=${today}`)).json();
    const early = await prep("sam", "2026-11-23");
    // The session on the sprint's last day (Fri 27 Nov); two working days before, from Wed.
    // On the day the retro and the session share, it's the sprint session's (#235).
    expect(early.ritual).toMatchObject({
      kind: "session",
      name: "Sprint session",
      date: "2026-11-27",
    });
    expect(early.from).toBe("2026-11-25");
    expect(early.shown).toBe(false);
    // Leads have their own items too.
    expect(early.items.every((i: { who: string }) => i.who === "everyone")).toBe(true);
    expect((await prep("jordan", "2026-11-23")).items.length).toBeGreaterThan(early.items.length);
    expect((await prep("sam", "2026-11-25")).shown).toBe(true);

    const milestone = early.ritual.milestone.id;
    const tick = (who: "sam" | "jordan", item: string, done = true, m = milestone) =>
      as(who).send("PUT", "/api/v1/prep/ticks?group=my-team&today=2026-11-25", {
        milestone: m,
        item,
        done,
      });
    const res = await tick("sam", "retro-notes");
    expect(res.status).toBe(200);
    const after = await res.json();
    expect(after.items.find((i: { id: string }) => i.id === "retro-notes").done).toBe(true);
    // Per person: Jordan's is untouched; unticking works.
    const jordan = await prep("jordan", "2026-11-25");
    expect(jordan.items.find((i: { id: string }) => i.id === "retro-notes").done).toBe(false);
    await tick("sam", "retro-notes", false);
    expect(
      (await prep("sam", "2026-11-25")).items.find((i: { id: string }) => i.id === "retro-notes")
        .done,
    ).toBe(false);
    // Only the checklist in hand: another sprint, an unknown item, or a lead's item for Sam.
    expect((await tick("sam", "retro-notes", true, "gid://gitlab/Milestone/2")).status).toBe(404);
    expect((await tick("sam", "no-such-item")).status).toBe(404);
    expect((await tick("sam", "goal-draft")).status).toBe(404);
    expect((await tick("jordan", "goal-draft")).status).toBe(200);
    // Before it shows on Today, it can be ticked already (the Get ready page, #293).
    expect(
      (
        await as("sam").send("PUT", "/api/v1/prep/ticks?group=my-team&today=2026-11-23", {
          milestone,
          item: "time-off",
          done: true,
        })
      ).status,
    ).toBe(200);
    // Not once the ritual is past: the next one is another sprint's.
    expect(
      (
        await as("sam").send("PUT", "/api/v1/prep/ticks?group=my-team&today=2026-11-28", {
          milestone,
          item: "time-off",
          done: true,
        })
      ).status,
    ).toBe(404);

    // Leads change the checklist: its items and how many working days before.
    const set = (prep: unknown) =>
      as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", { prep });
    expect(
      (
        await set({
          daysBefore: 0,
          items: [{ id: "notes", text: "Write retro notes", who: "everyone", link: "retro" }],
        })
      ).status,
    ).toBe(200);
    const custom = await prep("sam", "2026-11-26");
    expect(custom.shown).toBe(false); // only on the day itself now
    expect(custom.items.map((i: { id: string }) => i.id)).toEqual(["notes"]);
    expect((await prep("sam", "2026-11-27")).shown).toBe(true);
    const twice = { id: "a", text: "x", who: "everyone", link: null };
    expect((await set({ items: [twice, twice] })).status).toBe(400);
    expect(
      (
        await as("sam").send("PATCH", "/api/v1/team-settings?group=my-team", {
          prep: { daysBefore: 3 },
        })
      ).status,
    ).toBe(403);
    // A session started early, to try it (today, 23 Nov), doesn't end getting ready for it
    // (#488): only one started on its day does (see the cadence's own tests).
    const run = `/api/v1/sessions?group=my-team&milestone=${encodeURIComponent(milestone)}`;
    await as("jordan").send("PATCH", run, { current: 0 });
    await as("jordan").send("PATCH", run, { current: -1 });
    expect((await prep("sam", "2026-11-27")).ritual).toMatchObject({
      kind: "session",
      milestone: { id: milestone },
    });
  });

  it("saves a checklist item's former shipped wording as today's (#275)", async () => {
    const { as } = await setup();
    const res = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      prep: {
        items: [
          {
            id: "retro-actions",
            text: "Check the actions you took on at the last retro are done",
            who: "everyone",
            link: "retro",
          },
        ],
      },
    });
    expect(res.status).toBe(200);
    const saved = (await res.json()).settings.prep.items;
    expect(saved[0].text).toBe(
      "Did the actions from the last retro get done? The team goes through them together at the start of the retro, so say how each one went",
    );
  });

  it("lists someone's tickets waiting on others, quietest first (#273)", async () => {
    const { as } = await setup();
    const res = await as("sam").get("/api/v1/waiting?group=my-team");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ username: "sam", followUpDays: 5, truncated: false });
    expect(
      body.items.map(
        (i: { ref: string; quietDays: number; followUp: boolean; milestone: unknown }) => [
          i.ref,
          i.quietDays,
          i.followUp,
          i.milestone,
        ],
      ),
    ).toEqual([
      ["my-team/core#8", 11, true, null],
      ["my-team/core#10", 2, false, { id: "gid://gitlab/Milestone/1", title: "Sprint 2" }],
    ]);
    // Anyone in the team can look at another person's; not at someone outside it.
    const jordan = await (
      await as("jordan").get("/api/v1/waiting?group=my-team&username=Sam")
    ).json();
    expect(jordan.items).toHaveLength(2);
    expect((await as("jordan").get("/api/v1/waiting?group=my-team&username=jordan")).status).toBe(
      200,
    );
    expect((await as("sam").get("/api/v1/waiting?group=my-team&username=contractor")).status).toBe(
      404,
    );
    // The team's setting: 0 never asks for a follow-up.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      rag: { amberWaitingDays: 0 },
    });
    const off = await (await as("sam").get("/api/v1/waiting?group=my-team")).json();
    expect(off.followUpDays).toBe(0);
    expect(off.items.map((i: { followUp: boolean }) => i.followUp)).toEqual([false, false]);
  });

  it("checks each ticket's status against where it is, in the sprint and out of it", async () => {
    const { as, backlog } = await setup();
    backlog.push({
      ...backlog[0],
      ref: "my-team/core#12",
      iid: 12,
      labels: ["status::Review"],
    } as never);
    const url = `/api/v1/ticket-checks?group=my-team&milestone=${encodeURIComponent("gid://gitlab/Milestone/1")}`;
    const res = await as("sam").get(url);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.checking).toBe(true);
    const seen = body.outside.find((i: { ref: string }) => i.ref === "my-team/core#12");
    expect(seen).toMatchObject({ stage: "review" });
    expect(seen.advice[0].problem).toBe("Review, but not in a sprint and nobody assigned");
    // Ready, and not sorted by this team: nothing to say.
    expect(body.outside.some((i: { ref: string }) => i.ref === "my-team/core#7")).toBe(false);
    expect(
      body.sprint.map((i: { ref: string; advice: { problem: string }[] }) => [
        i.ref,
        i.advice.map((a) => a.problem),
      ]),
    ).toEqual([
      ["my-team/core#1", ["No status"]],
      ["my-team/core#2", ["No status"]],
      ["my-team/core#3", ["No status"]],
    ]);
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { checkStatuses: false },
    });
    expect(await (await as("sam").get(url)).json()).toEqual({
      checking: false,
      sprint: [],
      outside: [],
      truncated: false,
    });
  });

  it("says who closed a ticket with nothing saying why, and still checks when that can't be read", async () => {
    const { as, planning, backlog } = await setup();
    planning.closed = [1];
    planning.labels[1] = ["status::Closed"];
    const alex = { username: "alex", name: "Alex", avatarUrl: null };
    const closed = (iid: number) => ({
      ...backlog[0],
      ref: `my-team/core#${iid}`,
      iid,
      state: "closed",
      labels: ["status::Closed"],
    });
    planning.closings = (inSprint) => [{ item: closed(inSprint ? 1 : 20), by: alex }];
    const url = `/api/v1/ticket-checks?group=my-team&milestone=${encodeURIComponent("gid://gitlab/Milestone/1")}`;
    const read = async () =>
      (await (await as("sam").get(url)).json()) as {
        sprint: { ref: string; unexplained: unknown; advice: { problem: string }[] }[];
        outside: { ref: string; unexplained: unknown }[];
        truncated: boolean;
      };
    const found = await read();
    // Dropped from the backlog during the sprint.
    expect(found.outside).toMatchObject([{ ref: "my-team/core#20", unexplained: { by: alex } }]);
    const first = found.sprint.find((i) => i.ref === "my-team/core#1");
    expect(first).toMatchObject({
      unexplained: { by: alex },
      advice: [{ problem: "Closed, with no comment saying why" }],
    });
    // Closed by a bot: nobody is named, so it's for whoever was assigned.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      members: { notPeople: ["Alex"] },
    });
    expect((await read()).sprint.find((i) => i.ref === "my-team/core#1")?.unexplained).toEqual({
      by: null,
    });
    planning.closings = () => {
      throw new GitLabError("GitLab answered 502", 502);
    };
    const without = await read();
    expect(without.sprint.map((i) => i.ref)).toEqual(["my-team/core#2", "my-team/core#3"]);
    expect(without.truncated).toBe(true);
  });

  it("asks each person to ready their own next-sprint tickets, the backlog owner to sign off (#390)", async () => {
    const { as, milestones, clock, gl, planning } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    // The team's checks without a priority, and a shorter why; core#2 says nothing yet.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      session: { ready: { needs: ["why", "criteria", "estimate"], whyLength: 10 } },
    });
    gl.state.issueFields[2] = { description: "tbd" };
    const item = async (who: Who, id: string) =>
      (
        (await (await as(who).get("/api/v1/prep?group=my-team&today=2026-11-25")).json()) as {
          items: {
            id: string;
            text: string;
            check: {
              state: string;
              summary: string;
              items: { ref: string; why: string }[];
            } | null;
          }[];
        }
      ).items.find((i) => i.id === id);
    // Sam's own: core#2 misses its why and criteria; core#1 has what it needs.
    const sam = await item("sam", "next-estimates");
    expect(sam?.text).toContain("an estimate is yours to give");
    expect(sam?.check).toMatchObject({
      state: "todo",
      summary: "1 ticket of yours in Sprint 3 to get ready",
      items: [
        {
          ref: "my-team/core#2",
          why: "needs a description saying why and acceptance criteria (a task list)",
        },
      ],
    });
    // The lead: two for their OK, one waiting on its assignees (not theirs to do).
    const lead = await item("jordan", "backlog-ready");
    expect(lead?.check?.state).toBe("todo");
    expect(lead?.check?.summary).toBe(
      "2 tickets in Sprint 3 for you to see to; 1 waiting on their assignees",
    );
    expect(lead?.check?.items.map((i) => [i.ref, i.why])).toEqual([
      ["my-team/core#1", "passes every check: yours to mark Ready"],
      ["my-team/core#3", "passes every check: yours to mark Ready"],
      [
        "my-team/core#2",
        // Jordan, the lead, is one of them: "you".
        "waiting on sam and you: needs a description saying why and acceptance criteria (a task list)",
      ],
    ]);
    // Done ones are past refinement: left out of both.
    planning.closed = [1, 3];
    clock.t += 10 * 60_000; // past the cached sprint
    const after = await item("jordan", "backlog-ready");
    expect(after?.check).toMatchObject({
      state: "info",
      summary: "1 ticket in Sprint 3 waiting on their assignees",
    });
  });

  it("shows a sprint's changed dates at once when asked for GitLab as it is now (#577)", async () => {
    const { as, milestones, clock } = await setup();
    const ends = async (extra = "") =>
      JSON.stringify(
        (
          (await (
            await as("sam").get(
              `/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-12-31${extra}`,
            )
          ).json()) as { events: { kind: string; startDate: string; endDate?: string }[] }
        ).events.filter((e) => e.kind.startsWith("sprint")),
      );
    const before = await ends();
    milestones[0] = { ...milestones[0], title: "Sprint 2, longer", dueDate: "2026-12-04" } as never;
    clock.t += 30_000;
    expect(await ends()).toBe(before);
    expect(await ends("&refresh=true")).not.toBe(before);
  });

  it("checks against GitLab as it is now when asked, not the kept copy (#577)", async () => {
    const { as, clock, planning } = await setup();
    const unfinished = async (extra = "") =>
      (
        (await (
          await as("sam").get(`/api/v1/prep?group=my-team&today=2026-11-25${extra}`)
        ).json()) as { items: { id: string; check: { items: { ref: string }[] } | null }[] }
      ).items
        .find((i) => i.id === "incomplete")
        ?.check?.items.map((i) => i.ref);
    const before = await unfinished();
    expect(before).toContain("my-team/core#1");
    planning.closed = [1];
    clock.t += 30_000;
    expect(await unfinished()).toEqual(before);
    const now = before?.filter((r) => r !== "my-team/core#1");
    expect(await unfinished("&refresh=true")).toEqual(now);
    // And kept, for the next read.
    expect(await unfinished()).toEqual(now);
  });

  it("asks everyone how each of last retro's actions went, and shows the retro who said what (#594)", async () => {
    const { as, milestones, retroStore, gl } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/0",
      title: "Sprint 1",
      startDate: "2026-11-02",
      dueDate: "2026-11-13",
    } as never);
    const G = "group=my-team";
    const earlier = (
      await (
        await as("jordan").send("POST", `/api/v1/retros?${G}`, {
          milestone: "gid://gitlab/Milestone/0",
        })
      ).json()
    ).retro as { id: string };
    await as("jordan").send("PATCH", `/api/v1/retros/${earlier.id}?${G}`, { phase: "actions" });
    for (const [text, owner] of [
      ["Sam's, brought in", "sam"],
      ["The team's, brought in", null],
      ["Jordan's, brought in", "jordan"],
      ["Sam's, with an issue", "sam"],
      ["The team's, with an issue", null],
    ] as const) {
      await as("jordan").send("POST", `/api/v1/retros/${earlier.id}/actions?${G}`, { text, owner });
    }
    const actions = await retroStore.actions(earlier.id);
    for (const a of actions.slice(0, 3)) {
      // Approved with no issue, as notes brought in from before are.
      await retroStore.claimAction(earlier.id, a.id);
      await retroStore.approveAction(earlier.id, a.id, null);
    }
    for (const a of actions.slice(3)) {
      await as("jordan").send("POST", `/api/v1/retros/${earlier.id}/actions/${a.id}/approve?${G}`, {
        project: "my-team/core",
      });
    }
    type Item = {
      id: string;
      done: boolean;
      ticked: boolean;
      check: {
        state: string;
        summary: string;
        actions: { id: string; text: string; answer: string | null; note: string }[];
      };
    };
    const pick = (body: { items: Item[] }) => body.items.find((i) => i.id === "retro-actions");
    const item = async (who: Who) =>
      pick(await (await as(who).get(`/api/v1/prep?${G}&today=2026-11-25`)).json());
    const M = milestones[0]?.id as string;
    const say = (who: Who, id: string, body: object, milestone = M) =>
      as(who).send("PUT", `/api/v1/prep/last-actions/${id}?${G}&today=2026-11-25`, {
        milestone,
        ...body,
      });
    // Everyone sees them all, with whose each is and where its issue stands.
    const sam = await item("sam");
    expect(sam?.check).toMatchObject({
      state: "todo",
      summary: "5 actions from Sprint 1's retro to answer",
      actions: [
        { text: "Sam's, brought in", mine: true, issue: null, answer: null },
        { text: "The team's, brought in", owner: null, mine: false },
        { text: "Jordan's, brought in", owner: { username: "jordan" }, mine: false },
        { text: "Sam's, with an issue", mine: true, issue: { state: "open" } },
        { text: "The team's, with an issue", owner: null, issue: { state: "open" } },
      ],
    });
    gl.state.issueState = "closed";
    const ids = sam?.check.actions.map((a) => a.id) ?? [];

    // The retro being got ready for, open already.
    const now = (
      await (await as("jordan").send("POST", `/api/v1/retros?${G}`, { milestone: M })).json()
    ).retro as { id: string; version: number };
    // Answered one by one: done with the last answer, and not once one is taken back.
    const first = await say("sam", ids[0] as string, { answer: "partly", note: " Twice " });
    expect(first.status).toBe(200);
    expect(pick(await first.json())).toMatchObject({
      done: false,
      check: { state: "todo", summary: "4 of 5 actions from Sprint 1's retro to answer" },
    });
    // However many at once.
    await Promise.all(ids.slice(1).map((id) => say("sam", id, { answer: "done" })));
    const ready = async () =>
      (await (await as("alex").get(`/api/v1/prep/team?${G}&today=2026-11-25`)).json()).people.find(
        (p: { username: string }) => p.username === "sam",
      ).ticked;
    expect(await ready()).toBe(1);
    expect(await item("sam")).toMatchObject({
      done: true,
      ticked: false,
      check: { state: "done", summary: "You've answered for all 5 actions from Sprint 1's retro" },
    });
    await say("sam", ids[1] as string, { answer: null });
    expect(await item("sam")).toMatchObject({ done: false, ticked: false });
    expect(await ready()).toBe(0);
    // A tick by hand doesn't stand in for the answers.
    await as("sam").send("PUT", `/api/v1/prep/ticks?${G}&today=2026-11-25`, {
      milestone: M,
      item: "retro-actions",
      done: true,
    });
    expect(await item("sam")).toMatchObject({ done: false });
    expect(await ready()).toBe(0);
    // Somebody else's answers are their own; an answer can change.
    expect((await item("jordan"))?.check.actions.every((a) => a.answer === null)).toBe(true);
    await say("jordan", ids[0] as string, { answer: "done" });
    await say("jordan", ids[0] as string, { answer: "not_done", note: "Never saw it" });

    // At the retro: by name, the owner's first, in an anonymous one too.
    await as("jordan").send("PATCH", `/api/v1/retros/${now.id}?${G}`, { hideAuthors: true });
    const state = await (await as("alex").get(`/api/v1/retros/${now.id}?${G}`)).json();
    expect(state.retro.version).toBeGreaterThan(now.version);
    const shown = state.lastActions.find((a: { id: string }) => a.id === ids[0]);
    expect(
      shown.answers.map((x: { person: { username: string }; answer: string; note: string }) => [
        x.person.username,
        x.answer,
        x.note,
      ]),
    ).toEqual([
      ["sam", "partly", "Twice"],
      ["jordan", "not_done", "Never saw it"],
    ]);

    // Only the checklist in hand, and its actions.
    expect((await say("sam", ids[0] as string, { answer: "done" }, "nope")).status).toBe(404);
    expect((await say("sam", crypto.randomUUID(), { answer: "done" })).status).toBe(404);
    expect((await say("sam", ids[0] as string, { answer: "maybe" })).status).toBe(400);
    // Nor once this sprint's retro is over: nobody would see it.
    await retroStore.update(now.id, { phase: "done" });
    expect((await item("sam"))?.check).toEqual({
      state: "done",
      summary: "Sprint 2's retro is finished",
      items: [],
    });
    expect((await say("sam", ids[0] as string, { answer: "done" })).status).toBe(404);
  });

  it("says which of last retro's actions had been carried over already (#594)", async () => {
    const { as, milestones, retroStore } = await setup();
    const sprint = (n: number, startDate: string, dueDate: string) =>
      milestones.push({
        ...milestones[0],
        id: `gid://gitlab/Milestone/9${n}`,
        title: `Sprint ${n}`,
        startDate,
        dueDate,
      } as never);
    sprint(0, "2026-10-19", "2026-10-30");
    sprint(1, "2026-11-02", "2026-11-13");
    const G = "group=my-team";
    const open = async (n: number) =>
      (
        await (
          await as("jordan").send("POST", `/api/v1/retros?${G}`, {
            milestone: `gid://gitlab/Milestone/9${n}`,
          })
        ).json()
      ).retro.id as string;
    const [older, last] = [await open(0), await open(1)];
    const open2 = async () =>
      (
        await (
          await as("jordan").send("POST", `/api/v1/retros?${G}`, { milestone: milestones[0]?.id })
        ).json()
      ).retro.id as string;
    // Not "no actions" while that retro is still to be finished.
    const check = async () =>
      (await (await as("sam").get(`/api/v1/prep?${G}&today=2026-11-25`)).json()).items.find(
        (i: { id: string }) => i.id === "retro-actions",
      ).check;
    expect(await check()).toMatchObject({
      state: "info",
      summary: "Sprint 1's retro isn't finished yet: its actions show here once it is",
    });
    const words = "**The board was out of date**\n- Two cards sat in Review for a week";
    await as("sam").send("POST", `/api/v1/retros/${older}/cards?${G}`, {
      column: "change",
      text: words,
    });
    const card = (await retroStore.cards(older))[0];
    await retroStore.update(older, { phase: "done" });
    const old = await retroStore.addAction(
      older,
      {
        text: "Look at the board weekly",
        owner: null,
        cardId: card?.id as string,
        dueDate: null,
      },
      4,
    );
    const copy = await retroStore.carryAction(
      last,
      { text: old.text, owner: null, dueDate: null, issue: null, carriedFrom: old.id },
      4,
    );
    await retroStore.claimAction(last, copy?.id as string);
    await retroStore.approveAction(last, copy?.id as string, null);
    expect((await check()).actions).toMatchObject([
      {
        text: "Look at the board weekly",
        carriedOverFrom: "Sprint 0",
        // The whole card it first came from (#597), and its writer only where it shows one.
        card: { column: "change", text: words, author: card?.named ? "Sam" : null },
      },
    ]);
    await retroStore.update(older, { hideAuthors: true });
    expect((await check()).actions[0].card).toMatchObject({ text: words, author: null });
    const now = await open2();
    const state = await (await as("jordan").get(`/api/v1/retros/${now}?${G}`)).json();
    expect(state.lastActions[0].from).toEqual({
      title: "The board was out of date",
      column: "change",
      text: words,
      author: null,
    });
    // Shown again or hidden, at once: nothing of it is kept between reads.
    await retroStore.update(older, { hideAuthors: false });
    const again = await (await as("jordan").get(`/api/v1/retros/${now}?${G}`)).json();
    expect(again.lastActions[0].from.author).toBe(card?.named ? "Sam" : null);
    // Nor a card its own retro still hides from others.
    await retroStore.update(older, { phase: "write", cardsWhileWriting: "hidden" });
    expect((await check()).actions[0].card).toBeNull();
  });

  it("tells a lead to open the retro early when the team writes first (#374)", async () => {
    const { as } = await setup();
    const notes = async (who: "sam" | "jordan") =>
      (
        (await (await as(who).get("/api/v1/prep?group=my-team&today=2026-11-25")).json()) as {
          items: { id: string; check: { summary: string } | null }[];
        }
      ).items.find((i) => i.id === "retro-notes")?.check?.summary;
    expect(await notes("jordan")).toContain("jot your notes down");
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      cadence: { retroOrder: "write_first" },
    });
    expect(await notes("jordan")).toContain("open it (Rituals → Retro)");
    // Only leads can open it: others jot their notes down as before.
    expect(await notes("sam")).toContain("jot your notes down");
  });

  it("keeps a standup draft for its writer, until it's posted (#440)", async () => {
    const { as } = await setup();
    const D = "/api/v1/standups/mine/draft?group=my-team&date=2026-11-23";
    const get = async (who: Who) =>
      ((await (await as(who).get(D)).json()) as { draft: Record<string, unknown> | null }).draft;
    expect(await get("sam")).toBeNull();
    const body = {
      tickets: ["my-team/core#2"],
      doneTickets: ["my-team/core#2"],
      nextTickets: [],
      done: "Half the parser",
      next: "",
      blockers: "",
      notes: "",
      rag: "amber",
    };
    const saved = await as("sam").send("PUT", D, body);
    expect(saved.status).toBe(200);
    expect(await get("sam")).toMatchObject({ done: "Half the parser", rag: "amber" });
    expect((await get("sam"))?.savedAt).toMatch(/^\d{4}-/);
    // Only its writer's.
    expect(await get("alex")).toBeNull();
    // A day near now only: not a month back (#441 review).
    expect((await as("sam").send("PUT", D.replace("2026-11-23", "2026-10-01"), body)).status).toBe(
      400,
    );
    // Discarded, then saved again and posted: posting removes it.
    expect((await as("sam").send("DELETE", D)).status).toBe(204);
    expect(await get("sam")).toBeNull();
    await as("sam").send("PUT", D, body);
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Half the parser",
      next: "The other half",
      rag: "amber",
    });
    expect(await get("sam")).toBeNull();
  });

  it("keeps when each person said they're ready, and takes it back (#434)", async () => {
    const { as } = await setup();
    const M = "gid://gitlab/Milestone/1";
    const R = "/api/v1/prep/ready?group=my-team&today=2026-11-23";
    // Only the ritual in hand.
    expect(
      (await as("sam").send("PUT", R, { milestone: "gid://gitlab/Milestone/9", ready: true }))
        .status,
    ).toBe(404);
    const said = await as("sam").send("PUT", R, { milestone: M, ready: true });
    expect(said.status).toBe(200);
    const at = ((await said.json()) as { readyAt: string | null }).readyAt;
    expect(at).toMatch(/^\d{4}-\d\d-\d\dT/);
    // Said again: the first time stands.
    const again = (await (
      await as("sam").send("PUT", R, { milestone: M, ready: true })
    ).json()) as {
      readyAt: string | null;
    };
    expect(again.readyAt).toBe(at);
    // Everyone sees who's ready; only your own is yours to say.
    const team = (await (
      await as("alex").get("/api/v1/prep/team?group=my-team&today=2026-11-23")
    ).json()) as { people: { username: string; readyAt: string | null }[] };
    expect(team.people.find((p) => p.username === "sam")?.readyAt).toBe(at);
    expect(team.people.find((p) => p.username === "alex")?.readyAt).toBeNull();
    // Taken back.
    const back = (await (
      await as("sam").send("PUT", R, { milestone: M, ready: false })
    ).json()) as {
      readyAt: string | null;
    };
    expect(back.readyAt).toBeNull();
  });

  it("says who's ready for the session, from stored data alone (#406)", async () => {
    const { as } = await setup({ requireTickets: true });
    const M = "gid://gitlab/Milestone/1";
    await as("sam").send("PUT", "/api/v1/prep/ticks?group=my-team&today=2026-11-25", {
      milestone: M,
      item: "ticket-status",
      done: true,
    });
    // Today, as the test clock has it (a later day would be written ahead, not posted).
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Work",
      next: "More work",
      rag: "green",
    });
    const retro = (
      (await (
        await as("jordan").send("POST", "/api/v1/retros?group=my-team", { milestone: M })
      ).json()) as { retro: { id: string } }
    ).retro;
    await as("jordan").send("PATCH", `/api/v1/retros/${retro.id}?group=my-team`, {
      phase: "write",
    });
    await as("alex").send("POST", `/api/v1/retros/${retro.id}/cards?group=my-team`, {
      column: "keep",
      text: "Pairing",
    });
    // Anyone in the team can see it.
    const res = await as("alex").get("/api/v1/prep/team?group=my-team&today=2026-11-23");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ritual: { milestone: { id: string } } | null;
      people: {
        username: string;
        items: number;
        ticked: number;
        cards: number | null;
      }[];
    };
    expect(body.ritual?.milestone.id).toBe(M);
    const who = (u: string) => body.people.find((p) => p.username === u);
    expect(who("sam")).toMatchObject({ ticked: 1, cards: 0 });
    // Today's standup isn't getting ready (#444).
    expect(who("sam")).not.toHaveProperty("standup");
    expect(who("sam")?.items).toBeGreaterThan(1);
    expect(who("alex")).toMatchObject({ ticked: 0, cards: 1 });
    // A retro that hides authors: no counts, they'd unmask who wrote what.
    await as("jordan").send("PATCH", `/api/v1/retros/${retro.id}?group=my-team`, {
      hideAuthors: true,
    });
    const hidden = (await (
      await as("alex").get("/api/v1/prep/team?group=my-team&today=2026-11-23")
    ).json()) as { people: { cards: number | null }[] };
    expect(hidden.people.every((p) => p.cards === null)).toBe(true);
    expect((await as("outsider").get("/api/v1/prep/team?group=my-team")).status).toBe(403);
  });

  it("checks each prep item from the sprint's data and lists what's left (#254)", async () => {
    const { as, planning } = await setup();
    // core#1 (Sam's) is done; core#2 (Sam's and Jordan's) is still open.
    planning.closed = [1];
    const prep = async (who: "sam" | "jordan") =>
      (await (await as(who).get("/api/v1/prep?group=my-team&today=2026-11-25")).json()) as {
        items: {
          id: string;
          done: boolean;
          ticked: boolean;
          check: { state: string; summary: string; items: { ref: string; why: string }[] } | null;
        }[];
      };
    const item = async (who: "sam" | "jordan", id: string) =>
      (await prep(who)).items.find((i) => i.id === id);
    // Sam's open ticket has no status label: listed, not done.
    const status = await item("sam", "ticket-status");
    expect(status?.check).toMatchObject({ state: "todo" });
    expect(status?.check?.items.map((i) => i.ref)).toEqual(["my-team/core#2"]);
    expect(status?.done).toBe(false);
    // Unfinished ones are listed to recommend for at the Review (#417), until each has one.
    expect((await item("sam", "incomplete"))?.check).toMatchObject({
      state: "todo",
      items: [expect.objectContaining({ ref: "my-team/core#2" })],
    });
    await as("sam").send(
      "POST",
      "/api/v1/sessions/review/recommend?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1",
      { ref: "my-team/core#2", decision: "move", reason: "Half done" },
    );
    expect((await item("sam", "incomplete"))?.check).toMatchObject({ state: "done" });
    // No working pattern entered yet.
    expect((await item("sam", "time-off"))?.check).toMatchObject({ state: "todo" });
    // The retro isn't open yet.
    expect((await item("sam", "retro-notes"))?.check).toMatchObject({ state: "info" });
    // A done ticket with a criterion left unticked (core#1's task list has one).
    const demo = await item("sam", "demo-ready");
    expect(demo?.check).toMatchObject({ state: "todo" });
    expect(demo?.check?.items[0]).toMatchObject({
      ref: "my-team/core#1",
      why: "1 of 2 criteria not ticked",
    });
    // A card in the sprint's retro: listed, but ticked by hand when there's no more (#351).
    const retro = (
      await (
        await as("jordan").send("POST", "/api/v1/retros?group=my-team", {
          milestone: "gid://gitlab/Milestone/1",
        })
      ).json()
    ).retro as { id: string };
    await as("jordan").send("PATCH", `/api/v1/retros/${retro.id}?group=my-team`, {
      phase: "write",
    });
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/cards?group=my-team`, {
      column: "keep",
      text: "**What:** Pairing on the [parser](https://example.com/p)\nSo what: fewer bugs",
    });
    const notes = await item("sam", "retro-notes");
    expect(notes).toMatchObject({ done: false, ticked: false, check: { state: "info" } });
    expect(notes?.check?.summary).toContain("1 card");
    expect(notes?.check?.items).toEqual([
      { ref: "Keep", title: "What: Pairing on the parser", url: "", why: "" },
    ]);
    // Leads' items need the next sprint; without one, they're ticked by hand.
    expect((await item("jordan", "goal-draft"))?.check).toBeNull();
    // A tick answers with the checklist as the next read gives it: ticked, and still checked.
    const ticked = await (
      await as("sam").send("PUT", "/api/v1/prep/ticks?group=my-team&today=2026-11-25", {
        milestone: "gid://gitlab/Milestone/1",
        item: "ticket-status",
        done: true,
      })
    ).json();
    expect(ticked.items.find((i: { id: string }) => i.id === "ticket-status")).toMatchObject({
      done: true,
      ticked: true,
      check: { state: "todo" },
    });
    // A built-in item reworded by the team may ask for something else: not checked.
    const defaults = (await (await as("jordan").get("/api/v1/team-settings?group=my-team")).json())
      .settings.prep.items as { id: string; text: string }[];
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      prep: {
        items: defaults.map((d) =>
          d.id === "incomplete" ? { ...d, text: "Demo your unfinished work too" } : d,
        ),
      },
    });
    expect((await item("sam", "incomplete"))?.check).toBeNull();
  });

  it("holds the session on the first day of the next sprint, or the day a lead sets (#242)", async () => {
    const { as } = await setup();
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      cadence: { sessionDay: "first", retroDay: "first" },
    });
    const next = async () =>
      (
        await (
          await as("sam").get(
            "/api/v1/rituals/next?group=my-team&today=2026-11-23&timeZone=Asia%2FSingapore",
          )
        ).json()
      ).session;
    // Sprint 2 ends Fri 27 Nov: the session is the next sprint's first day (Mon 30 Nov here).
    const first = await next();
    expect(first).toMatchObject({
      date: "2026-11-30",
      milestone: { id: "gid://gitlab/Milestone/1" },
    });
    // The lead moves this one to the Tuesday.
    const moved = await as("jordan").send(
      "PATCH",
      "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1",
      // Tue 1 Dec, 9 am in Singapore: still Mon 30 Nov in UTC, so the asker's zone decides.
      { scheduledAt: "2026-12-01T01:00:00.000Z" },
    );
    expect(moved.status).toBe(200);
    expect((await next()).date).toBe("2026-12-01");
    // The prep checklist counts back from that day: two working days before is Fri 27 Nov.
    const prep = await (await as("sam").get("/api/v1/prep?group=my-team&today=2026-11-23")).json();
    expect(prep.ritual.date).toBe("2026-12-01");
    expect(prep.from).toBe("2026-11-27");
  });

  it("says when the next retro and session are due, by the team's cadence (#133)", async () => {
    const { as, app } = await setup();
    const next = async () =>
      await (await as("sam").get("/api/v1/rituals/next?group=my-team&today=2026-11-23")).json();
    const before = await next();
    expect(before.retro).toMatchObject({ every: 1 });
    expect(before.session).toMatchObject({ every: 1 });
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      cadence: { retroEvery: 2, retroDay: 3 },
    });
    const after = await next();
    expect(after.retro.every).toBe(2);
    // Thursday of the sprint's last week.
    expect(new Date(`${after.retro.date}T00:00:00Z`).getUTCDay()).toBe(4);
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          cadence: { retroEvery: 0 },
        })
      ).status,
    ).toBe(400);
    // From a browser only, even for a lead's token.
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:drafts"] })
      ).json()
    ).token as string;
    for (const change of [
      { cadence: { retroEvery: 3 } },
      { standup: { mode: "meeting", time: "10:00" } },
      { members: { notPeople: ["sam"] } },
    ]) {
      const res = await app.request("/api/v1/team-settings?group=my-team", {
        method: "PATCH",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify(change),
      });
      expect(res.status).toBe(403);
      expect((await res.json()).error).toBe("browser_only");
      // Nor everyone's days off (#599).
      const day = await app.request("/api/v1/availability/holidays/2026-12-24?group=my-team", {
        method: "PUT",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify({ name: "Eve", off: "pm" }),
      });
      expect((await day.json()).error).toBe("browser_only");
    }
    // Nothing changed.
    const kept = (await (await as("jordan").get("/api/v1/team-settings?group=my-team")).json())
      .settings;
    expect(kept).toMatchObject({
      cadence: { retroEvery: 2 },
      standup: { mode: "async" },
      members: { notPeople: [] },
    });
    // A token can't set someone else's standup days, even a lead's.
    const days = await app.request("/api/v1/standups/days?group=my-team&person=sam", {
      method: "PUT",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ days: Array(7).fill(false) }),
    });
    expect(days.status).toBe(403);
  });

  it("can keep standups off the team's tickets (#133)", async () => {
    const { as, gl } = await setup();
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { ticketComments: false },
    });
    const res = await as("jordan").send(
      "PUT",
      "/api/v1/standups/mine?group=my-team&date=2026-11-23",
      {
        next: "More work",
        tickets: ["my-team/core#1"],
        done: "Parser",
        rag: "green",
        share: { comment: true },
      },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).shared.comments).toEqual([
      {
        ref: "my-team/core#1",
        ok: false,
        error: "This team doesn't add standups to its tickets",
        draftId: null,
      },
    ]);
    expect(gl.state.notes).toHaveLength(0);
  });

  it("lets teammates reply to, help with and mark seen each other's standups (#146)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    const put = (who: Who, rag: string, blockers = "Review from @jordan") =>
      as(who).send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
        next: "More work",
        done: "Parser",
        blockers,
        rag,
      });
    await put("sam", "amber");
    await put("alex", "green", "None.");
    const R = "/api/v1/standups/responses?group=my-team";
    const respond = (who: Who, body: Record<string, unknown>) => as(who).send("POST", R, body);
    // Sam's id from the feed.
    const feed = async () =>
      await (await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)).json();
    const people = (await feed()).people as { username: string; gitlabUserId: number }[];
    const id = (u: string) => people.find((p) => p.username === u)?.gitlabUserId as number;

    const help = await respond("jordan", { owner: id("sam"), date: day, kind: "help" });
    expect(help.status).toBe(200);
    // Once only: the same one back.
    const again = await respond("jordan", { owner: id("sam"), date: day, kind: "help" });
    expect((await again.json()).id).toBe((await help.json()).id);
    expect(
      (await respond("jordan", { owner: id("sam"), date: day, kind: "reply", text: "On it, 2pm" }))
        .status,
    ).toBe(200);
    expect((await respond("alex", { owner: id("sam"), date: day, kind: "seen" })).status).toBe(200);
    // Help only on amber/red or a named blocker (#564); not on your own; replies need text; a
    // standup must exist.
    expect((await respond("jordan", { owner: id("alex"), date: day, kind: "help" })).status).toBe(
      400,
    );
    expect((await respond("sam", { owner: id("sam"), date: day, kind: "seen" })).status).toBe(400);
    expect(
      (await respond("jordan", { owner: id("sam"), date: day, kind: "reply", text: " " })).status,
    ).toBe(400);
    expect(
      (await respond("jordan", { owner: id("sam"), date: "2026-11-20", kind: "seen" })).status,
    ).toBe(404);

    const got = (await feed()).responses as { kind: string; author: number; id: string }[];
    expect(got.map((r) => r.kind)).toEqual(["help", "reply", "seen"]);
    // Only the author takes theirs back.
    const helpId = got[0]?.id as string;
    expect(
      (await as("alex").send("DELETE", `/api/v1/standups/responses/${helpId}?group=my-team`))
        .status,
    ).toBe(404);
    expect(
      (await as("jordan").send("DELETE", `/api/v1/standups/responses/${helpId}?group=my-team`))
        .status,
    ).toBe(204);
    expect(((await feed()).responses as { kind: string }[]).map((r) => r.kind)).toEqual([
      "reply",
      "seen",
    ]);
    // One update's page (#162): the update, its conversation, and names.
    const page = await (
      await as("alex").get(`/api/v1/standups/entry?group=my-team&person=SAM&date=${day}`)
    ).json();
    expect(page.person.username).toBe("sam");
    expect(page.entry).toMatchObject({ rag: "amber", blockers: "Review from @jordan" });
    expect(page.responses.map((r: { kind: string }) => r.kind)).toEqual(["reply", "seen"]);
    expect(page.people.map((p: { username: string }) => p.username)).toContain("jordan");
    expect(
      (await as("alex").get(`/api/v1/standups/entry?group=my-team&person=nobody&date=${day}`))
        .status,
    ).toBe(404);
    expect(
      (
        await (
          await as("alex").get(`/api/v1/standups/entry?group=my-team&person=sam&date=2026-11-20`)
        ).json()
      ).entry,
    ).toBeNull();
    // A malformed id is simply not found; a not-working day has no update to respond to.
    expect(
      (
        await as("jordan").send(
          "DELETE",
          `/api/v1/standups/responses/${"-".repeat(36)}?group=my-team`,
        )
      ).status,
    ).toBe(404);
    await as("alex").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      notWorking: true,
    });
    expect((await respond("sam", { owner: id("alex"), date: day, kind: "seen" })).status).toBe(404);
    // A blocker on green can be helped with too (#564).
    await put("alex", "green", "Waiting on infra#2 access");
    expect((await respond("jordan", { owner: id("alex"), date: day, kind: "help" })).status).toBe(
      200,
    );
    // A reply that also offers help (#569): both kept, one notice to the owner.
    const alexNotes = async () =>
      (await (await as("alex").get("/api/v1/notifications")).json()).notifications.length;
    const before = await alexNotes();
    expect(
      (
        await respond("sam", {
          owner: id("alex"),
          date: day,
          kind: "reply",
          text: "I can grant it",
          alsoHelp: true,
        })
      ).status,
    ).toBe(200);
    const onAlex = ((await feed()).responses as { owner: number; author: number; kind: string }[])
      .filter((x) => x.owner === id("alex") && x.author === id("sam"))
      .map((x) => x.kind)
      .sort();
    expect(onAlex).toEqual(["help", "reply"]);
    expect(await alexNotes()).toBe(before + 1);
    // Where the update doesn't ask, the reply is kept and the help ignored.
    await put("alex", "green", "None.");
    await respond("jordan", {
      owner: id("alex"),
      date: day,
      kind: "reply",
      text: "ok",
      alsoHelp: true,
    });
  });

  it("reports the team's read receipts and keeps seen out when they're off (#171)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      done: "Parser",
      next: "More work",
      rag: "green",
    });
    const feed = async () =>
      await (await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)).json();
    const page = async () =>
      await (
        await as("jordan").get(`/api/v1/standups/entry?group=my-team&person=sam&date=${day}`)
      ).json();
    const before = await feed();
    expect(before.conversation).toMatchObject({ readReceipts: "auto" });
    const sam = (before.people as { username: string; gitlabUserId: number }[]).find(
      (p) => p.username === "sam",
    )?.gitlabUserId;
    const R = "/api/v1/standups/responses?group=my-team";
    expect(
      (await as("jordan").send("POST", R, { owner: sam, date: day, kind: "seen" })).status,
    ).toBe(200);
    expect((await page()).responses.map((r: { kind: string }) => r.kind)).toEqual(["seen"]);
    // An account the team lists as not a person isn't shown, so it leaves no receipts.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      members: { notPeople: ["alex"] },
    });
    const bot = await as("alex").send("POST", R, { owner: sam, date: day, kind: "seen" });
    expect(bot.status).toBe(400);
    expect((await bot.json()).message).toBe("Only the team's people leave read receipts");
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      members: { notPeople: [] },
    });

    const set = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { readReceipts: "off" },
    });
    expect(set.status).toBe(200);
    expect((await feed()).conversation).toMatchObject({ readReceipts: "off" });
    expect((await feed()).responses).toEqual([]);
    expect((await page()).conversation).toMatchObject({ readReceipts: "off" });
    expect((await page()).responses).toEqual([]);
    const refused = await as("alex").send("POST", R, { owner: sam, date: day, kind: "seen" });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toBe("Read receipts are off in this team");
    // Replies still work.
    expect(
      (await as("alex").send("POST", R, { owner: sam, date: day, kind: "reply", text: "Nice" }))
        .status,
    ).toBe(200);
  });

  it("answers a particular comment, tells its author, and keeps the reply if it goes (#206)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      done: "Parser",
      next: "Tests",
      rag: "green",
    });
    const feed = await (
      await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)
    ).json();
    const id = (u: string) =>
      (feed.people as { username: string; gitlabUserId: number }[]).find((p) => p.username === u)
        ?.gitlabUserId as number;
    const R = "/api/v1/standups/responses?group=my-team";
    const respond = (who: Who, body: Record<string, unknown>) =>
      as(who).send("POST", R, { owner: id("sam"), date: day, kind: "reply", ...body });
    const kinds = async (who: Who) =>
      (
        (await (await as(who).get("/api/v1/notifications")).json()).notifications as {
          kind: string;
        }[]
      ).map((n) => n.kind);
    const alexs = await (await respond("alex", { text: "Which parser?" })).json();
    const answer = await respond("jordan", { text: "The CSV one", replyTo: alexs.id });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ replyTo: alexs.id });
    // Alex hears "replied to your comment", once; Sam still hears about the reply.
    expect(await kinds("alex")).toEqual(["comment_reply"]);
    expect((await kinds("sam")).filter((k) => k === "reply")).toHaveLength(2);
    // Answering yourself tells nobody new about it.
    await respond("alex", { text: "Thanks!", replyTo: alexs.id });
    expect(await kinds("alex")).toEqual(["comment_reply"]);
    // Only a comment on this update; only a reply can answer one.
    expect((await respond("jordan", { text: "x", replyTo: crypto.randomUUID() })).status).toBe(404);
    expect(
      (
        await as("jordan").send("POST", R, {
          owner: id("sam"),
          date: day,
          kind: "help",
          replyTo: alexs.id,
        })
      ).status,
    ).toBe(400);
    // The answered comment goes; the reply stays, still saying what it answered.
    expect(
      (await as("alex").send("DELETE", `/api/v1/standups/responses/${alexs.id}?group=my-team`))
        .status,
    ).toBe(204);
    const page = await (
      await as("jordan").get(`/api/v1/standups/entry?group=my-team&person=sam&date=${day}`)
    ).json();
    const jordans = page.responses.find((r: { text: string }) => r.text === "The CSV one");
    expect(jordans).toMatchObject({ replyTo: alexs.id });
  });

  it("notifies people about replies, help, reactions and mentions (#173)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    // Sam mentions Alex; editing it again doesn't tell Alex twice.
    for (const blockers of ["Review from @alex", "Review from @alex by Mon"]) {
      await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
        done: "Parser",
        next: "Tests",
        blockers,
        rag: "amber",
      });
    }
    const list = async (who: Who) => await (await as(who).get("/api/v1/notifications")).json();
    const said = async (who: Who) =>
      (
        (await list(who)).notifications as {
          kind: string;
          actor: { name: string };
          text: string;
          onReply: boolean;
          inReply: boolean;
        }[]
      ).map(
        (n) =>
          `${n.kind} ${n.actor.name}${n.onReply ? " on reply" : ""}${n.inReply ? " in reply" : ""}: ${n.text}`,
      );
    expect(await said("alex")).toEqual(["mention Sam: Review from @alex"]);
    const feed = await (
      await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)
    ).json();
    const id = (u: string) =>
      (feed.people as { username: string; gitlabUserId: number }[]).find((p) => p.username === u)
        ?.gitlabUserId as number;
    const R = "/api/v1/standups/responses?group=my-team";
    const respond = (who: Who, body: Record<string, unknown>) =>
      as(who).send("POST", R, { owner: id("sam"), date: day, ...body });

    await respond("jordan", { kind: "help" });
    const reply = await (await respond("jordan", { kind: "reply", text: "On it" })).json();
    await respond("alex", { kind: "reply", text: "Me too, @jordan" });
    await respond("sam", { kind: "reaction", text: "🙏", on: reply.id });
    await respond("alex", { kind: "seen" });
    expect(await said("sam")).toEqual([
      "reply Alex in reply: Me too, @jordan",
      "reply Jordan in reply: On it",
      "help Jordan in reply: ",
    ]);
    expect(await said("jordan")).toEqual([
      "reaction Sam on reply in reply: 🙏",
      "mention Alex in reply: Me too, @jordan",
    ]);
    // Alex replied after Jordan, so a later reply from Jordan reaches Alex.
    await respond("jordan", { kind: "reply", text: "Thanks" });
    expect((await said("alex"))[0]).toBe("thread_reply Jordan in reply: Thanks");

    // Taking help back removes its notification.
    const helpId = (
      (await (await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)).json())
        .responses as { id: string; kind: string; author: number }[]
    ).find((r) => r.kind === "help")?.id;
    await as("jordan").send("DELETE", `/api/v1/standups/responses/${helpId}?group=my-team`);
    expect((await said("sam")).some((n) => n.startsWith("help"))).toBe(false);

    // Reading: by update, by id, all.
    expect((await list("sam")).unread).toBe(3);
    const read = await as("sam").send("POST", "/api/v1/notifications/read", {
      update: { group: "MY-TEAM", gitlabUserId: id("sam"), date: day },
    });
    expect(await read.json()).toEqual({ unread: 0 });
    expect(((await list("sam")).notifications as { read: boolean }[]).every((n) => n.read)).toBe(
      true,
    );
    const alexFirst = (await list("alex")).notifications[0].id;
    expect(
      await (
        await as("alex").send("POST", "/api/v1/notifications/read", { ids: [alexFirst] })
      ).json(),
    ).toEqual({ unread: 1 });
    // Someone else's ids do nothing.
    await as("jordan").send("POST", "/api/v1/notifications/read", { all: true });
    expect((await list("alex")).unread).toBe(1);
    expect(
      (await as("alex").send("POST", "/api/v1/notifications/read", { all: true, ids: [] })).status,
    ).toBe(400);
    // Reading your notifications changes only your own view: no audit entries.
    const audited = (await (await as("alex").get("/api/v1/audit")).json()).entries as {
      path: string;
    }[];
    expect(audited.some((e) => e.path === "/api/v1/notifications/read")).toBe(false);
    // Unread again, to come back to it (#549): only your own; none given is refused.
    expect(
      await (
        await as("alex").send("POST", "/api/v1/notifications/unread", { ids: [alexFirst] })
      ).json(),
    ).toEqual({ unread: 2 });
    expect(
      (await list("alex")).notifications.find((n: { id: string }) => n.id === alexFirst)?.read,
    ).toBe(false);
    await as("sam").send("POST", "/api/v1/notifications/unread", { ids: [alexFirst] });
    expect((await list("sam")).unread).toBe(0);
    expect(
      (await as("alex").send("POST", "/api/v1/notifications/unread", { ids: [] })).status,
    ).toBe(400);
    await as("alex").send("POST", "/api/v1/notifications/read", { ids: [alexFirst] });
    // Neither is audited: they change only your own view.
    const audited2 = (await (await as("alex").get("/api/v1/audit")).json()).entries as {
      path: string;
    }[];
    expect(audited2.some((e) => e.path === "/api/v1/notifications/unread")).toBe(false);
    // Up to a time (#554): the newest you've seen; ones after it stay unread.
    const alexAll = (await list("alex")).notifications as { id: string; createdAt: string }[];
    await as("alex").send("POST", "/api/v1/notifications/unread", {
      ids: alexAll.map((n) => n.id),
    });
    const oldest = alexAll.at(-1)?.createdAt ?? "";
    expect(
      await (
        await as("alex").send("POST", "/api/v1/notifications/read", {
          upTo: new Date(Date.parse(oldest) - 1).toISOString(),
        })
      ).json(),
    ).toEqual({ unread: alexAll.length });
    expect(
      await (
        await as("alex").send("POST", "/api/v1/notifications/read", {
          upTo: alexAll[0]?.createdAt,
        })
      ).json(),
    ).toEqual({ unread: 0 });
    await as("alex").send("POST", "/api/v1/notifications/unread", { ids: [alexAll[0]?.id] });

    // An edit that takes a mention out withdraws it; so does a day that becomes not working.
    const put = (blockers: string, notWorking = false) =>
      as("jordan").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
        done: "Parser",
        next: "Tests",
        blockers,
        rag: notWorking ? null : "green",
        notWorking,
      });
    const fromJordan = async (who: Who) =>
      ((await list(who)).notifications as { kind: string; update: { username: string } }[]).filter(
        (n) => n.kind === "mention" && n.update.username === "jordan",
      ).length;
    expect((await put("@alex and @sam")).status).toBe(200);
    expect([await fromJordan("alex"), await fromJordan("sam")]).toEqual([1, 1]);
    await put("@sam only");
    expect([await fromJordan("alex"), await fromJordan("sam")]).toEqual([0, 1]);
    await put("", true);
    expect(await fromJordan("sam")).toBe(0);
  });

  it("lets people write their update ahead for their next standup day (#214)", async () => {
    const { as, store, sessions, standups, chat } = await setup();
    await as("jordan").send("PATCH", "/api/v1/team-integrations?group=my-team", {
      chatWebhookUrl: "https://chat.example/hook",
    });
    const tz = "Europe/London";
    const P = (date: string) => `/api/v1/standups/mine?group=my-team&date=${date}&tz=${tz}`;
    const body = {
      milestone: "gid://gitlab/Milestone/1",
      done: "Parser",
      next: "Tests, with @alex",
      blockers: "Review",
      rag: "amber",
      share: { chat: true, comment: false },
    };
    // Today is Mon 23 Nov: Tuesday is Sam's next standup day.
    const feed = async (who: "sam" | "jordan", today: string) =>
      (await as(who).get(`/api/v1/standups?group=my-team&today=${today}`)).json();
    expect((await feed("sam", "2026-11-23")).me).toMatchObject({
      nextDay: "2026-11-24",
      ahead: null,
    });
    const res = await as("sam").send("PUT", P("2026-11-24"), body);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ahead: true,
      date: "2026-11-24",
      shared: { chat: null, comments: [] },
    });
    // Only Sam sees it; nobody is told, nothing is shared, Health is unchanged.
    expect((await feed("sam", "2026-11-23")).me.ahead).toMatchObject({
      date: "2026-11-24",
      next: "Tests, with @alex",
      share: { chat: true, comment: false },
    });
    expect((await feed("jordan", "2026-11-24")).entries).toEqual([]);
    expect((await feed("jordan", "2026-11-24")).me.ahead).toBeNull();
    const alexHears = async () =>
      (await (await as("alex").get("/api/v1/notifications")).json()).notifications.length;
    expect(await alexHears()).toBe(0);
    expect(chat).toHaveLength(0);
    // Edited before its day: written again.
    expect(
      (await as("sam").send("PUT", P("2026-11-24"), { ...body, done: "Parser, merged" })).status,
    ).toBe(200);

    // Any of Sam's standup days in the next two weeks (#253): Wednesday too, each its own.
    expect((await feed("sam", "2026-11-23")).me.aheadDays.slice(0, 4)).toEqual([
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
    ]);
    expect(
      (await as("sam").send("PUT", P("2026-11-25"), { ...body, done: "Wednesday's" })).status,
    ).toBe(200);
    const both = (await feed("sam", "2026-11-23")).me;
    expect(both.aheads.map((x: { date: string; done: string }) => [x.date, x.done])).toEqual([
      ["2026-11-24", "Parser, merged"],
      ["2026-11-25", "Wednesday's"],
    ]);
    expect(both.ahead.date).toBe("2026-11-24");
    expect(
      (
        await as("sam").send(
          "DELETE",
          "/api/v1/standups/mine?group=my-team&date=2026-11-25&ahead=true",
        )
      ).status,
    ).toBe(204);
    // Only those days; never further back than the team's days back (#452); not "not working".
    const refused = async (date: string, b: unknown) => {
      const r = await as("sam").send("PUT", P(date), b);
      return [r.status, (await r.json()).message];
    };
    // A day off (#513): kept as such, to post all the same; past two weeks: refused.
    // A Saturday: only when asked (#514 review).
    expect((await as("sam").send("PUT", P("2026-11-28"), body)).status).toBe(400);
    expect((await as("sam").send("PUT", P("2026-11-28"), { ...body, anyway: true })).status).toBe(
      200,
    );
    // Saved again without it, it stays one to post.
    expect((await as("sam").send("PUT", P("2026-11-28"), body)).status).toBe(200);
    const window = (await feed("sam", "2026-11-23")).me;
    expect([window.aheadFrom, window.aheadUntil]).toEqual(["2026-11-24", "2026-12-07"]);
    const off = (await feed("sam", "2026-11-23")).me.aheads.find(
      (x: { date: string }) => x.date === "2026-11-28",
    );
    expect(off).toMatchObject({ offDay: true });
    expect(
      (await feed("sam", "2026-11-23")).me.aheads.find(
        (x: { date: string }) => x.date === "2026-11-24",
      ),
    ).toMatchObject({ offDay: false });
    expect(
      (
        await as("sam").send(
          "DELETE",
          "/api/v1/standups/mine?group=my-team&date=2026-11-28&ahead=true",
        )
      ).status,
    ).toBe(204);
    const [code, why] = await refused("2026-12-08", body);
    expect(code).toBe(400);
    expect(why).toMatch(/^You can write ahead for a day in the next two weeks, up to Mon 7 Dec/);
    expect((await refused("2026-11-02", body))[0]).toBe(400);
    expect((await refused("2026-11-24", { notWorking: true }))[0]).toBe(400);

    // Not before its day starts (in Sam's time zone, the team having none).
    expect(await standups.publishAhead(new Date("2026-11-23T23:30:00Z"), { sessions })).toBe(0);
    expect(await standups.publishAhead(new Date("2026-11-24T00:05:00Z"), { sessions })).toBe(1);
    // Posted once.
    expect(await standups.publishAhead(new Date("2026-11-24T00:06:00Z"), { sessions })).toBe(0);
    const posted = (await feed("jordan", "2026-11-24")).entries;
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ done: "Parser, merged", rag: "amber" });
    expect((await feed("sam", "2026-11-24")).me.ahead).toBeNull();
    expect(await alexHears()).toBe(1);
    expect(chat).toHaveLength(1);
    const health = await (
      await as("sam").get(
        "/api/v1/health?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-24",
      )
    ).json();
    expect(
      health.people.find((p: { username: string }) => p.username === "sam").reported,
    ).toMatchObject({ level: "amber", note: "Review" });
    // Written ahead, then deleted before its day: gone, and audited.
    const samFeed = await feed("sam", "2026-11-24");
    await store.saveAhead({
      groupId: samFeed.group.id,
      groupPath: "my-team",
      gitlabUserId: samFeed.me.gitlabUserId,
      date: "2026-11-25",
      milestone: null,
      tickets: [],
      done: "a",
      next: "b",
      blockers: "",
      notes: "",
      rag: "green",
      share: { chat: false, comment: false },
      timeZone: tz,
      agent: null,
      tokenId: null,
    });
    const del = (q: string) =>
      as("sam").send("DELETE", `/api/v1/standups/mine?group=my-team&date=2026-11-25${q}`);
    expect((await del("&ahead=true")).status).toBe(204);
    expect((await feed("sam", "2026-11-24")).me.ahead).toBeNull();
    // Asked to delete what was written ahead, but it was posted meanwhile: the posted one stays.
    expect((await del("&ahead=true")).status).toBe(404);
    expect(
      (
        await as("sam").send(
          "DELETE",
          "/api/v1/standups/mine?group=my-team&date=2026-11-24&ahead=true",
        )
      ).status,
    ).toBe(404);
    expect((await feed("jordan", "2026-11-24")).entries).toHaveLength(1);
    // No status: said so, not "time off".
    const noRag = await as("sam").send("PUT", P("2026-11-24"), { done: "a", next: "b" });
    expect(noRag.status).toBe(400);
  });

  it("offers the days you work to write ahead for, even with no standup days of your own (#478)", async () => {
    const { as, standups, sessions } = await setup();
    const D = "/api/v1/standups/days?group=my-team";
    const me = async () =>
      (await (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")).json())
        .me as { nextDay: string | null; aheadDays: string[] };
    const put = (date: string) =>
      as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${date}`, {
        done: "a",
        next: "b",
        rag: "green",
      });
    // Own days Mon/Wed/Fri: every day they work is offered; the next is still their own.
    const MWF = [true, false, true, false, true, false, false];
    expect((await as("sam").send("PUT", D, { days: MWF })).status).toBe(200);
    const mwf = await me();
    expect(mwf.aheadDays.slice(0, 3)).toEqual(["2026-11-24", "2026-11-25", "2026-11-26"]);
    expect(mwf.nextDay).toBe("2026-11-25");
    // None of their own: the next day they work, offered and saved.
    const none = [false, false, false, false, false, false, false];
    expect((await as("sam").send("PUT", D, { days: none })).status).toBe(200);
    const off = await me();
    expect(off.nextDay).toBe("2026-11-24");
    expect(off.aheadDays).toEqual(mwf.aheadDays);
    expect((await put("2026-11-24")).status).toBe(200);
    // A weekend day isn't one they work: still allowed, kept as a day off (#513).
    expect((await put("2026-11-28")).status).toBe(400);
    const weekend = await as("sam").send(
      "PUT",
      "/api/v1/standups/mine?group=my-team&date=2026-11-28",
      { done: "a", next: "b", rag: "green", anyway: true },
    );
    expect(weekend.status).toBe(200);
    // And posted on that day all the same.
    await standups.publishAhead(new Date("2026-11-28T12:00:00Z"), { sessions });
    const sat = await (
      await as("alex").get("/api/v1/standups?group=my-team&today=2026-11-28")
    ).json();
    expect(sat.entries.map((e: { done: string }) => e.done)).toContain("a");
  });

  it("offers the days to write ahead for by the team's today, as saving judges them (#253)", async () => {
    const { as, standups, sessions } = await setup();
    // 09:00 UTC on Mon 23 Nov is still Sun 22 Nov in the team's time zone.
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          standup: { timeZone: "Pacific/Pago_Pago" },
        })
      ).status,
    ).toBe(200);
    const days: string[] = (
      await (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")).json()
    ).me.aheadDays;
    // Two weeks from the team's today, and never the browser's today or earlier.
    expect(days[0]).toBe("2026-11-24");
    expect(days.at(-1)).toBe("2026-12-04");
    const put = (date: string) =>
      as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${date}&tz=Europe/London`, {
        done: "a",
        next: "b",
        rag: "green",
      });
    for (const d of [days[0], days.at(-1)]) expect((await put(d as string)).status).toBe(200);
    // Mon 7 Dec is two weeks from the browser's today, not the team's: not offered, refused.
    expect((await put("2026-12-07")).status).toBe(400);

    // Each posts when its own day starts in the team's time zone (UTC-11), and not before.
    const run = (at: string) => standups.publishAhead(new Date(at), { sessions });
    expect(await run("2026-11-24T10:55:00Z")).toBe(0);
    expect(await run("2026-11-24T11:05:00Z")).toBe(1);
    const left = async () =>
      (
        (await (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-24")).json()).me
          .aheads as { date: string }[]
      ).map((a) => a.date);
    expect(await left()).toEqual(["2026-12-04"]);
    expect(await run("2026-12-04T10:55:00Z")).toBe(0);
    expect(await run("2026-12-04T11:05:00Z")).toBe(1);
    expect(await left()).toEqual([]);
    const posted = async (day: string) =>
      (await (await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)).json()).entries
        .length;
    expect([await posted("2026-11-24"), await posted("2026-12-04")]).toEqual([1, 1]);
  });

  it("doesn't post an update written ahead for a day the author no longer works (#214)", async () => {
    const { as, store, sessions, standups } = await setup();
    const P = "/api/v1/standups/mine?group=my-team&date=2026-11-24&tz=Europe/London";
    expect(
      (await as("sam").send("PUT", P, { done: "a", next: "@alex b", rag: "green" })).status,
    ).toBe(200);
    // Then Sam takes Tuesday off.
    const samId = (
      await (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")).json()
    ).me.gitlabUserId;
    await as("sam").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(samId),
      startDate: "2026-11-24",
      endDate: "2026-11-24",
    });
    const feed = async () =>
      (await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")).json();
    // Still there for Sam to see and delete; the next day has moved on.
    expect((await feed()).me).toMatchObject({
      nextDay: "2026-11-25",
      ahead: { date: "2026-11-24" },
    });
    // Not posted on the day, and kept while it lasts.
    expect(await standups.publishAhead(new Date("2026-11-24T09:00:00Z"), { sessions })).toBe(0);
    expect((await feed()).me.ahead).toMatchObject({ date: "2026-11-24" });
    // Dropped once it's over; nobody was told.
    expect(await standups.publishAhead(new Date("2026-11-25T09:00:00Z"), { sessions })).toBe(0);
    expect((await feed()).me.ahead).toBeNull();
    expect((await (await as("alex").get("/api/v1/notifications")).json()).notifications).toEqual(
      [],
    );
    expect(await store.standups((await feed()).group.id, "2026-11-24", "2026-11-24")).toEqual([]);
  });

  it("keeps an agent's sharing off for an update written ahead (#214)", async () => {
    const { app, as } = await setup();
    const token = (
      await (
        await as("sam").send("POST", "/api/v1/tokens", {
          name: "claude-code",
          scopes: ["write:drafts"],
        })
      ).json()
    ).token as string;
    const put = (share: { chat: boolean; comment: boolean }) =>
      app.request("/api/v1/standups/mine?group=my-team&date=2026-11-24&tz=Europe/London", {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ done: "a", next: "b", rag: "green", share }),
      });
    expect((await put({ chat: true, comment: false })).status).toBe(400);
    expect((await put({ chat: false, comment: true })).status).toBe(400);
    expect((await put({ chat: false, comment: false })).status).toBe(200);
  });

  it("lets people delete their own update, with its conversation (#203)", async () => {
    const { as, store } = await setup();
    const M = "gid://gitlab/Milestone/1";
    const day = "2026-11-23";
    const D = (date: string) => `/api/v1/standups/mine?group=my-team&date=${date}`;
    expect(
      (
        await as("sam").send("PUT", D(day), {
          milestone: M,
          done: "Parser, with @alex",
          next: "Tests",
          blockers: "Review",
          rag: "amber",
        })
      ).status,
    ).toBe(200);
    const feed = await (
      await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)
    ).json();
    const groupId = feed.group.id as number;
    const sam = (feed.people as { username: string; gitlabUserId: number }[]).find(
      (p) => p.username === "sam",
    )?.gitlabUserId as number;
    const respond = (body: Record<string, unknown>) =>
      as("jordan").send("POST", "/api/v1/standups/responses?group=my-team", {
        owner: sam,
        date: day,
        ...body,
      });
    expect((await respond({ kind: "reply", text: "On it" })).status).toBe(200);
    expect((await respond({ kind: "help" })).status).toBe(200);
    expect((await respond({ kind: "seen" })).status).toBe(200);
    await as("jordan").send("POST", "/api/v1/standups/views?group=my-team", {
      owner: sam,
      date: day,
    });
    const notes = async (who: "alex" | "sam") =>
      (await (await as(who).get("/api/v1/notifications")).json()).notifications.length;
    expect([await notes("alex"), await notes("sam")]).toEqual([1, 2]);
    const health = async () =>
      (
        await (
          await as("sam").get(
            `/api/v1/health?group=my-team&milestone=${encodeURIComponent(M)}&today=${day}`,
          )
        ).json()
      ).people.find((p: { username: string }) => p.username === "sam").reported;
    expect(await health()).toMatchObject({ level: "amber" });

    // Only the author's own: someone else can't reach it ("mine"), and a day with none is 404.
    expect((await as("jordan").send("DELETE", D(day))).status).toBe(404);
    expect((await as("sam").send("DELETE", D("2026-11-20"))).status).toBe(404);

    // An older update in the sprint goes without touching today's reported status.
    await store.saveStandup(groupId, {
      gitlabUserId: sam,
      date: "2026-11-20",
      milestone: M,
      tickets: [],
      done: "Old",
      next: "Old next",
      blockers: "",
      rag: "red",
      notWorking: false,
    });
    expect((await as("sam").send("DELETE", D("2026-11-20"))).status).toBe(204);
    expect(await health()).toMatchObject({ level: "amber" });

    // Today's goes with its replies, help, seen, notifications and views; status is cleared.
    expect((await as("sam").send("DELETE", D(day))).status).toBe(204);
    const page = await (
      await as("jordan").get(`/api/v1/standups/entry?group=my-team&person=sam&date=${day}`)
    ).json();
    expect(page.entry).toBeNull();
    expect(page.responses).toEqual([]);
    expect([await notes("alex"), await notes("sam")]).toEqual([0, 0]);
    expect(await store.standupViews(groupId, feed.me.gitlabUserId, day, day)).toEqual([]);
    expect(await health()).toBeNull();
    const after = await (await as("sam").get(`/api/v1/standups?group=my-team&today=${day}`)).json();
    expect(after.people.find((p: { username: string }) => p.username === "sam").marks.at(-1)).toBe(
      "due",
    );
    // The audit log says who deleted which day.
    const audited = (await (await as("sam").get("/api/v1/audit")).json()).entries as {
      method: string;
      path: string;
      detail: string | null;
    }[];
    expect(
      audited
        .filter((e) => e.method === "DELETE" && e.path === "/api/v1/standups/mine" && e.detail)
        .map((e) => e.detail),
    ).toEqual([`standup ${day} deleted`, "standup 2026-11-20 deleted"]);
    // Posted again: deleting it goes back to the update before it in the sprint.
    expect(
      (
        await as("sam").send("PUT", D(day), {
          milestone: M,
          done: "Again",
          next: "Tests",
          rag: "green",
        })
      ).status,
    ).toBe(200);
    expect(await health()).toMatchObject({ level: "green" });
    await store.saveStandup(groupId, {
      gitlabUserId: sam,
      date: "2026-11-19",
      milestone: M,
      tickets: [],
      done: "Old",
      next: "Old next",
      blockers: "Older blocker",
      rag: "amber",
      notWorking: false,
    });
    expect((await as("sam").send("DELETE", D(day))).status).toBe(204);
    expect(await health()).toMatchObject({ level: "amber", note: "Older blocker" });
    // A reply to an update that's gone is refused.
    expect((await respond({ kind: "reply", text: "Late" })).status).toBe(404);
  });

  it("lets people edit their update on any day and their replies (#178)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    const first = await (
      await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
        done: "Parser",
        next: "Tests",
        rag: "red",
        blockers: "Review",
      })
    ).json();
    expect(first.standup ?? first).toBeDefined();
    const T = `/api/v1/standups/mine/text?group=my-team&date=${day}`;
    const edited = await as("sam").send("PATCH", T, {
      done: "Parser, **merged**",
      next: "Tests",
      blockers: "Review from @alex",
    });
    expect(edited.status).toBe(200);
    const body = await edited.json();
    expect(body).toMatchObject({ done: "Parser, **merged**", rag: "red" });
    expect(body.editedAt).not.toBeNull();
    expect(body.postedAt <= body.editedAt).toBe(true);
    // The new mention is heard.
    const alex = (await (await as("alex").get("/api/v1/notifications")).json()).notifications;
    expect(alex.map((n: { kind: string }) => n.kind)).toEqual(["mention"]);
    // The posting rules hold; no update, no edit; someone else's is out of reach (it's "mine").
    expect((await as("sam").send("PATCH", T, { done: "", next: "Tests" })).status).toBe(400);
    expect(
      (
        await as("sam").send("PATCH", "/api/v1/standups/mine/text?group=my-team&date=2026-11-20", {
          done: "x",
          next: "y",
        })
      ).status,
    ).toBe(404);
    expect((await as("jordan").send("PATCH", T, { done: "x", next: "y" })).status).toBe(404);

    // A reply: only its author edits it; a new @mention is heard once.
    const feed = await (
      await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)
    ).json();
    const sam = (feed.people as { username: string; gitlabUserId: number }[]).find(
      (p) => p.username === "sam",
    )?.gitlabUserId;
    const reply = await (
      await as("jordan").send("POST", "/api/v1/standups/responses?group=my-team", {
        owner: sam,
        date: day,
        kind: "reply",
        text: "On it",
      })
    ).json();
    expect(reply.editedAt).toBeNull();
    const R = `/api/v1/standups/responses/${reply.id}?group=my-team`;
    expect((await as("alex").send("PATCH", R, { text: "Mine now" })).status).toBe(404);
    expect((await as("jordan").send("PATCH", R, { text: " " })).status).toBe(400);
    for (const text of ["On it, @alex can pair", "On it, @alex can pair today"]) {
      const res = await as("jordan").send("PATCH", R, { text });
      expect(res.status).toBe(200);
      expect((await res.json()).text).toBe(text);
    }
    const page = await (
      await as("sam").get(`/api/v1/standups/entry?group=my-team&person=sam&date=${day}`)
    ).json();
    expect(page.responses[0]).toMatchObject({ text: "On it, @alex can pair today" });
    expect(page.responses[0].editedAt).not.toBeNull();
    const alexNow = (await (await as("alex").get("/api/v1/notifications")).json()).notifications;
    expect(
      alexNow.map((n: { kind: string; inReply: boolean }) => `${n.kind} ${n.inReply}`),
    ).toEqual(["mention true", "mention false"]);
    // Taking the mention out of the reply withdraws it.
    await as("jordan").send("PATCH", R, { text: "On it" });
    const alexAfter = (await (await as("alex").get("/api/v1/notifications")).json()).notifications;
    expect(alexAfter.map((n: { inReply: boolean }) => n.inReply)).toEqual([false]);
    // Only replies are edited.
    const help = await (
      await as("jordan").send("POST", "/api/v1/standups/responses?group=my-team", {
        owner: sam,
        date: day,
        kind: "help",
      })
    ).json();
    expect(
      (
        await as("jordan").send("PATCH", `/api/v1/standups/responses/${help.id}?group=my-team`, {
          text: "x",
        })
      ).status,
    ).toBe(404);
  });

  it("saves an update's notes, edits them and tells people they mention (#179)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    const put = await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      done: "Parser",
      next: "Tests",
      notes: "## Decisions\n- Ship Friday, @alex to announce",
      rag: "green",
    });
    expect(put.status).toBe(200);
    const page = async () =>
      await (
        await as("jordan").get(`/api/v1/standups/entry?group=my-team&person=sam&date=${day}`)
      ).json();
    expect((await page()).entry.notes).toBe("## Decisions\n- Ship Friday, @alex to announce");
    const alex = (await (await as("alex").get("/api/v1/notifications")).json()).notifications;
    expect(alex.map((n: { kind: string }) => n.kind)).toEqual(["mention"]);
    // Edited alone; the rest stays.
    await as("sam").send("PATCH", `/api/v1/standups/mine/text?group=my-team&date=${day}`, {
      notes: "Nothing to add",
    });
    expect((await page()).entry).toMatchObject({ notes: "Nothing to add", done: "Parser" });
    // Too long is refused.
    expect(
      (
        await as("sam").send("PATCH", `/api/v1/standups/mine/text?group=my-team&date=${day}`, {
          notes: "x".repeat(20001),
        })
      ).status,
    ).toBe(400);
  });

  it("flags late standups against the team's deadline, and keeps the team's people (#183)", async () => {
    const { as, store } = await setup();
    const S = "/api/v1/team-settings?group=my-team";
    // A deadline needs the team's time zone.
    expect((await as("jordan").send("PATCH", S, { standup: { postBy: "08:00" } })).status).toBe(
      400,
    );
    expect(
      (
        await as("jordan").send("PATCH", S, {
          standup: { postBy: "08:00", timeZone: "UTC", lateToLeads: true },
        })
      ).status,
    ).toBe(200);
    // It's 09:00 UTC on Monday 23 November here: past 08:00.
    const feed = await (
      await as("jordan").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    const alex = (feed.people as { username: string; late: (string | null)[] }[]).find(
      (p) => p.username === "alex",
    );
    expect(alex?.late.at(-1)).toBe("late");
    // Sam posts at 09:00, after the deadline: posted late, unless the team doesn't flag that
    // (#261), when Sam isn't flagged but Alex, who hasn't posted, still is.
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Parser",
      next: "Tests",
      rag: "green",
    });
    const lateOf = async (who: string) =>
      (
        (await (await as("jordan").get("/api/v1/standups?group=my-team&today=2026-11-23")).json())
          .people as { username: string; late: (string | null)[] }[]
      )
        .find((p) => p.username === who)
        ?.late.at(-1);
    expect(await lateOf("sam")).toBe("posted_late");
    expect(
      (await as("jordan").send("PATCH", S, { standup: { flagPostedLate: false } })).status,
    ).toBe(200);
    expect(await lateOf("sam")).toBeNull();
    expect(await lateOf("alex")).toBe("late");
    // The deadline counts from the day it was set.
    const saved = await (await as("jordan").get(S)).json();
    expect(saved.settings.standup.postByFrom).toBe("2026-11-23");
    // A chat reminder (#93) set for a time already past starts tomorrow, else today.
    const remindAt = async (t: string) => {
      await as("jordan").send("PATCH", S, { standup: { chatReminderAt: t } });
      return (await (await as("jordan").get(S)).json()).settings.standup.chatReminderFrom;
    };
    expect(await remindAt("08:30")).toBe("2026-11-24");
    expect(await remindAt("10:00")).toBe("2026-11-23");
    // Without the team's time zone, it's refused.
    expect(
      (
        await as("jordan").send("PATCH", S, {
          standup: { postBy: null, timeZone: null, chatReminderAt: "10:00" },
        })
      ).status,
    ).toBe(400);
    // Loading the feed kept the team's people for the deadline run.
    const [kept] = await store.rosters();
    expect(kept?.members.map((m) => m.username).sort()).toEqual(["alex", "jordan", "sam"]);
    expect(kept?.members.find((m) => m.username === "jordan")?.lead).toBe(true);
  });

  it("remembers when you opened each update, for what's new to you (#182)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      done: "Parser",
      next: "Tests",
      rag: "green",
    });
    const feed = async () =>
      await (await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)).json();
    const first = await feed();
    expect(first.views).toEqual([]);
    const sam = (first.people as { username: string; gitlabUserId: number }[]).find(
      (p) => p.username === "sam",
    )?.gitlabUserId;
    const V = "/api/v1/standups/views?group=my-team";
    const once = await (await as("jordan").send("POST", V, { owner: sam, date: day })).json();
    expect((await feed()).views).toEqual([{ owner: sam, date: day, viewedAt: once.viewedAt }]);
    // An earlier time never moves it back; a given time is used (the page's read time).
    const earlier = await (
      await as("jordan").send("POST", V, { owner: sam, date: day, at: "2026-11-23T08:00:00Z" })
    ).json();
    expect(earlier.viewedAt).toBe(once.viewedAt);
    // Yours only; only an update that's there; ids in range.
    expect(
      (await (await as("alex").get(`/api/v1/standups?group=my-team&today=${day}`)).json()).views,
    ).toEqual([]);
    expect((await as("jordan").send("POST", V, { owner: sam, date: "2026-11-20" })).status).toBe(
      404,
    );
    expect((await as("jordan").send("POST", V, { owner: 99999, date: day })).status).toBe(404);
    expect((await as("jordan").send("POST", V, { owner: 1e20, date: day })).status).toBe(400);
    // The update's page says when it was read, to send back.
    const page = await (
      await as("jordan").get(`/api/v1/standups/entry?group=my-team&person=sam&date=${day}`)
    ).json();
    expect(typeof page.loadedAt).toBe("string");
    const audited = (await (await as("jordan").get("/api/v1/audit")).json()).entries as {
      path: string;
    }[];
    expect(audited.some((e) => e.path === "/api/v1/standups/views")).toBe(false);
  });

  it("keeps what an edit leaves out, and today's status when an old day is edited (#178)", async () => {
    const { as, store } = await setup();
    const M = "gid://gitlab/Milestone/1";
    const put = await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      milestone: M,
      done: "Parser",
      next: "Tests",
      blockers: "Today's note",
      rag: "green",
    });
    expect(put.status).toBe(200);
    const feed = await (
      await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    const groupId = feed.group.id as number;
    const sam = feed.me.gitlabUserId as number;
    // An older day in the same sprint (posting only takes today, so it's stored directly).
    await store.saveStandup(groupId, {
      gitlabUserId: sam,
      date: "2026-11-20",
      milestone: M,
      tickets: [],
      done: "Old",
      next: "Old next",
      blockers: "Old blocker",
      rag: "red",
      notWorking: false,
    });
    const edit = await as("sam").send(
      "PATCH",
      "/api/v1/standups/mine/text?group=my-team&date=2026-11-20",
      { blockers: "Old blocker, typo fixed" },
    );
    expect(edit.status).toBe(200);
    // Left out: kept.
    expect(await edit.json()).toMatchObject({
      done: "Old",
      next: "Old next",
      blockers: "Old blocker, typo fixed",
    });
    // Today's status still stands.
    expect((await store.reports(groupId, M)).get(sam)).toMatchObject({
      level: "green",
      note: "Today's note",
    });
    // Editing today's does update it.
    await as("sam").send("PATCH", "/api/v1/standups/mine/text?group=my-team&date=2026-11-23", {
      blockers: "Today's note, clearer",
    });
    expect((await store.reports(groupId, M)).get(sam)).toMatchObject({
      note: "Today's note, clearer",
    });
  });

  it("refuses a reaction whose reply is gone by the time it's saved (#172)", async () => {
    const store = new MemoryAvailabilityStore(LEGACY_TIME_OFF_TYPES);
    const base = { owner: 3, date: "2026-11-24", author: 4, kind: "reaction" as const };
    await expect(
      store.addStandupResponse(5, { ...base, text: "👍", on: crypto.randomUUID() }),
    ).rejects.toBeInstanceOf(MissingReplyError);
  });

  it("lets the team react to updates and replies, with its quick set (#172)", async () => {
    const { as } = await setup();
    const day = "2026-11-23";
    await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      done: "Parser",
      next: "More work",
      rag: "green",
    });
    const feed = async () =>
      await (await as("jordan").get(`/api/v1/standups?group=my-team&today=${day}`)).json();
    const first = await feed();
    expect(first.conversation.reactions).toEqual(["👍", "🎉", "👀", "🙏", "❤️", "😄"]);
    const sam = (first.people as { username: string; gitlabUserId: number }[]).find(
      (p) => p.username === "sam",
    )?.gitlabUserId;
    const R = "/api/v1/standups/responses?group=my-team";
    const react = (who: Who, body: Record<string, unknown>) =>
      as(who).send("POST", R, { owner: sam, date: day, kind: "reaction", ...body });

    const thumbs = await react("jordan", { text: "👍" });
    expect(thumbs.status).toBe(200);
    const again = await react("jordan", { text: "👍" });
    expect((await again.json()).id).toBe((await thumbs.json()).id); // once per emoji
    expect((await react("jordan", { text: "🧑‍💻" })).status).toBe(200); // any one emoji
    // Not text, not two emoji; reacting to your own update is fine.
    expect((await react("jordan", { text: "ok" })).status).toBe(400);
    expect((await react("jordan", { text: "👍👍" })).status).toBe(400);
    expect((await react("sam", { text: "🎉" })).status).toBe(200);
    // On a reply on this update; not on one elsewhere, and only reactions go on replies.
    const reply = await (
      await as("alex").send("POST", R, { owner: sam, date: day, kind: "reply", text: "Nice" })
    ).json();
    const onReply = await react("sam", { text: "🙏", on: reply.id });
    expect(onReply.status).toBe(200);
    expect((await onReply.json()).on).toBe(reply.id);
    // The reply's id in capitals finds it too (and is the same reaction).
    const upper = await react("sam", { text: "🙏", on: reply.id.toUpperCase() });
    expect((await upper.json()).on).toBe(reply.id);
    expect((await react("sam", { text: "🙏", on: crypto.randomUUID() })).status).toBe(404);
    // A reaction isn't a reply to react to.
    const thumbsId = (await (await react("jordan", { text: "👍" })).json()).id;
    expect((await react("sam", { text: "🙏", on: thumbsId })).status).toBe(404);
    expect(
      (
        await as("alex").send("POST", R, {
          owner: sam,
          date: day,
          kind: "reply",
          text: "x",
          on: reply.id,
        })
      ).status,
    ).toBe(400);
    // Deleting the reply takes its reactions with it.
    await as("alex").send("DELETE", `/api/v1/standups/responses/${reply.id}?group=my-team`);
    const kinds = ((await feed()).responses as { kind: string; text: string; on: string | null }[])
      .filter((r) => r.kind === "reaction")
      .map((r) => `${r.text}${r.on ? " on reply" : ""}`);
    expect(kinds).toEqual(["👍", "🧑‍💻", "🎉"]);

    // An empty set turns reactions off: hidden, and refused.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { reactions: [] },
    });
    const off = await feed();
    expect(off.conversation.reactions).toEqual([]);
    expect(off.responses.filter((r: { kind: string }) => r.kind === "reaction")).toEqual([]);
    const refused = await react("jordan", { text: "👀" });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toBe("Reactions are off in this team");
    // The set takes emoji only, each once, and names what's wrong.
    const named = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { reactions: ["👍", "；"] },
    });
    expect(named.status).toBe(400);
    expect(JSON.stringify(await named.json())).toContain('\\"；\\" isn\'t one emoji');
    for (const bad of [["ok"], ["👍", "👍"]]) {
      expect(
        (
          await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
            standup: { reactions: bad },
          })
        ).status,
      ).toBe(400);
    }
  });

  it("needs Done and Doing next on a working day, unless the team turns it off (#157)", async () => {
    const { as } = await setup();
    const put = (body: Record<string, unknown>) =>
      as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", body);
    const refused = await put({ done: "Parser", rag: "green" });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toBe(
      "Say what got done and what's next (blockers are optional)",
    );
    expect((await put({ done: "Parser", next: "Tests", rag: "green" })).status).toBe(200);
    expect((await put({ notWorking: true })).status).toBe(200); // not working: exempt
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { requireDoneNext: false },
    });
    expect((await put({ rag: "green" })).status).toBe(200);
  });

  it("needs a ticket for what got done and what's next, unless a part isn't on one (#491)", async () => {
    // On by default, as teams have it.
    const { as } = await setup({ requireTickets: true });
    const put = (body: Record<string, unknown>, date = "2026-11-23") =>
      as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${date}`, {
        done: "Parser",
        next: "Tests",
        rag: "green",
        ...body,
      });
    const none = await put({});
    expect(none.status).toBe(400);
    expect((await none.json()).message).toBe(
      "Pick the ticket for what got done and what's next, or post them as not on a ticket",
    );
    // Tagged for done only: next still needs one.
    const half = await put({
      tickets: ["my-team/core#1"],
      doneTickets: ["my-team/core#1"],
      nextTickets: [],
    });
    expect((await half.json()).message).toBe(
      "Pick the ticket for what's next, or post it as not on a ticket",
    );
    // Not on a ticket: accepted, and kept for the team to see.
    const ok = await put({
      tickets: ["my-team/core#1"],
      doneTickets: ["my-team/core#1"],
      nextTickets: [],
      noTicket: ["next"],
    });
    expect(ok.status).toBe(200);
    const feed = await (
      await as("jordan").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    expect(feed.entries.find((e: { date: string }) => e.date === "2026-11-23")?.noTicket).toEqual([
      "next",
    ]);
    // Tags on a ticket it doesn't list don't count (#491 review): they aren't kept.
    const unlisted = await put({ tickets: [], doneTickets: ["x#1"], nextTickets: ["y#2"] });
    expect(unlisted.status).toBe(400);
    // A part with a ticket tagged isn't kept as not on one (#491 review).
    await put({
      tickets: ["my-team/core#1"],
      doneTickets: ["my-team/core#1"],
      nextTickets: ["my-team/core#1"],
      noTicket: ["done", "next"],
    });
    const after = await (
      await as("jordan").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    expect(after.entries.find((e: { date: string }) => e.date === "2026-11-23")?.noTicket).toEqual(
      [],
    );
    // A draft keeps its marks (#491 review).
    const draftUrl = "/api/v1/standups/mine/draft?group=my-team&date=2026-11-24";
    await as("sam").send("PUT", draftUrl, { done: "Meetings", noTicket: ["done"] });
    expect((await (await as("sam").get(draftUrl)).json()).draft.noTicket).toEqual(["done"]);
    // Tags not said (an older client): any ticket picked counts for both.
    expect((await put({ tickets: ["my-team/core#1"] })).status).toBe(200);
    // Not working: exempt. Written ahead: the same rule.
    expect((await put({ notWorking: true })).status).toBe(200);
    const ahead = await put({}, "2026-11-24");
    expect(ahead.status).toBe(400);
    expect((await ahead.json()).message).toMatch(/^Pick the ticket/);
    // A team that turns it off.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { requireTickets: false },
    });
    expect((await put({})).status).toBe(200);
  });

  it("lets a team require red standups to say what would help (#134)", async () => {
    const { as } = await setup();
    const post = (blockers: string) =>
      as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
        next: "More work",
        done: "Parser",
        blockers,
        rag: "red",
      });
    expect((await post("")).status).toBe(200); // asked, not required, by default
    const set = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      standup: { requireHelpOnRed: true, redPrompt: "What do you need, from whom?" },
    });
    expect((await set.json()).settings.standup).toMatchObject({
      requireHelpOnRed: true,
      redPrompt: "What do you need, from whom?",
      amberPrompt: expect.stringContaining("at risk"),
    });
    const refused = await post("  ");
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toBe(
      'Red needs "What would help" filled in: What do you need, from whom?',
    );
    expect((await post("Review from @jordan by Tue")).status).toBe(200);
    // Amber and green aren't held to it.
    expect(
      (
        await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
          next: "More work",
          done: "Parser",
          rag: "amber",
        })
      ).status,
    ).toBe(200);
  });

  it("pages through the audit log and notifications (#207)", async () => {
    const { as, store } = await setup();
    // Three writes by Sam.
    for (const day of ["2026-11-23", "2026-11-23", "2026-11-23"]) {
      await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
        done: "Parser",
        next: "Tests",
        rag: "green",
      });
    }
    const page = async (q: string) => await (await as("sam").get(`/api/v1/audit?${q}`)).json();
    const first = await page("limit=2");
    expect(first.entries).toHaveLength(2);
    expect(first.next).toEqual(expect.any(String));
    const second = await page(`limit=2&cursor=${encodeURIComponent(first.next)}`);
    expect(second.entries.length).toBeGreaterThanOrEqual(1);
    const ids = [...first.entries, ...second.entries].map((e: { id: string }) => e.id);
    expect(new Set(ids).size).toBe(ids.length); // nothing twice
    expect((await as("sam").get("/api/v1/audit?cursor=nonsense")).status).toBe(400);

    // Notifications: three for Sam, two to a page.
    const feed = await (
      await as("sam").get("/api/v1/standups?group=my-team&today=2026-11-23")
    ).json();
    const sam = feed.me.gitlabUserId as number;
    const groupId = feed.group.id as number;
    for (const date of ["2026-11-20", "2026-11-21", "2026-11-22"]) {
      await store.addNotifications([
        {
          groupId,
          groupPath: "my-team",
          recipient: sam,
          kind: "late",
          actor: { gitlabUserId: 0, name: "OpenRituals" },
          owner: { gitlabUserId: sam, username: "sam", name: "Sam" },
          date,
          responseId: null,
          onReply: false,
          text: "Due by 09:30",
        },
      ]);
    }
    const n = 3;
    const p1 = await (await as("sam").get("/api/v1/notifications?limit=1")).json();
    expect(p1.notifications).toHaveLength(1);
    expect(p1.unread).toBe(n);
    const p2 = await (
      await as("sam").get(`/api/v1/notifications?limit=50&cursor=${encodeURIComponent(p1.next)}`)
    ).json();
    expect(p2.notifications).toHaveLength(n - 1);
    expect(p2.next).toBeNull();
  });

  it("records every write by person and agent, for leads to filter and export (#32)", async () => {
    const { as, token, withToken, standup } = await agentSetup();
    // Jordan in a browser, Jordan's agent (drafted), a read-only token refused, Sam in a browser.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { loadLimit: 0.9 },
    });
    await standup(await token(["write:drafts"]));
    const reader = await token(["read"]);
    expect((await standup(reader)).status).toBe(403);
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      next: "More work",
      tickets: [],
      done: "Docs",
      rag: "green",
    });
    // Reads aren't recorded.
    await as("jordan").get("/api/v1/team-settings?group=my-team");

    const lead = await (await as("jordan").get("/api/v1/audit?group=my-team")).json();
    expect(lead.lead).toBe(true);
    // Leads pick from the team's members (#143), only when asked: accounts marked as not
    // people too, and anyone else with entries for the team.
    expect(lead.people).toEqual([]);
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      members: { notPeople: ["alex"] },
    });
    const listed = await (await as("jordan").get("/api/v1/audit?group=my-team&people=true")).json();
    expect(listed.people.map((p: { username: string }) => p.username)).toEqual([
      "alex",
      "jordan",
      "sam",
    ]);
    const rows = lead.entries.map(
      (e: {
        username: string;
        via: string;
        agent: string | null;
        method: string;
        outcome: string;
      }) => `${e.username} ${e.via} ${e.agent ?? "-"} ${e.method} ${e.outcome}`,
    );
    expect(rows).toEqual([
      "sam browser - PUT done",
      "jordan token claude-code PUT refused",
      "jordan token claude-code PUT drafted",
      "jordan browser - PATCH done",
      "jordan browser - PATCH done", // agentSetup's chat webhook
    ]);
    expect(lead.entries[0]).toMatchObject({
      group: "my-team",
      path: "/api/v1/standups/mine",
      action: expect.stringMatching(/standup/i),
      status: 200,
    });
    // Filters: agents only, one person, an outcome.
    const agents = await (await as("jordan").get("/api/v1/audit?group=my-team&made=agents")).json();
    expect(agents.entries).toHaveLength(2);
    expect(agents.entries[1].detail).toBe("drafted: chat post, comment on my-team/core#1");
    // A ?group= its writer isn't in files nothing under that team.
    await as("sam").send("POST", "/api/v1/tokens?group=someone-elses-team", {
      name: "x",
      scopes: ["read"],
    });
    const mine = await (await as("sam").get("/api/v1/audit")).json();
    expect(mine.entries[0]).toMatchObject({ path: "/api/v1/tokens", group: null });
    const sam = await (await as("jordan").get("/api/v1/audit?group=my-team&person=sam")).json();
    expect(sam.entries.map((e: { username: string }) => e.username)).toEqual(["sam"]);
    const refused = await (
      await as("jordan").get("/api/v1/audit?group=my-team&outcome=refused")
    ).json();
    expect(refused.entries).toHaveLength(1);
    // Someone who isn't a lead sees only their own, whatever they ask for.
    const own = await (await as("sam").get("/api/v1/audit?group=my-team&person=jordan")).json();
    expect(own.lead).toBe(false);
    expect(own.people).toEqual([]);
    expect(own.entries.map((e: { username: string }) => e.username)).toEqual(["sam"]);
    // Export: CSV with a header, the same entries.
    const csv = await as("jordan").get("/api/v1/audit?group=my-team&format=csv");
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain("openrituals-audit-my-team.csv");
    const lines = (await csv.text()).trim().split("\r\n");
    expect(lines[0]).toBe("at,username,via,agent,group,method,path,action,status,outcome,detail");
    expect(lines).toHaveLength(7); // with the notPeople change above
    // A token can read its person's log.
    expect((await withToken(reader, "GET", "/api/v1/audit")).status).toBe(200);
  });

  it("serves the API as MCP tools over the caller's token (#33)", async () => {
    const { app, token, chat } = await agentSetup();
    const tok = await token(["write:drafts"]);
    const rpc = async (method: string, params: unknown, auth = `Bearer ${tok}`) => {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          authorization: auth,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return {
        status: res.status,
        body: (await res.json().catch(() => null)) as Record<string, any>,
      };
    };
    // No token, or a bad one: refused at connect, before MCP.
    expect((await rpc("tools/list", {}, "")).status).toBe(401);
    expect((await rpc("tools/list", {}, "Bearer or_pat_not-a-token")).status).toBe(401);
    // Stateless: no stream to open; a browser's preflight is answered.
    expect(
      (await app.request("/mcp", { headers: { authorization: `Bearer ${tok}` } })).status,
    ).toBe(405);
    expect((await app.request("/mcp", { method: "OPTIONS" })).status).toBe(204);
    const init = await rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.body.result.serverInfo.name).toBe("openrituals");
    const tools = (await rpc("tools/list", {})).body.result.tools as {
      name: string;
      inputSchema: { properties: Record<string, unknown>; required?: string[] };
    }[];
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        "list_groups",
        "sprint_health",
        "team_availability",
        "get_sprint",
        "post_standup",
      ]),
    );
    // Input schemas come from the spec: group is required for health; the standup has a body.
    const health = tools.find((t) => t.name === "sprint_health");
    expect(health?.inputSchema.required).toContain("group");
    expect(tools.find((t) => t.name === "post_standup")?.inputSchema.properties.body).toBeTruthy();
    // A read tool answers with the route's JSON.
    const avail = await rpc("tools/call", {
      name: "team_availability",
      arguments: { group: "my-team", from: "2026-11-23", to: "2026-11-27" },
    });
    expect(avail.body.result.isError).toBe(false);
    expect(JSON.parse(avail.body.result.content[0].text).group.path).toBe("my-team");
    // A write tool goes through the route: a standup with chat sharing becomes a draft.
    const posted = await rpc("tools/call", {
      name: "post_standup",
      arguments: {
        group: "my-team",
        date: "2026-11-23",
        body: { done: "Parser", next: "Tests", rag: "green", share: { chat: true } },
      },
    });
    const [note, json] = (posted.body.result.content[0].text as string).split("\n");
    expect(note).toBe("Drafted, not sent: it waits in your person's Inbox for approval.");
    expect(JSON.parse(json ?? "").shared.chat.draftId).toEqual(expect.any(String));
    expect(chat).toHaveLength(0);
    // The route's refusals come back as errors.
    const bad = await rpc("tools/call", { name: "sprint_health", arguments: {} });
    expect(bad.body.result.isError).toBe(true);
  });

  it("never says who wrote a retro card in the audit log (#593)", async () => {
    const { as } = await setup();
    const G = "group=my-team";
    const opened = await (
      await as("jordan").send("POST", `/api/v1/retros?${G}`, {
        milestone: "gid://gitlab/Milestone/1",
      })
    ).json();
    const cards = `/api/v1/retros/${opened.retro.id}/cards`;
    for (const who of ["sam", "jordan"])
      await as(who).send("POST", `${cards}?${G}`, { column: "keep", text: `By ${who}` });
    const log = async (who: string, q = "") =>
      (await (await as(who).get(`/api/v1/audit?${G}${q}`)).json()).entries as {
        path: string;
        username: string | null;
        via: string | null;
      }[];
    const onCards = async (who: string, q = "") =>
      (await log(who, q)).filter((e) => e.path === cards).map((e) => [e.username, e.via]);
    // The lead sees that a card was added, but only their own says by whom.
    expect(await onCards("jordan")).toEqual([
      ["jordan", "browser"],
      [null, null],
    ]);
    // Nor by filtering on who, or how.
    expect(await onCards("jordan", "&person=sam")).toEqual([]);
    expect(await onCards("jordan", "&made=people")).toEqual([["jordan", "browser"]]);
    expect(await onCards("sam")).toEqual([["sam", "browser"]]);
    const csv = await (await as("jordan").get(`/api/v1/audit?${G}&format=csv`)).text();
    expect(csv).toContain(cards);
    expect(csv).not.toMatch(/\bsam\b/);
    // Nor by who says they've written theirs, a moment after.
    await as("sam").send("PUT", `/api/v1/prep/ticks?${G}&today=2026-11-25`, {
      milestone: "gid://gitlab/Milestone/1",
      item: "retro-notes",
      done: true,
    });
    const ticks = async (who: string) =>
      (await log(who)).filter((e) => e.path === "/api/v1/prep/ticks").map((e) => e.username);
    expect(await ticks("jordan")).toEqual([null]);
    expect(await ticks("sam")).toEqual(["sam"]);
    expect(await log("jordan", "&person=sam")).toEqual([]);
    expect((await log("sam"))[0]).not.toHaveProperty("gitlabUserId");
    // Anything else still names its writer.
    await as("sam").send("PUT", `/api/v1/standups/mine?${G}&date=2026-11-23`, {
      done: "Docs",
      next: "More",
    });
    expect((await log("jordan", "&person=sam")).map((e) => e.username)).toEqual(["sam"]);
  });

  it("lets an agent add, change and remove team events as its person (#604)", async () => {
    const { app, as, token } = await agentSetup();
    const call = async (name: string, args: unknown) => {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tok}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const { result } = (await res.json()) as Record<string, any>;
      return { error: result.isError as boolean, text: result.content[0].text as string };
    };
    const tok = await token(["read", "write:drafts"]);
    const group = "my-team";
    const body = { title: "Demo", startDate: "2026-11-20", endDate: "2026-11-20", portion: "pm" };
    const shown = async () =>
      (
        await (
          await as("sam").get("/api/v1/calendar?group=my-team&from=2026-11-16&to=2026-11-30")
        ).json()
      ).teamEvents as { id: string; title: string; portion: string }[];

    expect((await call("add_team_event", { group, body })).error).toBe(false);
    const [ev] = await shown();
    expect(ev).toMatchObject({ title: "Demo", portion: "pm" });
    const id = ev?.id as string;
    const named = { ...body, title: "Demo day" };
    expect((await call("change_team_event", { group, id, body: named })).error).toBe(false);
    expect((await shown())[0]?.title).toBe("Demo day");
    // A day off for everyone is a lead's to set in a browser, whoever the token acts as.
    const off = { ...body, nobodyWorks: true };
    for (const r of [
      await call("add_team_event", { group, body: off }),
      await call("change_team_event", { group, id, body: off }),
    ]) {
      expect(r.error).toBe(true);
      expect(r.text).toMatch(/browser_only|Maintainer/);
    }
    expect((await call("remove_team_event", { group, id })).error).toBe(false);
    expect(await shown()).toEqual([]);
    // Nor does a token touch one a lead made that way.
    const made = await as("jordan").send("POST", "/api/v1/calendar/events?group=my-team", off);
    const offId = (await made.json()).id as string;
    for (const r of [
      await call("change_team_event", { group, id: offId, body: named }),
      await call("remove_team_event", { group, id: offId }),
    ])
      expect(r.error).toBe(true);
    expect(await shown()).toHaveLength(1);
  });

  it("gives agents the last actions' answers with what the route needs (#604)", async () => {
    const { app } = await agentSetup();
    const spec = (await (await app.request("/openapi.json")).json()) as Record<string, unknown>;
    const tool = (name: string) => buildTools(spec).find((t) => t.def.name === name);
    expect(tool("answer_last_action")?.inputSchema).toMatchObject({
      required: expect.arrayContaining(["actionId", "group", "body"]),
      properties: { body: { required: expect.arrayContaining(["milestone", "answer"]) } },
    });
    expect(tool("add_team_event")?.inputSchema.required).toContain("body");
    expect(tool("change_team_event")?.inputSchema.required).toContain("body");
  });

  it("lets an agent add and take back its person's retro cards (#591)", async () => {
    const { app, as, token } = await agentSetup();
    const call = async (tok: string, name: string, args: unknown) => {
      const res = await app.request("/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tok}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      const { result } = (await res.json()) as Record<string, any>;
      return { error: result.isError as boolean, text: result.content[0].text as string };
    };
    const group = "my-team";
    const opened = await (
      await as("jordan").send("POST", "/api/v1/retros?group=my-team", {
        milestone: "gid://gitlab/Milestone/1",
      })
    ).json();
    const id = opened.retro.id as string;
    const sams = await as("sam").send("POST", `/api/v1/retros/${id}/cards?group=my-team`, {
      column: "keep",
      text: "Sam's own, still hidden",
    });
    expect(sams.status).toBe(200);
    const body = { column: "change", text: "What: Reviews waited\nNow what: Review daily" };

    // Reading is all a read-only token does.
    const reader = await token(["read"]);
    expect((await call(reader, "list_retros", { group })).text).toContain(id);
    expect((await call(reader, "add_retro_card", { group, id, body })).error).toBe(true);
    const samsId = (await sams.json()).cards[0].id as string;
    expect((await call(reader, "remove_retro_card", { group, id, cardId: samsId })).error).toBe(
      true,
    );

    const tok = await token(["write:drafts"]);
    const added = await call(tok, "add_retro_card", { group, id, body });
    expect(added.error).toBe(false);
    // On the board as the token's person, and nobody else's hidden card is shown.
    const seen = await call(tok, "get_retro", { group, id });
    expect(seen.text).toContain("Reviews waited");
    expect(seen.text).not.toContain("still hidden");
    const mine = (await (await as("jordan").get(`/api/v1/retros/${id}?group=my-team`)).json())
      .cards as { id: string; text: string; mine: boolean }[];
    const card = mine.find((c) => c.text === body.text);
    expect(card?.mine).toBe(true);
    // Nor can it take back somebody else's.
    expect((await call(tok, "remove_retro_card", { group, id, cardId: samsId })).error).toBe(true);

    const removed = await call(tok, "remove_retro_card", { group, id, cardId: card?.id });
    expect(removed.error).toBe(false);
    expect((await call(tok, "get_retro", { group, id })).text).not.toContain("Reviews waited");

    // A name only when asked for, and only where the retro shows authors.
    const authorOf = async (hideAuthors: boolean, named: boolean) => {
      await as("jordan").send("PATCH", `/api/v1/retros/${id}?group=my-team`, { hideAuthors });
      const text = `Named ${named}, hidden ${hideAuthors}`;
      await call(tok, "add_retro_card", { group, id, body: { ...body, text, named } });
      // As a teammate sees it, with authors shown again.
      await as("jordan").send("PATCH", `/api/v1/retros/${id}?group=my-team`, {
        hideAuthors: false,
        cardsWhileWriting: "shown",
      });
      const { cards } = await (await as("sam").get(`/api/v1/retros/${id}?group=my-team`)).json();
      const found = cards.find((c: { text: string }) => c.text === text);
      expect(found).toBeTruthy();
      return found.author as string | null;
    };
    expect(await authorOf(false, true)).toMatch(/^Jordan/);
    expect(await authorOf(false, false)).toBeNull();
    expect(await authorOf(true, true)).toBeNull();

    // Once the retro is finished, no more cards.
    const move = (body: object) =>
      as("jordan").send("PATCH", `/api/v1/retros/${id}?group=my-team`, body);
    await move({ phase: "done" });
    // Reopened only on purpose (#607): a step alone is refused, and it stays finished.
    expect((await move({ phase: "write" })).status).toBe(409);
    expect((await (await move({ phase: "write", reopen: true })).json()).retro.phase).toBe("write");
    await move({ phase: "done" });
    expect((await call(tok, "add_retro_card", { group, id, body })).error).toBe(true);
  });

  it("keeps a token away from feeds, and the integrations answer honest", async () => {
    const { app, token } = await agentSetup();
    const writer = await token(["write:direct"]);
    const feed = await app.request("/api/v1/calendar/feeds?group=my-team", {
      method: "POST",
      headers: { authorization: `Bearer ${writer}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "team" }),
    });
    expect(feed.status).toBe(403);
    const integrations = await (
      await app.request("/api/v1/team-integrations?group=my-team", {
        headers: { authorization: `Bearer ${await token(["write:drafts"])}` },
      })
    ).json();
    // Its comments become drafts, so asking for them does something.
    expect(integrations.comments.available).toBe(true);
  });

  it("drafts only what could be sent, keeps a failed send waiting, and replaces stale copies", async () => {
    const { as, chat, standup, token, setupWebhook } = await (async () => {
      const t = await agentSetup();
      return {
        ...t,
        setupWebhook: (url: string | null) =>
          t
            .as("jordan")
            .send("PATCH", "/api/v1/team-integrations?group=my-team", { chatWebhookUrl: url }),
      };
    })();
    // No webhook: the chat post is refused at once, not drafted.
    await setupWebhook(null);
    const none = (await (await standup(await token(["write:drafts"]))).json()).shared;
    expect(none.chat).toEqual({
      ok: false,
      error: "This team has no chat set up",
      draftId: null,
    });

    // A webhook that fails: the draft stays waiting with why, and goes out once it works.
    await setupWebhook("https://broken.example/h");
    const first = (await (await standup(await token(["write:drafts"]))).json()).shared;
    const tried = await (
      await as("jordan").send("POST", `/api/v1/drafts/${first.chat.draftId}/approve`)
    ).json();
    expect(tried).toMatchObject({
      status: "pending",
      result: "The chat webhook answered HTTP 404",
    });
    await setupWebhook("https://chat.example/hook");
    const sent = await (
      await as("jordan").send("POST", `/api/v1/drafts/${first.chat.draftId}/approve`)
    ).json();
    expect(sent.status).toBe("approved");
    expect(chat).toHaveLength(1);

    // A corrected standup replaces the waiting drafts of the same day.
    const a = (await (await standup(await token(["write:drafts"]))).json()).shared;
    const b = (await (await standup(await token(["write:drafts"]))).json()).shared;
    const all = (await (await as("jordan").get("/api/v1/drafts?status=all")).json()).drafts as {
      id: string;
      status: string;
      result: string | null;
    }[];
    expect(all.find((d) => d.id === a.chat.draftId)).toMatchObject({
      status: "rejected",
      result: "Replaced by a newer draft",
    });
    expect(all.find((d) => d.id === b.chat.draftId)?.status).toBe("pending");
  });
});

describe("ritual assistance (#145)", () => {
  /** A fake model: answers with whatever the test set, and keeps what it was sent. */
  const fake = (reply: string | (() => string)) => {
    const sent: string[] = [];
    const llm: Llm = {
      model: "fake-model",
      complete: async (messages) => {
        sent.push(messages.map((m) => m.content).join("\n"));
        return typeof reply === "string" ? reply : reply();
      },
    };
    return { llm, sent };
  };
  const plans = "group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23";
  const on = (as: Awaited<ReturnType<typeof setup>>["as"], assist: Record<string, boolean>) =>
    as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", { assist });

  it("is off until the team turns it on (Health on by default), and unavailable without a model", async () => {
    const without = await setup();
    expect(await (await without.as("sam").get("/api/v1/assist?group=my-team")).json()).toEqual({
      available: false,
      model: null,
      problem: null,
      planning: false,
      standups: false,
      // On by default, as Health is (#507): they run only when asked.
      messages: true,
      retros: false,
      // On by default (#388).
      health: true,
      includeNames: false,
    });
    const { as } = await setup({ llm: fake("{}").llm });
    const off = await as("sam").send("POST", `/api/v1/assist/goal/suggest?${plans}`);
    expect(off.status).toBe(403);
    expect((await off.json()).error).toBe("assist_off");
    // Only from a browser, by a lead.
    expect((await on(as, { planning: true })).status).toBe(200);
  });

  it("suggests estimates for every unestimated ticket at once, and sets the kept ones (#341)", async () => {
    const { llm, sent } = fake(
      JSON.stringify({
        estimates: [
          {
            ref: "my-team/core#11",
            days: 2.3,
            reason: "A parser change plus tests",
            // Options (#392): one repeated, one without what it assumes, more than three.
            options: [
              { days: 4, assumes: "the retries need a new queue" },
              { days: 1, assumes: "the retry helper is reused" },
              { days: 1, assumes: "the same again" },
              { days: 2.3, assumes: "the helper needs changes" },
              { days: 6 },
              { days: 9, assumes: "a rewrite" },
            ],
          },
          { ref: "my-team/core#99", days: 1 },
        ],
      }),
    );
    const { as, backlog, gl, app, planning, sessions } = await setup({ llm });
    await on(as, { planning: true });
    // Sam signed in with write access too, to set estimates as an assignee (#392).
    await sessions.create({
      ...session("sam"),
      idHash: sha256("sid-sam-api"),
      scopes: "read_api api",
    });
    // core#1, finished in the sprint with time logged: the calibration.
    planning.closed = [1];
    // One backlog issue to refine, with no estimate (#339).
    backlog.push({
      ...backlog[0],
      workItemId: "gid://gitlab/WorkItem/11",
      ref: "my-team/core#11",
      iid: 11,
      title: "Ticket 11",
      labels: ["status::In Refinement"],
    } as never);
    gl.state.issueFields[11] = { labels: ["status::In Refinement"] };
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { backlogLabel: "status::In Refinement" },
    });
    const q = "group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1";
    const res = await as("jordan").send("POST", `/api/v1/assist/estimates?${q}`, {
      refs: ["my-team/core#11", "my-team/core#42"],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    // To the half day; only tickets it was asked about; the rest said.
    expect(body.estimates).toEqual([
      {
        ref: "my-team/core#11",
        days: 2.5,
        reason: "A parser change plus tests",
        // Smallest first, each a different number of days, at most three.
        options: [
          { days: 1, assumes: "the retry helper is reused" },
          { days: 2.5, assumes: "the helper needs changes" },
          { days: 4, assumes: "the retries need a new queue" },
        ],
      },
    ]);
    expect(sent[0]).toContain("give two or three options");
    expect(body.skipped).toEqual(["my-team/core#42"]);
    expect(sent[0]).toContain("my-team/core#11 Ticket 11");
    expect(sent[0]).toContain("Why: retries lose rows.");
    // How long finished work really took, read from the sprint (review: its { sprint } answer).
    expect(sent[0]).toMatch(/my-team\/core#1 .*estimated 2 d, took 0\.5 d/);
    // Finer than GitLab keeps (quarter hours) is refused, not quietly rounded.
    expect(
      (
        await as("jordan").send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
          estimates: [{ ref: "my-team/core#11", days: 0.3 }],
        })
      ).status,
    ).toBe(400);
    // Nothing written yet; a lead sets the kept ones, each checked to be in refinement.
    expect(gl.state.estimates).toEqual([]);
    const set = await as("jordan").send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
      estimates: [
        { ref: "my-team/core#11", days: 2.5 },
        { ref: "my-team/core#42", days: 1 },
      ],
    });
    expect(await set.json()).toEqual({
      results: [
        { ref: "my-team/core#11", ok: true, error: null },
        { ref: "my-team/core#42", ok: false, error: "Not in refinement" },
      ],
    });
    expect(gl.state.estimates).toEqual([
      "/api/v4/projects/my-team%2Fcore/issues/11/time_estimate?duration=20h",
    ]);
    // Set meanwhile in GitLab (by whoever does the work): never replaced.
    gl.state.issueFields[11] = {
      labels: ["status::In Refinement"],
      time_stats: { time_estimate: 3600 },
    };
    const again = await as("jordan").send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
      estimates: [{ ref: "my-team/core#11", days: 4 }],
    });
    expect((await again.json()).results).toEqual([
      { ref: "my-team/core#11", ok: false, error: "Already estimated" },
    ]);
    gl.state.issueFields[11] = { labels: ["status::In Refinement"] };
    // From an agent whose GitLab writes the team drafts: a draft, waiting for its person.
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", {
          name: "agent",
          scopes: ["write:drafts"],
        })
      ).json()
    ).token as string;
    const drafted = await app.request(`/api/v1/sessions/refinement/estimates?${q}`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ estimates: [{ ref: "my-team/core#11", days: 2 }] }),
    });
    expect(drafted.status).toBe(202);
    expect(gl.state.estimates).toHaveLength(1);
    // Not a lead, nor its assignee: not theirs to set (#392).
    const samSets = (days: number, replaces?: number) =>
      app.request(`/api/v1/sessions/refinement/estimates?${q}`, {
        method: "POST",
        headers: { cookie: "or_session=sid-sam-api", "content-type": "application/json" },
        body: JSON.stringify({ estimates: [{ ref: "my-team/core#11", days, replaces }] }),
      });
    // Nor does anyone else ask the model about tickets that aren't theirs.
    expect(
      (
        await app.request(`/api/v1/assist/estimates?${q}`, {
          method: "POST",
          headers: { cookie: "or_session=sid-sam-api", "content-type": "application/json" },
          body: JSON.stringify({ refs: ["my-team/core#11"] }),
        })
      ).status,
    ).toBe(404);
    expect((await (await samSets(1)).json()).results).toEqual([
      { ref: "my-team/core#11", ok: false, error: "Only its assignee or a lead sets it" },
    ]);
    // Its assignee sets their own, and may replace one already there (theirs to give), but
    // only the one they saw: one set meanwhile is never overwritten unseen.
    gl.state.issueFields[11] = {
      labels: ["status::In Refinement"],
      assignees: [{ username: "sam", name: "Sam" }],
      time_stats: { time_estimate: 3600 },
    };
    expect((await (await samSets(3)).json()).results[0].error).toBe("Already estimated");
    expect((await (await samSets(3, 7200)).json()).results[0].error).toBe("Already estimated");
    expect((await (await samSets(3, 3600)).json()).results).toEqual([
      { ref: "my-team/core#11", ok: true, error: null },
    ]);
    expect(gl.state.estimates.at(-1)).toBe(
      "/api/v4/projects/my-team%2Fcore/issues/11/time_estimate?duration=24h",
    );
    // A lead still doesn't replace one, even saying which.
    const lead = await as("jordan").send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
      estimates: [{ ref: "my-team/core#11", days: 1, replaces: 3600 }],
    });
    expect((await lead.json()).results[0].error).toBe("Already estimated");
  });

  it("suggests and checks sprint goals from the plan, without names unless allowed", async () => {
    const { llm, sent } = fake(() =>
      sent.length === 1
        ? 'Sure! ```json\n{"options":[{"goal":"Parser handles timeouts","why":"Most tickets are parser work"},{"goal":"","why":"x"}]}\n```'
        : '{"criteria":[{"id":"single_focus","ok":true,"note":"One thing."},{"id":"aligned","ok":false,"note":"core#3 does not serve it."}],"summary":"Mostly good.","rewrite":"Parsing survives slow servers"}',
    );
    const { as } = await setup({ llm });
    await on(as, { planning: true });
    // No product goal yet: it asks first (#225), and sends nothing to the model.
    const asked = await (
      await as("sam").send("POST", `/api/v1/assist/goal/suggest?${plans}`, {})
    ).json();
    expect(asked.options).toEqual([]);
    expect(asked.sent).toBe("");
    const ids = asked.questions.map((q: { id: string }) => q.id);
    expect(ids).toEqual(expect.arrayContaining(["product", "fixed"]));
    expect(sent).toHaveLength(0);
    const answers = asked.questions.map(
      (q: { id: string; question: string; choices: string[] }) => ({
        id: q.id,
        question: q.question,
        answer:
          q.id === "product"
            ? "Reliable imports for every customer"
            : q.id === "focus"
              ? "Sam's import retries"
              : (q.choices[0] ?? "None"),
      }),
    );
    const res = await as("sam").send("POST", `/api/v1/assist/goal/suggest?${plans}`, { answers });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.options).toEqual([
      {
        goal: "Parser handles timeouts",
        why: "Most tickets are parser work",
        measure: "",
        serves: [],
      },
    ]);
    expect(body.questions).toEqual([]);
    expect(body.sent).toContain("Sprint: Sprint");
    // The answers go with it.
    expect(body.sent).toContain("The lead said:");
    expect(body.sent).toContain("Reliable imports for every customer");
    // Names in the answers are replaced too (names are off).
    expect(body.sent).not.toMatch(/\bSam\b/);
    // Names replaced by default.
    expect(sent[0]).not.toMatch(/\b(Sam|Alex|Jordan)\b/);
    const check = await (
      await as("sam").send("POST", `/api/v1/assist/goal/check?${plans}`, { goal: "Parser stuff" })
    ).json();
    expect(check.criteria.map((c: { id: string; ok: boolean }) => `${c.id} ${c.ok}`)).toEqual([
      "single_focus true",
      "outcome false",
      "verifiable false",
      "achievable false",
      "flexible false",
      "aligned false",
    ]);
    expect(check).toMatchObject({
      summary: "Mostly good.",
      rewrite: "Parsing survives slow servers",
    });
    expect(sent[1]).toContain("Goal to check: Parser stuff");
    // The plan as shown (unsaved) is what's checked.
    await as("sam").send("POST", `/api/v1/assist/goal/check?${plans}`, {
      goal: "Parser stuff",
      items: [{ ref: "my-team/core#2", assignees: [] }],
    });
    expect(sent[2]).toMatch(/core#2 [^\n]*\(planned/);
  });

  it("checks a product goal on its own qualities, sending only the goal (#263)", async () => {
    const { llm, sent } = fake(
      '{"criteria":[{"id":"outcome","ok":false,"note":"It lists features."},{"id":"horizon","ok":true,"note":"Months of work."}],"summary":"Say what changes for users.","rewrite":"New teams bring their data in themselves within an hour"}',
    );
    const { as } = await setup({ llm });
    const P = "/api/v1/assist/product-goal/check?group=my-team";
    // The goal coach's switch: off, refused and nothing sent.
    expect((await as("jordan").send("POST", P, { goal: "Import tool" })).status).toBe(403);
    expect(sent).toHaveLength(0);
    await on(as, { planning: true });
    expect((await as("jordan").send("POST", P, { goal: "  " })).status).toBe(400);
    const res = await as("jordan").send("POST", P, {
      goal: "Build the import tool and the API, with Sam",
    });
    expect(res.status).toBe(200);
    const check = await res.json();
    expect(check.criteria.map((c: { id: string; ok: boolean }) => `${c.id} ${c.ok}`)).toEqual([
      "outcome false",
      "single_focus false",
      "measurable false",
      "horizon true",
      "guides false",
    ]);
    expect(check).toMatchObject({
      summary: "Say what changes for users.",
      rewrite: "New teams bring their data in themselves within an hour",
    });
    // Only the goal goes, with names replaced (names are off by default).
    expect(sent[0]).toContain("Product goal to check: Build the import tool and the API");
    expect(sent[0]).not.toMatch(/\bSam\b/);
    expect(sent[0]).not.toContain("Sprint:");
  });

  it("puts real names back in a goal check's answer, and offers no echo as a rewrite (#263)", async () => {
    let echo = false;
    const { llm, sent } = fake(() => {
      const last = sent.at(-1) ?? "";
      const alias = /with (Person \d+)/.exec(last)?.[1] ?? "Person ?";
      const hidden = /Product goal to check: (.*)/.exec(last)?.[1] ?? "";
      return JSON.stringify({
        criteria: [{ id: "outcome", ok: true, note: `${alias} owns it.` }],
        summary: `Ask ${alias}.`,
        rewrite: echo ? hidden : `${alias}'s customers trust imports`,
      });
    });
    const { as } = await setup({ llm });
    await on(as, { planning: true });
    const P = "/api/v1/assist/product-goal/check?group=my-team";
    const check = async () =>
      (await as("jordan").send("POST", P, { goal: "Imports customers trust, with Sam" })).json();
    const first = await check();
    // The model saw an alias; people see the name.
    expect(sent[0]).toMatch(/with Person \d+/);
    expect(first.rewrite).toBe("Sam's customers trust imports");
    expect(first.summary).toBe("Ask Sam.");
    expect(first.criteria[0].note).toBe("Sam owns it.");
    // The goal given back unchanged (as the model saw it) is no rewrite.
    echo = true;
    expect((await check()).rewrite).toBeNull();
  });

  it("asks nothing once the team has its product goal and priorities, and keeps only real tickets (#225)", async () => {
    const { llm, sent } = fake(
      '{"options":[{"goal":"Our focus is reliable imports","why":"Customers lose data","measure":"We’ll know it’s met when a 10k-row import survives a network drop","serves":["my-team/core#1","core#2","my-team/nope#9"]}]}',
    );
    const { as } = await setup({ llm });
    await on(as, { planning: true });
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { productGoal: "Imports customers can trust" },
    });
    const first = await (
      await as("sam").send("POST", `/api/v1/assist/goal/suggest?${plans}`, {})
    ).json();
    // Only "what matters most" may still be asked (no priority labels in the sample); answer it.
    const answers = first.questions.map((q: { id: string; question: string }) => ({
      id: q.id,
      question: q.question,
      answer: "Nothing fixed",
    }));
    expect(first.questions.map((q: { id: string }) => q.id)).not.toContain("product");
    // A bad answer is left out on its own; the plan shown still counts.
    const body = await (
      await as("sam").send("POST", `/api/v1/assist/goal/suggest?${plans}`, {
        answers: [...answers, { id: "x", question: "q", answer: "y".repeat(600) }],
        items: [{ ref: "my-team/core#2", assignees: [] }],
      })
    ).json();
    expect(sent.at(-1)).toMatch(/core#2 [^\n]*\(planned/);
    expect(body.options[0]).toMatchObject({
      goal: "Our focus is reliable imports",
      measure: "A 10k-row import survives a network drop",
      // Short references are matched to the full ones; made-up ones dropped.
      serves: ["my-team/core#1", "my-team/core#2"],
    });
    expect(sent.at(-1)).toContain(
      "Product goal (what the product is working towards): Imports customers can trust",
    );
    // How a good goal reads is part of what the model is told.
    expect(sent.at(-1)).toContain("OUTCOME");
  });

  it("tidies a standup, keeping references and mentions, or drops the suggestion", async () => {
    let reply =
      '{"done":"Merged core#5.","next":"Review !34 with @sam.","blockers":"","missing":["by when"]}';
    const { as } = await setup({ llm: fake(() => reply).llm });
    await on(as, { standups: true });
    const tidy = (body: Record<string, unknown>) =>
      as("alex").send("POST", "/api/v1/assist/standup/tidy?group=my-team", body);
    const ok = await (
      await tidy({ done: "merged core#5", next: "review !34 w @sam", rag: "amber" })
    ).json();
    expect(ok).toMatchObject({
      done: "Merged core#5.",
      next: "Review !34 with @sam.",
      missing: ["by when"],
    });
    // Names weren't sent (the default): @sam went as an alias and came back.
    expect(ok.sent).not.toContain("@sam");
    // A changed reference: dropped.
    reply = '{"done":"Merged core#6.","next":"Review !34 with @sam.","blockers":""}';
    const bad = await tidy({ done: "merged core#5", next: "review !34 w @sam" });
    expect(bad.status).toBe(502);
    // A model that fails: a clear error, nothing else.
    reply = "not json at all";
    expect((await tidy({ done: "x" })).status).toBe(502);
  });

  it("refines a reply or team message, keeping references and mentions (#507)", async () => {
    let reply = '{"text":"Thanks, @sam: I\'ll review !34 today."}';
    const { as } = await setup({ llm: fake(() => reply).llm });
    const refine = (body: Record<string, unknown>) =>
      as("alex").send("POST", "/api/v1/assist/message/refine?group=my-team", body);
    // On by default.
    const ok = await refine({ text: "thx @sam ill review !34 today", kind: "reply" });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.text).toBe("Thanks, @sam: I'll review !34 today.");
    // Names weren't sent (the default).
    expect(body.sent).not.toContain("@sam");
    // A changed reference: dropped.
    reply = '{"text":"I\'ll review !35 today, @sam."}';
    expect((await refine({ text: "ill review !34 @sam", kind: "team" })).status).toBe(502);
    // A reply is shorter than a team message (#508 review): longer is refused, and a model's
    // answer too long to post is dropped.
    expect((await refine({ text: "x".repeat(5001), kind: "reply" })).status).toBe(400);
    expect((await refine({ text: "x".repeat(5001), kind: "team" })).status).not.toBe(400);
    reply = JSON.stringify({ text: "y".repeat(5001) });
    expect((await refine({ text: "short", kind: "reply" })).status).toBe(502);
    // Empty: refused; turned off: refused.
    expect((await refine({ text: " ", kind: "team" })).status).toBe(400);
    await on(as, { messages: false });
    expect((await refine({ text: "hello", kind: "team" })).status).toBe(403);
  });

  it("suggests what to do for someone amber or red, for a lead or themselves (#384)", async () => {
    let reply = JSON.stringify({
      actions: [
        { text: "Move my-team/core#2 to the next sprint.", why: "It doesn't fit the days left." },
        { text: "Hand my-team/core#99 to someone else.", why: "Made up." },
        // Short forms of tickets never sent are made up too (#384 review).
        { text: "Unblock #99 first.", why: "It holds up !34." },
        { text: "Pair on my-team/core#22.", why: "A near miss of a real one." },
        null,
        { text: "Check in about the load.", why: "Work is more than the days left." },
      ],
    });
    const model = fake(() => reply);
    const { as } = await setup({ llm: model.llm });
    const M = "gid%3A%2F%2Fgitlab%2FMilestone%2F1";
    const ask = (who: Who, username: string) =>
      as(who).send(
        "POST",
        `/api/v1/assist/health?group=my-team&milestone=${M}&today=2026-11-23&username=${username}`,
      );
    // On by default (#388): a new team can ask at once (Sam is green: nothing to suggest).
    expect((await ask("jordan", "sam")).status).toBe(400);
    // A team can turn it off, and on again.
    expect((await on(as, { health: false })).status).toBe(200);
    expect((await ask("jordan", "sam")).status).toBe(403);
    expect((await on(as, { health: true })).status).toBe(200);
    expect((await ask("jordan", "sam")).status).toBe(400);
    // A tighter load threshold makes Sam amber.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      rag: { amberLoad: 0.3, redLoad: 3 },
    });
    // Someone else's card: leads only. Your own: you.
    expect((await ask("alex", "sam")).status).toBe(403);
    const own = await ask("sam", "sam");
    expect(own.status).toBe(200);
    const res = await ask("jordan", "sam");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      actions: { text: string; why: string }[];
      sent: string;
    };
    // The one naming a ticket that wasn't sent is dropped.
    expect(body.actions.map((a) => a.text)).toEqual([
      "Move my-team/core#2 to the next sprint.",
      "Check in about the load.",
    ]);
    // Their sprint only, names hidden by default; the coach is told not to invent.
    expect(body.sent).toContain("The tickets say amber");
    expect(body.sent).toContain("Capacity:");
    expect(body.sent).not.toMatch(/\bSam\b/);
    expect(model.sent.at(-1)).toContain("NEVER invent");
    // Nothing usable: an error.
    reply = JSON.stringify({ actions: [{ text: "Drop my-team/core#77.", why: "x" }] });
    expect((await ask("jordan", "sam")).status).toBe(502);
    expect((await ask("jordan", "nobody")).status).toBe(404);
  });

  it("reads a project's issue templates and drafts a ticket from a note (#438)", async () => {
    let reply = JSON.stringify({
      title: "Import retries lose rows",
      description:
        "## What happened\n\nRetries drop rows.\n\n## Steps to reproduce\n\nRun an import that times out.",
    });
    const model = fake(() => reply);
    const { as } = await setup({ llm: model.llm });
    const T = "/api/v1/issue-templates?group=my-team";
    const got = (await (await as("sam").get(`${T}&project=my-team%2Fcore`)).json()) as {
      templates: { name: string; content: string }[];
    };
    expect(got.templates.map((t) => t.name)).toEqual(["Bug", "Task"]);
    expect(got.templates[0]?.content).toContain("## Steps to reproduce");
    // Only the team's projects; one with none answers none.
    expect((await as("sam").get(`${T}&project=other%2Fthing`)).status).toBe(400);
    expect(
      ((await (await as("sam").get(`${T}&project=my-team%2Finfra`)).json()) as { templates: [] })
        .templates,
    ).toEqual([]);
    // The draft: off until the team turns on planning assistance.
    const draft = (body: object) =>
      as("sam").send("POST", "/api/v1/assist/issue-draft?group=my-team", body);
    const note = { project: "my-team/core", template: "Bug", note: "retries in imports drop rows" };
    expect((await draft(note)).status).toBe(403);
    await on(as, { planning: true });
    const res = await draft(note);
    expect(res.status).toBe(200);
    const d = (await res.json()) as { title: string; description: string; sent: string };
    expect(d.title).toBe("Import retries lose rows");
    // The template went with the note; told not to invent.
    expect(d.sent).toContain("## Steps to reproduce");
    expect(model.sent.at(-1)).toContain("NEVER invent");
    expect((await draft({ ...note, template: "Nope" })).status).toBe(404);
    // A made-up ticket: not used.
    reply = JSON.stringify({ title: "x", description: "Like my-team/core#77." });
    expect((await draft(note)).status).toBe(502);
    // The note's ticket, written out in full, and "step #1": fine (#438 review).
    reply = JSON.stringify({
      title: "Follow-up to my-team/core#12",
      description: "## What happened\n\nAfter my-team/core#12, step #1 drops rows.",
    });
    expect((await draft({ ...note, note: "follow-up to core#12, imports drop rows" })).status).toBe(
      200,
    );
    // One template, read alone.
    const one = (await (await as("sam").get(`${T}&project=my-team%2Fcore&name=Task`)).json()) as {
      templates: { name: string }[];
    };
    expect(one.templates.map((t) => t.name)).toEqual(["Task"]);
    // The project's labels (#470), only for the team's projects.
    const L = "/api/v1/project-labels?group=my-team";
    const labels = (await (await as("sam").get(`${L}&project=my-team%2Fcore`)).json()) as {
      labels: { name: string }[];
    };
    expect(labels.labels.map((l) => l.name)).toEqual([
      "bug",
      "type::bug",
      "type::feature",
      "Priority::1",
    ]);
    expect((await as("sam").get(`${L}&project=other%2Fthing`)).status).toBe(400);
    // The estimate and labels too (#470): only the project's labels, one per scoped set, as
    // GitLab spells them; the estimate in half days.
    reply = JSON.stringify({
      title: "Import retries lose rows",
      description: "## What happened\n\nRetries drop rows.",
      estimateDays: 1.3,
      estimateWhy: "Assumes the retry code is in one place.",
      labels: ["BUG", "made-up", "type::bug", "type::feature"],
    });
    const full = (await (await draft(note)).json()) as {
      estimateDays: number;
      estimateWhy: string;
      labels: string[];
      sent: string;
    };
    expect(full).toMatchObject({
      estimateDays: 1.5,
      estimateWhy: "Assumes the retry code is in one place.",
      labels: ["bug", "type::bug"],
    });
    expect(full.sent).toContain("- bug: Something broken");
    // No estimate given: none, and no reason for one.
    reply = JSON.stringify({ title: "x", description: "y", estimateWhy: "z", labels: [] });
    expect((await (await draft(note)).json()) as object).toMatchObject({
      estimateDays: null,
      estimateWhy: "",
      labels: [],
    });
  });

  it("suggests whether the sprint goal was met, for a lead, from what was done (#419)", async () => {
    let reply = JSON.stringify({
      outcome: "partly",
      why: "Timeouts are handled, but my-team/core#2 is still open.",
    });
    const model = fake(() => reply);
    const { as } = await setup({ llm: model.llm });
    const M = "gid%3A%2F%2Fgitlab%2FMilestone%2F1";
    const ask = (who: Who) =>
      as(who).send("POST", `/api/v1/assist/goal-outcome?group=my-team&milestone=${M}`);
    // Off until the team turns on planning assistance.
    expect((await ask("jordan")).status).toBe(403);
    await on(as, { planning: true });
    // No goal yet: nothing to judge.
    expect((await ask("jordan")).status).toBe(400);
    const plan = `/api/v1/plans?group=my-team&milestone=${M}&today=2026-11-23`;
    const { items } = await (await as("jordan").get(plan)).json();
    expect(
      (await as("jordan").send("PUT", plan, { goal: "Imports survive timeouts", items })).status,
    ).toBe(200);
    // A lead's question: the outcome is a lead's to record.
    expect((await ask("sam")).status).toBe(403);
    const res = await ask("jordan");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { outcome: string; why: string; sent: string };
    expect(body).toMatchObject({
      outcome: "partly",
      why: "Timeouts are handled, but my-team/core#2 is still open.",
    });
    // The goal and the tickets, done and not; told not to invent.
    expect(body.sent).toContain("Sprint goal: Imports survive timeouts");
    expect(body.sent).toContain("Not done:");
    expect(model.sent.at(-1)).toContain("NEVER invent");
    // A made-up ticket, or an outcome that isn't one: not used.
    reply = JSON.stringify({ outcome: "met", why: "my-team/core#77 shipped." });
    expect((await ask("jordan")).status).toBe(502);
    reply = JSON.stringify({ outcome: "mostly", why: "Close." });
    expect((await ask("jordan")).status).toBe(502);
  });

  it("refines a retro card from its text alone, keeping references and mentions (#277)", async () => {
    let reply = '{"text":"Reviews of core#5 waited two days on @jordan, so the parser slipped."}';
    const model = fake(() => reply);
    const { as } = await setup({ llm: model.llm });
    const refine = (body: Record<string, unknown>) =>
      as("sam").send("POST", "/api/v1/assist/retro/card?group=my-team", body);
    const note = { column: "change", text: "core#5 review slow @jordan parser late" };
    // Off until the team turns it on for retros.
    expect((await refine(note)).status).toBe(403);
    await on(as, { retros: true });
    const ok = await refine(note);
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.text).toBe("Reviews of core#5 waited two days on @jordan, so the parser slipped.");
    // Only the note and what its column is for; names aliased by default.
    expect(body.sent).toContain("Change: something that went badly");
    expect(body.sent).toContain("core#5");
    expect(body.sent).not.toContain("@jordan");
    // Asked for What / So what / Now what, blameless, nothing made up (#286).
    expect(model.sent.at(-1)).toMatch(/blameless/i);
    expect(model.sent.at(-1)).toContain("So what:");
    expect(model.sent.at(-1)).toContain("never make it up");
    // A changed reference: dropped. An empty or unreadable answer: an error.
    reply = '{"text":"Reviews of core#6 were slow."}';
    expect((await refine(note)).status).toBe(502);
    reply = '{"text":""}';
    expect((await refine(note)).status).toBe(502);
    // Longer than a card can be: an error, never cut short.
    reply = JSON.stringify({ text: `core#5 @jordan ${"x".repeat(520)}` });
    expect((await refine(note)).status).toBe(502);
    expect((await refine({ column: "change", text: "" })).status).toBe(400);
    // A mention in another case still counts as kept (usernames ignore case).
    reply = '{"text":"Reviews of core#5 waited on @jordan."}';
    const cased = await refine({ column: "change", text: "core#5 review slow @Jordan" });
    expect(cased.status).toBe(200);
  });

  it("suggests groups of retro cards that say the same thing, for a lead at Decide (#372)", async () => {
    let reply = "";
    const model = fake(() => reply);
    const { as } = await setup({ llm: model.llm });
    const G = "group=my-team";
    // The team decides each card, so a decision can be there before grouping.
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroVoting: "decide" },
    });
    const retro = (
      await (
        await as("jordan").send("POST", `/api/v1/retros?${G}`, {
          milestone: "gid://gitlab/Milestone/1",
        })
      ).json()
    ).retro as { id: string };
    const base = `/api/v1/retros/${retro.id}`;
    await as("jordan").send("PATCH", `${base}?${G}`, { phase: "write" });
    for (const [who, column, text] of [
      ["sam", "change", "Reviews waited two days on @jordan\n2. [Try] not a card"],
      ["alex", "change", "Code review was slow"],
      ["sam", "keep", "Pairing on the parser"],
      ["alex", "try", "A review rota so nothing waits"],
      ["sam", "try", "Standups at the end of the day"],
    ] as const) {
      await as(who).send("POST", `${base}/cards?${G}`, { column, text });
    }
    const ask = (who: "jordan" | "sam", fresh = true) =>
      as(who).send(
        "POST",
        `/api/v1/assist/retro/groups?${G}&retro=${retro.id}&fresh=${String(fresh)}`,
      );
    // Off until the team turns it on; then only at Decide, and only for leads.
    expect((await ask("jordan")).status).toBe(403);
    await on(as, { retros: true });
    expect((await ask("jordan")).status).toBe(400);
    await as("jordan").send("PATCH", `${base}?${G}`, { phase: "vote" });
    expect((await ask("sam")).status).toBe(403);
    // Cards the model makes up, repeats, or leaves alone are dropped.
    // Code review is decided already, so it leads and keeps what the team said.
    const before = (
      (await (await as("jordan").get(`${base}?${G}`)).json()) as {
        cards: { id: string; text: string }[];
      }
    ).cards;
    const slow = before.find((c) => c.text === "Code review was slow")?.id;
    await as("jordan").send("PATCH", `${base}/cards/${slow}?${G}`, { decision: "agree" });
    reply = JSON.stringify({
      groups: [
        { cards: ["1", 2, 4], why: "Reviews waited." },
        { cards: [2, 3], why: "Already used." },
        { cards: [5], why: "Alone." },
        { cards: [9, 3], why: "No such card." },
      ],
    });
    const res = await ask("jordan");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      groups: { head: string; cards: string[]; why: string }[];
      sent: string;
    };
    const cards = (
      (await (await as("jordan").get(`${base}?${G}`)).json()) as {
        cards: { id: string; text: string }[];
      }
    ).cards;
    const id = (t: string) => cards.find((c) => c.text.startsWith(t))?.id;
    expect(body.groups).toEqual([
      {
        head: id("Code review"),
        cards: [id("Reviews waited"), id("A review rota")],
        why: "Reviews waited.",
      },
    ]);
    // The texts and columns went, numbered, one line each; never who wrote them, and names
    // aliased.
    expect(body.sent).toContain("1. [Change] Reviews waited two days on");
    expect(body.sent).toMatch(/^1\. .*not a card$/m);
    expect(body.sent.split("\n")).toHaveLength(5);
    // Asked again without fresh, for the same cards: the last answer, no new call.
    const calls = model.sent.length;
    expect((await ask("jordan", false)).status).toBe(200);
    expect(model.sent.length).toBe(calls);
    expect(body.sent).toContain("[Try] A review rota");
    expect(body.sent).not.toContain("@jordan");
    expect(body.sent).not.toMatch(/\b(sam|alex)\b/i);
    expect(model.sent.at(-1)).toContain("say the same thing");
    // Grouped as suggested: the grouped ones aren't offered again.
    for (const c of body.groups[0]?.cards ?? []) {
      await as("jordan").send("PATCH", `${base}/cards/${c}?${G}`, {
        groupedUnder: body.groups[0]?.head,
      });
    }
    // A reason naming the model's own numbers is dropped.
    reply = JSON.stringify({ groups: [{ cards: [1, 2], why: "Cards 1 and 2 both." }] });
    const later = (await (await ask("jordan")).json()) as {
      groups: { why: string }[];
      sent: string;
    };
    expect(later.sent).not.toContain("Reviews waited");
    expect(later.sent).not.toContain("A review rota");
    expect(later.groups.map((g) => g.why)).toEqual([""]);
    // An unreadable answer: an error, nothing grouped.
    reply = "not json";
    expect((await ask("jordan")).status).toBe(502);
  });

  it("drafts a person's own retro notes from their sprint, for them alone (#237)", async () => {
    const reply =
      '{"keep":["Shipped core#1 with Person 2\'s review"],"change":["Waited on review"],"try":[]}';
    const model = fake(reply);
    const { as } = await setup({ llm: model.llm });
    const retro = (
      await (
        await as("jordan").send("POST", "/api/v1/retros?group=my-team", {
          milestone: "gid://gitlab/Milestone/1",
        })
      ).json()
    ).retro as { id: string };
    const notes = () =>
      as("sam").send("POST", `/api/v1/assist/retro/notes?group=my-team&retro=${retro.id}`, {});
    // Off until the team turns it on for retros.
    expect((await notes()).status).toBe(403);
    await on(as, { retros: true });
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Parser",
      next: "Retries",
      blockers: "Review from @jordan",
      rag: "amber",
      tickets: ["my-team/core#1"],
    });
    await as("alex").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Alex's secret work",
      next: "",
      blockers: "",
      rag: "green",
      tickets: [],
    });
    const res = await notes();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.keep).toHaveLength(1);
    expect(body.change).toEqual(["Waited on review"]);
    // Only Sam's own: their standup and tickets, never Alex's; names aliased by default.
    expect(body.sent).toContain("my-team/core#1");
    expect(body.sent).toContain("Parser");
    expect(body.sent).not.toContain("Alex's secret work");
    expect(body.sent).not.toContain("@jordan");
    expect(model.sent.at(-1)).toContain(body.sent);
    // Drafted as What / So what / Now what (#286).
    expect(model.sent.at(-1)).toContain("Now what:");
    // A retro that isn't there says so (the retro route's own answer).
    expect(
      (await as("sam").send("POST", "/api/v1/assist/retro/notes?group=my-team&retro=nope", {}))
        .status,
    ).toBe(404);
    // Nothing was posted for them.
    const view = await (await as("sam").get(`/api/v1/retros/${retro.id}?group=my-team`)).json();
    expect(view.cards).toEqual([]);
  });
});

describe("a team's own LLM connection (#202)", () => {
  /** A model endpoint on this machine: lists two models for key "k1", and answers chats. */
  async function modelServer() {
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      // An endpoint answering a status no Response can carry (205 with a body).
      if (req.url === "/odd/v1/models") {
        res.writeHead(205, { "content-type": "application/json" });
        res.end('{"data":[]}');
        return;
      }
      if (req.headers.authorization !== "Bearer k1") {
        res.writeHead(401).end("{}");
        return;
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "model-b" }, { id: "model-a" }] }));
        return;
      }
      res.writeHead(404).end("{}");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    return { base: `http://127.0.0.1:${port}/v1`, close: () => server.close() };
  }
  const C = "/api/v1/assist/connection?group=my-team";
  const T = "/api/v1/assist/connection/test?group=my-team";

  it("refuses endpoints on private addresses unless the instance allows them", async () => {
    const srv = await modelServer();
    try {
      const { as } = await setup();
      const res = await (
        await as("jordan").send("POST", T, { provider: "openai", baseUrl: srv.base, apiKey: "k1" })
      ).json();
      expect(res.ok).toBe(false);
      expect(res.message).toMatch(/https|private/);
      // Nor can it be saved: refused now, not at the first use.
      const saved = await as("jordan").send("PUT", C, {
        provider: "openai",
        baseUrl: srv.base,
        model: "model-a",
      });
      expect(saved.status).toBe(400);
    } finally {
      srv.close();
    }
  });

  it("lets a lead test, set and clear it; the key is stored but never shown", async () => {
    const srv = await modelServer();
    try {
      const { as, app } = await setup({ llmAllowPrivate: true });
      // Leads only.
      expect((await as("sam").get(C)).status).toBe(403);
      expect(await (await as("jordan").get(C)).json()).toMatchObject({
        source: "none",
        team: null,
        allowPrivate: true,
      });
      // Tested: a wrong key is said plainly; the right one lists the models.
      const bad = await (
        await as("jordan").send("POST", T, { provider: "openai", baseUrl: srv.base, apiKey: "no" })
      ).json();
      expect(bad).toMatchObject({ ok: false, models: [] });
      expect(bad.message).toMatch(/refused the key/);
      // Private addresses allowed, but never link-local or metadata ones (#266).
      const meta = await as("jordan").send("POST", T, {
        provider: "openai",
        baseUrl: "http://169.254.169.254/latest",
        apiKey: "no",
      });
      const said = await meta.json();
      expect(JSON.stringify(said)).toMatch(/link-local or metadata address/);
      const good = await (
        await as("jordan").send("POST", T, {
          provider: "openai",
          baseUrl: srv.base,
          apiKey: "k1",
          model: "model-c",
        })
      ).json();
      expect(good).toMatchObject({ ok: true, models: ["model-a", "model-b"] });
      expect(good.message).toContain("model-c isn't among them");
      // Set: the key is kept (sealed) and never comes back.
      const set = await as("jordan").send("PUT", C, {
        provider: "openai",
        baseUrl: srv.base,
        apiKey: "k1",
        model: "model-a",
        timeoutSeconds: 30,
      });
      expect(set.status).toBe(200);
      const text = await set.text();
      expect(text).not.toContain("k1");
      expect(JSON.parse(text)).toMatchObject({
        source: "team",
        team: { model: "model-a", keySet: true, timeoutSeconds: 30 },
      });
      // A test without a key uses the stored one (same endpoint).
      expect(
        (
          await (
            await as("jordan").send("POST", T, { provider: "openai", baseUrl: srv.base })
          ).json()
        ).ok,
      ).toBe(true);
      // Assistance now reports the team's model.
      expect(await (await as("sam").get("/api/v1/assist?group=my-team")).json()).toMatchObject({
        available: true,
        model: "model-a",
      });
      // A new endpoint with no key typed: refused, so the stored key isn't lost unseen.
      expect(
        (
          await as("jordan").send("PUT", C, {
            provider: "openai",
            baseUrl: `${srv.base}/`,
            model: "model-a",
          })
        ).status,
      ).toBe(400);
      // An odd answer from an endpoint is a plain failure, not a crash.
      const odd = await (
        await as("jordan").send("POST", T, {
          provider: "openai",
          baseUrl: srv.base.replace("/v1", "/odd/v1"),
          apiKey: "k1",
        })
      ).json();
      expect(odd.ok).toBe(false);
      // Saving again without a key keeps it; null clears it.
      await as("jordan").send("PUT", C, {
        provider: "openai",
        baseUrl: srv.base,
        model: "model-b",
      });
      expect((await (await as("jordan").get(C)).json()).team).toMatchObject({
        model: "model-b",
        keySet: true,
      });
      await as("jordan").send("PUT", C, {
        provider: "openai",
        baseUrl: srv.base,
        model: "model-b",
        apiKey: null,
      });
      expect((await (await as("jordan").get(C)).json()).team.keySet).toBe(false);
      // An agent token can't change it.
      const tok = (
        await (
          await as("jordan").send("POST", "/api/v1/tokens", {
            name: "claude-code",
            scopes: ["write:direct"],
          })
        ).json()
      ).token as string;
      const viaToken = await app.request(C, {
        method: "DELETE",
        headers: { authorization: `Bearer ${tok}` },
      });
      expect(viaToken.status).toBe(403);
      // The audit log says what changed, never the key.
      const audited = (await (await as("jordan").get("/api/v1/audit?group=my-team")).json())
        .entries as { path: string; detail: string | null }[];
      const changes = audited.filter((e) => e.path === "/api/v1/assist/connection");
      expect(changes.length).toBeGreaterThan(0);
      expect(JSON.stringify(changes)).not.toContain("k1");
      expect(changes.some((e) => e.detail?.includes("model model-a, with a key"))).toBe(true);
      // Cleared: back to the instance's (none here).
      const cleared = await (await as("jordan").send("DELETE", C)).json();
      expect(cleared).toMatchObject({ source: "none", team: null });
    } finally {
      srv.close();
    }
  });
});

describe("planning API", () => {
  const plans =
    "/api/v1/plans?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23";
  const plan = (alexDue: string | null) => ({
    goal: "Ship the parser",
    items: [
      { ref: "my-team/core#1", assignees: ["sam"], startDate: "2026-11-17", dueDate: "2026-11-27" },
      { ref: "my-team/core#7", assignees: ["alex"], startDate: "2026-11-23", dueDate: alexDue },
      { ref: "my-team/core#2", assignees: ["jordan"], startDate: null, dueDate: null },
    ],
  });

  it("starts from the goal in the milestone's description when the plan has none (#309)", async () => {
    const { as, milestones } = await setup();
    (milestones[0] as { goal?: string }).goal = "Imports customers can trust";
    const body = await (await as("jordan").get(plans)).json();
    expect(body.goal).toBe("Imports customers can trust");
    // The session shows it as the sprint goal too.
    const session = await (
      await as("sam").get(
        "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1",
      )
    ).json();
    expect(session.goal).toBe("Imports customers can trust");
  });

  it("says whether a plan has been saved (#305)", async () => {
    const { as } = await setup();
    expect((await (await as("jordan").get(plans)).json()).saved).toBe(false);
    const put = await as("jordan").send("PUT", plans, plan("2026-11-26"));
    expect((await put.json()).saved).toBe(true);
    expect((await (await as("sam").get(plans)).json()).saved).toBe(true);
  });

  it("starts from the milestone as it is, with the backlog to choose from", async () => {
    const { as } = await setup();
    const res = await as("sam").get(plans);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(
      body.candidates.map((c: { ref: string; inSprint: boolean }) => [c.ref, c.inSprint]),
    ).toEqual([
      ["my-team/core#1", true],
      ["my-team/core#2", true],
      ["my-team/core#3", true],
      ["my-team/core#7", false],
    ]);
    expect(body.items).toHaveLength(3);
    expect(body.changes).toEqual([]);
    expect(body).toMatchObject({ status: "draft", canWrite: false, checks: { limit: 0.8 } });
  });

  it("keeps the goal's parts with the plan, and recaps the last sprint's with what's left (#480)", async () => {
    const { as, store, milestones, clock } = await setup();
    const plan = plans;
    const { items } = await (await as("jordan").get(plan)).json();
    const put = (goalParts: string[]) =>
      as("jordan").send("PUT", plan, { goal: "Alerts reach chat", goalParts, items });
    expect((await put(["Path A", "path a"])).status).toBe(400);
    expect((await put(["1", "2", "3", "4", "5", "6", "7"])).status).toBe(400);
    const saved = await (await put(["Path A", "Path B"])).json();
    expect(saved.goalParts).toEqual(["Path A", "Path B"]);
    // Parts without the goal they're parts of: refused (#480 review).
    expect(
      (await as("jordan").send("PUT", plan, { goal: " ", goalParts: ["Path A"], items })).status,
    ).toBe(400);
    // The sprint before, its parts as its Review recorded them.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/0",
      title: "Sprint 1",
      startDate: "2026-11-02",
      dueDate: "2026-11-13",
    } as never);
    clock.t += 30_000;
    const M0 = "gid://gitlab/Milestone/0";
    await store.savePlan(5, M0, { goal: "Webhooks", goalParts: ["In", "Out"], items: [] }, 4);
    await store.saveSession(
      5,
      M0,
      { reviewChange: { goalPart: { text: "Out", outcome: "partly", left: "Retest it" } } },
      4,
    );
    const last = (await (await as("sam").get(plan)).json()).lastSprint;
    expect(last.goalParts).toEqual([
      { text: "In", outcome: null, left: "" },
      { text: "Out", outcome: "partly", left: "Retest it" },
    ]);
    // Reworded in its place: what the Review recorded goes with it.
    await store.saveSession(
      5,
      "gid://gitlab/Milestone/1",
      { reviewChange: { goalPart: { text: "Path A", outcome: "met", left: "" } } },
      4,
    );
    await put(["Path A, end to end", "Path B"]);
    const s1 = await (
      await as("sam").get(
        "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1&today=2026-11-23",
      )
    ).json();
    expect(s1.goalParts[0]).toEqual({ text: "Path A, end to end", outcome: "met", left: "" });
  });

  it("gives what the board needs: working days, availability, carry-overs, drop-first, spikes", async () => {
    const { as, store, milestones, clock } = await setup();
    // Sprint 1 ended before Sprint 2; its session moved core#3 here.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/0",
      title: "Sprint 1",
      startDate: "2026-11-02",
      dueDate: "2026-11-13",
    } as never);
    clock.t += 30_000;
    await store.saveSession(
      5,
      "gid://gitlab/Milestone/0",
      { nextMilestone: "gid://gitlab/Milestone/1", decisions: { "my-team/core#3": "move" } },
      4,
    );
    await as("alex").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(2),
      startDate: "2026-11-25",
      endDate: "2026-11-30",
    });
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { spikeCapDays: 2 },
    });
    const body = await (await as("sam").get(plans)).json();
    // 16–27 Nov: ten weekdays.
    expect(body.workingDays).toBe(10);
    const alex = body.checks.people.find((p: { username: string }) => p.username === "alex");
    // Clipped to the sprint.
    expect(alex).toMatchObject({
      daysPerWeek: 5,
      patternSet: false,
      timeOff: [{ kind: "exam", startDate: "2026-11-25", endDate: "2026-11-27", portion: "full" }],
    });
    const carry = Object.fromEntries(
      body.candidates.map((c: { ref: string; carryOver: boolean }) => [c.ref, c.carryOver]),
    );
    expect(carry["my-team/core#3"]).toBe(true);
    // Left open in Sprint 1 and not moved: offered for planning, as a carry-over.
    expect(carry["my-team/core#9"]).toBe(true);
    expect(carry["my-team/core#7"]).toBe(false);
    expect(body.checks.spikeCapDays).toBe(2);
    // Closing out Sprint 1 (#239): its session's decisions and what's left undecided.
    expect(body.lastSprint).toMatchObject({
      milestone: { title: "Sprint 1" },
      goalParts: [],
      // Gone from Sprint 1, its title from where it is now.
      moved: [{ ref: "my-team/core#3", title: "Ticket 3" }],
      backlog: [],
      dropped: [],
      pending: [],
      undecided: [{ ref: "my-team/core#9", title: "Ticket 9" }],
      sessionHeld: true,
    });
    // Decided but still open there: not carried out yet, so not called dropped.
    await store.saveSession(
      5,
      "gid://gitlab/Milestone/0",
      { decisions: { "my-team/core#9": "close" } },
      4,
    );
    const pending = (await (await as("sam").get(plans)).json()).lastSprint;
    expect(pending).toMatchObject({
      dropped: [],
      pending: [{ ref: "my-team/core#9" }],
      undecided: [],
    });
    // Moves to another sprint aren't this one's rollovers.
    await store.saveSession(
      5,
      "gid://gitlab/Milestone/0",
      { nextMilestone: "gid://gitlab/Milestone/7" },
      4,
    );
    expect((await (await as("sam").get(plans)).json()).lastSprint.moved).toEqual([]);
    // Ready first (#239): a ticket with the team's Ready label says so.
    const ready = body.candidates.filter((c: { ready: boolean }) => c.ready);
    expect(ready.map((c: { ref: string }) => c.ref)).toEqual(["my-team/core#7"]);
    // Drop-first marks are saved and count per person.
    const saved = await (
      await as("jordan").send("PUT", plans, {
        goal: "x",
        items: [
          {
            ref: "my-team/core#1",
            assignees: ["sam"],
            startDate: null,
            dueDate: null,
            dropFirst: true,
          },
          { ref: "my-team/core#2", assignees: ["alex"], startDate: null, dueDate: null },
        ],
      })
    ).json();
    expect(saved.items.map((i: { dropFirst: boolean }) => i.dropFirst)).toEqual([true, false]);
    expect(saved.checks.noDropFirst).toEqual(["alex"]);
  });

  it("previews every change, and only leads save or write", async () => {
    const { as } = await setup();
    expect((await as("sam").send("PUT", plans, plan("2026-11-27"))).status).toBe(403);
    const saved = await as("jordan").send("PUT", plans, plan("2026-11-27"));
    expect(saved.status).toBe(200);
    const body = await saved.json();
    expect(body.changes.map((c: { ref: string; kind: string }) => `${c.ref} ${c.kind}`)).toEqual([
      "my-team/core#7 add",
      "my-team/core#7 assignee",
      "my-team/core#7 dates",
      "my-team/core#2 assignee",
      "my-team/core#3 remove",
    ]);
    // Alex: 9 days of estimate in 10 available is over an 80% limit.
    const alex = body.checks.people.find((p: { username: string }) => p.username === "alex");
    expect(alex).toMatchObject({ plannedDays: 9, over: true });
    expect(body.checks).toMatchObject({ undated: ["my-team/core#2"], ok: false });
    // Not a ticket that can be planned, or not someone in the team.
    expect(
      (
        await as("jordan").send("PUT", plans, {
          items: [{ ref: "other/x#1", assignees: [], startDate: null, dueDate: null }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await as("jordan").send("PUT", plans, {
          items: [
            { ref: "my-team/core#1", assignees: ["contractor"], startDate: null, dueDate: null },
          ],
        })
      ).status,
    ).toBe(400);
  });

  it("refuses to write while the checks fail, unless given a reason, then writes each ticket", async () => {
    const { as, writes } = await setup();
    const commit = (body: unknown) =>
      as("jordan").send("POST", plans.replace("/plans?", "/plans/commit?"), body);
    expect((await commit({})).status).toBe(400); // nothing saved yet
    await as("jordan").send("PUT", plans, plan("2026-11-27"));
    expect((await commit({})).status).toBe(409);
    expect(writes).toEqual([]);
    expect(
      (
        await as("sam").send("POST", plans.replace("/plans?", "/plans/commit?"), {
          overrideReason: "x",
        })
      ).status,
    ).toBe(403);

    const res = await commit({ overrideReason: "Alex agreed to drop the docs work" });
    expect(res.status).toBe(200);
    const body = await res.json();
    // core#2 fails in GitLab, so the plan isn't marked written; the others went through.
    expect(body).toMatchObject({ committed: false });
    expect(body.results).toContainEqual({
      ref: "my-team/core#2",
      ok: false,
      error: "GitLab refused it",
    });
    expect(writes).toEqual([
      {
        id: "gid://gitlab/WorkItem/7",
        change: {
          milestoneId: "gid://gitlab/Milestone/1",
          assigneeIds: ["gid://gitlab/User/2"],
          dates: { startDate: "2026-11-23", dueDate: "2026-11-27" },
        },
      },
      { id: "gid://gitlab/WorkItem/3", change: { milestoneId: null } },
    ]);
  });

  it("marks the plan written when every change goes through", async () => {
    const { as, writes } = await setup();
    // Only core#1's due date changes; core#2 and core#3 stay as they are (core#3's assignee is
    // outside the group, which is fine when unchanged).
    await as("jordan").send("PUT", plans, {
      goal: "Small sprint",
      items: [
        {
          ref: "my-team/core#1",
          assignees: ["sam"],
          startDate: "2026-11-17",
          dueDate: "2026-11-24",
        },
        { ref: "my-team/core#2", assignees: ["sam", "jordan"], startDate: null, dueDate: null },
        { ref: "my-team/core#3", assignees: ["contractor"], startDate: null, dueDate: null },
      ],
    });
    const commit = plans.replace("/plans?", "/plans/commit?");
    const body = await (
      await as("jordan").send("POST", commit, { overrideReason: "Dates come at refinement" })
    ).json();
    expect(body).toEqual({
      results: [{ ref: "my-team/core#1", ok: true, error: null }],
      committed: true,
    });
    expect(writes).toEqual([
      {
        id: "gid://gitlab/WorkItem/1",
        change: { dates: { startDate: "2026-11-17", dueDate: "2026-11-24" } },
      },
    ]);
    const after = await (await as("sam").get(plans)).json();
    expect(after).toMatchObject({
      status: "committed",
      overrideReason: "Dates come at refinement",
      goal: "Small sprint",
    });
  });

  it("drafts an agent's plan commit for its person, and replays it as them on approval (#31)", async () => {
    const { as, app, writes } = await setup();
    await as("jordan").send("PUT", plans, {
      // Only core#1 changes; core#2 and core#3 stay as they are.
      items: [
        {
          ref: "my-team/core#1",
          assignees: ["sam"],
          startDate: "2026-11-17",
          dueDate: "2026-11-24",
        },
        { ref: "my-team/core#2", assignees: ["sam", "jordan"], startDate: null, dueDate: null },
        { ref: "my-team/core#3", assignees: ["contractor"], startDate: null, dueDate: null },
      ],
    });
    const token = async (who: Who, scopes: string[]) =>
      (await (await as(who).send("POST", "/api/v1/tokens", { name: "planner-bot", scopes })).json())
        .token as string;
    const commit = (tok: string) =>
      app.request(plans.replace("/plans?", "/plans/commit?"), {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify({ overrideReason: "Dates come at refinement" }),
      });

    const res = await commit(await token("jordan", ["write:drafts"]));
    expect(res.status).toBe(202);
    const draft = await res.json();
    expect(draft).toMatchObject({
      kind: "gitlab_change",
      title: "Commit the sprint plan to GitLab (milestone 1)",
      editable: false,
      agent: "planner-bot",
      status: "pending",
    });
    expect(draft.preview).toContain("my-team/core#1 → sam · 2026-11-17 – 2026-11-24");
    expect(draft.preview).toContain("Override: Dates come at refinement");
    expect(writes).toEqual([]); // nothing in GitLab yet

    const approved = await (
      await as("jordan").send("POST", `/api/v1/drafts/${draft.id}/approve`)
    ).json();
    expect(approved).toMatchObject({ status: "approved", result: "1 of 1 done in GitLab" });
    expect(writes).toHaveLength(1);
    expect((await (await as("jordan").get(plans)).json()).status).toBe("committed");

    // A non-lead's token isn't drafted: the route refuses it as it would anyway.
    const sams = await commit(await token("sam", ["write:drafts"]));
    expect(sams.status).toBe(403);
    expect((await (await as("sam").get("/api/v1/drafts")).json()).drafts).toEqual([]);
  });

  it("points a drafted plan commit at Planning, and shows the plan as changed there (#31)", async () => {
    const { as, app, writes } = await setup();
    const one = (dueDate: string) => ({
      items: [{ ref: "my-team/core#1", assignees: ["sam"], startDate: "2026-11-17", dueDate }],
    });
    await as("jordan").send("PUT", plans, one("2026-11-24"));
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:drafts"] })
      ).json()
    ).token as string;
    const drafted = await (
      await app.request(plans.replace("/plans?", "/plans/commit?"), {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: "{}",
      })
    ).json();
    expect(drafted.changeIn).toEqual({
      page: "planning",
      milestone: "gid://gitlab/Milestone/1",
      retro: null,
    });
    expect(drafted.preview).toContain("2026-11-24");
    // The lead moves the due date in Planning: the Inbox shows what approving would send now,
    // without saving it (the badge's plain listing keeps the stored preview).
    await as("jordan").send("PUT", plans, one("2026-11-26"));
    const plain = (await (await as("jordan").get("/api/v1/drafts")).json()).drafts[0];
    expect(plain.preview).toContain("2026-11-24");
    const [listed] = (await (await as("jordan").get("/api/v1/drafts?current=true")).json()).drafts;
    expect(listed.preview).toContain("2026-11-26");
    expect(listed.result).toBe("Changed since it was drafted: this is what approving sends now");
    // Approving what an older screen showed sends nothing, and says it changed.
    const stale = await (
      await as("jordan").send("POST", `/api/v1/drafts/${listed.id}/approve`, {
        preview: drafted.preview,
      })
    ).json();
    expect(stale).toMatchObject({ status: "pending", preview: listed.preview });
    expect(writes).toEqual([]);
    // Approving what's shown now sends it.
    const done = await (
      await as("jordan").send("POST", `/api/v1/drafts/${listed.id}/approve`, {
        preview: listed.preview,
      })
    ).json();
    expect(done.status).toBe("approved");
    expect(writes.length).toBeGreaterThan(0);
  });

  it("lets write:direct commit at once only when the team allows direct writes", async () => {
    const { as, app, writes } = await setup();
    await as("jordan").send("PUT", plans, {
      // Only core#1 changes; core#2 and core#3 stay as they are.
      items: [
        {
          ref: "my-team/core#1",
          assignees: ["sam"],
          startDate: "2026-11-17",
          dueDate: "2026-11-24",
        },
        { ref: "my-team/core#2", assignees: ["sam", "jordan"], startDate: null, dueDate: null },
        { ref: "my-team/core#3", assignees: ["contractor"], startDate: null, dueDate: null },
      ],
    });
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const commit = () =>
      app.request(plans.replace("/plans?", "/plans/commit?"), {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify({ overrideReason: "x" }),
      });
    expect((await commit()).status).toBe(202);
    expect(writes).toEqual([]);
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      agents: {
        writes: {
          chat_post: "direct",
          ticket_comment: "direct",
          gitlab_issue: "direct",
          gitlab_change: "direct",
        },
      },
    });
    const direct = await commit();
    expect(direct.status).toBe(200);
    expect(writes).toHaveLength(1);
    // "Not allowed": refused with why, and nothing drafted or written.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      agents: { writes: { gitlab_change: "off" } },
    });
    const off = await commit();
    expect(off.status).toBe(403);
    expect(await off.json()).toMatchObject({
      error: "agents_off",
      message: "This team doesn't let agents change GitLab",
    });
    expect(writes).toHaveLength(1);
    expect((await (await as("jordan").get("/api/v1/drafts")).json()).drafts).toHaveLength(1);
  });

  it("never writes a token's change the team wants drafted, however the path is spelt", async () => {
    const { as, app, writes } = await setup();
    await as("jordan").send("PUT", plans, {
      items: [
        {
          ref: "my-team/core#1",
          assignees: ["sam"],
          startDate: "2026-11-17",
          dueDate: "2026-11-24",
        },
      ],
    });
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    // %63 is "c": the router decodes it to /plans/commit.
    const sneaky = await app.request(plans.replace("/plans?", "/plans/%63ommit?"), {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ overrideReason: "x" }),
    });
    expect([202, 403]).toContain(sneaky.status);
    expect(writes).toEqual([]);
  });

  it("sends only what the person saw: a changed plan goes back to them first", async () => {
    const { as, app, writes } = await setup();
    const save = (assignee: string) =>
      as("jordan").send("PUT", plans, {
        items: [
          {
            ref: "my-team/core#1",
            assignees: [assignee],
            startDate: "2026-11-17",
            dueDate: "2026-11-24",
          },
          { ref: "my-team/core#2", assignees: ["sam", "jordan"], startDate: null, dueDate: null },
          { ref: "my-team/core#3", assignees: ["contractor"], startDate: null, dueDate: null },
        ],
      });
    await save("sam");
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:drafts"] })
      ).json()
    ).token as string;
    const draft = await (
      await app.request(plans.replace("/plans?", "/plans/commit?"), {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify({ overrideReason: "x" }),
      })
    ).json();
    await save("jordan"); // changed after drafting
    const first = await (
      await as("jordan").send("POST", `/api/v1/drafts/${draft.id}/approve`)
    ).json();
    expect(first).toMatchObject({ status: "pending" });
    expect(first.result).toContain("changed since it was drafted");
    expect(first.preview).toContain("my-team/core#1 → jordan");
    expect(writes).toEqual([]);
    const second = await (
      await as("jordan").send("POST", `/api/v1/drafts/${draft.id}/approve`)
    ).json();
    expect(second.status).toBe("approved");
    expect(writes).toHaveLength(1);
  });

  it("keeps a planned ticket the backlog no longer lists, and says the backlog was cut", async () => {
    const { as, planning } = await setup();
    await as("jordan").send("PUT", plans, plan("2026-11-27"));
    planning.backlogCut = true;
    const body = await (await as("jordan").get(plans)).json();
    expect(body.backlogTruncated).toBe(true);
    expect(body.items.map((i: { ref: string }) => i.ref)).toContain("my-team/core#7");
    expect(body.candidates.map((c: { ref: string }) => c.ref)).toContain("my-team/core#7");
  });

  it("allows one assignee per ticket on GitLab Free, unless it already has more", async () => {
    const { as } = await setup();
    const save = (ref: string, assignees: string[]) =>
      as("jordan").send("PUT", plans, {
        items: [{ ref, assignees, startDate: null, dueDate: null }],
      });
    const two = await save("my-team/core#7", ["sam", "alex"]);
    expect(two.status).toBe(400);
    expect((await two.json()).message).toContain("one assignee");
    // core#2 already has Sam and Jordan: keeping them is fine.
    expect((await save("my-team/core#2", ["sam", "jordan"])).status).toBe(200);
  });

  it("doesn't mark a newer draft as written when it was saved during the write", async () => {
    const { as, store, planning } = await setup();
    await as("jordan").send("PUT", plans, {
      items: [
        {
          ref: "my-team/core#1",
          assignees: ["sam"],
          startDate: "2026-11-17",
          dueDate: "2026-11-24",
        },
      ],
    });
    // Someone saves another draft while GitLab is being written to.
    planning.onWrite = async () => {
      await store.savePlan(5, "gid://gitlab/Milestone/1", { goal: "Changed", items: [] }, 4);
    };
    const body = await (
      await as("jordan").send("POST", plans.replace("/plans?", "/plans/commit?"), {
        overrideReason: "x",
      })
    ).json();
    expect(body.committed).toBe(false);
    expect((await (await as("jordan").get(plans)).json()).status).toBe("draft");
  });
});

describe("retro API", () => {
  const G = "group=my-team";
  type Api = Awaited<ReturnType<typeof setup>>["as"];
  const open = async (as: Api, milestone = "gid://gitlab/Milestone/1") =>
    (await (await as("jordan").send("POST", `/api/v1/retros?${G}`, { milestone })).json()) as {
      retro: { id: string };
    };
  const phase = (as: Api, id: string, p: string) =>
    as("jordan").send("PATCH", `/api/v1/retros/${id}?${G}`, { phase: p });
  const get = async (as: Api, who: Who, id: string) =>
    (await (await as(who).get(`/api/v1/retros/${id}?${G}`)).json()) as {
      cards: {
        id: string;
        text: string;
        hidden: boolean;
        mine: boolean;
        votes: number | null;
        myVotes: number;
      }[];
      votesLeft: number;
      actions: {
        id: string;
        status: string;
        issue: { ref: string; state: string | null } | null;
      }[];
      lastActions: { text: string; issue: { ref: string; state: string | null } | null }[];
      facts: string[];
      writers: number;
      waitsFor?: { id: string; milestone: { id: string; title: string } } | null;
      retro: { phase: string; timerEndsAt: string | null; order?: string };
    };

  it("lets each step's actions work on any step of a free retro, until committed (#413)", async () => {
    const { as } = await setup();
    // Free is the default: dot votes, cards hidden while writing.
    const { retro } = await open(as);
    expect((retro as { steps: string }).steps).toBe("free");
    const base = `/api/v1/retros/${retro.id}`;
    expect(retro.phase).toBe("last_actions");
    // Writing works on the Last actions step, nobody moved anywhere.
    const add = (who: Who, text: string) =>
      as(who).send("POST", `${base}/cards?${G}`, { column: "keep", text });
    expect((await add("sam", "Pairing helped")).status).toBe(200);
    const cardId = (await get(as, "jordan", retro.id)).cards[0]?.id as string;
    const vote = (n: number) =>
      as("sam").send("PUT", `${base}/cards/${cardId}/votes?${G}`, { votes: n });
    // Votes wait for the cards to be revealed, together.
    expect(await (await vote(1)).json()).toMatchObject({ message: "Reveal the cards first" });
    expect((await phase(as, retro.id, "vote")).status).toBe(200);
    expect((await vote(2)).status).toBe(200);
    // Still writing, and grouping, on the same step.
    expect((await add("alex", "Shorter standups")).status).toBe(200);
    // A card voted on stays: removing it would take the votes with it.
    expect((await as("sam").send("DELETE", `${base}/cards/${cardId}?${G}`)).status).toBe(400);
    const fresh = (await get(as, "alex", retro.id)).cards.find((c) => c.text === "Shorter standups")
      ?.id as string;
    expect((await as("alex").send("DELETE", `${base}/cards/${fresh}?${G}`)).status).toBe(200);
    // Ending voting shows the totals; votes stop.
    expect((await phase(as, retro.id, "actions")).status).toBe(200);
    expect(await (await vote(1)).json()).toMatchObject({ message: "Voting has ended" });
    // Reopened (an End voting pressed too soon), then ended again.
    expect((await phase(as, retro.id, "vote")).status).toBe(200);
    expect((await vote(1)).status).toBe(200);
    expect((await phase(as, retro.id, "actions")).status).toBe(200);
    expect(
      (await as("jordan").send("POST", `${base}/actions?${G}`, { text: "Keep pairing" })).status,
    ).toBe(200);
    expect((await as("jordan").send("POST", `${base}/commit?${G}`, {})).status).toBe(200);
    // Committed: nothing more.
    expect((await add("sam", "Late card")).status).toBe(400);
  });

  it("decides cards from any step of a free retro once they show (#413)", async () => {
    const { as } = await setup();
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: {
        retroVoting: "decide",
        retroOrder: "write_first",
        retroCardsWhileWriting: "shown",
      },
    });
    const { retro } = await open(as);
    const base = `/api/v1/retros/${retro.id}`;
    expect(retro.phase).toBe("write");
    await as("sam").send("POST", `${base}/cards?${G}`, {
      column: "try",
      text: "What: Lack of terminals\nNow what: Order two more",
    });
    const cardId = (await get(as, "jordan", retro.id)).cards[0]?.id as string;
    // On Write still: agreed, its action made, and committed, without moving the retro.
    const agreed = await as("jordan").send("PATCH", `${base}/cards/${cardId}?${G}`, {
      decision: "agree",
    });
    expect(agreed.status).toBe(200);
    expect(((await agreed.json()) as { actions: { text: string }[] }).actions).toEqual([
      expect.objectContaining({ text: "Order two more" }),
    ]);
    // Decided on Write already: its writer can't remove it now.
    expect((await as("sam").send("DELETE", `${base}/cards/${cardId}?${G}`)).status).toBe(400);
    const done = await as("jordan").send("POST", `${base}/commit?${G}`, {});
    expect(done.status).toBe(200);
    expect(((await done.json()) as { retro: { phase: string } }).retro.phase).toBe("done");
  });

  it("keeps a lead retro on the step the lead moved it to (#413)", async () => {
    const { as } = await setup();
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    const { retro } = await open(as);
    expect((retro as { steps: string }).steps).toBe("lead");
    // On Last actions: writing waits for Write.
    expect(
      (
        await as("sam").send("POST", `/api/v1/retros/${retro.id}/cards?${G}`, {
          column: "keep",
          text: "Too early",
        })
      ).status,
    ).toBe(400);
  });

  it("makes an agreed card's action, and takes it back with the decision (#409)", async () => {
    const { as } = await setup({ requireTickets: true });
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroVoting: "decide" },
    });
    const { retro } = await open(as);
    const base = `/api/v1/retros/${retro.id}`;
    await phase(as, retro.id, "write");
    await as("sam").send("POST", `${base}/cards?${G}`, {
      column: "try",
      text: "What: Standups at the end of the day\nNow what: Post standups by 5pm",
    });
    await as("alex").send("POST", `${base}/cards?${G}`, {
      column: "try",
      text: "Shorter standups",
    });
    // Written with names shown (#411): its action is its writer's.
    await as("sam").send("POST", `${base}/cards?${G}`, {
      column: "keep",
      text: "Pairing on reviews\nNow what: Keep pairing",
      named: true,
    });
    await phase(as, retro.id, "vote");
    const cards0 = (await get(as, "jordan", retro.id)).cards;
    const idOf = (t: string) => cards0.find((c) => c.text.startsWith(t))?.id as string;
    const [a, b] = [idOf("What: Standups"), idOf("Shorter")];
    type S = {
      actions: {
        id: string;
        text: string;
        cardId: string | null;
        status: string;
        owner: string | null;
      }[];
    };
    const patch = async (cardId: string, body: object) =>
      (await (await as("jordan").send("PATCH", `${base}/cards/${cardId}?${G}`, body)).json()) as S;
    // Agreed: its Now what, else its words; agreeing again adds no second one.
    expect((await patch(a, { decision: "agree" })).actions).toEqual([
      expect.objectContaining({ text: "Post standups by 5pm", cardId: a, status: "proposed" }),
    ]);
    expect((await patch(a, { decision: "agree" })).actions).toHaveLength(1);
    expect((await patch(b, { decision: "agree" })).actions.map((x) => x.text)).toContain(
      "Shorter standups",
    );
    // Refined after agreeing: the action follows, unless reworded on its own.
    expect(
      (await patch(a, { text: "What: Standups at the end of the day\nNow what: Post by 6pm" }))
        .actions,
    ).toContainEqual(expect.objectContaining({ text: "Post by 6pm", cardId: a }));
    const own = (await get(as, "jordan", retro.id)) as unknown as S;
    const bAction = own.actions.find((x) => x.cardId === b)?.id as string;
    await as("jordan").send("PATCH", `${base}/actions/${bAction}?${G}`, { text: "Timebox to 10m" });
    expect((await patch(b, { text: "Shorter standups, please" })).actions).toContainEqual(
      expect.objectContaining({ text: "Timebox to 10m", cardId: b }),
    );
    // Disagreed, or cleared: its action goes while it's as agreed; one reworded stays, for
    // the team to drop.
    expect((await patch(a, { decision: "disagree" })).actions.map((x) => x.cardId)).toEqual([b]);
    expect((await patch(b, { decision: null })).actions.map((x) => x.text)).toEqual([
      "Timebox to 10m",
    ]);
    // Re-agreed: the action it has is kept, not a second one.
    expect((await patch(b, { decision: "agree" })).actions).toHaveLength(1);
    // Given a due date (through the API), it stays when the decision is cleared by mistake.
    await patch(a, { decision: "agree" });
    const aAction = ((await get(as, "jordan", retro.id)) as unknown as S).actions.find(
      (x) => x.cardId === a,
    )?.id as string;
    await as("jordan").send("PATCH", `${base}/actions/${aAction}?${G}`, {
      dueDate: "2026-12-04",
    });
    expect((await patch(a, { decision: null })).actions.map((x) => x.cardId)).toContain(a);
    // Dropped by the team: refining the card's words doesn't bring it back.
    await as("jordan").send("DELETE", `${base}/actions/${aAction}?${G}`);
    await patch(a, { decision: "agree" });
    const again = ((await get(as, "jordan", retro.id)) as unknown as S).actions.find(
      (x) => x.cardId === a,
    )?.id as string;
    await as("jordan").send("DELETE", `${base}/actions/${again}?${G}`);
    expect(
      (
        await patch(a, { text: "What: Standups at the end of the day\nNow what: Post by 7pm" })
      ).actions.map((x) => x.cardId),
    ).not.toContain(a);
    const named = (await get(as, "jordan", retro.id)).cards.find((c) =>
      c.text.startsWith("Pairing"),
    )?.id as string;
    expect((await patch(named, { decision: "agree" })).actions).toContainEqual(
      expect.objectContaining({ text: "Keep pairing", owner: "sam", cardId: named }),
    );
    // Still its writer's and as agreed: clearing takes it back.
    expect((await patch(named, { decision: null })).actions.map((x) => x.cardId)).not.toContain(
      named,
    );
    // Authors hidden by the lead since: the action is the team's, naming nobody.
    await as("jordan").send("PATCH", `${base}?${G}`, { hideAuthors: true });
    expect((await patch(named, { decision: "agree" })).actions).toContainEqual(
      expect.objectContaining({ owner: null, cardId: named }),
    );
    await patch(named, { decision: null });
    // Grouped under another card: its decision goes, and its action while as agreed.
    expect((await patch(a, { decision: "agree" })).actions.map((x) => x.cardId)).toContain(a);
    expect((await patch(a, { groupedUnder: b })).actions.map((x) => x.cardId)).toEqual([b]);
    // Only a lead records it.
    expect(
      (await as("sam").send("PATCH", `${base}/cards/${a}?${G}`, { decision: "agree" })).status,
    ).toBe(403);
  });

  it("decides, refines and commits to actions in one step when deciding together (#398)", async () => {
    const { as, gl, milestones, clock } = await setup();
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroVoting: "decide" },
    });
    const { retro } = await open(as);
    const base = `/api/v1/retros/${retro.id}`;
    await phase(as, retro.id, "write");
    await as("sam").send("POST", `${base}/cards?${G}`, {
      column: "change",
      text: "What: Reviews waited\nSo what: the parser slipped\nNow what: Pair on reviews",
    });
    const cardId = (await get(as, "jordan", retro.id)).cards[0]?.id as string;
    // Not committed mid-writing.
    expect((await as("jordan").send("POST", `${base}/commit?${G}`, {})).status).toBe(400);
    await phase(as, retro.id, "vote");
    // No Actions step when deciding together.
    expect((await phase(as, retro.id, "actions")).status).toBe(400);
    // Refined at Decide: a lead (or its author), not anyone else.
    const refine = (who: Who, text: string) =>
      as(who).send("PATCH", `${base}/cards/${cardId}?${G}`, { text });
    expect((await refine("alex", "x")).status).toBe(403);
    expect(
      (await refine("jordan", "What: Reviews waited two days\nNow what: Pair on every review"))
        .status,
    ).toBe(200);
    // Agreeing makes its Now what the action (#409): no Actions step, no second press.
    const agreed = (await (
      await as("jordan").send("PATCH", `${base}/cards/${cardId}?${G}`, { decision: "agree" })
    ).json()) as { actions: { id: string; text: string; cardId: string | null }[] };
    expect(agreed.actions).toEqual([
      expect.objectContaining({ text: "Pair on every review", cardId }),
    ]);
    const actionId = agreed.actions[0]?.id as string;
    expect(
      (await as("jordan").send("PATCH", `${base}/actions/${actionId}?${G}`, { owner: "sam" }))
        .status,
    ).toBe(200);
    // Not done past its actions: they'd never come back.
    expect((await phase(as, retro.id, "done")).status).toBe(400);
    // Committing is a lead's; issues are off by default, so it's kept in OpenRituals alone.
    expect((await as("sam").send("POST", `${base}/commit?${G}`, {})).status).toBe(403);
    const done = await as("jordan").send("POST", `${base}/commit?${G}`, {});
    expect(done.status).toBe(200);
    const after = (await done.json()) as {
      retro: { phase: string };
      actions: { text: string; status: string; issue: unknown; cardId: string | null }[];
    };
    expect(after.retro.phase).toBe("done");
    expect(after.actions).toEqual([
      expect.objectContaining({
        text: "Pair on every review",
        status: "approved",
        issue: null,
        cardId,
      }),
    ]);
    expect(gl.state.issues).toEqual([]);

    // A team that files them: committing makes each a GitLab issue labelled retro.
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroActionIssues: true },
    });
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    const next = await open(as, "gid://gitlab/Milestone/2");
    const nextBase = `/api/v1/retros/${next.retro.id}`;
    await phase(as, next.retro.id, "vote");
    await as("jordan").send("POST", `${nextBase}/actions?${G}`, { text: "Book review time" });
    expect((await as("jordan").send("POST", `${nextBase}/commit?${G}`, {})).status).toBe(400);
    const filed = await as("jordan").send("POST", `${nextBase}/commit?${G}`, {
      project: "my-team/core",
    });
    expect(filed.status).toBe(200);
    expect(gl.state.issues).toEqual([
      {
        path: "/api/v4/projects/my-team%2Fcore/issues",
        body: expect.objectContaining({ title: "Book review time", labels: "retro" }),
      },
    ]);
  });

  it("lets the team decide each card, a lead recording it (#345)", async () => {
    const { as } = await setup();
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      cadence: { retroVoting: "decide" },
    });
    const { retro } = await open(as);
    const id = retro.id;
    expect(retro.voting).toBe("decide");
    await phase(as, id, "write");
    await as("sam").send("POST", `/api/v1/retros/${id}/cards?${G}`, {
      column: "change",
      text: "What: standups ran long",
    });
    await as("alex").send("POST", `/api/v1/retros/${id}/cards?${G}`, {
      column: "try",
      text: "What: async standups",
    });
    const decide = (who: Who, cardId: string, decision: string | null) =>
      as(who).send("PATCH", `/api/v1/retros/${id}/cards/${cardId}?${G}`, { decision });
    const [first, second] = (await get(as, "sam", id)).cards.map((c) => c.id) as [string, string];
    // Not while writing; only a lead.
    expect((await decide("jordan", first, "agree")).status).toBe(400);
    await phase(as, id, "vote");
    expect((await decide("sam", first, "agree")).status).toBe(403);
    expect((await decide("jordan", first, "agree")).status).toBe(200);
    expect((await decide("jordan", second, "disagree")).status).toBe(200);
    // Everyone sees it at once.
    const seen = (await get(as, "alex", id)).cards.map((c) => [c.text, c.decision]);
    expect(seen).toEqual([
      ["What: standups ran long", "agree"],
      ["What: async standups", "disagree"],
    ]);
    // Cleared, and still decidable while agreeing actions.
    expect((await decide("jordan", second, null)).status).toBe(200);
    await phase(as, id, "actions");
    expect((await decide("jordan", second, "agree")).status).toBe(200);
    expect((await get(as, "sam", id)).cards.every((c) => c.decision === "agree")).toBe(true);
    // No dot votes in a deciding retro (review).
    await phase(as, id, "vote");
    const vote = await as("sam").send("PUT", `/api/v1/retros/${id}/cards/${first}/votes?${G}`, {
      votes: 1,
    });
    expect(vote.status).toBe(400);
    // Grouping a decided card clears its decision, so ungrouping doesn't bring it back.
    await as("jordan").send("PATCH", `/api/v1/retros/${id}/cards/${second}?${G}`, {
      groupedUnder: first,
    });
    await as("jordan").send("PATCH", `/api/v1/retros/${id}/cards/${second}?${G}`, {
      groupedUnder: null,
    });
    const back = (await get(as, "sam", id)).cards.find((c) => c.id === second);
    expect(back?.decision).toBeNull();
    // The mode stays with the retro when the setting changes.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      cadence: { retroVoting: "dots" },
    });
    expect((await get(as, "sam", id)).retro.voting).toBe("decide");
  });

  it("keeps decisions out of a dot-voting retro (#345)", async () => {
    const { as } = await setup();
    const { retro } = await open(as);
    expect(retro.voting).toBe("dots");
    await phase(as, retro.id, "write");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/cards?${G}`, {
      column: "change",
      text: "x",
    });
    await phase(as, retro.id, "vote");
    const [card] = (await get(as, "sam", retro.id)).cards;
    const r = await as("jordan").send(
      "PATCH",
      `/api/v1/retros/${retro.id}/cards/${card?.id}?${G}`,
      { decision: "agree" },
    );
    expect(r.status).toBe(400);
  });

  it("runs the phases: anonymous cards hidden while writing, three votes, totals after", async () => {
    const { as } = await setup();
    // The lead moves everyone from step to step (#413).
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    expect(
      (
        await as("sam").send("POST", `/api/v1/retros?${G}`, {
          milestone: "gid://gitlab/Milestone/1",
        })
      ).status,
    ).toBe(403);
    const { retro } = await open(as);
    const id = retro.id;
    const card = (who: Who, column: string, text: string) =>
      as(who).send("POST", `/api/v1/retros/${id}/cards?${G}`, { column, text });
    expect((await card("sam", "keep", "Too early")).status).toBe(400); // not writing yet
    await phase(as, id, "write");
    await card("sam", "keep", "Pairing on the parser");
    await card("alex", "change", "Standups ran long");
    await card("alex", "change", "Meetings overran");

    // While writing, others' cards are hidden; nobody's name is ever shown.
    const samView = await get(as, "sam", id);
    expect(samView.cards.map((c) => [c.mine, c.hidden, c.text])).toEqual([
      [true, false, "Pairing on the parser"],
      [false, true, ""],
      [false, true, ""],
    ]);
    expect(samView.writers).toBe(2);
    expect(JSON.stringify(samView)).not.toContain("alex");

    await phase(as, id, "vote");
    const cards = (await get(as, "sam", id)).cards;
    const [pairing, standups, meetings] = cards.map((c) => c.id) as [string, string, string];
    expect(cards.every((c) => !c.hidden)).toBe(true);
    // A lead groups "Meetings overran" under "Standups ran long".
    expect(
      (
        await as("sam").send("PATCH", `/api/v1/retros/${id}/cards/${meetings}?${G}`, {
          groupedUnder: standups,
        })
      ).status,
    ).toBe(403);
    await as("jordan").send("PATCH", `/api/v1/retros/${id}/cards/${meetings}?${G}`, {
      groupedUnder: standups,
    });
    const vote = (who: Who, cardId: string, votes: number) =>
      as(who).send("PUT", `/api/v1/retros/${id}/cards/${cardId}/votes?${G}`, { votes });
    expect((await vote("sam", meetings, 1)).status).toBe(400); // vote on the group's head
    await vote("sam", standups, 2);
    expect((await vote("sam", pairing, 2)).status).toBe(400); // only 3 in all
    await vote("sam", pairing, 1);
    await vote("alex", standups, 3);
    const voting = await get(as, "sam", id);
    expect(voting.votesLeft).toBe(0);
    expect(voting.cards.map((c) => c.votes)).toEqual([null, null, null]); // hidden until voting ends

    await phase(as, id, "actions");
    const counted = await get(as, "sam", id);
    expect(counted.cards.map((c) => c.votes)).toEqual([1, 5, 0]);
  });

  it("creates an agent's retro issue at once, drafts it, or refuses it, as the team chose (#128)", async () => {
    const { as, app, gl } = await setup();
    const { retro } = await open(as);
    await phase(as, retro.id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, { text: "Pair more" });
    const actionId = (await get(as, "jordan", retro.id)).actions[0]?.id as string;
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const file = () =>
      app.request(`/api/v1/retros/${retro.id}/actions/${actionId}/approve?${G}`, {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: JSON.stringify({ project: "my-team/core" }),
      });
    const mode = (m: string) =>
      as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
        agents: { writes: { gitlab_issue: m } },
      });
    await mode("off");
    const off = await file();
    expect(off.status).toBe(403);
    expect(await off.json()).toMatchObject({
      error: "agents_off",
      message: "This team doesn't let agents create GitLab issues",
    });
    expect((await (await as("jordan").get("/api/v1/drafts")).json()).drafts).toEqual([]);
    await mode("draft");
    expect((await file()).status).toBe(202);
    expect(gl.state.issues).toEqual([]);
    await mode("direct");
    expect((await file()).status).toBe(200);
    expect(gl.state.issues).toHaveLength(1);
  });

  it("drafts an agent's retro issue, with the action in the preview (#31)", async () => {
    const { as, app, gl } = await setup();
    const { retro } = await open(as);
    await phase(as, retro.id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, {
      text: "Time-box standups to 15 minutes",
      owner: "alex",
    });
    const actionId = (await get(as, "jordan", retro.id)).actions[0]?.id as string;
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", {
          name: "retro-bot",
          scopes: ["write:drafts"],
        })
      ).json()
    ).token as string;
    const res = await app.request(`/api/v1/retros/${retro.id}/actions/${actionId}/approve?${G}`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ project: "my-team/core" }),
    });
    expect(res.status).toBe(202);
    const draft = await res.json();
    expect(draft).toMatchObject({
      kind: "gitlab_issue",
      title: "Create an issue: Time-box standups to 15 minutes",
    });
    expect(draft.preview).toBe(
      "Time-box standups to 15 minutes\nProject: my-team/core · owner: alex",
    );
    expect(gl.state.issues).toEqual([]);
    // A second action's draft doesn't replace the first.
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, {
      text: "Rotate the facilitator",
    });
    const second = (await get(as, "jordan", retro.id)).actions.find((x) => x.id !== actionId)?.id;
    const other = await app.request(`/api/v1/retros/${retro.id}/actions/${second}/approve?${G}`, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ project: "my-team/core" }),
    });
    expect(other.status).toBe(202);
    expect((await (await as("jordan").get("/api/v1/drafts")).json()).drafts).toHaveLength(2);
    const done = await (
      await as("jordan").send("POST", `/api/v1/drafts/${draft.id}/approve`)
    ).json();
    expect(done).toMatchObject({ status: "approved", result: "Done in GitLab" });
    expect(gl.state.issues).toHaveLength(1);
    expect((await get(as, "jordan", retro.id)).actions[0]).toMatchObject({ status: "approved" });
  });

  it("turns approved actions into GitLab issues, and brings them back at the next retro", async () => {
    const { as, gl, milestones, clock } = await setup();
    const { retro } = await open(as);
    await phase(as, retro.id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, {
      text: "Time-box standups to 15 minutes",
      owner: "alex",
    });
    let s = await get(as, "jordan", retro.id);
    const actionId = s.actions[0]?.id as string;
    const approve = (who: Who, project: string) =>
      as(who).send("POST", `/api/v1/retros/${retro.id}/actions/${actionId}/approve?${G}`, {
        project,
      });
    // Sam isn't a lead; Jordan can write; projects outside the group are refused.
    expect((await approve("sam", "my-team/core")).status).toBe(403);
    expect((await approve("jordan", "elsewhere/core")).status).toBe(400);
    expect((await approve("jordan", "my-team/core")).status).toBe(200);
    expect(gl.state.issues).toEqual([
      {
        path: "/api/v4/projects/my-team%2Fcore/issues",
        body: expect.objectContaining({
          title: "Time-box standups to 15 minutes",
          assignee_ids: [2],
        }),
      },
    ]);
    s = await get(as, "jordan", retro.id);
    expect(s.actions[0]).toMatchObject({ status: "approved", issue: { ref: "my-team/core#41" } });

    // The next sprint's retro opens with last retro's actions and their state in GitLab.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000; // past the refresh throttle, so the new milestone is seen
    gl.state.issueState = "closed";
    gl.state.issueDue = "2027-01-10"; // moved in GitLab after the issue was made
    const next = await open(as, "gid://gitlab/Milestone/2");
    const view = await get(as, "sam", next.retro.id);
    expect(view.lastActions).toEqual([
      expect.objectContaining({
        text: "Time-box standups to 15 minutes",
        dueDate: "2027-01-10",
        issue: expect.objectContaining({ ref: "my-team/core#41", state: "closed" }),
      }),
    ]);
  });

  it("reviews last retro's actions: done, brought forward once, or dropped (#368)", async () => {
    const { as, milestones, clock, gl, retroStore } = await setup();
    // The lead moves everyone from step to step (#413).
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    const { retro } = await open(as);
    await phase(as, retro.id, "write");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/cards?${G}`, {
      column: "change",
      text: "**Reviews waited**\nSo what: the parser slipped",
    });
    const cardId = (await get(as, "sam", retro.id)).cards[0]?.id as string;
    await phase(as, retro.id, "actions");
    for (const [text, owner] of [
      ["Pair on reviews", "alex"],
      ["Time-box standups", null],
    ] as const) {
      await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, {
        text,
        owner,
        ...(owner && { cardId }),
      });
    }
    for (const a of (await get(as, "jordan", retro.id)).actions) {
      await as("jordan").send("POST", `/api/v1/retros/${retro.id}/actions/${a.id}/approve?${G}`, {
        project: "my-team/core",
      });
    }
    // One brought in from notes: no issue, and an owner who has since left the team.
    const noted = await retroStore.addAction(
      retro.id,
      { text: "Write the runbook", owner: "mallory", cardId: null, dueDate: null },
      1,
    );
    await retroStore.claimAction(retro.id, noted.id);
    await retroStore.approveAction(retro.id, noted.id, null);
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    const next = await open(as, "gid://gitlab/Milestone/2");
    type Last = {
      id: string;
      text: string;
      owner: string | null;
      review: string | null;
      from: { column: string; title: string } | null;
    };
    const view = async (who: Who) =>
      (await (await as(who).get(`/api/v1/retros/${next.retro.id}?${G}`)).json()) as {
        lastActions: Last[];
        actions: { text: string; owner: string | null; carriedFrom: string | null }[];
        people: { username: string; avatarUrl: string | null }[];
      };
    const first = await view("sam");
    // Where each came from, and whose: the team is there at this step, with pictures.
    expect(first.lastActions).toEqual([
      expect.objectContaining({
        text: "Pair on reviews",
        owner: "alex",
        review: null,
        from: expect.objectContaining({ column: "change", title: "Reviews waited" }),
      }),
      expect.objectContaining({ text: "Time-box standups", owner: null, from: null }),
      expect.objectContaining({ text: "Write the runbook", owner: "mallory" }),
    ]);
    expect(first.people.map((p) => p.username)).toContain("alex");
    expect(first.people[0]).toHaveProperty("avatarUrl");
    const [pair, timebox, runbook] = first.lastActions as [Last, Last, Last];
    const review = (who: Who, id: string, value: string | null, on = next.retro.id) =>
      as(who).send("PUT", `/api/v1/retros/${on}/last-actions/${id}?${G}`, { review: value });
    // Leads only; only last retro's actions; only at the Last actions step.
    expect((await review("sam", pair.id, "done")).status).toBe(403);
    expect((await review("jordan", "00000000-0000-0000-0000-000000000000", "done")).status).toBe(
      404,
    );
    expect((await review("jordan", pair.id, "done", retro.id)).status).toBe(400);
    type Mine = {
      id: string;
      text: string;
      owner: string | null;
      status: string;
      carriedFrom: string | null;
      issue: { ref: string } | null;
    };
    const mine = async () => (await view("sam")).actions as unknown as Mine[];
    // Brought forward once, with its owner and its issue (the same issue, not a second).
    expect((await review("jordan", pair.id, "forward")).status).toBe(200);
    expect((await review("jordan", pair.id, "forward")).status).toBe(200);
    expect(await mine()).toEqual([
      expect.objectContaining({
        text: "Pair on reviews",
        owner: "alex",
        carriedFrom: pair.id,
        status: "approved",
        issue: expect.objectContaining({ ref: "my-team/core#41" }),
      }),
    ]);
    expect((await view("sam")).lastActions.map((a) => a.review)).toEqual(["forward", null, null]);
    // Changed to done: the copy, still that issue, goes back.
    await review("jordan", pair.id, "done");
    await review("jordan", timebox.id, "dropped");
    expect(await mine()).toEqual([]);
    expect((await view("sam")).lastActions.map((a) => a.review)).toEqual(["done", "dropped", null]);
    // Cleared.
    await review("jordan", timebox.id, null);
    expect((await view("sam")).lastActions.map((a) => a.review)).toEqual(["done", null, null]);
    // With no issue it's proposed again; the owner who left doesn't come with it.
    await review("jordan", runbook.id, "forward");
    const copy = (await mine())[0] as Mine;
    expect(copy).toMatchObject({ status: "proposed", owner: null, carriedFrom: runbook.id });
    // Dropped at the Actions step: last retro's one isn't "brought forward" any more.
    await phase(as, next.retro.id, "actions");
    await as("jordan").send("DELETE", `/api/v1/retros/${next.retro.id}/actions/${copy.id}?${G}`);
    await phase(as, next.retro.id, "last_actions");
    expect((await view("sam")).lastActions.map((a) => a.review)).toEqual(["done", null, null]);
    // Approved as an issue of its own: that's the record now, so it can't be taken back here.
    await review("jordan", runbook.id, "forward");
    const again = (await mine())[0] as Mine;
    await phase(as, next.retro.id, "actions");
    await as("jordan").send(
      "POST",
      `/api/v1/retros/${next.retro.id}/actions/${again.id}/approve?${G}`,
      { project: "my-team/core" },
    );
    expect(gl.state.issues).toHaveLength(3); // two last time, one now: none twice
    await phase(as, next.retro.id, "last_actions");
    expect((await review("jordan", runbook.id, "dropped")).status).toBe(409);
    // Past the first step, it can't be changed.
    await phase(as, next.retro.id, "write");
    expect((await review("jordan", pair.id, null)).status).toBe(400);
  });

  it("commits or drops last retro's actions on the board at Decide (#458)", async () => {
    const { as, milestones, clock } = await setup();
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    // Last sprint's retro, with one action agreed.
    const { retro } = await open(as);
    await phase(as, retro.id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, {
      text: "Pair on reviews",
    });
    const first = (await get(as, "jordan", retro.id)).actions[0]?.id;
    await as("jordan").send("POST", `/api/v1/retros/${retro.id}/actions/${first}/approve?${G}`, {
      project: "my-team/core",
    });
    await phase(as, retro.id, "done");
    // The team decides together from now on.
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroVoting: "decide" },
    });
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    const next = await open(as, "gid://gitlab/Milestone/2");
    const view = async () =>
      (await (await as("sam").get(`/api/v1/retros/${next.retro.id}?${G}`)).json()) as {
        lastActions: { id: string; review: string | null; decided: string | null }[];
        actions: { carriedFrom: string | null }[];
      };
    const last = (await view()).lastActions[0]?.id ?? "";
    const put = (body: Record<string, unknown>, who: Who = "jordan") =>
      as(who).send("PUT", `/api/v1/retros/${next.retro.id}/last-actions/${last}?${G}`, body);
    const state = async () => (await view()).lastActions.map((a) => [a.review, a.decided]);
    // Dropped at Last actions: it isn't on Decide's board, so it can't be decided there.
    expect((await put({ review: "dropped" })).status).toBe(200);
    expect((await put({ review: "forward", decision: "agree" })).status).toBe(400);
    await phase(as, next.retro.id, "vote");
    expect((await put({ review: "forward", decision: "agree" })).status).toBe(409);
    await phase(as, next.retro.id, "last_actions");
    expect((await put({ review: "forward" })).status).toBe(200);
    // At Write it can't be changed.
    await phase(as, next.retro.id, "write");
    expect((await view()).lastActions).toEqual([]);
    expect((await put({ review: "dropped", decision: "disagree" })).status).toBe(400);
    // At Decide it's on the board, undecided: brought forward isn't committed yet.
    await phase(as, next.retro.id, "vote");
    expect(await state()).toEqual([["forward", null]]);
    // Deciding there says so: commit or drop.
    expect((await put({ review: "dropped" })).status).toBe(400);
    expect((await put({ review: "forward", decision: "disagree" })).status).toBe(200);
    expect(await state()).toEqual([["dropped", "disagree"]]);
    expect((await view()).actions).toEqual([]);
    // Dropped here, it stays on the board, so it can be committed after all.
    expect((await put({ review: "forward", decision: "agree" })).status).toBe(200);
    expect(await state()).toEqual([["forward", "agree"]]);
    expect((await view()).actions.map((a) => a.carriedFrom)).toEqual([last]);
    // Cleared: undecided again, still brought forward.
    expect((await put({ review: "forward", decision: null })).status).toBe(200);
    expect(await state()).toEqual([["forward", null]]);
    // Only leads decide.
    expect((await put({ review: "dropped", decision: "disagree" }, "sam")).status).toBe(403);
  });

  it("writes first and goes through last retro's actions after, when the team says (#374)", async () => {
    const { as, milestones, clock } = await setup();
    // The lead moves everyone from step to step (#413).
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    // Last sprint's retro, the usual way round, with one action agreed.
    const { retro } = await open(as);
    expect((await get(as, "sam", retro.id)).retro.phase).toBe("last_actions");
    await phase(as, retro.id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${retro.id}/actions?${G}`, {
      text: "Pair on reviews",
    });
    const first = (await get(as, "jordan", retro.id)).actions[0]?.id;
    await as("jordan").send("POST", `/api/v1/retros/${retro.id}/actions/${first}/approve?${G}`, {
      project: "my-team/core",
    });
    // Finished, so the next one takes cards (#457).
    await phase(as, retro.id, "done");
    // The team writes first from now on: a new retro opens on Write.
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroOrder: "write_first" },
    });
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    const next = await open(as, "gid://gitlab/Milestone/2");
    let view = await get(as, "alex", next.retro.id);
    expect(view.retro).toMatchObject({ phase: "write", order: "write_first" });
    expect(view.lastActions).toEqual([]);
    expect(
      (
        await as("sam").send("POST", `/api/v1/retros/${next.retro.id}/cards?${G}`, {
          column: "change",
          text: "Reviews waited",
        })
      ).status,
    ).toBe(200);
    // Then last retro's actions, together: the cards stay hidden until the next step.
    await phase(as, next.retro.id, "last_actions");
    view = await get(as, "alex", next.retro.id);
    expect(view.lastActions.map((a) => a.text)).toEqual(["Pair on reviews"]);
    expect(view.cards).toEqual([expect.objectContaining({ hidden: true })]);
    await phase(as, next.retro.id, "vote");
    expect((await get(as, "alex", next.retro.id)).cards[0]).toMatchObject({ hidden: false });
    // The retro that was open already keeps its order.
    expect((await get(as, "alex", retro.id)).retro.order).toBe("last_actions_first");
  });

  it("keeps a later sprint's retro from taking cards until the earlier one is finished (#457)", async () => {
    const { as, milestones, clock } = await setup();
    const { retro } = await open(as);
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    const next = await open(as, "gid://gitlab/Milestone/2");
    await phase(as, next.retro.id, "write");
    const card = (on: string) =>
      as("sam").send("POST", `/api/v1/retros/${on}/cards?${G}`, {
        column: "keep",
        text: "Pairing helped",
      });
    // Sprint 2's retro isn't run yet: Sprint 3's says so, and refuses cards.
    const view = await get(as, "sam", next.retro.id);
    expect(view.waitsFor).toEqual({
      id: retro.id,
      milestone: { id: retro.milestone.id, title: retro.milestone.title },
    });
    const refused = await card(next.retro.id);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { message: string }).message).toContain(
      `${retro.milestone.title}'s retro isn't finished yet`,
    );
    // The earlier one itself waits for nothing.
    expect((await get(as, "sam", retro.id)).waitsFor).toBeNull();
    // Its milestone closed in GitLab: the later one opens, though the earlier wasn't committed.
    const before = milestones[0];
    milestones.splice(0, 1);
    // Past the milestones' five fresh minutes, as a page reading them later would be.
    clock.t += 6 * 60_000;
    expect((await get(as, "sam", next.retro.id)).waitsFor).toBeNull();
    milestones.unshift(before as never);
    clock.t += 6 * 60_000;
    expect((await card(next.retro.id)).status).toBe(409);
    // A later retro already past writing goes on (#465 review).
    await phase(as, next.retro.id, "vote");
    expect((await get(as, "sam", next.retro.id)).waitsFor).toBeNull();
    await phase(as, next.retro.id, "write");
    // A sprint that ended over two weeks ago doesn't hold it up for good (#465 review).
    const due = milestones[0]?.dueDate;
    Object.assign(milestones[0] as object, { dueDate: "2026-11-05" });
    clock.t += 6 * 60_000;
    expect((await get(as, "sam", next.retro.id)).waitsFor).toBeNull();
    Object.assign(milestones[0] as object, { dueDate: due });
    clock.t += 6 * 60_000;
    // Committed: it opens too.
    await phase(as, retro.id, "done");
    expect((await get(as, "sam", next.retro.id)).waitsFor).toBeNull();
    expect((await card(next.retro.id)).status).toBe(200);
    // Not only the one just before: the oldest still to be run, as the page opens it.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/3",
      title: "Sprint 4",
      startDate: "2026-12-14",
      dueDate: "2026-12-25",
    } as never);
    clock.t += 6 * 60_000;
    const third = await open(as, "gid://gitlab/Milestone/3");
    await phase(as, next.retro.id, "vote");
    await phase(as, third.retro.id, "write");
    expect((await get(as, "sam", third.retro.id)).waitsFor?.milestone.title).toBe("Sprint 3");
  });

  it("gives actions a due date, editable until the issue exists, set on the issue", async () => {
    const { as, gl } = await setup();
    const { retro } = await open(as);
    const base = `/api/v1/retros/${retro.id}`;
    await phase(as, retro.id, "actions");
    await as("sam").send("POST", `${base}/actions?${G}`, {
      text: "Dates before planning closes",
      dueDate: "2026-12-14",
    });
    const actionId = (await get(as, "jordan", retro.id)).actions[0]?.id as string;
    const edit = (who: Who, body: unknown) =>
      as(who).send("PATCH", `${base}/actions/${actionId}?${G}`, body);
    expect((await edit("sam", { dueDate: "2026-12-15" })).status).toBe(403); // leads only
    expect((await edit("jordan", { owner: "mallory" })).status).toBe(400); // not in the team
    expect((await edit("jordan", { owner: "jordan", dueDate: "2026-12-16" })).status).toBe(200);
    expect((await get(as, "sam", retro.id)).actions[0]).toMatchObject({
      owner: "jordan",
      dueDate: "2026-12-16",
    });
    await as("jordan").send("POST", `${base}/actions/${actionId}/approve?${G}`, {
      project: "my-team/core",
    });
    expect(gl.state.issues[0]?.body).toMatchObject({ assignee_ids: [4], due_date: "2026-12-16" });
    // Once the issue exists, GitLab is where it changes.
    expect((await edit("jordan", { dueDate: null })).status).toBe(404);
  });

  it("shows authors in a new retro unless the team makes new retros anonymous (#279)", async () => {
    const { as, milestones } = await setup({ requireTickets: true });
    // A closed Sprint 1 to open a second retro for.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/0",
      title: "Sprint 1",
      state: "closed",
      startDate: "2026-11-02",
      dueDate: "2026-11-13",
    } as never);
    expect(((await open(as)).retro as { hideAuthors: boolean }).hideAuthors).toBe(false);
    // Only leads change it; it applies to retros opened from then on.
    expect(
      (
        await as("sam").send("PATCH", `/api/v1/team-settings?${G}`, {
          cadence: { retroAnonymous: true },
        })
      ).status,
    ).toBe(403);
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroAnonymous: true },
    });
    // The same retro, as it was.
    expect(((await open(as)).retro as { hideAuthors: boolean }).hideAuthors).toBe(false);
    const next = await as("jordan").send("POST", `/api/v1/retros?${G}`, {
      milestone: "gid://gitlab/Milestone/0",
    });
    expect((await next.json()).retro.hideAuthors).toBe(true);
  });

  it("shows everyone's cards while writing when the team says, fixed per retro (#394)", async () => {
    const { as, milestones, clock } = await setup();
    const { retro } = await open(as);
    await phase(as, retro.id, "write");
    await as("alex").send("POST", `/api/v1/retros/${retro.id}/cards?${G}`, {
      column: "try",
      text: "Standups at the end of the day",
    });
    const seen = async (id = retro.id) => {
      const v = (await (await as("sam").get(`/api/v1/retros/${id}?${G}`)).json()) as {
        retro: { cardsWhileWriting: string };
        cards: { text: string; hidden: boolean }[];
      };
      return [v.retro.cardsWhileWriting, v.cards.map((c) => [c.text, c.hidden])];
    };
    // Hidden by default: Sam sees that Alex wrote one, not what.
    expect(await seen()).toEqual(["hidden", [["", true]]]);
    // The team's setting doesn't reach a retro already open: written on that promise.
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroCardsWhileWriting: "shown" },
    });
    expect(await seen()).toEqual(["hidden", [["", true]]]);
    // A lead changes it on the retro itself (everyone's board follows the new version).
    const change = (who: Who) =>
      as(who).send("PATCH", `/api/v1/retros/${retro.id}?${G}`, { cardsWhileWriting: "shown" });
    expect((await change("sam")).status).toBe(403);
    expect((await change("jordan")).status).toBe(200);
    expect(await seen()).toEqual(["shown", [["Standups at the end of the day", false]]]);
    // A new retro opens with the team's setting.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    const next = await open(as, "gid://gitlab/Milestone/2");
    expect((await seen(next.retro.id))[0]).toBe("shown");
  });

  it("shows authors only on cards written while the lead shows them", async () => {
    const { as, gl } = await setup();
    // The lead moves everyone from step to step (#413).
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    gl.state.alexAvatar = "https://gitlab.example.com/uploads/alex.png";
    // This team keeps new retros anonymous (#279).
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroAnonymous: true },
    });
    const { retro } = await open(as);
    const id = retro.id;
    const card = (who: Who, text: string, named = false) =>
      as(who).send("POST", `/api/v1/retros/${id}/cards?${G}`, { column: "keep", text, named });
    await phase(as, id, "write");
    await card("alex", "Written anonymously");
    // Alex's screen still said "names shown" after they were hidden: stays anonymous.
    await card("alex", "Stale screen, names hidden", true);
    expect(
      (await as("sam").send("PATCH", `/api/v1/retros/${id}?${G}`, { hideAuthors: false })).status,
    ).toBe(403);
    await as("jordan").send("PATCH", `/api/v1/retros/${id}?${G}`, { hideAuthors: false });
    await card("alex", "Written with names on", true);
    // Sam was typing while names were hidden when the lead turned them on: stays anonymous.
    await card("sam", "Typed as anonymous", false);
    // Others' cards stay hidden while writing, names included.
    const writing = await get(as, "sam", id);
    expect(JSON.stringify(writing)).not.toContain("Alex");
    await phase(as, id, "vote");
    const authors = async () =>
      (await get(as, "sam", id)).cards.map((c) => [c.text, (c as { author?: unknown }).author]);
    expect(await authors()).toEqual([
      ["Written anonymously", null],
      ["Stale screen, names hidden", null],
      ["Written with names on", "Alex"],
      ["Typed as anonymous", null],
    ]);
    // The picture goes with the name, never without it (#382).
    const pictures = async () =>
      (await get(as, "sam", id)).cards.map(
        (c) => (c as { authorAvatarUrl?: unknown }).authorAvatarUrl,
      );
    expect(await pictures()).toEqual([
      null,
      null,
      "https://gitlab.example.com/uploads/alex.png",
      null,
    ]);
    // Hiding authors again hides every name.
    await as("jordan").send("PATCH", `/api/v1/retros/${id}?${G}`, { hideAuthors: true });
    expect((await authors()).every(([, author]) => author === null)).toBe(true);
    expect((await pictures()).every((url) => url === null)).toBe(true);
  });

  it("offers facts from the sprint's data, keeps teams apart, and sets a timer", async () => {
    const { as } = await setup();
    // The lead moves everyone from step to step (#413).
    await as("jordan").send("PATCH", `/api/v1/team-settings?${G}`, {
      cadence: { retroSteps: "lead" },
    });
    const { retro } = await open(as);
    // Standups in the sprint (#459): a day at risk, and a blocker on a good day.
    for (const [who, body] of [
      ["sam", { rag: "amber", blockers: "Staging access" }],
      ["jordan", { rag: "green", blockers: "Waiting on review" }],
    ] as const) {
      await as(who).send("PUT", `/api/v1/standups/mine?group=my-team&date=2026-11-23`, {
        done: "Work",
        next: "More work",
        ...body,
      });
    }
    // Facts are offered while writing.
    await phase(as, retro.id, "write");
    const view = await get(as, "sam", retro.id);
    expect(view.facts[0]).toBe("0 of 3 tickets finished");
    // The sprint in numbers, and only what stands out, as questions (#459).
    type Data = {
      summary: Record<string, unknown>;
      topics: {
        kind: string;
        items: { ref: string | null; note: string; date: string | null }[];
      }[];
    };
    const data = (view as unknown as { sprintData: { everyone: Data; mine: Data } }).sprintData;
    // No committed plan: all count as planned, and "added" isn't known.
    expect(data.everyone.summary).toEqual({
      planned: 3,
      finished: 0,
      added: null,
      carrying: 3,
      estimatedDays: 4,
      loggedDays: 0.5,
    });
    expect(data.everyone.topics.map((t) => t.kind)).toEqual([
      "unfinished",
      "rough_days",
      "blockers",
    ]);
    expect(data.everyone.topics[1]?.items).toEqual([
      expect.objectContaining({ date: "2026-11-23", note: "What would help: Staging access" }),
    ]);
    // Sam's own: Sam's tickets and Sam's standup only.
    expect(data.mine.summary).toMatchObject({ planned: 2, carrying: 2 });
    expect(data.mine.topics.map((t) => t.kind)).toEqual(["unfinished", "rough_days"]);
    // Nobody's missing standups are named.
    expect(JSON.stringify(data)).not.toMatch(/no standup|didn't post|missed/i);
    // With the tickets behind it (#284).
    expect(
      (
        view as unknown as { factDetails: { tickets: { ref: string }[] }[] }
      ).factDetails[0]?.tickets.map((t) => t.ref),
    ).toEqual(["my-team/core#1", "my-team/core#2", "my-team/core#3"]);
    await as("jordan").send("PATCH", `/api/v1/retros/${retro.id}?${G}`, {
      phase: "write",
      timerMinutes: 5,
    });
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      phase: "write",
      timerEndsAt: "2026-11-23T09:05:00.000Z",
      timerPausedLeft: null,
      timerTotal: 300,
    });
    // Pause, nudge, resume and stop (#281); everyone sees the same; leads only.
    const timer = (who: Who, body: Record<string, unknown>) =>
      as(who).send("PATCH", `/api/v1/retros/${retro.id}?${G}`, body);
    expect((await timer("sam", { timer: "pause" })).status).toBe(403);
    await timer("jordan", { timer: "pause" });
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      timerEndsAt: null,
      timerPausedLeft: 300,
    });
    await timer("jordan", { timerAdjustSeconds: 5 });
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      timerPausedLeft: 305,
      timerTotal: 305,
    });
    await timer("jordan", { timer: "resume" });
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      timerEndsAt: "2026-11-23T09:05:05.000Z",
      timerPausedLeft: null,
    });
    expect((await timer("jordan", { timerAdjustSeconds: 601 })).status).toBe(400);
    // A new length, keeping the time used (#283): none used yet, so 10 minutes left.
    await timer("jordan", { timerTotalMinutes: 10 });
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      timerEndsAt: "2026-11-23T09:10:00.000Z",
      timerTotal: 600,
    });
    expect((await timer("sam", { timerTotalMinutes: 3 })).status).toBe(403);
    // A pause sent with a phase change doesn't carry the timer into the new phase.
    expect((await timer("jordan", { phase: "vote", timer: "pause" })).status).toBe(200);
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      phase: "vote",
      timerEndsAt: null,
      timerPausedLeft: null,
    });
    await timer("jordan", { phase: "write", timerMinutes: 5 });
    // Another phase stops it, paused or not.
    await timer("jordan", { timer: "pause" });
    await phase(as, retro.id, "vote");
    expect((await get(as, "sam", retro.id)).retro).toMatchObject({
      timerEndsAt: null,
      timerPausedLeft: null,
      timerTotal: null,
    });
    expect((await as("mallory").get(`/api/v1/retros/${retro.id}?group=mallory-grp`)).status).toBe(
      404,
    );
  });

  it("streams a changed event when the retro changes", async () => {
    const { as, app } = await setup();
    const { retro } = await open(as);
    const res = await app.request(`/api/v1/retros/${retro.id}/events?${G}`, {
      headers: { cookie: "or_session=sid-sam" },
    });
    if (!res.headers.get("content-type")?.includes("text/event-stream")) {
      throw new Error(`${res.status} ${await res.text()}`);
    }
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    const read = async (until: string) => {
      let text = "";
      while (!text.includes(until)) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`stream ended: ${text}`);
        text += decoder.decode(value);
      }
      return text;
    };
    expect(await read("data: 1")).toContain("event: changed");
    await phase(as, retro.id, "write");
    // A newer version arrives (its number is whatever the change made it).
    const next = await read("\n\n");
    expect(next).toMatch(/^event: changed\ndata: [2-9]/);
    await reader.cancel();
  });

  it("moves votes with a grouped card, and never stacks groups two deep", async () => {
    const { as } = await setup();
    const { retro } = await open(as);
    const id = retro.id;
    await phase(as, id, "write");
    for (const text of ["A", "B", "C"]) {
      await as("sam").send("POST", `/api/v1/retros/${id}/cards?${G}`, { column: "change", text });
    }
    await phase(as, id, "vote");
    const [a, b, c] = (await get(as, "sam", id)).cards.map((x) => x.id) as [string, string, string];
    await as("sam").send("PUT", `/api/v1/retros/${id}/cards/${b}/votes?${G}`, { votes: 2 });
    const group = (card: string, under: string | null) =>
      as("jordan").send("PATCH", `/api/v1/retros/${id}/cards/${card}?${G}`, {
        groupedUnder: under,
      });
    expect((await group(b, a)).status).toBe(200);
    // Sam's 2 votes went with B to A; nothing is stuck.
    const s = await get(as, "sam", id);
    expect(s.cards.find((x) => x.id === a)?.myVotes).toBe(2);
    expect(s.votesLeft).toBe(1);
    // A has B under it, so A can't go under C.
    expect((await group(a, c)).status).toBe(400);
  });

  it("counts votes and creates issues once, even when requests race", async () => {
    const { as, gl } = await setup();
    const { retro } = await open(as);
    const id = retro.id;
    await phase(as, id, "write");
    for (const text of ["A", "B"]) {
      await as("sam").send("POST", `/api/v1/retros/${id}/cards?${G}`, { column: "keep", text });
    }
    await phase(as, id, "vote");
    const [a, b] = (await get(as, "sam", id)).cards.map((x) => x.id) as [string, string];
    const results = await Promise.all(
      [a, b].map((card) =>
        as("sam").send("PUT", `/api/v1/retros/${id}/cards/${card}/votes?${G}`, { votes: 3 }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    expect((await get(as, "sam", id)).votesLeft).toBe(0);

    await phase(as, id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${id}/actions?${G}`, { text: "Pair more" });
    const actionId = (await get(as, "jordan", id)).actions[0]?.id as string;
    const approve = () =>
      as("jordan").send("POST", `/api/v1/retros/${id}/actions/${actionId}/approve?${G}`, {
        project: "my-team/core",
      });
    const twice = await Promise.all([approve(), approve()]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(gl.state.issues).toHaveLength(1);
  });

  it("finds the last retro by sprint order, not by when it was opened", async () => {
    const { as, milestones, clock } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    // Sprint 3's retro opens first, then the skipped Sprint 2's.
    const later = await open(as, "gid://gitlab/Milestone/2");
    await phase(as, later.retro.id, "actions");
    await as("sam").send("POST", `/api/v1/retros/${later.retro.id}/actions?${G}`, {
      text: "From Sprint 3",
    });
    const actionId = (await get(as, "jordan", later.retro.id)).actions[0]?.id as string;
    await as("jordan").send(
      "POST",
      `/api/v1/retros/${later.retro.id}/actions/${actionId}/approve?${G}`,
      {
        project: "my-team/core",
      },
    );
    const earlier = await open(as);
    expect((await get(as, "sam", earlier.retro.id)).lastActions).toEqual([]);
  });
});

describe("sprint session API", () => {
  const S = "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1";
  type Api = Awaited<ReturnType<typeof setup>>["as"];
  const patch = (as: Api, who: Who, body: unknown) => as(who).send("PATCH", S, body);

  it("shows the default agenda and planned vs delivered, and only leads change it", async () => {
    const { as } = await setup();
    const s = await (await as("sam").get(S)).json();
    // The default parts (#235, #357), each with its steps: refinement happens before.
    expect(s.agenda.map((a: { id: string }) => a.id)).toEqual(["review", "retro", "plan"]);
    expect(s.agenda.map((a: { minutes: number }) => a.minutes)).toEqual([30, 30, 30]);
    expect(s.agenda[0].steps[0]).toMatchObject({ id: "review-goal", link: "session" });
    // The retro page runs its own steps (#450): none to tick here.
    expect(s.agenda[1]).toMatchObject({ id: "retro", steps: [] });
    // A saved agenda loses them too: the retro's steps, and a re-added copy of a retired one;
    // a team's own steps elsewhere stay (#451 review).
    const agenda = s.agenda.map((a: { id: string; steps: object[] }) =>
      a.id === "review"
        ? {
            ...a,
            steps: [
              ...a.steps,
              { id: "review-followups-2", text: "Follow-ups", link: null },
              { id: "review-ours", text: "Thank the stakeholders", link: null },
            ],
          }
        : a.id === "retro"
          ? { ...a, steps: [{ id: "retro-read-2", text: "Read the notes", link: "retro" }] }
          : a,
    );
    expect((await patch(as, "jordan", { agenda })).status).toBe(200);
    const after = await (await as("sam").get(S)).json();
    const part = (id: string) =>
      after.agenda.find((a: { id: string }) => a.id === id) as { steps: { id: string }[] };
    expect(part("retro").steps).toEqual([]);
    expect(part("review").steps.map((x) => x.id)).toContain("review-ours");
    expect(part("review").steps.map((x) => x.id)).not.toContain("review-followups-2");
    expect(s.stepsDone).toEqual([]);
    expect(s.delivery).toMatchObject({ basis: "milestone", planned: 3, delivered: 0, added: 0 });
    expect(s.unfinished).toEqual(["my-team/core#1", "my-team/core#2", "my-team/core#3"]);
    expect(s).toMatchObject({ lead: false, current: -1, notes: "" });
    expect((await patch(as, "sam", { notes: "x" })).status).toBe(403);
  });

  it("ticks steps as the team goes, and keeps the team's own agenda (#235)", async () => {
    const { as, store, milestones } = await setup();
    // A lead ticks a step; only the agenda's own steps.
    const ticked = await (
      await patch(as, "jordan", { step: { id: "review-goal", done: true } })
    ).json();
    expect(ticked.stepsDone).toEqual(["review-goal"]);
    expect((await patch(as, "jordan", { step: { id: "nope", done: true } })).status).toBe(400);
    expect((await patch(as, "sam", { step: { id: "review-demo", done: true } })).status).toBe(403);
    const unticked = await (
      await patch(as, "jordan", { step: { id: "review-goal", done: false } })
    ).json();
    expect(unticked.stepsDone).toEqual([]);
    // A shorter agenda, made the team's default: a new session starts from it.
    const short = [
      { id: "review", title: "Sprint Review", minutes: 20, steps: [{ id: "demo", text: "Demo" }] },
      { id: "plan", title: "Sprint Planning", minutes: 25, steps: [] },
    ];
    expect((await patch(as, "jordan", { agenda: short, saveAsTeamDefault: true })).status).toBe(
      200,
    );
    const settings = await (await as("jordan").get("/api/v1/team-settings?group=my-team")).json();
    expect(settings.settings.session.agenda.map((a: { id: string }) => a.id)).toEqual([
      "review",
      "plan",
    ]);
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/9",
      title: "Sprint 9",
    } as never);
    const other = await as("sam").get(
      "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F9",
    );
    expect(other.status).toBe(200);
    expect((await other.json()).agenda.map((a: { minutes: number }) => a.minutes)).toEqual([
      20, 25,
    ]);
    // Not made the team's: no agenda, an empty one, or steps sharing an ID.
    expect((await patch(as, "jordan", { saveAsTeamDefault: true })).status).toBe(400);
    expect((await patch(as, "jordan", { agenda: [], saveAsTeamDefault: true })).status).toBe(400);
    const twice = [
      { id: "a", title: "A", minutes: 5, steps: [{ id: "x", text: "One" }] },
      { id: "b", title: "B", minutes: 5, steps: [{ id: "x", text: "Two" }] },
    ];
    expect((await patch(as, "jordan", { agenda: twice })).status).toBe(400);
    // A session saved before steps existed: ticking a step is refused plainly, not a crash.
    await store.saveSession(
      5, // my-team's group ID in these tests
      "gid://gitlab/Milestone/1",
      { agenda: [{ id: "review", title: "Review", minutes: 20 }] as never },
      4,
    );
    expect((await patch(as, "jordan", { step: { id: "review-goal", done: true } })).status).toBe(
      400,
    );
  });

  it("flags an estimate someone else set, for its assignee to confirm (#408)", async () => {
    const { as, gl, clock, milestones } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    // core#1 is Sam's, estimated at an hour.
    gl.state.issueFields[1] = {
      assignees: [{ id: 3, username: "sam", name: "Sam" }],
      time_stats: { time_estimate: 3600 },
    };
    const R = S.replace("/sessions?", "/sessions/refinement?");
    const C = S.replace("/sessions?", "/sessions/refinement/confirm-estimate?");
    type T = {
      ref: string;
      estimate: number;
      assignees: { username: string }[];
      estimateBy: { username: string } | null;
      estimateToConfirm: boolean;
    };
    const tickets = async () =>
      ((await (await as("jordan").get(R)).json()) as { tickets: T[] }).tickets;
    const first = (await tickets()).find((t) => t.estimate > 0 && t.assignees.length);
    if (!first) throw new Error("the fixture has an estimated, assigned ticket");
    const owner = first.assignees[0]?.username as Who;
    const setter = (["jordan", "alex", "sam"] as Who[]).find(
      (w) => !first.assignees.some((a) => a.username === w),
    ) as Who;
    const [project, iid] = first.ref.split("#") as [string, string];
    const path = `/api/v4/projects/${encodeURIComponent(project)}/issues/${iid}/notes`;
    const note = (who: Who, body: string, at: string) => ({
      system: true,
      body,
      created_at: at,
      author: { username: who, name: who[0]?.toUpperCase() + who.slice(1) },
    });
    // Set by someone who isn't its assignee: flagged.
    gl.state.history[path] = [note(setter, "changed time estimate to 1h", "2026-11-20T10:00:00Z")];
    clock.t += 10 * 60_000; // past the history kept a minute
    const flagged = (await tickets()).find((t) => t.ref === first.ref);
    expect(flagged).toMatchObject({ estimateBy: { username: setter }, estimateToConfirm: true });
    // Only an assignee confirms it.
    expect(
      (await as(setter).send("POST", C, { ref: first.ref, seconds: first.estimate })).status,
    ).toBe(403);
    clock.t += 60_000;
    // The estimate they saw: one changed meanwhile isn't confirmed unseen.
    const stale = await as(owner).send("POST", C, { ref: first.ref, seconds: 60 });
    expect(stale.status).toBe(400);
    expect(await stale.json()).toMatchObject({ error: "conflict" });
    expect(
      (await as(owner).send("POST", C, { ref: first.ref, seconds: first.estimate })).status,
    ).toBe(200);
    expect((await tickets()).find((t) => t.ref === first.ref)?.estimateToConfirm).toBe(false);
    // Set again to the same estimate by someone else after the confirmation: flagged again.
    clock.t += 10 * 60_000; // past the cached tickets
    // (Confirmed at the app's 09:00; set again an hour later, given with another offset.)
    gl.state.history[path] = [
      note(setter, "changed time estimate to 1h", "2026-11-23T18:00:00+08:00"),
      ...(gl.state.history[path] ?? []),
    ];
    expect((await tickets()).find((t) => t.ref === first.ref)?.estimateToConfirm).toBe(true);
    // Changed to a new estimate by someone else: flagged too.
    clock.t += 10 * 60_000;
    gl.state.issueFields[1] = { ...gl.state.issueFields[1], time_stats: { time_estimate: 7200 } };
    gl.state.history[path] = [
      note(setter, "changed time estimate to 2h", new Date(clock.t).toISOString()),
      ...(gl.state.history[path] ?? []),
    ];
    expect((await tickets()).find((t) => t.ref === first.ref)?.estimateToConfirm).toBe(true);
    // Set by its assignee: nothing to confirm. Removed since: nothing either.
    clock.t += 10 * 60_000;
    gl.state.history[path] = [note(owner, "changed time estimate to 2h", "2026-11-21T10:00:00Z")];
    expect((await tickets()).find((t) => t.ref === first.ref)?.estimateToConfirm).toBe(false);
    clock.t += 10 * 60_000;
    gl.state.history[path] = [note(setter, "removed time estimate", "2026-11-21T11:00:00Z")];
    expect((await tickets()).find((t) => t.ref === first.ref)).toMatchObject({
      estimateBy: null,
      estimateToConfirm: false,
    });
  });

  it("keeps proposed tickets for the review, created or skipped together (#424)", async () => {
    const { as, gl } = await setup();
    const P = S.replace("/sessions?", "/sessions/review/proposals?");
    const one = (id: string, more = "") =>
      S.replace("/sessions?", `/sessions/review/proposals/${id}${more}?`);
    type Review = {
      review: {
        proposals: { id: string; title: string; by: string; status: string; ref: string | null }[];
      };
    };
    const propose = (who: Who, body: object) => as(who).send("POST", P, body);
    // Anyone proposes, in one of the sprint's projects; nothing goes to GitLab.
    expect((await propose("sam", { title: "Retry count", project: "my-team/nope" })).status).toBe(
      400,
    );
    const made = (await (
      await propose("sam", {
        title: "Show the retry count",
        text: "Seen while fixing the parser",
        project: "my-team/core",
      })
    ).json()) as Review;
    expect(made.review.proposals).toEqual([
      expect.objectContaining({ title: "Show the retry count", by: "sam", status: "proposed" }),
    ]);
    const id = made.review.proposals[0]?.id as string;
    await propose("alex", { title: "Docs for timeouts", project: "my-team/core" });
    const all = (await (await as("sam").get(S)).json()) as Review;
    const alexId = all.review.proposals.find((p) => p.by === "alex")?.id as string;
    // Your own to take back; another's only for a lead. Creating and skipping are a lead's.
    expect((await as("sam").send("DELETE", one(alexId))).status).toBe(403);
    expect((await as("sam").send("POST", one(id, "/create"))).status).toBe(403);
    expect((await as("sam").send("POST", one(alexId, "/skip"))).status).toBe(403);
    const skipped = (await (
      await as("jordan").send("POST", one(alexId, "/skip"))
    ).json()) as Review;
    expect(skipped.review.proposals.find((p) => p.id === alexId)?.status).toBe("skipped");
    // Skipped by the team: not its proposer's to take back now.
    expect((await as("alex").send("DELETE", one(alexId))).status).toBe(400);
    // Created in GitLab as the lead: it links to its issue, and can't be taken back now.
    const created = await as("jordan").send("POST", one(id, "/create"));
    expect(created.status).toBe(200);
    const c = (await created.json()) as Review;
    expect(c.review.proposals.find((p) => p.id === id)).toMatchObject({
      status: "created",
      ref: expect.stringMatching(/^my-team\/core#\d+$/),
    });
    expect((await as("jordan").send("POST", one(id, "/create"))).status).toBe(400);
    expect((await as("sam").send("DELETE", one(id))).status).toBe(400);
    // Two Creates at once: one claims it, the other is refused; one issue.
    const twin = (await (
      await propose("sam", { title: "Twin", project: "my-team/core" })
    ).json()) as Review;
    const twinId = twin.review.proposals.find((p) => p.title === "Twin")?.id as string;
    const both = await Promise.all([
      as("jordan").send("POST", one(twinId, "/create")),
      as("jordan").send("POST", one(twinId, "/create")),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    // A proposal still open is taken back by its proposer.
    const again = (await (
      await propose("sam", { title: "Spike: streaming", project: "my-team/core" })
    ).json()) as Review;
    const spike = again.review.proposals.find((p) => p.title === "Spike: streaming")?.id as string;
    const gone = (await (await as("sam").send("DELETE", one(spike))).json()) as Review;
    expect(gone.review.proposals.map((p) => p.title)).not.toContain("Spike: streaming");
    // With an estimate and labels (#470): only labels the project has, kept as GitLab spells
    // them, and set when it's created.
    expect(
      (await propose("sam", { title: "Retry log", project: "my-team/core", labels: ["made-up"] }))
        .status,
    ).toBe(400);
    const tagged = (await (
      await propose("sam", {
        title: "Retry log",
        project: "my-team/core",
        estimateDays: 1.5,
        labels: ["BUG", "type::feature"],
      })
    ).json()) as Review & {
      review: {
        proposals: { id: string; title: string; labels: string[]; estimateDays: number }[];
      };
    };
    const log = tagged.review.proposals.find((p) => p.title === "Retry log");
    expect(log).toMatchObject({ labels: ["bug", "type::feature"], estimateDays: 1.5 });
    gl.state.estimates.length = 0;
    expect((await as("jordan").send("POST", one(log?.id as string, "/create"))).status).toBe(200);
    expect(gl.state.issues.at(-1)?.body).toMatchObject({ labels: "bug,type::feature" });
    expect(gl.state.estimates).toEqual([expect.stringContaining("duration=12h")]);
    // Two of one scoped set: refused, as GitLab would keep only one (#470 review).
    expect(
      (
        await propose("sam", {
          title: "Two types",
          project: "my-team/core",
          labels: ["type::bug", "type::feature"],
        })
      ).status,
    ).toBe(400);
  });

  it("closes the sprint's milestone once nothing is left open in it (#448)", async () => {
    const { as, gl, planning, clock, milestones } = await setup();
    const C = S.replace("/sessions?", "/sessions/close-milestone?");
    // Where it lives in GitLab: this team's group.
    (milestones[0] as { webUrl: string | null }).webUrl = `${GITLAB}/groups/my-team/-/milestones/1`;
    // A lead's, with write access.
    expect((await as("sam").send("POST", C)).status).toBe(403);
    // Tickets still open in it: decide and carry them out first.
    const open = await as("jordan").send("POST", C);
    expect(open.status).toBe(400);
    expect(((await open.json()) as { message: string }).message).toContain("still open");
    expect(gl.state.milestonesClosed).toEqual([]);
    // All done: closed in GitLab. A parent group's milestone, shared, is closed there.
    planning.closed = [1, 2, 3];
    (milestones[0] as { webUrl: string | null }).webUrl = `${GITLAB}/groups/parent/-/milestones/1`;
    clock.t += 10 * 60_000; // past the cached sprint and milestones
    const shared = await as("jordan").send("POST", C);
    expect(shared.status).toBe(400);
    expect(((await shared.json()) as { message: string }).message).toContain("shared");
    (milestones[0] as { webUrl: string | null }).webUrl = `${GITLAB}/groups/my-team/-/milestones/1`;
    clock.t += 10 * 60_000;
    const done = await as("jordan").send("POST", C);
    expect(done.status).toBe(200);
    expect(gl.state.milestonesClosed).toEqual(["1"]);
  });

  it("keeps each person's own notes to present, for the team to read", async () => {
    const { as } = await setup();
    const N = S.replace("/sessions?", "/sessions/review/notes?");
    const notes = async (who: Who) =>
      Object.values(
        (
          (await (await as(who).get(S)).json()) as {
            review: { presenting: Record<string, { username: string; text: string }> };
          }
        ).review.presenting,
      ).map((n) => [n.username, n.text]);
    expect(await notes("sam")).toEqual([]);
    expect((await as("sam").send("POST", N, { text: " Show the parser " })).status).toBe(200);
    expect((await as("alex").send("POST", N, { text: "Ask about dates" })).status).toBe(200);
    // Each their own, and read by everyone.
    expect((await notes("jordan")).sort()).toEqual([
      ["alex", "Ask about dates"],
      ["sam", "Show the parser"],
    ]);
    expect((await as("sam").send("POST", N, { text: "x".repeat(10_001) })).status).toBe(400);
    // Written from notes that have changed since: refused, and what's there stays.
    const stale = await as("sam").send("POST", N, { text: "Older", replaces: null });
    expect(stale.status).toBe(409);
    expect(await notes("sam")).toContainEqual(["sam", "Show the parser"]);
    await as("sam").send("POST", N, { text: "" });
    expect(await notes("sam")).toEqual([["alex", "Ask about dates"]]);
    expect((await as("sam").send("POST", N, { text: "New", replaces: null })).status).toBe(200);
  });

  it("keeps each developer's recommendation for their open tickets (#417)", async () => {
    const { as } = await setup();
    const R = S.replace("/sessions?", "/sessions/review/recommend?");
    const s = (await (await as("sam").get(S)).json()) as {
      tickets: {
        ref: string;
        state: string;
        inMilestone: boolean;
        assignees: { username: string }[];
      }[];
    };
    const open = s.tickets.find((t) => t.state === "open" && t.inMilestone && t.assignees.length);
    if (!open) throw new Error("the fixture has an assigned open ticket");
    const owner = open.assignees[0]?.username as Who;
    const other = (["alex", "sam"] as Who[]).find(
      (w) => !open.assignees.some((a) => a.username === w),
    ) as Who;
    // Someone else's ticket, not a lead: refused.
    expect(
      (await as(other).send("POST", R, { ref: open.ref, decision: "move", reason: "x" })).status,
    ).toBe(403);
    const said = await as(owner).send("POST", R, {
      ref: open.ref,
      decision: "backlog",
      reason: "Waiting on the vendor",
    });
    expect(said.status).toBe(200);
    expect(
      ((await said.json()) as { review: { recommendations: object } }).review.recommendations,
    ).toEqual({
      [open.ref]: expect.objectContaining({
        decision: "backlog",
        reason: "Waiting on the vendor",
        by: owner,
      }),
    });
    // A lead may too; a ticket not open in the sprint isn't recommended for.
    expect(
      (await as("jordan").send("POST", R, { ref: "my-team/nope#1", decision: "close" })).status,
    ).toBe(400);
    // Taken back.
    const back = await as(owner).send("POST", R, { ref: open.ref, decision: null });
    expect(
      ((await back.json()) as { review: { recommendations: object } }).review.recommendations,
    ).toEqual({});
  });

  it("shows a drafted new ticket's estimate and labels to whoever approves it (#470)", async () => {
    const { as, app } = await setup();
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const res = await app.request(S.replace("/sessions?", "/sessions/feedback?"), {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "ticket",
        ref: "my-team/core#1",
        title: "Show the retry count",
        text: "From the demo",
        estimateDays: 2,
        labels: ["type::feature"],
      }),
    });
    expect(res.status).toBe(202);
    const draft = (await res.json()) as { preview: string };
    expect(draft.preview).toContain("Estimate: 2 d");
    expect(draft.preview).toContain("Labels: type::feature");
  });

  it("runs the Sprint Review: criteria, deviations, flags, feedback and follow-ups (#236)", async () => {
    const { as, app, gl } = await setup();
    const core1 = "my-team/core#1";
    // A standup that picked the ticket and said what would help: its blocker.
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Parser",
      next: "Retries",
      blockers: "Review from Jordan",
      rag: "amber",
      tickets: [core1],
    });
    const s = await (await as("jordan").get(S)).json();
    expect(s.tickets.find((t: { ref: string }) => t.ref === core1)).toMatchObject({
      blocker: "Review from Jordan",
      blocked: false,
    });
    expect(s.people.map((p: { username: string }) => p.username)).toContain("sam");
    // Acceptance criteria from the ticket's task list.
    const crit = await (
      await as("sam").get(
        `${S.replace("/sessions?", "/sessions/criteria?")}&ref=${encodeURIComponent(core1)}`,
      )
    ).json();
    expect(crit).toMatchObject({
      description: true,
      criteria: [
        { text: "Retries keep every row", done: true },
        { text: "Times out after 30 s", done: false },
      ],
    });
    // A deviation, a flag, and follow-ups: leads only, tickets and people of the session.
    await patch(as, "jordan", { deviation: { ref: core1, note: "Timeout is 45 s, not 30" } });
    await patch(as, "jordan", { flag: { ref: "my-team/core#2", on: true } });
    const f = { id: "f1", text: "Agree the timeout with ops", owner: "sam", due: "2026-12-04" };
    const withF = await (await patch(as, "jordan", { followup: f })).json();
    expect(withF.review).toMatchObject({
      deviations: { [core1]: "Timeout is 45 s, not 30" },
      flags: ["my-team/core#2"],
      followups: [{ id: "f1", owner: "sam", done: false }],
    });
    expect((await patch(as, "jordan", { flag: { ref: "my-team/nope#1", on: true } })).status).toBe(
      400,
    );
    expect(
      (await patch(as, "jordan", { followup: { ...f, id: "f2", owner: "stranger" } })).status,
    ).toBe(400);
    expect((await patch(as, "sam", { followup: { ...f, id: "f3" } })).status).toBe(403);
    const removed = await (
      await patch(as, "jordan", { followup: { id: "f1", remove: true } })
    ).json();
    expect(removed.review.followups).toEqual([]);
    // Feedback: a comment on the ticket, and a new ticket, written to GitLab as the lead.
    const FB = S.replace("/sessions?", "/sessions/feedback?");
    const comment = await as("jordan").send("POST", FB, {
      kind: "comment",
      ref: core1,
      text: "Stakeholders want the retry count shown",
    });
    expect(comment.status).toBe(200);
    expect(gl.state.notes.at(-1)?.body).toContain("Stakeholders want the retry count shown");
    gl.state.estimates.length = 0;
    const made = await (
      await as("jordan").send("POST", FB, {
        kind: "ticket",
        ref: core1,
        title: "Show the retry count",
        text: "From the demo",
        // With an estimate and labels (#470).
        estimateDays: 2,
        labels: ["type::feature"],
      })
    ).json();
    expect(gl.state.issues.at(-1)?.body).toMatchObject({ labels: "type::feature" });
    expect(gl.state.estimates).toEqual([expect.stringContaining("duration=16h")]);
    expect(made.review.feedback.map((x: { kind: string }) => x.kind)).toEqual([
      "comment",
      "ticket",
    ]);
    expect(made.review.feedback[1].ref).toMatch(/^my-team\/core#\d+$/);
    // From a token: drafted for the lead to approve, nothing written yet (#31).
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const notesBefore = gl.state.notes.length;
    const viaToken = await app.request(FB, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "comment", ref: core1, text: "From the bot" }),
    });
    expect(viaToken.status).toBe(202);
    const draft = await viaToken.json();
    expect(draft).toMatchObject({
      kind: "ticket_comment",
      title: `Comment on ${core1} from the review: From the bot`,
      changeIn: { page: "session" },
    });
    // A second comment on the same ticket is its own draft, not a replacement.
    const second = await app.request(FB, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ kind: "comment", ref: core1, text: "Another point" }),
    });
    expect(second.status).toBe(202);
    const pending = (await (await as("jordan").get("/api/v1/drafts")).json()).drafts.filter(
      (x: { status: string }) => x.status === "pending",
    );
    expect(pending.length).toBe(2);
    expect(gl.state.notes.length).toBe(notesBefore);
    // Approved from the lead's browser, it's written as them.
    const approved = await as("jordan").send("POST", `/api/v1/drafts/${draft.id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(gl.state.notes.at(-1)?.body).toContain("From the bot");
    // A new ticket goes in a project of the session's tickets only.
    const elsewhere = await as("jordan").send("POST", FB, {
      kind: "ticket",
      ref: "other-group/secret#1",
      title: "Sneaky",
      text: "x",
    });
    expect(elsewhere.status).toBe(400);
    // Without a ticket it's refused, never put on an arbitrary one.
    expect((await as("jordan").send("POST", FB, { kind: "comment", text: "x" })).status).toBe(400);
    // Ticking a follow-up resends its owner; unchanged, it isn't checked again.
    await patch(as, "jordan", { followup: { ...f, id: "f4" } });
    const ticked = await patch(as, "jordan", { followup: { ...f, id: "f4", done: true } });
    expect(ticked.status).toBe(200);
  });

  it("shows the blocker the latest standup on a ticket gave, cleared by a later one with none (#236)", async () => {
    const { latestBlockers } = await import("./session.js");
    const u = (date: string, at: string, blockers: string) => ({
      date,
      updatedAt: `${date}T${at}:00Z`,
      blockers,
      tickets: ["core#1"],
    });
    // The store hands them newest first; the same day goes by when each was written.
    expect(
      latestBlockers([
        u("2026-11-23", "10:00", "Ops sign-off"),
        u("2026-11-23", "08:00", "Review"),
      ]).get("core#1"),
    ).toBe("Ops sign-off");
    expect(
      latestBlockers([
        u("2026-11-24", "09:00", ""),
        u("2026-11-23", "09:00", "Waiting on ops"),
      ]).has("core#1"),
    ).toBe(false);
  });

  it("creates the next sprint in GitLab as the person, or drafts an agent's (#175)", async () => {
    const { as, app, gl } = await setup();
    const M = "/api/v1/milestones?group=my-team";
    const sprint = { title: "Sprint 3", startDate: "2026-11-30", dueDate: "2026-12-11" };
    // Sam's sign-in can't write to GitLab (no api scope).
    expect((await as("sam").send("POST", M, sprint)).status).toBe(403);
    const made = await as("jordan").send("POST", M, { ...sprint, description: "Imports" });
    expect(made.status).toBe(201);
    expect(gl.state.milestonesMade.at(-1)).toEqual({
      title: "Sprint 3",
      description: "Imports",
      start_date: "2026-11-30",
      due_date: "2026-12-11",
    });
    expect((await made.json()).milestone).toMatchObject({ title: "Sprint 3" });
    // Ends before it starts: refused before GitLab is asked.
    expect((await as("jordan").send("POST", M, { ...sprint, dueDate: "2026-11-01" })).status).toBe(
      400,
    );
    // GitLab's refusal, in words.
    gl.state.milestoneStatus = 400;
    const taken = await as("jordan").send("POST", M, sprint);
    expect(taken.status).toBe(400);
    expect((await taken.json()).message).toContain("title has already been taken");
    // An outage is said as one (so an approved draft can be tried again), not a bad request.
    gl.state.milestoneStatus = 503;
    expect((await as("jordan").send("POST", M, sprint)).status).toBe(502);
    gl.state.milestoneStatus = 201;
    // From a token: drafted as a new kind, nothing created.
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const count = gl.state.milestonesMade.length;
    const viaToken = await app.request(M, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify(sprint),
    });
    expect(viaToken.status).toBe(202);
    expect(await viaToken.json()).toMatchObject({
      kind: "gitlab_milestone",
      title: "Create sprint Sprint 3 in my-team",
    });
    expect(gl.state.milestonesMade.length).toBe(count);
    // One the route would refuse isn't drafted: it's refused at once.
    const bad = await app.request(M, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ ...sprint, dueDate: "2026-11-01" }),
    });
    expect(bad.status).toBe(400);
  });

  it("suggests the review's time from presenters and stakeholders, against the slot (#240)", async () => {
    const { as, planning, store } = await setup();
    // core#1 (sam), core#2 (sam, jordan) and core#3 (a contractor outside the team) done.
    planning.closed = [1, 2, 3];
    const before = await (await as("jordan").get(S)).json();
    expect(before).toMatchObject({
      presenters: 2,
      suggestedReview: 21,
      stakeholders: false,
      slotMinutes: null,
    });
    const after = await (await patch(as, "jordan", { stakeholders: true, slotMinutes: 90 })).json();
    expect(after).toMatchObject({ stakeholders: true, slotMinutes: 90, suggestedReview: 31 });
    // A suggestion only: the agenda is the lead's.
    expect(after.agenda[0].minutes).toBe(30);
    expect((await patch(as, "jordan", { slotMinutes: 2 })).status).toBe(400);
    // Use, after another lead started the session: refused, and the session keeps running.
    await patch(as, "jordan", { current: 0 });
    const late = await patch(as, "jordan", { ifNotStarted: true, agenda: after.agenda });
    expect(late.status).toBe(400);
    expect((await (await as("jordan").get(S)).json()).current).toBe(0);
    // And under the store's lock, for a start that lands between the check and the save.
    await expect(
      store.saveSession(5, "gid://gitlab/Milestone/1", { ifNotStarted: true, notes: "x" }, 4),
    ).rejects.toThrow("The session has started");
    expect((await patch(as, "sam", { stakeholders: false })).status).toBe(403);
  });

  it("refines the issues sorted into the backlog too, when the team sorts (#339)", async () => {
    const { as, backlog, gl } = await setup();
    // As GitLab has it, for the write's own check of the one ticket.
    gl.state.issueFields[11] = { labels: ["status::In Refinement"] };
    backlog.push({
      ...backlog[0],
      workItemId: "gid://gitlab/WorkItem/11",
      ref: "my-team/core#11",
      iid: 11,
      title: "Sorted in",
      labels: ["status::In Refinement"],
    } as never);
    const R = S.replace("/sessions?", "/sessions/refinement?");
    const refs = async () =>
      (await (await as("jordan").get(R)).json()).tickets as { ref: string; inBacklog: boolean }[];
    // Not sorting: only proposed and flagged.
    expect((await refs()).some((t) => t.ref === "my-team/core#11")).toBe(false);
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { backlogLabel: "status::In Refinement" },
    });
    const sorted = (await refs()).find((t) => t.ref === "my-team/core#11");
    expect(sorted).toMatchObject({ inBacklog: true, proposed: false });
    // Moved to Blocked in Planning (it keeps the backlog label): not offered to refine.
    backlog.push({
      ...backlog[0],
      workItemId: "gid://gitlab/WorkItem/12",
      ref: "my-team/core#12",
      iid: 12,
      title: "Parked",
      labels: ["status::In Refinement", "status::Blocked"],
    } as never);
    expect((await refs()).some((t) => t.ref === "my-team/core#12")).toBe(false);
    // It can be marked ready like the rest.
    const ready = await as("jordan").send("POST", R.replace("/refinement?", "/refinement/ready?"), {
      ref: "my-team/core#11",
      ready: true,
    });
    expect(ready.status).toBe(200);
  });

  it("refines the next sprint's tickets: what each lacks, marking ready, notes (#238)", async () => {
    const { as, app, gl, milestones, clock } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      state: "active",
      // Starts the day Sprint 2 ends: still the next sprint.
      startDate: "2026-11-27",
      dueDate: "2026-12-11",
    } as never);
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/3",
      title: "Sprint 4",
      state: "active",
      startDate: "2026-12-14",
      dueDate: "2026-12-25",
    } as never);
    clock.t += 30_000; // past the refresh throttle, so the new milestone is seen
    gl.state.issueFields[1] = {
      description:
        "Stakeholders lose rows when the parser retries; they need every row.\n\n- [ ] Retries keep every row",
      labels: ["Priority::1", "Ready"],
      time_stats: { time_estimate: 3600 },
    };
    await patch(as, "jordan", { flag: { ref: "my-team/core#2", on: true } });
    const R = S.replace("/sessions?", "/sessions/refinement?");
    const r = await (await as("sam").get(R)).json();
    expect(r).toMatchObject({ next: { title: "Sprint 3" }, order: "milestone", lead: false });
    const one = r.tickets.find((t: { ref: string }) => t.ref === "my-team/core#1");
    expect(one).toMatchObject({ ready: true, missing: [], proposed: true });
    const two = r.tickets.find((t: { ref: string }) => t.ref === "my-team/core#2");
    expect(two).toMatchObject({
      ready: false,
      flagged: true,
      missing: ["why", "estimate", "priority"],
    });

    // What counts as ready is the team's; changing it keeps the session's agenda.
    const set = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      session: { ready: { labels: ["status::ready"], needs: ["estimate"] } },
    });
    expect(set.status).toBe(200);
    const after = (await set.json()).settings.session;
    expect(after.agenda).toHaveLength(3);
    // Only the fields given change; a misspelt one is refused.
    expect(after.ready).toMatchObject({
      whyLength: 30,
      priorityLabels: ["priority", "p0", "p1", "p2", "p3", "p4"],
    });
    expect(
      (
        await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
          session: { ready: { lables: ["typo"] } },
        })
      ).status,
    ).toBe(400);
    const fewer = await (await as("sam").get(R)).json();
    expect(fewer.tickets.find((t: { ref: string }) => t.ref === "my-team/core#2").missing).toEqual([
      "estimate",
    ]);
    // "Ready" is no longer one of the team's labels.
    expect(fewer.tickets.find((t: { ref: string }) => t.ref === "my-team/core#1").ready).toBe(
      false,
    );
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      session: {
        ready: {
          labels: ["status::ready", "ready"],
          needs: ["why", "criteria", "estimate", "priority"],
          priorityLabels: ["priority"],
          whyLength: 30,
        },
      },
    });

    // Marking ready adds the team's first Ready label; not ready takes the ticket's own off.
    const READY = S.replace("/sessions?", "/sessions/refinement/ready?");
    const marked = await as("jordan").send("POST", READY, { ref: "my-team/core#2", ready: true });
    expect(marked.status).toBe(200);
    // Just the ticket, read again; not the whole list.
    expect(await marked.json()).toMatchObject({ ref: "my-team/core#2", flagged: true });
    expect(gl.state.labelPuts.at(-1)).toEqual({
      path: "/api/v4/projects/my-team%2Fcore/issues/2",
      body: { add_labels: "status::ready" },
    });
    await as("jordan").send("POST", READY, { ref: "my-team/core#1", ready: false });
    expect(gl.state.labelPuts.at(-1)?.body).toEqual({ remove_labels: "Ready" });
    // Only tickets up for refinement; Sam's sign-in can't write (no api scope).
    expect(
      (await as("jordan").send("POST", READY, { ref: "my-team/core#99", ready: true })).status,
    ).toBe(400);
    expect(
      (await as("sam").send("POST", READY, { ref: "my-team/core#2", ready: true })).status,
    ).toBe(403);

    // A note is a comment on the ticket.
    const NOTE = S.replace("/sessions?", "/sessions/refinement/note?");
    expect(
      (
        await as("jordan").send("POST", NOTE, {
          ref: "my-team/core#2",
          text: "Split the export out",
        })
      ).status,
    ).toBe(200);
    expect(gl.state.notes.at(-1)?.body).toContain("Split the export out");

    // From a token, drafted for the lead.
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const puts = gl.state.labelPuts.length;
    const viaToken = await app.request(READY, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ ref: "my-team/core#2", ready: true }),
    });
    expect(viaToken.status).toBe(202);
    expect((await viaToken.json()).title).toBe("Ready for a sprint: my-team/core#2");
    expect(gl.state.labelPuts.length).toBe(puts);
  });

  it("lets the team edit and create issues while refining, before the session (#349)", async () => {
    const { as, app, gl, milestones, clock, store, planning, writes } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
      state: "active",
      startDate: "2026-11-27",
      dueDate: "2026-12-11",
    } as never);
    clock.t += 30_000;
    await patch(as, "jordan", { flag: { ref: "my-team/core#2", on: true } });
    const R = S.replace("/sessions?", "/sessions/refinement?");
    const r = await (await as("sam").get(R)).json();
    // What editing and creating offer: the group's priority labels, projects and people.
    expect(r).toMatchObject({
      priorities: ["Priority::1", "Priority::2"],
      projects: ["my-team/core", "my-team/infra"],
      backlogLabel: null,
    });
    expect(r.people.map((p: { username: string }) => p.username)).toContain("sam");

    const EDIT = S.replace("/sessions?", "/sessions/refinement/issue?");
    const edit = (body: Record<string, unknown>, who: Who = "jordan") =>
      as(who).send("PATCH", EDIT, { ref: "my-team/core#2", ...body });
    gl.state.issueFields[2] = {
      labels: ["Priority::1", "bug", "Priority-ish"],
      assignees: [
        { id: 1, username: "alex", name: "Alex" },
        { id: 9, username: "contractor", name: "Contractor" },
      ],
    };
    const done = await edit({
      title: "Export rows",
      priority: "Priority::2",
      assignee: "sam",
      dueDate: "2026-12-10",
      estimateDays: 1.5,
    });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ ref: "my-team/core#2", flagged: true });
    // One PUT: the other priority off, the new one on, the rest as given.
    expect(gl.state.labelPuts.at(-1)).toEqual({
      path: "/api/v4/projects/my-team%2Fcore/issues/2",
      body: {
        title: "Export rows",
        due_date: "2026-12-10",
        // The first assignee replaced; the others stay.
        assignee_ids: [3, 9],
        // Only priority labels come off: not one that merely starts the same way.
        remove_labels: "Priority::1",
        add_labels: "Priority::2",
      },
    });
    expect(gl.state.estimates.at(-1)).toContain("duration=12h");
    // Clearing: no estimate, no priority, nobody, no due date.
    await edit({ estimateDays: 0, priority: null, assignee: null, dueDate: null });
    expect(gl.state.estimates.at(-1)).toMatch(/reset_time_estimate$/);
    expect(gl.state.labelPuts.at(-1)?.body).toEqual({
      due_date: "",
      assignee_ids: [9],
      remove_labels: "Priority::1",
    });
    // Start dates (#355): read from the work item, and written with the due date through it.
    planning.starts["my-team/core#2"] = "2026-12-01";
    const listed = (await (await as("sam").get(R)).json()) as {
      tickets: { ref: string; startDate: string | null }[];
    };
    expect(listed.tickets.find((x) => x.ref === "my-team/core#2")?.startDate).toBe("2026-12-01");
    const puts = gl.state.labelPuts.length;
    const dated = await edit({ startDate: "2026-12-02", dueDate: "2026-12-09" });
    expect(dated.status).toBe(200);
    expect(writes.at(-1)).toEqual({
      id: "gid://gitlab/WorkItem/1002",
      change: { dates: { startDate: "2026-12-02", dueDate: "2026-12-09" } },
    });
    // Both dates went through the work item: no REST due date.
    expect(gl.state.labelPuts.length).toBe(puts);
    // Only the start cleared: the due date kept as GitLab has it.
    gl.state.issueFields[2] = { ...gl.state.issueFields[2], due_date: "2026-12-09" };
    expect((await edit({ startDate: null })).status).toBe(200);
    expect(writes.at(-1)?.change).toEqual({ dates: { startDate: null, dueDate: "2026-12-09" } });
    // Out of order, refused before anything is written: as sent, against GitLab's due date,
    // and a due date before GitLab's start date.
    const wrote = writes.length;
    const order = await edit({ startDate: "2026-12-10", dueDate: "2026-12-09" });
    expect(order.status).toBe(400);
    expect((await order.json()).message).toContain("start date is after the due date");
    expect((await edit({ startDate: "2026-12-10" })).status).toBe(400);
    planning.starts["my-team/core#2"] = "2026-12-05";
    expect((await edit({ dueDate: "2026-12-04" })).status).toBe(400);
    // GitLab's start date unreadable: a due date isn't written unchecked.
    planning.starts["my-team/core#2"] = "?";
    const unread = await edit({ dueDate: "2026-12-04" });
    expect(unread.status).toBe(502);
    expect((await unread.json()).message).toContain("couldn't be read");
    planning.starts["my-team/core#2"] = "2026-12-05";
    expect(writes.length).toBe(wrote);
    // GitLab busy: said as such (502, "answered 503"), so an approved draft is tried again.
    planning.busy = true;
    const busy = await edit({ startDate: "2026-12-06" });
    expect(busy.status).toBe(502);
    expect((await busy.json()).message).toContain("GitLab answered 503");
    planning.busy = false;
    expect(gl.state.labelPuts.length).toBe(puts);

    // Refused: not a priority label, someone outside the team, nothing to change, a ticket
    // not up for refinement, and a sign-in that can't write.
    expect((await edit({ priority: "bug" })).status).toBe(400);
    expect((await edit({ assignee: "mallory" })).status).toBe(400);
    expect((await edit({})).status).toBe(400);
    expect(
      (await as("jordan").send("PATCH", EDIT, { ref: "my-team/core#99", title: "x" })).status,
    ).toBe(400);
    const sam = await edit({ title: "x" }, "sam");
    expect(sam.status).toBe(403);
    expect((await sam.json()).message).not.toContain("Maintainers");

    // A new issue: in the next sprint, or the backlog once the team has a backlog label.
    const NEW = S.replace("/sessions?", "/sessions/refinement/issues?");
    const made = await as("jordan").send("POST", NEW, {
      project: "my-team/core",
      title: "Export to CSV",
      description: "## Why\nPeople ask.\n\n## Acceptance criteria\n\n- [ ] A CSV",
      priority: "Priority::1",
      estimateDays: 2,
      place: "next",
    });
    expect(made.status).toBe(200);
    expect(await made.json()).toMatchObject({
      ref: "my-team/core#41",
      proposed: true,
      warning: null,
    });
    expect(gl.state.issues.at(-1)).toMatchObject({
      path: "/api/v4/projects/my-team%2Fcore/issues",
      body: { title: "Export to CSV", labels: "Priority::1", milestone_id: 2 },
    });
    expect(gl.state.estimates.at(-1)).toContain("issues/41/time_estimate?duration=16h");
    const make = (body: Record<string, unknown>) =>
      as("jordan").send("POST", NEW, { project: "my-team/core", title: "T", ...body });
    expect((await make({ place: "backlog" })).status).toBe(400);
    expect((await make({ place: "next", project: "elsewhere/x" })).status).toBe(400);
    // More labels (#470), only ones the project has, with the priority.
    expect((await make({ place: "next", labels: ["made-up"] })).status).toBe(400);
    expect(
      (await make({ place: "next", priority: "Priority::1", labels: ["type::bug", "priority::1"] }))
        .status,
    ).toBe(200);
    expect(gl.state.issues.at(-1)?.body).toMatchObject({ labels: "Priority::1,type::bug" });
    // A label of the priority's scoped set would replace it: refused (#470 review).
    expect(
      (await make({ place: "next", priority: "Priority::2", labels: ["Priority::1"] })).status,
    ).toBe(400);
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { backlogLabel: "status::In Refinement" },
    });
    expect((await make({ place: "backlog" })).status).toBe(200);
    expect(gl.state.issues.at(-1)?.body).toEqual({
      title: "T",
      description: "",
      labels: "status::In Refinement",
    });

    // With a saved plan for the next sprint, its milestone's other open issues (one created
    // here, say) are still proposed, after the plan's (review).
    await store.savePlan(
      5,
      "gid://gitlab/Milestone/2",
      {
        goal: "",
        items: [{ ref: "my-team/core#3", assignees: [], startDate: null, dueDate: null }],
      },
      4,
    );
    const planned = (await (await as("sam").get(R)).json()) as {
      order: string;
      tickets: { ref: string; proposed: boolean }[];
    };
    expect(planned.order).toBe("plan");
    expect(planned.tickets.filter((t) => t.proposed).map((t) => t.ref)).toEqual([
      "my-team/core#3",
      "my-team/core#1",
      "my-team/core#2",
    ]);
    // From a token: drafted, nothing written.
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const before = gl.state.issues.length;
    const viaToken = await app.request(NEW, {
      method: "POST",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ project: "my-team/core", title: "From a bot", place: "backlog" }),
    });
    expect(viaToken.status).toBe(202);
    expect((await viaToken.json()).title).toBe(
      "Create an issue to refine in my-team/core: From a bot",
    );
    expect(gl.state.issues.length).toBe(before);
    // An edit's draft names the start date among what it changes (#355).
    const startDraft = await app.request(EDIT, {
      method: "PATCH",
      headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
      body: JSON.stringify({ ref: "my-team/core#2", startDate: "2026-12-03" }),
    });
    expect(startDraft.status).toBe(202);
    const drafted = await startDraft.json();
    expect(drafted).toMatchObject({
      title: "Edit my-team/core#2 from refinement: start date",
      preview: "Start: 2026-12-03",
    });
    // Approved, it's sent as the PATCH it was.
    const approved = await (
      await as("jordan").send("POST", `/api/v1/drafts/${drafted.id}/approve`)
    ).json();
    expect(approved.status).toBe("approved");
    expect(writes.at(-1)?.change).toEqual({
      dates: { startDate: "2026-12-03", dueDate: "2026-12-09" },
    });
  });

  it("carries out an agent's session decisions at once, drafted, or not at all, as the team chose (#128)", async () => {
    const { as, app, writes } = await setup();
    await patch(as, "jordan", { decisions: { "my-team/core#1": "close" } });
    const tok = (
      await (
        await as("jordan").send("POST", "/api/v1/tokens", { name: "bot", scopes: ["write:direct"] })
      ).json()
    ).token as string;
    const apply = () =>
      app.request(S.replace("/sessions?", "/sessions/apply?"), {
        method: "POST",
        headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" },
        body: "{}",
      });
    const mode = (m: string) =>
      as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
        agents: { writes: { gitlab_change: m } },
      });
    await mode("off");
    const off = await apply();
    expect(off.status).toBe(403);
    expect((await off.json()).error).toBe("agents_off");
    expect((await (await as("jordan").get("/api/v1/drafts")).json()).drafts).toEqual([]);
    await mode("draft");
    expect((await apply()).status).toBe(202);
    expect(writes).toEqual([]);
    await mode("direct");
    expect((await apply()).status).toBe(200);
    expect(writes.length).toBeGreaterThan(0);
  });

  it("runs the agenda, takes notes and decides; then carries the decisions out in GitLab", async () => {
    const { as, writes, milestones, clock } = await setup();
    const s = await (
      await patch(as, "jordan", {
        current: 0,
        notes: "Good sprint for the parser",
        decisions: {
          "my-team/core#1": "close",
          "my-team/core#2": "backlog",
          "my-team/core#3": "move",
        },
      })
    ).json();
    expect(s).toMatchObject({
      current: 0,
      itemStartedAt: "2026-11-23T09:00:00.000Z",
      notes: "Good sprint for the parser",
    });
    expect(Object.keys(s.decisions)).toHaveLength(3);
    // Only unfinished tickets, a real next milestone, and not this one.
    expect((await patch(as, "jordan", { decisions: { "other/x#1": "close" } })).status).toBe(400);
    expect((await patch(as, "jordan", { nextMilestone: "gid://gitlab/Milestone/1" })).status).toBe(
      400,
    );
    expect((await patch(as, "jordan", { nextMilestone: "gid://gitlab/Milestone/99" })).status).toBe(
      404,
    );
    // Only an open sprint, and not an earlier one (#471).
    milestones.push(
      {
        ...milestones[0],
        id: "gid://gitlab/Milestone/5",
        title: "Sprint 0",
        state: "closed",
        startDate: "2026-12-01",
        dueDate: "2026-12-12",
      } as never,
      {
        ...milestones[0],
        id: "gid://gitlab/Milestone/6",
        title: "Sprint 1",
        startDate: "2026-11-02",
        dueDate: "2026-11-13",
      } as never,
    );
    clock.t += 6 * 60_000;
    const closed = await patch(as, "jordan", { nextMilestone: "gid://gitlab/Milestone/5" });
    expect(closed.status).toBe(400);
    expect(((await closed.json()) as { message: string }).message).toContain("is closed");
    const earlier = await patch(as, "jordan", { nextMilestone: "gid://gitlab/Milestone/6" });
    expect(earlier.status).toBe(400);
    expect(((await earlier.json()) as { message: string }).message).toContain("ends before");
    expect((await patch(as, "jordan", { current: 9 })).status).toBe(400);

    expect((await as("sam").send("POST", S.replace("/sessions?", "/sessions/apply?"))).status).toBe(
      403,
    );
    const applied = await (
      await as("jordan").send("POST", S.replace("/sessions?", "/sessions/apply?"))
    ).json();
    expect(applied.results).toEqual([
      { ref: "my-team/core#1", ok: true, error: null },
      { ref: "my-team/core#2", ok: false, error: "GitLab refused it" },
      { ref: "my-team/core#3", ok: false, error: "Pick the milestone to move tickets to" },
    ]);
    expect(writes).toEqual([{ id: "gid://gitlab/WorkItem/1", change: { close: true } }]);
  });

  it("exports the summary into the milestone, keeping the rest of its description", async () => {
    const { as, planning } = await setup();
    await patch(as, "jordan", { notes: "First note", decisions: { "my-team/core#1": "close" } });
    const exported = await as("jordan").send("POST", S.replace("/sessions?", "/sessions/export?"));
    expect(exported.status).toBe(200);
    expect((await exported.json()).exportedAt).toBe("2026-11-23T09:00:00.000Z");
    expect(planning.description).toContain("Sprint notes by hand");
    expect(planning.description).toContain("Delivered **0 of 3** planned tickets");
    expect(planning.description).toContain("- my-team/core#1 Ticket 1: close");
    // Exporting again replaces the earlier export instead of adding another.
    await patch(as, "jordan", { notes: "Second note" });
    await as("jordan").send("POST", S.replace("/sessions?", "/sessions/export?"));
    expect(planning.description.match(/openrituals:session -->/g)).toHaveLength(2); // one block
    expect(planning.description).toContain("Second note");
    expect(planning.description).not.toContain("First note");
  });

  it("measures delivery against the committed plan when there is one", async () => {
    const { as, store } = await setup();
    const m = "gid://gitlab/Milestone/1";
    const saved = await store.savePlan(
      5,
      m,
      {
        goal: "",
        items: [
          { ref: "my-team/core#1", assignees: ["sam"], startDate: null, dueDate: null },
          { ref: "my-team/core#7", assignees: ["alex"], startDate: null, dueDate: null },
        ],
      },
      4,
    );
    await store.markPlanCommitted(5, m, 4, null, saved.version);
    const s = await (await as("sam").get(S)).json();
    // core#7 was planned but isn't in the milestone; core#2 and core#3 were added.
    expect(s.delivery).toMatchObject({
      basis: "plan",
      planned: 2,
      delivered: 0,
      dropped: 1,
      added: 2,
    });
  });

  it("schedules the session, judges the goal, and shows each ticket's outcome", async () => {
    const { as, store, planning } = await setup();
    const m = "gid://gitlab/Milestone/1";
    const saved = await store.savePlan(
      5,
      m,
      {
        goal: "Parser ready for review",
        items: [
          { ref: "my-team/core#1", assignees: ["sam"], startDate: null, dueDate: null },
          { ref: "my-team/core#2", assignees: ["sam"], startDate: null, dueDate: null },
        ],
      },
      4,
    );
    await store.markPlanCommitted(5, m, 4, null, saved.version);
    planning.closed = [2];
    expect((await patch(as, "sam", { goalOutcome: "met" })).status).toBe(403);
    const s = await (
      await patch(as, "jordan", {
        scheduledAt: "2026-12-08T13:30:00.000Z",
        goalOutcome: "partly",
        goalNote: "Reviewed, not merged",
      })
    ).json();
    expect(s).toMatchObject({
      scheduledAt: "2026-12-08T13:30:00.000Z",
      goal: "Parser ready for review",
      goalOutcome: "partly",
      goalNote: "Reviewed, not merged",
    });
    const byRef = Object.fromEntries(s.tickets.map((t: { ref: string }) => [t.ref, t])) as Record<
      string,
      { outcome: string; pastDue: boolean; spent: number }
    >;
    // core#1: open with 4 h logged, due 27 Nov (today is 23 Nov): partly, not yet past due.
    expect(byRef["my-team/core#1"]).toMatchObject({
      outcome: "partly",
      pastDue: false,
      spent: 4 * 3600,
    });
    expect(byRef["my-team/core#2"]).toMatchObject({ outcome: "done" });
    expect(byRef["my-team/core#3"]).toMatchObject({ outcome: "not_started" });
    expect(s.delivery).toMatchObject({ planned: 2, delivered: 1, plannedSpent: 4 * 3600 });
    expect((await patch(as, "jordan", { goalOutcome: "brilliant" })).status).toBe(400);
  });

  it("records each part of the sprint goal, with what's left (#480)", async () => {
    const { as, store } = await setup();
    const m = "gid://gitlab/Milestone/1";
    await store.savePlan(
      5,
      m,
      { goal: "Alerts reach chat", goalParts: ["Path A works", "Path B works"], items: [] },
      4,
    );
    const first = await (await as("sam").get(S)).json();
    expect(first.goalParts).toEqual([
      { text: "Path A works", outcome: null, left: "" },
      { text: "Path B works", outcome: null, left: "" },
    ]);
    // A lead's to record, for one of the plan's parts.
    const part = (body: object) => ({ goalPart: body });
    expect((await patch(as, "sam", part({ text: "Path A works", outcome: "met" }))).status).toBe(
      403,
    );
    expect((await patch(as, "jordan", part({ text: "Path C", outcome: "met" }))).status).toBe(400);
    await patch(as, "jordan", part({ text: "Path A works", outcome: "met" }));
    await patch(as, "jordan", part({ text: "Path B works", outcome: "partly" }));
    const s = await (
      await patch(as, "jordan", part({ text: "Path B works", left: "Retest on the deployment" }))
    ).json();
    expect(s.goalParts).toEqual([
      { text: "Path A works", outcome: "met", left: "" },
      { text: "Path B works", outcome: "partly", left: "Retest on the deployment" },
    ]);
  });

  it("reopens a done ticket the review sends back", async () => {
    const { as, writes, planning, milestones, clock } = await setup();
    planning.closed = [3];
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
    } as never);
    clock.t += 30_000; // past the refresh throttle, so the new milestone is seen
    await patch(as, "jordan", {
      nextMilestone: "gid://gitlab/Milestone/2",
      decisions: { "my-team/core#3": "move" },
    });
    // Closed in GitLab since it was chosen: nothing is moved there (#471).
    const next = milestones.find((x) => x.id === "gid://gitlab/Milestone/2") as { state: string };
    next.state = "closed";
    clock.t += 6 * 60_000;
    const refused = await as("jordan").send("POST", S.replace("/sessions?", "/sessions/apply?"));
    expect(refused.status).toBe(400);
    expect(writes).toEqual([]);
    next.state = "active";
    clock.t += 6 * 60_000;
    const applied = await (
      await as("jordan").send("POST", S.replace("/sessions?", "/sessions/apply?"))
    ).json();
    expect(applied.results).toEqual([{ ref: "my-team/core#3", ok: true, error: null }]);
    expect(writes).toEqual([
      {
        id: "gid://gitlab/WorkItem/3",
        change: { milestoneId: "gid://gitlab/Milestone/2", reopen: true },
      },
    ]);
    // Closing an already closed ticket isn't a decision.
    expect((await patch(as, "jordan", { decisions: { "my-team/core#3": "close" } })).status).toBe(
      400,
    );
  });

  it("puts Backlog back on a To Do ticket the review sends to the backlog (#631)", async () => {
    const { as, writes, planning } = await setup();
    planning.groupLabels = ["status::To Do", "status::Backlog"];
    planning.labels[3] = ["status::To Do"];
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { backlogLabel: "status::backlog" },
    });
    await patch(as, "jordan", { decisions: { "my-team/core#3": "backlog" } });
    await as("jordan").send("POST", S.replace("/sessions?", "/sessions/apply?"));
    expect(writes).toEqual([
      {
        id: "my-team/core#3",
        change: { labels: { add: ["status::Backlog"], remove: ["status::To Do"] } },
      },
      { id: "gid://gitlab/WorkItem/3", change: { milestoneId: null } },
    ]);
  });

  it("leaves a ticket closed after its decision alone, and shows the plan's goal", async () => {
    const { as, writes, planning, milestones, clock, store } = await setup();
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/2",
      title: "Sprint 3",
    } as never);
    clock.t += 30_000;
    // Decided while open; then Sam finishes it in GitLab before the decisions are carried out.
    await patch(as, "jordan", {
      nextMilestone: "gid://gitlab/Milestone/2",
      decisions: { "my-team/core#1": "move" },
    });
    planning.closed = [1];
    const applied = await (
      await as("jordan").send("POST", S.replace("/sessions?", "/sessions/apply?"))
    ).json();
    expect(applied.results).toEqual([]);
    expect(writes).toEqual([]);
    // With no plan goal, the milestone's own goal (#309); none written there either: none.
    expect((await (await as("sam").get(S)).json()).goal).toBeNull();
    // A plan's goal is the sprint goal whether it's committed or not (#309).
    await store.savePlan(5, "gid://gitlab/Milestone/1", { goal: "Draft goal", items: [] }, 4);
    expect((await (await as("sam").get(S)).json()).goal).toBe("Draft goal");
  });

  it("dates 'past due' in the team's time zone", async () => {
    const { as, planning } = await setup();
    // core#1 is due 27 Nov; closed 28 Nov 10:00 UTC, which is 28 Nov in Singapore and London.
    planning.closed = [1];
    const at = async (tz: string) =>
      (await (await as("sam").get(`${S}&timeZone=${encodeURIComponent(tz)}`)).json()).tickets.find(
        (t: { ref: string }) => t.ref === "my-team/core#1",
      ).pastDue;
    expect(await at("Asia/Singapore")).toBe(true);
    // 10:00 UTC on 28 Nov is still 27 Nov in Pago Pago (UTC-11): on time.
    expect(await at("Pacific/Pago_Pago")).toBe(false);
    expect((await as("sam").get(`${S}&timeZone=Mars%2FOlympus`)).status).toBe(400);
  });

  it("calls nothing past due where the due date is the day it was finished (#533)", async () => {
    const { as, planning } = await setup();
    planning.closed = [1];
    const set = await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      planning: { dueDateMeans: "finished" },
    });
    expect(set.status).toBe(200);
    const s = await (await as("sam").get(S)).json();
    expect(s.tickets.length).toBeGreaterThan(0);
    expect(s.tickets.some((t: { pastDue: boolean }) => t.pastDue)).toBe(false);
  });

  it("keeps both leads' decisions when they decide at the same time", async () => {
    const { as } = await setup();
    await Promise.all([
      patch(as, "jordan", { decisions: { "my-team/core#1": "close" } }),
      patch(as, "jordan", { decisions: { "my-team/core#3": "backlog" } }),
    ]);
    const s = await (await as("sam").get(S)).json();
    expect(s.decisions).toEqual({ "my-team/core#1": "close", "my-team/core#3": "backlog" });
  });

  it("freezes what was planned when decisions are carried out, and keeps the decisions", async () => {
    const { as, store } = await setup();
    await patch(as, "jordan", { decisions: { "my-team/core#1": "close" } });
    await as("jordan").send("POST", S.replace("/sessions?", "/sessions/apply?"));
    const saved = await store.getSession(5, "gid://gitlab/Milestone/1");
    expect(saved?.plannedRefs).toEqual(["my-team/core#1", "my-team/core#2", "my-team/core#3"]);
    expect((await (await as("sam").get(S)).json()).decisions).toEqual({
      "my-team/core#1": "close",
    });
  });

  it("stops the timer when the agenda changes without saying which item runs", async () => {
    const { as } = await setup();
    await patch(as, "jordan", { current: 4 });
    const s = await (
      await patch(as, "jordan", { agenda: [{ id: "a", title: "Only item", minutes: 5 }] })
    ).json();
    expect(s).toMatchObject({ current: -1, itemStartedAt: null });
  });
});

describe("push reminders", () => {
  const P = "/api/v1/push/subscriptions?group=my-team";
  const sub = (endpoint: string, standupTime = "09:00", timeZone = "Europe/London") => ({
    subscription: { endpoint, keys: { p256dh: "BKEY", auth: "AUTH" } },
    standupTime,
    timeZone,
  });

  it("pushes notifications to browsers that take them, and only those (#173)", async () => {
    const { as, pushed } = await setup();
    const day = "2026-11-23";
    // Alex: notifications only; Jordan: a reminder only.
    const alexSub = await as("alex").send("POST", P, {
      ...sub("https://push.example.com/send/alex"),
      standupTime: null,
      activity: true,
    });
    expect(alexSub.status).toBe(200);
    expect((await alexSub.json()).subscribed).toMatchObject({ standupTime: null, activity: true });
    await as("jordan").send("POST", P, sub("https://push.example.com/send/jordan"));
    // Neither: refused (unsubscribe instead).
    expect(
      (
        await as("sam").send("POST", P, {
          ...sub("https://push.example.com/send/sam"),
          standupTime: null,
        })
      ).status,
    ).toBe(400);
    await as("sam").send("PUT", `/api/v1/standups/mine?group=my-team&date=${day}`, {
      done: "Parser",
      next: "Tests",
      blockers: "Review from @alex and @jordan",
      rag: "amber",
    });
    // Pushes go out in the background, after the post is answered.
    await new Promise((r) => setTimeout(r, 20));
    expect(pushed).toEqual([
      {
        endpoint: "https://push.example.com/send/alex",
        payload: expect.objectContaining({
          title: "Sam",
          body: "Mentioned you in Sam's update",
          url: `/rituals/standup/update?group=my-team&person=sam&date=${day}`,
        }),
      },
    ]);
  });

  it("subscribes a browser to the team's standup reminder, and unsubscribes it", async () => {
    const { as } = await setup();
    const ep = "https://push.example.com/send/sam-1";
    const res = await as("sam").send("POST", P, sub(ep));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      available: true,
      subscribed: { standupTime: "09:00", timeZone: "Europe/London" },
    });
    const status = await (
      await as("sam").get(`/api/v1/push?group=my-team&endpoint=${encodeURIComponent(ep)}`)
    ).json();
    expect(status.subscribed).toMatchObject({ standupTime: "09:00" });
    expect((await as("sam").send("POST", P, sub(ep, "25:00"))).status).toBe(400);
    expect((await as("sam").send("POST", P, sub(ep, "09:00", "Mars/Olympus"))).status).toBe(400);
    expect((await as("sam").send("POST", P, sub("http://insecure.example/x"))).status).toBe(400);
    // Endpoints the API would post to: never local or private addresses.
    for (const bad of ["https://127.0.0.1/x", "https://localhost/x", "https://[::1]/x"]) {
      expect((await as("sam").send("POST", P, sub(bad))).status).toBe(400);
    }
    await as("sam").send("DELETE", P, { endpoint: ep });
    const after = await (
      await as("sam").get(`/api/v1/push?group=my-team&endpoint=${encodeURIComponent(ep)}`)
    ).json();
    expect(after.subscribed).toBeNull();
  });

  it("reminds once a day after the chosen time, unless posted or off, and drops dead endpoints", async () => {
    const { as, store, pushed, pushSender } = await setup();
    await as("sam").send("POST", P, sub("https://push.example.com/send/sam"));
    await as("alex").send("POST", P, sub("https://push.example.com/send/alex"));
    await as("jordan").send("POST", P, sub("https://push.example.com/send/jordan"));
    // Sam's old browser no longer exists; the push service says so when sent to.
    await as("sam").send("POST", P, sub("https://push.example.com/gone/sam-old"));
    // Alex is on leave today; Jordan already posted.
    await as("alex").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(2),
      startDate: "2026-11-23",
      endDate: "2026-11-23",
    });
    await as("jordan").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: "Work",
      next: "More work",
      rag: "green",
    });

    // 08:30 in London: not yet.
    expect(await remindStandups(store, pushSender, new Date("2026-11-23T08:30:00Z"))).toBe(0);
    // 09:05: Sam only.
    expect(await remindStandups(store, pushSender, new Date("2026-11-23T09:05:00Z"))).toBe(1);
    expect(pushed).toEqual([
      {
        endpoint: "https://push.example.com/send/sam",
        payload: expect.objectContaining({ title: "Standup due", url: "/today?group=my-team" }),
      },
    ]);
    // Not again the same day.
    expect(await remindStandups(store, pushSender, new Date("2026-11-23T11:00:00Z"))).toBe(0);
    // The dead endpoint was dropped.
    expect((await store.allPush()).map((x) => x.endpoint)).not.toContain(
      "https://push.example.com/gone/sam-old",
    );
  });

  it("reminds only on someone's standup days (#133)", async () => {
    const { as, store, pushSender } = await setup();
    await as("sam").send("POST", P, sub("https://push.example.com/send/sam"));
    // Mon 23 Nov: Sam says he doesn't post standups.
    expect(
      (
        await as("sam").send("PUT", "/api/v1/standups/days?group=my-team", {
          days: Array(7).fill(false),
        })
      ).status,
    ).toBe(200);
    expect(await remindStandups(store, pushSender, new Date("2026-11-23T09:05:00Z"))).toBe(0);
  });

  it("forgets a browser's reminders in every team on sign-out", async () => {
    const { as, store } = await setup();
    const ep = "https://push.example.com/send/sam-shared";
    await as("sam").send("POST", P, sub(ep));
    await as("jordan").send("POST", P, sub(ep)); // the next person on the same device
    expect((await as("sam").send("POST", "/api/v1/push/forget", { endpoint: ep })).status).toBe(
      204,
    );
    expect((await store.allPush()).map((x) => x.gitlabUserId)).toEqual([4]);
  });

  it("claims each reminder once, gives it back when sending fails, drops people who left", async () => {
    const { as, store, pushed, pushSender } = await setup();
    await as("sam").send("POST", P, sub("https://push.example.com/send/sam"));
    await as("alex").send("POST", P, sub("https://push.example.com/send/alex"));
    const at = new Date("2026-11-23T09:05:00Z");
    let fail = true;
    const flaky = {
      ...pushSender,
      send: async (x: { endpoint: string }, payload: { title: string; url: string }) => {
        if (fail && x.endpoint.endsWith("/alex")) throw new Error("push service down");
        return pushSender.send(x, payload);
      },
    };
    // Two runs at once (or two replicas): Sam is reminded once; Alex's send fails.
    const runs = await Promise.all([
      remindStandups(store, flaky, at),
      remindStandups(store, flaky, at),
    ]);
    expect(runs.reduce((a, b) => a + b, 0)).toBe(1);
    expect(pushed.map((x) => x.endpoint)).toEqual(["https://push.example.com/send/sam"]);
    // Alex's claim was given back, so the next run tries again.
    fail = false;
    expect(await remindStandups(store, flaky, new Date("2026-11-23T09:06:00Z"))).toBe(1);
    // Someone who left the team (or is signed out everywhere) is dropped, not reminded.
    await as("sam").send("POST", P, sub("https://push.example.com/send/sam", "10:00"));
    const left = async (x: { gitlabUserId: number }) =>
      (x.gitlabUserId === 3 ? "gone" : "member") as "gone" | "member";
    expect(await remindStandups(store, pushSender, new Date("2026-11-23T10:01:00Z"), left)).toBe(0);
    expect((await store.allPush()).map((x) => x.gitlabUserId)).toEqual([2]);
    // A stakeholder (#298) isn't reminded, and keeps the subscription.
    await as("sam").send("POST", P, sub("https://push.example.com/send/sam", "10:00"));
    const stakeholder = async (x: { gitlabUserId: number }) =>
      (x.gitlabUserId === 3 ? "skip" : "member") as "skip" | "member";
    const before = pushed.length;
    await remindStandups(store, pushSender, new Date("2026-11-24T10:01:00Z"), stakeholder);
    expect(pushed.slice(before).map((x) => x.endpoint)).not.toContain(
      "https://push.example.com/send/sam",
    );
    expect((await store.allPush()).map((x) => x.gitlabUserId).sort()).toEqual([2, 3]);
  });

  it("only accepts public https push endpoints", () => {
    expect(pushEndpointProblem("https://fcm.googleapis.com/fcm/send/abc")).toBeNull();
    expect(pushEndpointProblem("http://push.example.com/x")).toMatch(/https/);
    expect(pushEndpointProblem("https://10.0.0.5/x")).toMatch(/private/);
    expect(pushEndpointProblem("https://[::ffff:127.0.0.1]/x")).toMatch(/private/);
    expect(pushEndpointProblem("https://api.localhost/x")).toMatch(/local/);
    expect(pushEndpointProblem("not a url")).toMatch(/URL/);
  });
});

describe("time-off types API (#95)", () => {
  const TYPES = "/api/v1/availability/time-off-types?group=my-team";
  const legacy = LEGACY_TIME_OFF_TYPES.map(({ id, name, mark, colour, pattern }) => ({
    id,
    name,
    mark,
    colour,
    pattern,
  }));

  it("lists the team's types for everyone, editable only by leads", async () => {
    const { as } = await setup();
    const sam = await (await as("sam").get(TYPES)).json();
    expect(sam).toEqual({ types: legacy, editable: false });
    expect((await (await as("jordan").get(TYPES)).json()).editable).toBe(true);
    const availability = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(availability.types).toEqual(legacy);
  });

  it("lets leads rename, restyle, add and remove types; ids come from names", async () => {
    const { as } = await setup();
    const denied = await as("sam").send("PUT", TYPES, { types: legacy });
    expect(denied.status).toBe(403);

    const res = await as("jordan").send("PUT", TYPES, {
      types: [
        { ...legacy[0], name: "Annual leave", colour: "blue", pattern: "outline" },
        { name: "Sick leave", mark: "S", colour: "rose", pattern: "solid" },
        { name: "Sick Leave 2!", mark: "S2", colour: "rose", pattern: "hatched" },
      ],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.types.map((t: { id: string; name: string }) => [t.id, t.name])).toEqual([
      ["leave", "Annual leave"],
      ["sick-leave", "Sick leave"],
      ["sick-leave-2", "Sick Leave 2!"],
    ]);
    expect(body.types[0]).toMatchObject({ colour: "blue", pattern: "outline" });
  });

  it("refuses removing a type time off uses, until that time off has somewhere to go", async () => {
    const { as } = await setup();
    const add = await as("sam").send(
      "POST",
      "/api/v1/availability/time-off?group=my-team",
      exam(3),
    );
    expect(add.status).toBe(201);
    const withoutExam = legacy.filter((t) => t.id !== "exam");

    const refused = await as("jordan").send("PUT", TYPES, { types: withoutExam });
    expect(refused.status).toBe(409);
    expect((await refused.json()).message).toContain("Exam (1)");
    expect((await (await as("jordan").get(TYPES)).json()).types).toHaveLength(6);

    const moved = await as("jordan").send("PUT", TYPES, {
      types: withoutExam,
      reassign: { exam: "study" },
    });
    expect(moved.status).toBe(200);
    const list = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(list.timeOff.map((t: { kind: string }) => t.kind)).toEqual(["study"]);
  });

  it("refuses time off of a type the team doesn't have", async () => {
    const { as } = await setup();
    const res = await as("sam").send("POST", "/api/v1/availability/time-off?group=my-team", {
      ...exam(3),
      kind: "sabbatical",
    });
    expect(res.status).toBe(400);
    expect((await res.json()).message).toContain("sabbatical");
  });

  it("refuses duplicate names, unknown colours and an empty list", async () => {
    const { as } = await setup();
    for (const types of [
      [legacy[0], { ...legacy[1], name: "LEAVE" }],
      [{ ...legacy[0], colour: "neon" }],
      [],
    ]) {
      expect((await as("jordan").send("PUT", TYPES, { types })).status).toBe(400);
    }
  });

  it("lets a subgroup's lead who can't see the organisation edit only the subgroup's own types", async () => {
    const { as, gl, clock } = await setup();
    const other = "/api/v1/availability/time-off-types?group=my-team%2Fother";
    gl.state.parentHidden = true;
    // Not linked to my-team yet: the types are the subgroup's own.
    expect((await (await as("jordan").get(other)).json()).editable).toBe(true);
    // Someone who can see my-team opens it: from now on it shares the organisation's types.
    gl.state.parentHidden = false;
    clock.t += 120_000;
    await as("jordan").get(
      "/api/v1/availability?group=my-team%2Fother&from=2026-11-16&to=2026-11-29",
    );
    gl.state.parentHidden = true;
    clock.t += 120_000;
    expect((await (await as("jordan").get(other)).json()).editable).toBe(false);
    expect((await as("jordan").send("PUT", other, { types: legacy })).status).toBe(403);
  });

  it("never gives a new type the id of one being removed", async () => {
    const { as } = await setup();
    await as("sam").send("POST", "/api/v1/availability/time-off?group=my-team", exam(3));
    const res = await as("jordan").send("PUT", TYPES, {
      types: [
        ...legacy.filter((x) => x.id !== "exam"),
        { name: "Exam", mark: "X", colour: "teal", pattern: "solid" },
      ],
      reassign: { exam: "study" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).types.at(-1).id).toBe("exam-2");
    const list = await (await as("sam").get(`/api/v1/availability?${RANGE}`)).json();
    expect(list.timeOff.map((x: { kind: string }) => x.kind)).toEqual(["study"]);
  });

  it("refuses two types with the same mark", async () => {
    const { as } = await setup();
    const res = await as("jordan").send("PUT", TYPES, {
      types: [...legacy, { name: "Sick leave", mark: "S", colour: "rose", pattern: "solid" }],
    });
    expect(res.status).toBe(400);
  });
});

describe("the next sprint in a session (#305)", () => {
  it("is the one Refinement uses: after this one, the team's own", async () => {
    const { as, milestones } = await setup();
    // Sprint 1 ended before Sprint 2: its session's next sprint is Sprint 2.
    milestones.push({
      ...milestones[0],
      id: "gid://gitlab/Milestone/0",
      title: "Sprint 1",
      state: "closed",
      startDate: "2026-11-02",
      dueDate: "2026-11-13",
    } as never);
    const s1 = await (
      await as("jordan").get(
        "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F0",
      )
    ).json();
    expect(s1.upcoming).toEqual({ id: "gid://gitlab/Milestone/1", title: "Sprint 2" });
    // The last sprint has none yet.
    const s2 = await (
      await as("jordan").get(
        "/api/v1/sessions?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1",
      )
    ).json();
    expect(s2.upcoming).toBeNull();
  });
});

describe("What's new (#511)", () => {
  it("shows the newest entries to someone new, then only unseen ones, on every device", async () => {
    const { as } = await setup();
    const list = async (who: Who) => await (await as(who).get("/api/v1/whats-new")).json();
    const first = await list("sam");
    expect(first.entries.map((e: { id: string }) => e.id)).toEqual(WHATS_NEW.map((e) => e.id));
    expect(first.unseen).toBeGreaterThan(0);
    const all = first.entries.map((e: { id: string }) => e.id);

    // Got it marks every entry: seen for Sam only, and again changes nothing.
    const mark = (ids: string[]) => as("sam").send("POST", "/api/v1/whats-new/seen", { ids });
    expect((await (await mark(all)).json()).unseen).toBe(0);
    expect((await mark(all)).status).toBe(200);
    expect((await list("sam")).unseen).toBe(0);
    expect((await list("alex")).unseen).toBe(first.unseen);
    // An unknown id alone is refused.
    expect((await mark(["nope"])).status).toBe(400);
  });
});

describe("attachments (#506)", () => {
  const upload = async (
    app: Awaited<ReturnType<typeof setup>>["app"],
    who: Who,
    name: string,
    bytes: number | string = "hello",
    { length = true } = {},
  ) => {
    const form = new FormData();
    const body = typeof bytes === "string" ? bytes : new Uint8Array(bytes);
    form.append("file", new File([body], name));
    // As a browser sends it: encoded, with its length.
    const encoded = new Response(form);
    const raw = new Uint8Array(await encoded.arrayBuffer());
    return app.request("/api/v1/attachments?group=my-team", {
      method: "POST",
      headers: {
        cookie: `or_session=sid-${who}`,
        "content-type": encoded.headers.get("content-type") as string,
        ...(length && { "content-length": String(raw.byteLength) }),
      },
      body: raw,
    });
  };

  it("is off without storage, and says so", async () => {
    const { app, as } = await setup();
    const status = await (await as("sam").get("/api/v1/attachments?group=my-team")).json();
    expect(status).toMatchObject({ available: false, storage: false });
    expect((await upload(app, "sam", "a.png")).status).toBe(503);
    // Without a stated length, nothing is read (#515 review).
    expect((await upload(app, "sam", "a.png", "x", { length: false })).status).toBe(411);
  });

  it("uploads within the team's limits, serves files to the team only, and deletes them", async () => {
    const objects = new MemoryObjectStore();
    const { app, as } = await setup({ objects });
    const status = await (await as("sam").get("/api/v1/attachments?group=my-team")).json();
    expect(status).toMatchObject({
      available: true,
      limits: { maxFileMb: 10, maxPerItem: 5, personMb: 200, teamMb: 2048, keepDays: 180 },
    });

    // An image shows inline; a log downloads; the Markdown links each.
    const img = await (await upload(app, "sam", "../shot.PNG", "png-bytes")).json();
    expect(img).toMatchObject({ name: "shot.png", size: 9, attached: false });
    expect(img.markdown).toBe(`![shot.png](/api/v1/attachments/${img.id}/shot.png)`);
    const log = await (await upload(app, "sam", "run.log", "line")).json();
    expect(log.markdown).toBe(`[run.log (4 B)](/api/v1/attachments/${log.id}/run.log)`);
    const shot = await as("alex").get(img.url);
    expect(shot.status).toBe(200);
    expect(shot.headers.get("content-type")).toBe("image/png");
    expect(shot.headers.get("content-disposition")).toMatch(/^inline/);
    expect(shot.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await shot.text()).toBe("png-bytes");
    const file = await as("alex").get(log.url);
    expect(file.headers.get("content-type")).toBe("application/octet-stream");
    expect(file.headers.get("content-disposition")).toMatch(/^attachment/);
    // Not for someone outside the team.
    expect((await as("outsider").get(img.url)).status).toBe(403);

    // Refused: a kind the team doesn't take, SVG and HTML, and too large.
    for (const name of ["x.exe", "x.svg", "x.html"]) {
      expect((await upload(app, "sam", name)).status).toBe(400);
    }
    expect((await upload(app, "sam", "big.pdf", 11 * 1024 * 1024)).status).toBe(413);
    // A team's own lower limits and kinds.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      attachments: { maxFileMb: 1, kinds: ["pdf"], personMb: 1 },
    });
    expect((await upload(app, "sam", "a.png")).status).toBe(400);
    expect((await upload(app, "sam", "b.pdf", 2 * 1024 * 1024)).status).toBe(413);
    expect((await upload(app, "sam", "c.pdf", 900 * 1024)).status).toBe(201);
    const full = await upload(app, "sam", "d.pdf", 200 * 1024);
    expect(full.status).toBe(400);
    expect((await full.json()).message).toMatch(/Your files in this team would pass 1 MB/);

    // Space, for leads by person.
    expect((await as("sam").get("/api/v1/attachments/usage?group=my-team")).status).toBe(403);
    const usage = await (await as("jordan").get("/api/v1/attachments/usage?group=my-team")).json();
    expect(usage.people).toEqual([
      { gitlabUserId: 3, name: "Sam", bytes: 900 * 1024 + 13, files: 3 },
    ]);

    // Deleting: not someone else's; your own, or any for a lead.
    const del = (who: Who, id: string) =>
      as(who).send("DELETE", `/api/v1/attachments/${id}?group=my-team`);
    expect((await del("alex", img.id)).status).toBe(403);
    expect((await del("sam", img.id)).status).toBe(204);
    expect((await del("jordan", log.id)).status).toBe(204);
    expect((await as("alex").get(img.url)).status).toBe(404);
    expect(objects.objects.size).toBe(1);
  });

  it("refuses more files in one message than the team allows", async () => {
    const objects = new MemoryObjectStore();
    const { app, as } = await setup({ objects });
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      attachments: { maxPerItem: 2 },
    });
    const links: string[] = [];
    for (const n of [1, 2, 3])
      links.push((await (await upload(app, "sam", `${n}.txt`)).json()).markdown);
    const post = (text: string) =>
      as("sam").send("POST", "/api/v1/team-conversation/messages?group=my-team", { text });
    const three = await post(links.join("\n"));
    expect(three.status).toBe(400);
    expect((await three.json()).message).toBe("At most 2 files in one update, reply or message");
    expect((await post(links.slice(0, 2).join("\n"))).status).toBe(201);
    // Slashes escaped in the JSON count the same (#515 review).
    const escaped = await app.request("/api/v1/team-conversation/messages?group=my-team", {
      method: "POST",
      headers: { cookie: "or_session=sid-sam", "content-type": "application/json" },
      body: JSON.stringify({ text: links.join("\n") }).replaceAll("/", "\\/"),
    });
    expect(escaped.status).toBe(400);
    // Another site's links aren't the team's files, so they don't count.
    const outside = links.map((l) => l.replace("](/api", "](https://elsewhere.example/api"));
    expect((await post(outside.join("\n"))).status).toBe(201);

    // An edit counts the whole update, fields left as they were included.
    const T = "/api/v1/standups/mine/text?group=my-team&date=2026-11-23";
    await as("sam").send("PUT", "/api/v1/standups/mine?group=my-team&date=2026-11-23", {
      done: links.slice(0, 2).join(" "),
      next: "Tests",
      rag: "green",
    });
    const third = await as("sam").send("PATCH", T, { notes: links[2] });
    expect(third.status).toBe(400);
    expect((await as("sam").send("PATCH", T, { done: "Parser", notes: links[2] })).status).toBe(
      200,
    );

    // An import: the limit is per item, not for the whole import.
    const item = (date: string, done: string) => ({
      person: "sam",
      date,
      done,
      next: "More",
      rag: "green",
    });
    const imp = (standups: unknown[]) =>
      as("jordan").send("POST", "/api/v1/standups/import?group=my-team", {
        standups,
        dryRun: true,
      });
    const ok = await imp([
      item("2026-11-16", links.slice(0, 2).join(" ")),
      item("2026-11-17", links[2] as string),
    ]);
    expect(ok.status).toBe(200);
    const crowded = await imp([item("2026-11-16", links.join(" "))]);
    expect(crowded.status).toBe(400);
    expect((await crowded.json()).message).toContain("sam's update for 2026-11-16");
  });

  it("keeps files linked from someone's notes to present", async () => {
    const objects = new MemoryObjectStore();
    const { app, as, store } = await setup({ objects });
    const file = await (await upload(app, "sam", "demo.png")).json();
    const N =
      "/api/v1/sessions/review/notes?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F1";
    expect((await as("sam").send("POST", N, { text: `Demo ${file.markdown}` })).status).toBe(200);
    const linked = async () => (await store.liveAttachments([file.id]))[0]?.linked;
    expect(await linked()).toBe(true);
    await as("sam").send("POST", N, { text: "Demo" });
    expect(await linked()).toBe(false);
  });

  it("keeps files an item links, removes the rest, and expires old ones", async () => {
    const objects = new MemoryObjectStore();
    const { app, as, store } = await setup({ objects });
    const used = await (await upload(app, "sam", "used.png")).json();
    const unused = await (await upload(app, "sam", "unused.png")).json();
    const posted = await (
      await as("sam").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
        text: `Look ${used.markdown}`,
      })
    ).json();
    // The API's own clock (setup's), so retention and these checks agree (#515 review).
    const start = Date.parse("2026-11-23T09:00:00Z");
    const at = (ms: number) => new Date(start + ms);
    // Linked: attached; not linked, but not a day old: kept.
    expect(await sweepAttachments(store, objects, at(1000))).toBe(0);
    expect((await store.attachment(used.id))?.attachedAt).not.toBeNull();
    // A day on: the unused one goes.
    expect(await sweepAttachments(store, objects, at(PENDING_MS + 1000))).toBe(1);
    expect(await store.attachment(unused.id)).toBeNull();
    expect(objects.objects.size).toBe(1);
    // Its message deleted: removed after the grace period, not at once.
    expect(
      (
        await as("sam").send(
          "DELETE",
          `/api/v1/team-conversation/messages/${posted.id}?group=my-team`,
        )
      ).status,
    ).toBe(204);
    expect(await sweepAttachments(store, objects, at(PENDING_MS + 2000))).toBe(0);
    expect(await sweepAttachments(store, objects, at(PENDING_MS + 2000 + UNLINKED_MS))).toBe(1);
    expect(objects.objects.size).toBe(0);

    // Past the team's retention: the bytes go, and its link says so.
    await as("jordan").send("PATCH", "/api/v1/team-settings?group=my-team", {
      attachments: { keepDays: 1 },
    });
    const old = await (await upload(app, "sam", "old.png")).json();
    await as("sam").send("POST", "/api/v1/team-conversation/messages?group=my-team", {
      text: old.markdown,
    });
    expect(await sweepAttachments(store, objects, at(2 * PENDING_MS + 1000))).toBe(1);
    const gone = await as("alex").get(old.url);
    expect(gone.status).toBe(410);
    expect(objects.objects.size).toBe(0);
  });
});
