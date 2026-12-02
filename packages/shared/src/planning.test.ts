import { describe, expect, it } from "vitest";
import { isSpike, type PlanTicket, planChanges, planChecks } from "./planning.js";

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
});

describe("planning advice", () => {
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
