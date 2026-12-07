import { describe, expect, it } from "vitest";
import { nextRitual, ritualDate } from "./cadence.js";

// Two-week sprints, Mon–Fri: 2 Nov–13 Nov, 16 Nov–27 Nov, 30 Nov–11 Dec, 14 Dec–25 Dec.
const sprints = [
  { id: "s1", title: "Sprint 1", startDate: "2026-11-02", dueDate: "2026-11-13" },
  { id: "s2", title: "Sprint 2", startDate: "2026-11-16", dueDate: "2026-11-27" },
  { id: "s3", title: "Sprint 3", startDate: "2026-11-30", dueDate: "2026-12-11" },
  { id: "s4", title: "Sprint 4", startDate: "2026-12-14", dueDate: "2026-12-25" },
];

describe("ritual cadence (#133)", () => {
  it("falls on the sprint's last day or a weekday of its last week", () => {
    expect(ritualDate(sprints[2] as (typeof sprints)[number], "last")).toBe("2026-12-11");
    expect(ritualDate(sprints[2] as (typeof sprints)[number], 3)).toBe("2026-12-10"); // Thu
    // A weekday before the sprint started, or after its last day: its last day instead.
    expect(ritualDate({ startDate: "2026-12-10", dueDate: "2026-12-11" }, 0)).toBe("2026-12-11");
    // Sat or Sun of a sprint ending Friday: never the weekend before, mid-sprint.
    expect(ritualDate(sprints[2] as (typeof sprints)[number], 5)).toBe("2026-12-11");
    // The first day of the next sprint (#242); without one, the next working day.
    expect(
      ritualDate({ startDate: "2026-11-30", dueDate: "2026-12-11" }, "first", {
        startDate: "2026-12-14",
      }),
    ).toBe("2026-12-14");
    expect(ritualDate({ startDate: "2026-11-30", dueDate: "2026-12-11" }, "first", null)).toBe(
      "2026-12-14",
    );
    expect(ritualDate({ startDate: "2026-11-30", dueDate: "2026-12-10" }, "first")).toBe(
      "2026-12-11",
    );
  });

  it("is every N sprints from the last one held; the current sprint when none was", () => {
    const at = (held: string[], every: number, today = "2026-12-01") =>
      nextRitual({ sprints, held: new Set(held), every, day: "last", today });
    expect(at([], 1)).toMatchObject({ milestone: { id: "s3" }, date: "2026-12-11" });
    expect(at(["s2"], 2)).toMatchObject({ milestone: { id: "s4" }, date: "2026-12-25", every: 2 });
    // s3's retro opened early (its day is still ahead): s3's is still the next one.
    expect(at(["s3"], 1)).toMatchObject({ milestone: { id: "s3" } });
    expect(at(["s3"], 1, "2026-12-12")).toMatchObject({ milestone: { id: "s4" } });
    // Missed its turn (s3 ended without one): the next turn after that.
    expect(at(["s1"], 2, "2026-12-14")).toBeNull();
    expect(at(["s1"], 1, "2026-12-14")).toMatchObject({ milestone: { id: "s4" } });
  });
});

describe("dates a lead sets (#242)", () => {
  it("win over the cadence for that sprint", () => {
    const sprints = [
      { id: "a", title: "Sprint 1", startDate: "2026-11-16", dueDate: "2026-11-27" },
      { id: "b", title: "Sprint 2", startDate: "2026-11-30", dueDate: "2026-12-11" },
      { id: "c", title: "Sprint 3", startDate: "2026-12-14", dueDate: "2026-12-25" },
    ];
    const base = {
      sprints,
      held: new Set<string>(),
      every: 1,
      day: "first" as const,
      today: "2026-12-05",
    };
    expect(nextRitual(base)?.date).toBe("2026-12-14");
    // Monday is off this time: the lead set Tuesday.
    expect(nextRitual({ ...base, dates: new Map([["b", "2026-12-15"]]) })?.date).toBe("2026-12-15");
    // An extra session scheduled in a sprint the cadence skips still comes first.
    const everyOther = { ...base, every: 2, held: new Set(["a"]), today: "2026-12-01" };
    expect(nextRitual(everyOther)?.milestone.id).toBe("c");
    expect(nextRitual({ ...everyOther, dates: new Map([["b", "2026-12-11"]]) })?.milestone.id).toBe(
      "b",
    );
    // No next sprint: the next working day, holidays skipped.
    expect(
      ritualDate(
        sprints[2] as (typeof sprints)[number],
        "first",
        null,
        (d) => d !== "2026-12-28" && !["2026-12-26", "2026-12-27"].includes(d),
      ),
    ).toBe("2026-12-29");
  });
});

describe("the refinement meeting (#358)", () => {
  // A two-week sprint, Mon 30 Nov – Fri 11 Dec 2026.
  const sprint = { id: "m3", title: "Sprint 3", startDate: "2026-11-30", dueDate: "2026-12-11" };

  it("falls mid-sprint, or on a weekday of the last week, skipping days off", async () => {
    const { refinementDate } = await import("./cadence.js");
    expect(refinementDate(sprint, "none")).toBeNull();
    expect(refinementDate(sprint, "mid")).toBe("2026-12-04"); // Fri, day 5 of 11
    expect(refinementDate(sprint, 2)).toBe("2026-12-09"); // Wed of the last week
    // A holiday that Wednesday: the working day before.
    const off = (d: string) =>
      d !== "2026-12-09" && ![5, 6].includes((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7);
    expect(refinementDate(sprint, 2, off)).toBe("2026-12-08");
    // Mid-sprint on a weekend: the Friday before.
    expect(refinementDate({ ...sprint, dueDate: "2026-12-12" }, "mid")).toBe("2026-12-04");
    // No start date: no middle.
    expect(refinementDate({ ...sprint, startDate: null }, "mid")).toBeNull();
    // Sprints ending on a Tuesday: Thursday is the one before, never the session's last day.
    const tue = { startDate: "2026-12-02", dueDate: "2026-12-15" };
    expect(refinementDate(tue, 3)).toBe("2026-12-10");
    // No start date and the whole last week off: nothing, rather than in the sprint before.
    expect(refinementDate({ startDate: null, dueDate: "2026-12-11" }, 2, () => false)).toBeNull();
  });

  it("is the next one from today, in this sprint or the next", async () => {
    const { nextRefinement } = await import("./cadence.js");
    const next = { id: "m4", title: "Sprint 4", startDate: "2026-12-14", dueDate: "2026-12-25" };
    const sprints = [next, sprint];
    expect(nextRefinement({ sprints, day: 2, today: "2026-12-07" })).toEqual({
      milestone: { id: "m3", title: "Sprint 3" },
      date: "2026-12-09",
      every: 1,
    });
    expect(nextRefinement({ sprints, day: 2, today: "2026-12-10" })?.date).toBe("2026-12-23");
    expect(nextRefinement({ sprints, day: "none", today: "2026-12-07" })).toBeNull();
  });
});
