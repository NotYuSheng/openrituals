import { describe, expect, it } from "vitest";
import { moved, whatsNext } from "./whatsNext.js";

const H = 3600;
const ticket = (ref: string, days: number, over: Record<string, unknown> = {}) => ({
  ref,
  workItemId: null,
  title: ref,
  webUrl: "",
  type: "Issue",
  labels: [],
  inSprint: true,
  carryOver: false,
  assignees: [],
  startDate: null,
  dueDate: null,
  remaining: days * 8 * H,
  ready: false,
  ...over,
});
const person = (availableDays: number | null) => ({
  username: "u",
  name: "U",
  avatarUrl: null,
  availableDays,
  plannedDays: 0,
  load: null,
  over: false,
  daysPerWeek: 5,
  patternSet: true,
  timeOff: [],
});
const plan = (over: Record<string, unknown> = {}) =>
  ({
    items: [],
    saved: false,
    candidates: [
      ticket("a#1", 4, { ready: true }),
      ticket("a#2", 5),
      ticket("a#3", 3),
      ticket("b#9", 1, { inSprint: false }),
    ],
    checks: { limit: 0.8, people: [person(10), person(5)] },
    hoursPerDay: 8,
    ...over,
  }) as never;

describe("what's next (#305)", () => {
  it("runs a total down the milestone's tickets against the team's capacity", () => {
    const r = whatsNext(plan());
    // 15 days available at an 80% limit: 12 days of work fit.
    expect(r.capacity).toBe(12);
    expect(r.order).toBe("milestone");
    expect(r.rows.map((x) => [x.ref, x.total, x.fits, x.ready])).toEqual([
      ["a#1", 4, true, true],
      ["a#2", 9, true, false],
      ["a#3", 12, true, false],
    ]);
  });

  it("follows the saved plan's order, and marks what falls below the line", () => {
    const r = whatsNext(
      plan({
        saved: true,
        items: [{ ref: "a#2" }, { ref: "a#3" }, { ref: "a#1" }, { ref: "b#9" }],
        checks: { limit: 1, people: [person(10)] },
      }),
    );
    expect(r.order).toBe("plan");
    expect(r.rows.map((x) => [x.ref, x.fits])).toEqual([
      ["a#2", true],
      ["a#3", true],
      ["a#1", false],
      ["b#9", false],
    ]);
  });

  it("keeps a saved plan's order even when it's empty, and knows a tiny estimate from none", () => {
    expect(whatsNext(plan({ saved: true, items: [] })).rows).toEqual([]);
    const small = whatsNext(plan({ candidates: [ticket("a#1", 0.02), ticket("a#2", 0)] })).rows.map(
      (r) => [r.days, r.estimated],
    );
    expect(small).toEqual([
      [0, true],
      [0, false],
    ]);
  });

  it("has no capacity line when nobody's days are known", () => {
    const r = whatsNext(plan({ checks: { limit: 0.8, people: [person(null)] } }));
    expect(r.capacity).toBeNull();
    expect(r.rows.every((x) => x.fits)).toBe(true);
  });

  it("moves an item up or down by one, never past the ends", () => {
    expect(moved(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moved(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});

describe("what's next for stakeholders (#307)", () => {
  it("lists the goal, the order with sizes, the line, and asks what matters", async () => {
    const { nextSummary } = await import("./whatsNext.js");
    const row = (ref: string, days: number, fits: boolean, ready = false) => ({
      ref,
      title: `T ${ref}`,
      webUrl: "",
      days,
      estimated: days > 0,
      ready,
      total: 0,
      fits,
    });
    const text = nextSummary({
      next: "Sprint 3",
      productGoal: "Imports customers can trust",
      rows: [
        row("my-team/core#1", 4, true, true),
        row("my-team/core#2", 0, true),
        row("my-team/core#3", 6, false),
      ],
      capacity: 8,
      shortRef: (r) => r.split("/").at(-1) ?? r,
      order: "plan",
    });
    expect(text).toContain("## What's next: Sprint 3");
    expect(text).toContain("Product goal: Imports customers can trust");
    expect(text).toContain("About 8 days of work fit Sprint 3");
    expect(text).toContain("1. core#1 T my-team/core#1 (4 d, ready)");
    expect(text).toContain("2. core#2 T my-team/core#2 (no estimate)");
    expect(text.indexOf("doesn't fit")).toBeLessThan(text.indexOf("3. core#3"));
    expect(text).toContain("What matters most to you?");
    // Not ranked yet: it says so.
    const unranked = nextSummary({
      next: "Sprint 3",
      productGoal: null,
      rows: [],
      capacity: null,
      shortRef: (r) => r,
      order: "milestone",
    });
    expect(unranked).toContain("in the milestone's order (not yet prioritised)");
    expect(unranked).not.toContain("priority order");
  });
});
