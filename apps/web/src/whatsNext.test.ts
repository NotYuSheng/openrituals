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

describe("the next sprint (#305)", () => {
  it("is the one the session moves tickets to, else the first starting after this one", async () => {
    const { nextSprintOf } = await import("./Session.js");
    const m = (id: string, startDate: string | null, dueDate: string | null) =>
      ({ id, title: id, state: "active", startDate, dueDate, webUrl: null }) as never;
    const ms = [
      m("s1", "2026-10-26", "2026-11-06"),
      m("s3", "2026-12-08", "2026-12-31"),
      m("s2", "2026-11-11", "2026-12-07"),
    ];
    const at = (id: string, next: string | null = null) =>
      ({ milestone: { id, title: id, webUrl: null }, nextMilestone: next }) as never;
    expect(nextSprintOf(at("s1"), ms)?.id).toBe("s2");
    expect(nextSprintOf(at("s2"), ms)?.id).toBe("s3");
    expect(nextSprintOf(at("s3"), ms)).toBeNull();
    expect(nextSprintOf(at("s1", "s3"), ms)?.id).toBe("s3");
  });
});
