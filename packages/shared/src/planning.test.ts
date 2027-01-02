import { describe, expect, it } from "vitest";
import {
  isSpike,
  type PlanTicket,
  placeOf,
  planChanges,
  planChecks,
  planLabelChanges,
  planTicket,
  sortingSettingsProblem,
  sortLabelChange,
} from "./planning.js";

const H = 3600;
const t = (ref: string, over: Partial<PlanTicket> = {}): PlanTicket => ({
  ref,
  workItemId: `gid://gitlab/WorkItem/${ref.split("#")[1]}`,
  title: `Ticket ${ref}`,
  webUrl: "",
  type: "Issue",
  labels: [],
  inSprint: true,
  carryOver: false,
  assignees: [{ username: "sam", name: "Sam", avatarUrl: null }],
  startDate: "2026-12-01",
  dueDate: "2026-12-04",
  remaining: 16 * H,
  ...over,
});
const tickets = new Map(
  [
    t("core#1"),
    t("core#2", { assignees: [] }),
    t("core#3", { inSprint: false, assignees: [], startDate: null, dueDate: null, remaining: 0 }),
  ].map((x) => [x.ref, x]),
);
const people = [
  { username: "sam", name: "Sam", availableDays: 5 },
  { username: "alex", name: "Alex", availableDays: 0 },
  { username: "jordan", name: "Jordan", availableDays: null },
];

describe("planChecks", () => {
  it("measures each person's load against the limit", () => {
    const c = planChecks({
      items: [
        { ref: "core#1", assignees: ["sam"], startDate: "2026-12-01", dueDate: "2026-12-04" },
        { ref: "core#2", assignees: ["sam"], startDate: "2026-12-01", dueDate: "2026-12-04" },
      ],
      tickets,
      people,
      limit: 0.8,
      hoursPerDay: 8,
    });
    // 4 days planned in 5 available: 80%, not over an 80% limit.
    expect(c.people[0]).toMatchObject({ plannedDays: 4, load: 0.8, over: false });
    expect(c.ok).toBe(true);
  });

  it("compares the load as shown, so exactly at the limit isn't over", () => {
    const c = planChecks({
      items: [
        { ref: "core#1", assignees: ["sam"], startDate: "2026-12-01", dueDate: "2026-12-04" },
      ],
      tickets: new Map([["core#1", t("core#1", { remaining: 2.1 * 8 * H })]]),
      people: [{ username: "sam", name: "Sam", availableDays: 3 }],
      limit: 0.7,
      hoursPerDay: 8,
    });
    expect(c.people[0]).toMatchObject({ load: 0.7, over: false });
  });

  it("blocks on missing dates or anyone over, and lists unassigned and unestimated tickets", () => {
    const c = planChecks({
      items: [
        { ref: "core#1", assignees: ["alex"], startDate: "2026-12-01", dueDate: "2026-12-04" },
        { ref: "core#3", assignees: [], startDate: null, dueDate: "2026-12-04" },
      ],
      tickets,
      people,
      limit: 0.8,
      hoursPerDay: 8,
    });
    // Alex has no days at all but 2 planned: as over as it gets.
    expect(c.people[1]).toMatchObject({ plannedDays: 2, load: 999, over: true });
    expect(c.people[2]).toMatchObject({ load: null, over: false });
    expect(c).toMatchObject({
      undated: ["core#3"],
      unassigned: ["core#3"],
      unestimated: ["core#3"],
      ok: false,
    });
  });
});

describe("planChanges", () => {
  it("lists tickets added and removed, new assignees and new dates, and nothing for the rest", () => {
    const changes = planChanges(
      [
        { ref: "core#1", assignees: ["sam"], startDate: "2026-12-01", dueDate: "2026-12-04" },
        { ref: "core#3", assignees: ["alex"], startDate: "2026-12-07", dueDate: "2026-12-09" },
      ],
      tickets,
    );
    expect(changes.map((c) => [c.ref, c.kind, c.from, c.to])).toEqual([
      ["core#3", "add", "backlog", "this sprint"],
      ["core#3", "assignee", "nobody", "alex"],
      ["core#3", "dates", "no dates", "2026-12-07 → 2026-12-09"],
      ["core#2", "remove", "this sprint", "backlog"],
    ]);
  });

  it("leaves GitLab's due date alone where it means finished (#533)", () => {
    const now = new Map([
      ["core#1", t("core#1", { startDate: "2026-12-01", dueDate: "2026-12-04" })],
    ]);
    // Planned before the ticket was finished, so the plan has no due date.
    const plan = (startDate: string) => [
      { ref: "core#1", assignees: ["sam"], startDate, dueDate: null },
    ];
    expect(planChanges(plan("2026-12-01"), now, [], null, "finished")).toEqual([]);
    expect(
      planChanges(plan("2026-12-02"), now, [], null, "finished").map((c) => [c.kind, c.to]),
    ).toEqual([["dates", "2026-12-02 → 2026-12-04"]]);
    expect(planChanges(plan("2026-12-01"), now).map((c) => c.kind)).toEqual(["dates"]);
  });
});

describe("planning advice", () => {
  it("wants only a start date, once started, where the due date means finished (#533)", () => {
    const none = { assignees: ["sam"], startDate: null, dueDate: null };
    const c = (dueDateMeans?: "plan" | "finished") =>
      planChecks({
        items: [
          { ref: "core#1", ...none },
          { ref: "core#2", ...none },
          { ref: "core#3", ...none, startDate: "2026-12-01" },
        ],
        tickets: new Map([
          ["core#1", t("core#1", { remaining: H })],
          ["core#2", t("core#2", { remaining: H, started: true })],
          ["core#3", t("core#3", { remaining: H, started: true })],
        ]),
        people: [{ username: "sam", name: "Sam", availableDays: 5 }],
        limit: 0.8,
        hoursPerDay: 8,
        ...(dueDateMeans && { dueDateMeans }),
      });
    expect(c("finished")).toMatchObject({ undated: ["core#2"], dueDateMeans: "finished" });
    expect(c()).toMatchObject({ undated: ["core#1", "core#2", "core#3"], dueDateMeans: "plan" });
  });

  it("flags people without a drop-first ticket or a pattern, and spikes over the cap", () => {
    const spike = t("core#9", { title: "Spike: clustering", remaining: 7 * 8 * H });
    const all = new Map([...tickets, [spike.ref, spike]]);
    const c = planChecks({
      items: [
        {
          ref: "core#1",
          assignees: ["sam"],
          startDate: "2026-12-01",
          dueDate: "2026-12-04",
          dropFirst: false,
        },
        {
          ref: "core#9",
          assignees: ["alex"],
          startDate: "2026-12-01",
          dueDate: "2026-12-04",
          dropFirst: true,
        },
      ],
      tickets: all,
      people: [
        { username: "sam", name: "Sam", availableDays: 5, patternSet: true },
        { username: "alex", name: "Alex", availableDays: 5, patternSet: false },
      ],
      limit: 0.8,
      hoursPerDay: 8,
      spikeCapDays: 5,
    });
    expect(c.noDropFirst).toEqual(["sam"]);
    expect(c.noAvailability).toEqual(["alex"]);
    expect(c.spikesOverCap).toEqual(["core#9"]);
    // Advice only: closing isn't blocked by these.
    expect(c.people.find((p) => p.username === "alex")?.over).toBe(true);
    const noCap = planChecks({ items: [], tickets: all, people: [], limit: 0.8, hoursPerDay: 8 });
    expect(noCap).toMatchObject({ spikesOverCap: [], spikeCapDays: null });
  });

  it("knows a spike by label, type or title", () => {
    expect(isSpike(t("a#1", { labels: ["Spike"] }))).toBe(true);
    expect(isSpike(t("a#2", { title: "Spike: options" }))).toBe(true);
    expect(isSpike(t("a#3", { type: "Spike" }))).toBe(true);
    expect(isSpike(t("a#4", { title: "Spiked drinks policy" }))).toBe(false);
  });
});

describe("sorting issues into the backlog (#335)", () => {
  it("refuses sorting labels that contradict each other, or Health", () => {
    const blocked = ["status::blocked", "blocked"];
    const ok = {
      backlogLabel: "status::In Refinement",
      unsortedLabels: ["status::New"],
      blockedLabel: "status::Blocked",
    };
    expect(sortingSettingsProblem(ok, blocked)).toBeNull();
    expect(
      sortingSettingsProblem({ ...ok, unsortedLabels: ["status::in refinement"] }, blocked),
    ).toMatch(/not sorted/);
    expect(sortingSettingsProblem({ ...ok, backlogLabel: "Blocked" }, blocked)).toMatch(/blocked/);
    expect(sortingSettingsProblem({ ...ok, blockedLabel: "on-hold" }, blocked)).toMatch(
      /Add on-hold/,
    );
  });
  it("puts sprint and carried-over tickets in the backlog, labelled or not", () => {
    const item = {
      ref: "a#3",
      workItemId: null,
      title: "x",
      webUrl: "",
      type: "Issue",
      labels: [] as string[],
      state: "open" as const,
      assignees: [],
      startDate: null,
      dueDate: null,
      timeEstimate: 0,
      timeSpent: 0,
      closedAt: null,
      iid: 3,
      projectPath: "a",
    };
    expect(planTicket(item as never, true, false, [], S).place).toBe("backlog");
    expect(planTicket(item as never, false, true, [], S).place).toBe("backlog");
    expect(planTicket(item as never, false, false, [], S).place).toBe("unsorted");
    expect(planTicket({ ...item, labels: ["blocked"] } as never, true, false, [], S).place).toBe(
      "blocked",
    );
  });

  const S = {
    backlog: "status::In Refinement",
    blocked: "status::Blocked",
    blockedAll: ["status::blocked", "blocked"],
    unsorted: ["status::New"],
    sorted: ["status::ready", "status::in progress"],
  };
  it("places an issue by its labels", () => {
    expect(placeOf([], S)).toBe("unsorted");
    expect(placeOf(["status::New", "bug"], S)).toBe("unsorted");
    expect(placeOf(["status::In Refinement"], S)).toBe("backlog");
    expect(placeOf(["status::Ready"], S)).toBe("backlog");
    expect(placeOf(["Blocked"], S)).toBe("blocked");
    // Not sorting: everything is in the backlog, or blocked.
    expect(placeOf([], { ...S, backlog: null })).toBe("backlog");
    expect(placeOf(["blocked"], { ...S, backlog: null })).toBe("blocked");
  });
  it("works out the labels to add and take off, in the issue's own spelling", () => {
    expect(sortLabelChange(["status::New"], "backlog", S)).toEqual({
      add: ["status::In Refinement"],
      remove: ["status::New"],
    });
    // Ready already: nothing to add.
    expect(sortLabelChange(["status::Ready"], "backlog", S)).toEqual({ add: [], remove: [] });
    expect(sortLabelChange(["Blocked", "bug"], "backlog", S)).toEqual({
      add: ["status::In Refinement"],
      remove: ["Blocked"],
    });
    expect(sortLabelChange(["status::In Refinement"], "blocked", S)).toEqual({
      add: ["status::Blocked"],
      remove: [],
    });
    expect(sortLabelChange(["status::In Refinement", "blocked"], "unsorted", S)).toEqual({
      add: ["status::New"],
      remove: ["blocked", "status::In Refinement"],
    });
    // Back to Unsorted takes off what sorted it, Ready included, so GitLab agrees (review).
    expect(sortLabelChange(["status::Ready"], "unsorted", S)).toEqual({
      add: ["status::New"],
      remove: ["status::Ready"],
    });
    // Nothing to add for Blocked without a blocked label: the move can't be shown.
    expect(sortLabelChange([], "blocked", { ...S, blocked: null })).toEqual({
      add: [],
      remove: [],
    });
  });
  it("gives planned tickets To Do, and takes it back when they leave the sprint (#631)", () => {
    const L = { ...S, todo: ["status::to do"], planned: "status::To Do", epics: ["epic"] };
    const t = (labels: string[], over: Partial<PlanTicket> = {}): PlanTicket => ({
      ref: "a#1",
      workItemId: null,
      title: "a#1",
      webUrl: "",
      type: "Issue",
      labels,
      inSprint: false,
      carryOver: false,
      assignees: [],
      startDate: null,
      dueDate: null,
      remaining: 0,
      ready: false,
      started: false,
      place: placeOf(labels, over.inSprint ? { ...L, backlog: null } : L),
      ...over,
    });
    const plan = (x: PlanTicket, planned = true, labels = L) => {
      const c = planLabelChanges(
        planned ? [{ ref: x.ref }] : [],
        new Map([[x.ref, x]]),
        [],
        labels,
      );
      const one = c.get(x.ref);
      return one ? [one.add, one.remove] : null;
    };
    const To = "status::To Do";
    expect(plan(t(["Status::in refinement"]))).toEqual([[To], ["Status::in refinement"]]);
    expect(plan(t(["status::New", "bug"]))).toEqual([[To], ["status::New"]]);
    expect(plan(t([]))).toEqual([[To], []]);
    // In the sprint already, and never moved on.
    expect(plan(t(["status::In Refinement"], { inSprint: true }))?.[0]).toEqual([To]);
    // To Do already; started; an epic; blocked and nothing else; no To Do label in the group.
    expect(plan(t(["status::to do"]))).toBeNull();
    expect(plan(t(["status::In Refinement"], { started: true }))).toBeNull();
    expect(plan(t(["epic", "status::New"]))).toBeNull();
    expect(plan(t(["status::Blocked"]))).toBeNull();
    expect(plan(t(["status::New"]), true, { ...L, planned: null })).toBeNull();
    // Taken out of the sprint: back to the backlog, unless it was started or never To Do.
    const out = { inSprint: true };
    expect(plan(t([To], out), false)).toEqual([["status::In Refinement"], [To]]);
    expect(plan(t([To], { ...out, started: true }), false)).toBeNull();
    expect(plan(t(["bug"], out), false)).toBeNull();
    // Ready needs no Backlog beside it; Blocked stays on.
    expect(plan(t([To, S.sorted[0] as string], out), false)).toEqual([[], [To]]);
    // Ready in the same scope: To Do would take it off on Premium, so it stays; else it gets both.
    const ready = { ready: true };
    const R = { ...L, sorted: ["status::ready", "ready"] };
    expect(plan(t(["status::ready"], ready), true, R)).toBeNull();
    expect(plan(t(["ready"], ready), true, R)).toEqual([[To], []]);
    expect(plan(t(["status::ready", "status::In Refinement"], ready), true, R)).toEqual([
      [To],
      ["status::In Refinement"],
    ]);
    // A status the settings don't name isn't replaced, nor doubled.
    expect(plan(t(["status::Testing"]))).toBeNull();
    expect(plan(t(["status::Blocked", "status::In Refinement"]))).toBeNull();
    // Blocked on top of a status: the status changes, Blocked stays.
    const P = { ...L, blocked: "blocked", blockedAll: ["blocked"] };
    const held = t(["blocked", "status::In Refinement"], { place: "blocked" });
    expect(plan(held, true, P)).toEqual([[To], ["status::In Refinement"]]);
    // From the sprint to Blocked: no longer To Do.
    const sprint = t([To], out);
    const toBlocked = (labels: typeof L) => {
      const c = planLabelChanges(
        [],
        new Map([["a#1", sprint]]),
        [{ ref: "a#1", to: "blocked" }],
        labels,
      );
      return [c.get("a#1")?.add, c.get("a#1")?.remove];
    };
    expect(toBlocked(P)).toEqual([["blocked", "status::In Refinement"], [To]]);
    expect(toBlocked({ ...L, blocked: "status::Blocked" })).toEqual([["status::Blocked"], [To]]);
    const back = t([To], out);
    expect(
      planChanges([], new Map([[back.ref, back]]), [], L).find((c) => c.kind === "label"),
    ).toMatchObject({ from: "To Do (status::To Do)", to: "Backlog (status::In Refinement)" });
  });
  it("lists sorting as label changes, never for planned tickets", () => {
    const t = (ref: string, labels: string[]) =>
      ({
        ref,
        workItemId: null,
        title: ref,
        webUrl: "",
        type: "Issue",
        labels,
        inSprint: false,
        carryOver: false,
        assignees: [],
        startDate: null,
        dueDate: null,
        remaining: 0,
        ready: false,
        place: placeOf(labels, S),
      }) as const;
    const tickets = new Map([
      ["a#1", t("a#1", ["status::New"])],
      ["a#2", t("a#2", [])],
    ]);
    const changes = planChanges(
      [{ ref: "a#2", assignees: [], startDate: null, dueDate: null, dropFirst: false }],
      tickets,
      [
        { ref: "a#1", to: "backlog" },
        { ref: "a#2", to: "blocked" },
      ],
      S,
    );
    expect(changes.filter((c) => c.kind === "label")).toEqual([
      {
        ref: "a#1",
        title: "a#1",
        kind: "label",
        from: "Unsorted (status::New)",
        to: "Backlog (status::In Refinement)",
      },
    ]);
  });
});
