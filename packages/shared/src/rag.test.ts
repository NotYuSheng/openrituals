import { describe, expect, it } from "vitest";
import type { TeamMember, TimeOff } from "./availability.js";
import { DEFAULT_PREP_ITEMS } from "./prep.js";
import {
  DEFAULT_RAG,
  DEFAULT_TEAM_SETTINGS,
  doesTheWork,
  RagSettingsSchema,
  readTeamSettings,
  sprintHealth,
  type TeamSettings,
  worst,
} from "./rag.js";
import type { SprintItem } from "./sprints.js";
import { standupDaysFor } from "./standup.js";
import { DEFAULT_STATUS_LABELS, type StatusLabels } from "./status.js";

const H = 3600;
const D = 8 * H; // a day of estimate
const person = (id: number, username: string): TeamMember => ({
  gitlabUserId: id,
  username,
  name: username[0]?.toUpperCase() + username.slice(1),
  avatarUrl: null,
  lead: false,
  pattern: [1, 1, 1, 1, 1, 0, 0],
  patternSet: false,
});
const who = (username: string) => ({ username, name: username, avatarUrl: null });
let iid = 0;
const ticket = (over: Partial<SprintItem> = {}): SprintItem => {
  iid++;
  return {
    ref: `my-team/core#${iid}`,
    iid,
    projectPath: "my-team/core",
    title: `Ticket ${iid}`,
    type: "Issue",
    state: "open",
    webUrl: "",
    assignees: [who("sam")],
    labels: [],
    startDate: null,
    dueDate: null,
    timeEstimate: 0,
    timeSpent: 0,
    closedAt: null,
    ...over,
  };
};
const leave = (gitlabUserId: number, startDate: string, endDate: string): TimeOff => ({
  id: `${gitlabUserId}-${startDate}`,
  gitlabUserId,
  kind: "leave",
  startDate,
  endDate,
  portion: "full",
  reachable: false,
  note: "",
  createdBy: gitlabUserId,
  updatedAt: "2026-11-01T00:00:00Z",
});

// Mon 16 – Fri 27 Nov 2026; today is Mon 23rd, so 5 working days are left.
const milestone = {
  id: "gid://gitlab/Milestone/1",
  title: "Sprint 2",
  state: "active" as const,
  startDate: "2026-11-16",
  dueDate: "2026-11-27",
  webUrl: null,
};
const people = [person(2, "alex"), person(3, "sam")];
const health = (
  items: SprintItem[],
  opts: {
    timeOff?: TimeOff[];
    settings?: Partial<typeof DEFAULT_RAG>;
    statusLabels?: Partial<StatusLabels>;
    today?: string;
    now?: string;
    dueDateMeans?: "plan" | "finished";
  } = {},
) =>
  sprintHealth(
    {
      sprint: { milestone, items },
      people,
      timeOff: opts.timeOff ?? [],
      holidays: new Set(),
      today: opts.today ?? "2026-11-23",
      now: opts.now ?? "2026-11-23T12:00:00Z",
    },
    {
      // Off unless a test is about it (#532): most tickets here are unestimated on purpose.
      rag: RagSettingsSchema.parse({
        ...DEFAULT_RAG,
        amberUnestimatedHours: null,
        ...opts.settings,
      }),
      statusLabels: { ...DEFAULT_STATUS_LABELS, ...opts.statusLabels },
      ...(opts.dueDateMeans && {
        planning: { ...DEFAULT_TEAM_SETTINGS.planning, dueDateMeans: opts.dueDateMeans },
      }),
    } as TeamSettings,
  );
const sam = (h: ReturnType<typeof health>) => h.people.find((p) => p.username === "sam");

describe("where the due date means finished (#533)", () => {
  // Due yesterday, 3 days left of it; the sprint has 5 working days left.
  const late = () => ticket({ dueDate: "2026-11-20", timeEstimate: 3 * D });
  it("calls nothing overdue, and fits the work into the sprint, not before the date", () => {
    expect(health([late()]).tickets[0]?.reasons.map((r) => r.rule)).toEqual(["overdue"]);
    expect(health([late()], { dueDateMeans: "finished" }).tickets).toEqual([]);
    const big = { ...late(), timeEstimate: 6 * D };
    const h = health([big], { dueDateMeans: "finished" });
    expect(h.tickets[0]?.reasons.map((r) => r.rule)).toEqual(["unfit"]);
  });
  it("is a plan unless the team says", () => {
    expect(DEFAULT_TEAM_SETTINGS.planning.dueDateMeans).toBe("plan");
  });
});

describe("unestimated tickets (#532)", () => {
  const on = { settings: { amberUnestimatedHours: 4 } };
  it("are amber once older than the team's grace, not before", () => {
    const fresh = ticket({ createdAt: "2026-11-23T09:00:00Z" });
    const old = ticket({ createdAt: "2026-11-23T07:59:00Z" });
    const h = health([fresh, old], on);
    expect(h.tickets.map((t) => [t.ref, t.reasons.map((r) => r.rule)])).toEqual([
      [old.ref, ["unestimated"]],
    ]);
    expect(h.tickets[0]?.fix).toBe("Estimate it: /estimate in GitLab, e.g. /estimate 1d");
    const reason = sam(h)?.reasons.find((r) => r.rule === "unestimated");
    expect(reason).toMatchObject({ level: "amber", message: "1 ticket with no estimate" });
    expect(reason?.refs).toEqual([old.ref]);
    expect(h.team.reasons.map((r) => r.rule)).toEqual(["unestimated"]);
  });

  it("never flags estimated or closed tickets, nor one read before creation times were kept", () => {
    const h = health(
      [
        ticket({ timeEstimate: D, createdAt: "2026-11-01T00:00:00Z" }),
        ticket({ state: "closed", createdAt: "2026-11-01T00:00:00Z" }),
        ticket({}),
      ],
      on,
    );
    expect(h.tickets).toHaveLength(0);
  });

  it("flags at once with 0, and never when the team turns it off", () => {
    const now = ticket({ createdAt: "2026-11-23T12:00:00Z" });
    expect(health([now], { settings: { amberUnestimatedHours: 0 } }).tickets).toHaveLength(1);
    expect(health([now], { settings: { amberUnestimatedHours: null } }).tickets).toHaveLength(0);
  });

  it("is on by default, after 4 hours", () => {
    expect(DEFAULT_RAG.amberUnestimatedHours).toBe(4);
  });
});

describe("sprintHealth", () => {
  it("is green when nothing is past due and estimates fit the days left", () => {
    const h = health([ticket({ timeEstimate: 3 * D, dueDate: "2026-11-27" })]);
    expect(sam(h)).toMatchObject({ level: "green", reasons: [] });
    expect(h.team.level).toBe("green");
    expect(h.tickets).toEqual([]);
  });

  it("goes amber when a due date has passed", () => {
    const late = ticket({ dueDate: "2026-11-20", timeEstimate: D });
    const h = health([late]);
    expect(sam(h)?.level).toBe("amber");
    expect(sam(h)?.reasons).toEqual([
      { rule: "overdue", level: "amber", message: "1 ticket past its due date", refs: [late.ref] },
    ]);
    expect(h.tickets[0]).toMatchObject({
      ref: late.ref,
      level: "amber",
      fix: "Agree a new due date, or finish and close it",
    });
  });

  it("goes amber when estimates exceed the days left, red past the red load", () => {
    // 6 days of work in 5 days: amber (over 1×). 8 days: red (over 1.5×). Each ticket fits on
    // its own, so this is load alone.
    const amber = health([ticket({ timeEstimate: 3 * D }), ticket({ timeEstimate: 3 * D })]);
    expect(sam(amber)?.reasons).toEqual([
      expect.objectContaining({
        rule: "overloaded",
        level: "amber",
        message: "6 days of work left, 5 days to do it",
      }),
    ]);
    const red = health([ticket({ timeEstimate: 4 * D }), ticket({ timeEstimate: 4 * D })]);
    expect(sam(red)?.reasons.map((r) => [r.rule, r.level])).toEqual([["overloaded", "red"]]);
  });

  it("goes red when a ticket can't fit before it's due, counting time off", () => {
    // 3 days left on a ticket due Wed 25th; Sam has Mon–Wed, less Tuesday off: 2 days.
    const t = ticket({ timeEstimate: 3 * D, dueDate: "2026-11-25" });
    const h = health([t], { timeOff: [leave(3, "2026-11-24", "2026-11-24")] });
    expect(sam(h)?.level).toBe("red");
    expect(sam(h)?.reasons.map((r) => r.rule)).toEqual(["unfit"]);
    expect(h.tickets[0]?.reasons[0]?.message).toBe(
      "3 days of estimate left; sam can't fit it before it's due",
    );
    // Without the day off it fits.
    expect(sam(health([ticket({ timeEstimate: 3 * D, dueDate: "2026-11-25" })]))?.level).toBe(
      "green",
    );
  });

  it("only counts an unfit shared ticket against the person who can't fit it", () => {
    const t = ticket({
      assignees: [who("sam"), who("alex")],
      timeEstimate: 4 * D,
      dueDate: "2026-11-24",
    });
    // 2 days each by Tuesday; Alex is off Monday, so only Alex can't fit it.
    const h = health([t], { timeOff: [leave(2, "2026-11-23", "2026-11-23")] });
    expect(h.people.find((p) => p.username === "alex")?.level).toBe("red");
    expect(sam(h)?.level).toBe("green");
  });

  it("goes red when a ticket is blocked, by label in any case", () => {
    const t = ticket({ labels: ["Status::Blocked"] });
    const h = health([t]);
    expect(sam(h)?.reasons).toEqual([
      { rule: "blocked", level: "red", message: "1 ticket blocked", refs: [t.ref] },
    ]);
    expect(h.team.level).toBe("red");
    expect(h.tickets[0]?.fix).toBe("Unblock it, or swap in work that's ready");
    // Blocked and too big: unblocking comes first.
    const both = ticket({ labels: ["blocked"], timeEstimate: 30 * D });
    expect(health([both]).tickets[0]?.fix).toBe("Unblock it, or swap in work that's ready");
  });

  it("follows the team's thresholds", () => {
    const items = [
      ticket({ dueDate: "2026-11-20" }),
      ticket({ labels: ["blocked"] }),
      ticket({ timeEstimate: 3 * D }),
      ticket({ timeEstimate: 3 * D }),
    ];
    const lenient = health(items, {
      settings: { amberOverdueTickets: 2, amberLoad: 1.5, redLoad: 2, redBlocked: false },
    });
    expect(sam(lenient)).toMatchObject({ level: "green", reasons: [] });
    const custom = health([ticket({ labels: ["on-hold"] })], {
      statusLabels: { blocked: ["on-hold"] },
    });
    expect(sam(custom)?.level).toBe("red");
  });

  it("doesn't judge capacity for people outside the group, or closed tickets", () => {
    const h = health([
      ticket({ assignees: [who("contractor")], timeEstimate: 20 * D }),
      ticket({ state: "closed", dueDate: "2026-11-20", labels: ["blocked"] }),
    ]);
    expect(h.people.find((p) => p.username === "contractor")?.level).toBe("green");
    expect(sam(h)?.level).toBe("green");
  });

  it("judges the team on its totals and every ticket, unassigned included", () => {
    const h = health([ticket({ assignees: [], dueDate: "2026-11-19" })]);
    expect(h.team.reasons.map((r) => r.rule)).toEqual(["overdue"]);
  });

  it("doesn't count outsiders' or unassigned work against the team's days", () => {
    const h = health([
      ticket({ assignees: [who("contractor")], timeEstimate: 20 * D }),
      ticket({ assignees: [], timeEstimate: 20 * D }),
    ]);
    expect(h.team.level).toBe("green");
  });

  it("judges fit by the ticket's own dates outside the sprint", () => {
    // Before the sprint, a ticket due before it starts still has the days until then.
    const early = ticket({ timeEstimate: H, dueDate: "2026-11-13" });
    expect(health([early], { today: "2026-11-12" }).tickets).toEqual([]);
    // After the sprint, a ticket due later uses its own date; one with no date isn't judged.
    const later = ticket({ timeEstimate: 2 * D, dueDate: "2026-12-04" });
    const undated = ticket({ timeEstimate: 2 * D });
    const h = health([later, undated], { today: "2026-11-30" });
    expect(h.tickets.filter((t) => t.reasons.some((r) => r.rule === "unfit"))).toEqual([]);
  });

  it("writes amounts and names in plain English", () => {
    const t = ticket({
      assignees: [who("sam"), who("alex"), who("jordan")],
      timeEstimate: 30 * D,
      dueDate: "2026-11-24",
    });
    const msg = health([t]).tickets[0]?.reasons.find((r) => r.rule === "unfit")?.message;
    expect(msg).toBe("30 days of estimate left; sam and alex can't fit it before it's due");
    const one = health([ticket({ timeEstimate: D })], {
      settings: { amberLoad: 0.1, redLoad: 10 },
    });
    expect(sam(one)?.reasons[0]?.message).toBe("1 day of work left, 5 days to do it");
  });

  it("reads stored settings value by value, defaulting only what's invalid", () => {
    const r = readTeamSettings({ rag: { amberLoad: 1.2, redLoad: "lots" } });
    expect(r.settings.rag).toMatchObject({ amberLoad: 1.2, redLoad: 1.5 });
    expect(r.dropped).toEqual(["rag.redLoad"]);
    expect(readTeamSettings(null).settings.rag).toEqual(DEFAULT_RAG);
    // Values that depend on each other are read together.
    expect(readTeamSettings({ rag: { amberLoad: 2, redLoad: 3 } }).settings.rag).toMatchObject({
      amberLoad: 2,
      redLoad: 3,
    });
    // One allowDirect switch before #128 becomes a choice per kind of write.
    // Kinds added since (#175) start as drafts: the old switch never covered them.
    const all = (mode: string) => ({
      chat_post: mode,
      ticket_comment: mode,
      gitlab_issue: mode,
      gitlab_change: mode,
      gitlab_milestone: "draft",
    });
    expect(readTeamSettings({ agents: { allowDirect: true } }).settings.agents.writes).toEqual(
      all("direct"),
    );
    expect(readTeamSettings({ agents: { allowDirect: false } }).settings.agents).toEqual({
      writes: all("draft"),
      draftExpiryDays: 7,
    });
    // Each kind on its own: a bad value or an unknown kind drops only itself.
    const mixed = readTeamSettings({
      agents: { writes: { chat_post: "direct", ticket_comment: "sometimes", emails: "off" } },
    });
    expect(mixed.settings.agents.writes).toEqual({ ...all("draft"), chat_post: "direct" });
    expect(mixed.dropped).toEqual(["agents.writes.ticket_comment", "agents.writes.emails"]);
    // Blocked labels saved as a RAG setting before #23 move to the status labels.
    const old = readTeamSettings({ rag: { blockedLabels: ["on-hold"], amberLoad: 1.2 } });
    expect(old.settings.statusLabels.blocked).toEqual(["on-hold"]);
    expect(old.settings.rag).not.toHaveProperty("blockedLabels");
    expect(old.dropped).toEqual([]);
  });

  it("doesn't call a waiting ticket overdue or unfit; amber once it's gone quiet (#273)", () => {
    // Past its due date and far too big for the days left, but waiting on someone else.
    const fresh = ticket({
      labels: ["status::waiting"],
      dueDate: "2026-11-03",
      timeEstimate: 9 * D,
      updatedAt: "2026-11-20T09:00:00Z",
    });
    const h = health([fresh]);
    expect(sam(h)?.reasons.map((r) => r.rule)).toEqual(["overloaded"]);
    expect(h.tickets).toEqual([]);
    // Quiet for 5 days (the default): a follow-up, amber.
    const quiet = ticket({ labels: ["waiting"], updatedAt: "2026-11-18T09:00:00Z" });
    const q = health([quiet]);
    expect(sam(q)?.reasons).toEqual([
      {
        rule: "waiting",
        level: "amber",
        message: "1 waiting ticket with no change in 5 days or more",
        refs: [quiet.ref],
      },
    ]);
    expect(q.tickets[0]).toMatchObject({
      level: "amber",
      reasons: [{ rule: "waiting", message: "No change in 5 days: follow up?" }],
      fix: "Follow up with whoever it's waiting on, and note the answer on the ticket",
    });
    // 0 turns the follow-up off; blocked outranks waiting.
    expect(health([quiet], { settings: { amberWaitingDays: 0 } }).tickets).toEqual([]);
    const both = ticket({ labels: ["waiting", "blocked"], dueDate: "2026-11-20" });
    expect(health([both]).tickets[0]?.reasons.map((r) => r.rule)).toEqual([
      "overdue",
      "blocked",
      "status_conflict",
    ]);
  });

  it("reads a saved checklist item's former shipped wording as today's, not a team's own (#275)", () => {
    const saved = readTeamSettings({
      prep: {
        items: [
          {
            id: "retro-actions",
            text: "Check the actions you took on at the last retro are done",
            who: "everyone",
            link: "retro",
            part: "retro",
          },
          {
            id: "notes",
            text: "Check the actions you took on at the last retro are done",
            who: "everyone",
            link: null,
          },
          { id: "retro-actions-2", text: "Our own wording", who: "everyone", link: null },
        ],
        // Given every built-in already: only the items saved here (#297).
        offered: DEFAULT_PREP_ITEMS.map((d) => d.id),
      },
    }).settings.prep.items;
    expect(saved.map((i) => i.text)).toEqual([
      "Did the actions from the last retro get done? The team goes through them together at the start of the retro, so say how each one went",
      // Another item with that text is the team's own: left alone.
      "Check the actions you took on at the last retro are done",
      "Our own wording",
    ]);
    expect(saved[0]?.text).toBe(DEFAULT_PREP_ITEMS.find((d) => d.id === "retro-actions")?.text);
  });

  it("keeps retros anonymous for teams from before #279; new teams show authors", () => {
    expect(readTeamSettings({}).settings.cadence.retroAnonymous).toBe(false);
    expect(readTeamSettings(null).settings.cadence.retroAnonymous).toBe(false);
    expect(readTeamSettings({ rag: { amberLoad: 1.2 } }).settings.cadence.retroAnonymous).toBe(
      true,
    );
    expect(
      readTeamSettings({ cadence: { retroAnonymous: false } }).settings.cadence.retroAnonymous,
    ).toBe(false);
  });

  it("reads the sprint goal item's former wording as today's, a draft for Planning (#297)", () => {
    const items = readTeamSettings({
      prep: {
        items: [
          {
            id: "goal-draft",
            text: "Draft the next sprint goal, checked against the product goal; look over capacity",
            who: "leads",
            link: "planning",
          },
        ],
      },
    }).settings.prep.items;
    expect(items.find((i) => i.id === "goal-draft")?.text).toContain("(a draft: Planning sets it)");
    // New built-in items: ordering first for leads, technical tickets for everyone.
    // Ordering comes first among the refinement items, before anyone estimates.
    expect(DEFAULT_PREP_ITEMS.filter((i) => i.part === "refine")[0]?.id).toBe("backlog-order");
    expect(DEFAULT_PREP_ITEMS.find((i) => i.id === "tech-tickets")?.who).toBe("everyone");
  });

  it("gives a saved checklist the newer built-ins once, and leaves them out once removed (#297)", () => {
    const old = (ids: string[], extra: Record<string, unknown> = {}) =>
      readTeamSettings({
        prep: {
          items: ids.map(
            (id) =>
              DEFAULT_PREP_ITEMS.find((d) => d.id === id) ?? {
                id,
                text: id,
                who: "everyone",
                link: null,
              },
          ),
          ...extra,
        },
      }).settings.prep;
    // Saved before #297: the new ones join, in their places; the team's own item stays.
    const before = old(["ticket-status", "next-estimates", "mine", "backlog-ready", "goal-draft"]);
    expect(before.items.map((i) => i.id)).toEqual([
      "ticket-status",
      "backlog-order",
      "tech-tickets",
      "next-estimates",
      "mine",
      "backlog-ready",
      "goal-draft",
    ]);
    expect(before.offered).toEqual(DEFAULT_PREP_ITEMS.map((d) => d.id));
    // Once given, a removed one stays removed.
    const after = old(["ticket-status", "next-estimates"], { offered: before.offered });
    expect(after.items.map((i) => i.id)).toEqual(["ticket-status", "next-estimates"]);
    // A team on the default list has every item.
    expect(readTeamSettings({}).settings.prep.items.map((i) => i.id)).toEqual(
      DEFAULT_PREP_ITEMS.map((d) => d.id),
    );
  });

  it("gives teams from before #273 a Waiting status that keeps their own labels", () => {
    expect(readTeamSettings({}).settings.statusLabels.waiting).toEqual([
      "status::waiting",
      "workflow::waiting",
      "waiting",
    ]);
    // A team that already called "waiting" blocked keeps it blocked.
    const old = readTeamSettings({ statusLabels: { blocked: ["blocked", "Waiting"] } });
    expect(old.settings.statusLabels.blocked).toEqual(["blocked", "Waiting"]);
    expect(old.settings.statusLabels.waiting).toEqual(["status::waiting", "workflow::waiting"]);
    expect(old.dropped).toEqual([]);
    expect(readTeamSettings({}).settings.rag.amberWaitingDays).toBe(5);
  });

  it("flags a ticket labelled with two statuses at once", () => {
    const t = ticket({ labels: ["status::in progress", "Status::Review"] });
    const h = health([t]);
    expect(h.tickets[0]).toMatchObject({
      level: "amber",
      reasons: [
        {
          rule: "status_conflict",
          level: "amber",
          message: "Labelled In progress and Review at once",
        },
      ],
      fix: "Keep one status label on it",
    });
    // It counts against the person and the team too.
    expect(sam(h)?.reasons.map((r) => [r.rule, r.level])).toEqual([["status_conflict", "amber"]]);
    expect(h.team.level).toBe("amber");
    // A closed ticket is done, whatever its labels.
    expect(health([ticket({ state: "closed", labels: t.labels })]).tickets).toEqual([]);
  });

  it("refuses a red load below the amber load", () => {
    expect(RagSettingsSchema.safeParse({ amberLoad: 2, redLoad: 1 }).success).toBe(false);
  });

  it("ranks levels", () => {
    expect(worst(["green", "red", "amber"])).toBe("red");
    expect(worst([])).toBe("green");
  });
});

describe("sprintFacts", () => {
  it("states what was finished, estimated against logged, and what the rules found", async () => {
    const { sprintFacts } = await import("./retro.js");
    expect(
      sprintFacts({
        totals: { items: 8, openItems: 3, estimate: 80 * 3600, spent: 60 * 3600 },
        team: { reasons: [{ message: "2 tickets past their due date" }] },
        hoursPerDay: 8,
      }),
    ).toEqual([
      "5 of 8 tickets finished",
      "10 days estimated, 7.5 days logged",
      "2 tickets past their due date",
    ]);
  });
});

describe("sprintFactDetails (#284)", () => {
  it("lists the tickets behind each fact, and starts a What / So what / Now what card", async () => {
    const { sprintFactDetails, factCard } = await import("./retro.js");
    const H = 3600;
    const t = (iid: number, over: Record<string, unknown> = {}) => ({
      ref: `my-team/core#${iid}`,
      title: `Ticket ${iid}`,
      webUrl: `http://gitlab/core/-/issues/${iid}`,
      state: "open" as "open" | "closed",
      timeEstimate: 0,
      timeSpent: 0,
      labels: [] as string[],
      ...over,
    });
    const items = [
      t(1, { state: "closed", timeEstimate: 16 * H, timeSpent: 16 * H }),
      t(2, { timeEstimate: 24 * H, timeSpent: 4 * H, labels: ["doing"] }),
      t(3, { state: "closed", timeEstimate: 8 * H, timeSpent: 20 * H }),
      t(4),
    ];
    const facts = sprintFactDetails(
      {
        totals: { items: 4, openItems: 2, estimate: 48 * H, spent: 40 * H },
        team: { reasons: [{ message: "1 ticket past its due date", refs: ["my-team/core#2"] }] },
        hoursPerDay: 8,
      },
      items,
      (i) =>
        i.state === "closed" ? "Done" : i.labels.includes("doing") ? "In progress" : "Not started",
    );
    expect(facts.map((f) => [f.text, f.tickets.map((x) => `${x.ref} ${x.note}`)])).toEqual([
      [
        "2 of 4 tickets finished",
        ["my-team/core#2 not finished: in progress", "my-team/core#4 not finished: not started"],
      ],
      [
        "6 days estimated, 5 days logged",
        // Furthest from their estimate first; one logged as estimated isn't listed.
        [
          "my-team/core#2 3 days estimated, 0.5 days logged",
          "my-team/core#3 1 day estimated, 2.5 days logged",
        ],
      ],
      ["1 ticket past its due date", ["my-team/core#2 In progress"]],
    ]);
    // Time logged with no estimate counts; more than eight are counted, not lost.
    const many = sprintFactDetails(
      {
        totals: { items: 11, openItems: 11, estimate: 8 * H, spent: 30 * H },
        team: { reasons: [] },
        hoursPerDay: 8,
      },
      [...Array.from({ length: 10 }, (_, k) => t(10 + k)), t(30, { timeSpent: 24 * H })],
      () => "Not started",
    );
    expect(many[0]?.tickets).toHaveLength(8);
    expect(many[0]?.more).toBe(3);
    expect(many[1]?.tickets.map((x) => x.note)).toEqual(["no estimate, 3 days logged"]);
    expect(factCard(many[0] as never)).toContain("and 3 more)");
    // Long refs: fewer listed, never past 500 characters.
    const long = factCard({
      text: "2 of 22 tickets finished",
      tickets: Array.from({ length: 8 }, (_, k) => ({
        ref: `my-team/platform/payments-service-and-more#${100 + k}`,
        title: "",
        url: "",
        note: "",
      })),
      more: 12,
    });
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long).toMatch(/and \d+ more\)\nSo what: \nNow what: $/);
    expect(factCard(facts[0] as never, (r) => r.split("/").at(-1) ?? r)).toBe(
      "What: 2 of 4 tickets finished (core#2, core#4)\nSo what: \nNow what: ",
    );
  });
});

describe("reading saved settings with a dependency (#183)", () => {
  it("keeps a deadline whose time zone was saved after it, when another value is bad", () => {
    const { settings, dropped } = readTeamSettings({
      standup: { postBy: "09:30", timeZone: "UTC", requireDoneNext: "not a boolean" },
    });
    expect(settings.standup.postBy).toBe("09:30");
    expect(settings.standup.timeZone).toBe("UTC");
    expect(dropped).toEqual(["standup.requireDoneNext"]);
  });
});

describe("accounts that look like integrations (#68)", () => {
  it("suggests bots and well-known tools, not people", async () => {
    const { looksLikeBot } = await import("./rag.js");
    for (const u of ["review-bot", "ci_bot", "sonarqube", "renovate", "dependabot", "gitlab-ci"]) {
      expect(looksLikeBot(u)).toBe(true);
    }
    expect(looksLikeBot("qa", "Quality Bot")).toBe(true);
    for (const u of [
      "alex",
      "sam",
      "jordan",
      "talbot",
      "cabot",
      "robotics-lead",
      "jenkins.mary",
      "deploy.lee",
    ]) {
      expect(looksLikeBot(u, "A person")).toBe(false);
    }
  });
});

describe("team roles (#298)", () => {
  it("come from the GitLab role unless a lead set them", async () => {
    const { rolesOf, readTeamSettings } = await import("./rag.js");
    const m = { roles: {}, reportersAreStakeholders: true };
    expect(rolesOf({ username: "o", accessLevel: 50 }, m)).toEqual({
      roles: ["product_owner", "facilitator"],
      from: "gitlab",
    });
    expect(rolesOf({ username: "d", accessLevel: 30 }, m).roles).toEqual(["developer"]);
    expect(rolesOf({ username: "r", accessLevel: 20 }, m).roles).toEqual(["stakeholder"]);
    // Off by default for every team, saved settings or not: Reporters stay developers.
    expect(
      rolesOf({ username: "r", accessLevel: 20 }, { ...m, reportersAreStakeholders: false }).roles,
    ).toEqual(["developer"]);
    expect(
      readTeamSettings({ rag: { amberLoad: 1.2 } }).settings.members.reportersAreStakeholders,
    ).toBe(false);
    expect(readTeamSettings({}).settings.members.reportersAreStakeholders).toBe(false);
    // Developers only (#313): off by default; on, only the developer role does the work.
    expect(readTeamSettings({}).settings.members.developersOnly).toBe(false);
    expect(doesTheWork(["product_owner"], { developersOnly: false })).toBe(true);
    expect(doesTheWork(["product_owner", "facilitator"], { developersOnly: true })).toBe(false);
    expect(doesTheWork(["facilitator", "developer"], { developersOnly: true })).toBe(true);
    const weekdays = [true, true, true, true, true, false, false];
    const tue = [false, true, false, false, false, false, false];
    expect(standupDaysFor(weekdays, null, false)).toEqual(Array(7).fill(false));
    expect(standupDaysFor(weekdays, tue, false)).toEqual(tue);
    expect(standupDaysFor(weekdays, undefined)).toEqual(weekdays);
    // Set by a lead, any case, in the roles' own order.
    expect(
      rolesOf(
        { username: "Sam", accessLevel: 30 },
        { ...m, roles: { sam: ["developer", "facilitator"] } },
      ),
    ).toEqual({
      roles: ["facilitator", "developer"],
      from: "team",
    });
  });

  it("decide who a checklist item is for", async () => {
    const { prepItemFor } = await import("./prep.js");
    const dev = { lead: false, roles: ["developer"] };
    const po = { lead: false, roles: ["product_owner"] };
    expect(prepItemFor("everyone", dev)).toBe(true);
    expect(prepItemFor("product_owner", dev)).toBe(false);
    expect(prepItemFor("product_owner", po)).toBe(true);
    expect(prepItemFor("leads", po)).toBe(false);
    expect(prepItemFor("leads", { lead: true, roles: [] })).toBe(true);
  });
});

describe("whether a team is set up (#299)", () => {
  it("is set up once setup is finished, or settings it covers were saved before it", async () => {
    const { readTeamSettings } = await import("./rag.js");
    const done = (raw: unknown) => readTeamSettings(raw).settings.setup.done;
    expect(done(null)).toBe(false);
    expect(done({})).toBe(false);
    // Only a session agenda, saved from a session: not set up.
    expect(done({ session: { agenda: [] } })).toBe(false);
    // From before setup existed: anything it covers counts.
    expect(done({ standup: { timeZone: "UTC" } })).toBe(true);
    // Said outright either way.
    expect(done({ standup: { timeZone: "UTC" }, setup: { done: false } })).toBe(false);
    expect(done({ setup: { done: true } })).toBe(true);
  });
});

describe("the default agenda (#357)", () => {
  it("is review, retro and planning; refinement is a built-in part to add back", async () => {
    const { DEFAULT_AGENDA, BUILT_IN_PARTS, missingParts } = await import("./session.js");
    expect(DEFAULT_AGENDA.map((a) => [a.id, a.minutes])).toEqual([
      ["review", 30],
      ["retro", 30],
      ["plan", 30],
    ]);
    expect(missingParts(DEFAULT_AGENDA).map((p) => p.id)).toEqual(["refine"]);
    expect(missingParts([{ id: "plan" }]).map((p) => p.id)).toEqual(["review", "retro", "refine"]);
    expect(missingParts(BUILT_IN_PARTS)).toEqual([]);
    // Added back with its steps.
    expect(missingParts([])[2]?.steps?.length).toBe(4);
  });
});

describe("who an agenda part is for (#307)", () => {
  it("is as set, else the review for team and stakeholders, the rest the team", async () => {
    const { audienceOf, DEFAULT_AGENDA } = await import("./session.js");
    expect(DEFAULT_AGENDA.map((a) => audienceOf(a))).toEqual(["stakeholders", "team", "team"]);
    expect(audienceOf({ id: "plan", audience: "stakeholders" })).toBe("stakeholders");
    expect(audienceOf({ id: "review", audience: "team" })).toBe("team");
  });
});
