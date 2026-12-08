import { describe, expect, it } from "vitest";
import { nextRitual, refinementSchedule, ritualDate, ritualSchedule } from "./cadence.js";

// Two-week sprints, Mon–Fri: 2 Nov–13 Nov, 16 Nov–27 Nov, 30 Nov–11 Dec, 14 Dec–25 Dec.
const sprints = [
  { id: "s1", title: "Sprint 1", startDate: "2026-11-02", dueDate: "2026-11-13" },
  { id: "s2", title: "Sprint 2", startDate: "2026-11-16", dueDate: "2026-11-27" },
  { id: "s3", title: "Sprint 3", startDate: "2026-11-30", dueDate: "2026-12-11" },
  { id: "s4", title: "Sprint 4", startDate: "2026-12-14", dueDate: "2026-12-25" },
];

describe("ritual cadence (#133)", () => {
  it("for getting ready, a session started on its day is over at once (#488)", () => {
    const base = { sprints, held: new Set<string>(), every: 1, day: "last" as const };
    const on = (begun: string, today = "2026-12-11") =>
      nextRitual({ ...base, today, begunOn: new Map([["s3", begun]]) });
    // Not started, or started early to try it: still s3's, on its day.
    expect(nextRitual({ ...base, today: "2026-12-11" })).toMatchObject({ milestone: { id: "s3" } });
    expect(on("2026-12-09")).toMatchObject({ milestone: { id: "s3" } });
    // Started on its day: the next one is s4's.
    expect(on("2026-12-11")).toMatchObject({ milestone: { id: "s4" }, date: "2026-12-25" });
    // A day a lead set: the same.
    const dates = new Map([["s3", "2026-12-10"]]);
    expect(
      nextRitual({ ...base, today: "2026-12-10", dates, begunOn: new Map([["s3", "2026-12-10"]]) }),
    ).toMatchObject({ milestone: { id: "s4" } });
    // A retro on a Thursday, its sprint's session on the Friday (12-11) started: the retro was
    // the day before, so this is about the next sprint's; a retro on the session's day moves.
    const retro = (day: 4 | "last", today: string) =>
      nextRitual({ ...base, day, today, begunOn: new Map([["s3", "2026-12-11"]]) });
    expect(retro("last", "2026-12-11")).toMatchObject({ milestone: { id: "s4" } });
    expect(retro(4, "2026-12-10")).toMatchObject({ milestone: { id: "s3" } });
  });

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

describe("ritual schedule for the Calendar (#361)", () => {
  const all = { from: "2026-11-01", to: "2026-12-31" };
  const at = (
    held: string[],
    every: number,
    today: string,
    extra: Partial<Parameters<typeof ritualSchedule>[0]> = {},
  ) =>
    ritualSchedule({
      sprints,
      held: new Set(held),
      every,
      day: "last",
      today,
      ...all,
      ...extra,
    }).map((r) => `${r.date} ${r.milestone.id}`);

  it("shows held ones before today and every N sprints from the last one held", () => {
    // s1 had one; s2 didn't: only s1 shows in the past. Then every 2 from s1: s3.
    expect(at(["s1"], 2, "2026-12-01")).toEqual(["2026-11-13 s1", "2026-12-11 s3"]);
    expect(at(["s1"], 1, "2026-12-01")).toEqual([
      "2026-11-13 s1",
      "2026-12-11 s3",
      "2026-12-25 s4",
    ]);
    // None held yet: from the current sprint, every N.
    expect(at([], 2, "2026-11-20")).toEqual(["2026-11-27 s2", "2026-12-25 s4"]);
    // Agrees with the next one.
    expect(at(["s1"], 2, "2026-12-01")[1]).toContain(
      nextRitual({ sprints, held: new Set(["s1"]), every: 2, day: "last", today: "2026-12-01" })
        ?.date,
    );
  });

  it("keeps to from–to, and adds a session a lead scheduled in a skipped sprint", () => {
    expect(at(["s1"], 1, "2026-12-01", { from: "2026-12-01", to: "2026-12-20" })).toEqual([
      "2026-12-11 s3",
    ]);
    // Every 2 from s1 skips s2; a lead scheduled one in s2 all the same.
    expect(at(["s1"], 2, "2026-11-20", { dates: new Map([["s2", "2026-11-26"]]) })).toEqual([
      "2026-11-13 s1",
      "2026-11-26 s2",
      "2026-12-11 s3",
    ]);
    // A date set in the past for a sprint that didn't hold one doesn't show.
    expect(at([], 1, "2026-12-01", { dates: new Map([["s2", "2026-11-26"]]) })).toEqual([
      "2026-12-11 s3",
      "2026-12-25 s4",
    ]);
  });

  it("puts a held one on the day it took place, and shows one held in a skipped sprint", () => {
    // s1's session ran on Wed 11 Nov; the cadence day since moved. It stays on the 11th.
    expect(at(["s1"], 2, "2026-12-01", { heldOn: new Map([["s1", "2026-11-11"]]) })).toEqual([
      "2026-11-11 s1",
      "2026-12-11 s3",
    ]);
    // Every 2 from s1 skips s2, but one was held in s2 early (its day still ahead): it shows.
    expect(at(["s1", "s2"], 2, "2026-11-23")).toEqual([
      "2026-11-13 s1",
      "2026-11-27 s2",
      "2026-12-11 s3",
    ]);
  });

  it("lists each sprint's refinement meeting from today, skipping days off; none when off", () => {
    const off = (d: string) => d !== "2026-11-20" && !["Sat", "Sun"].includes(dow(d));
    expect(
      refinementSchedule({ sprints, day: "mid", ...all, today: "2026-11-01", workday: off }).map(
        (r) => r.date,
      ),
    ).toEqual(["2026-11-06", "2026-11-19", "2026-12-04", "2026-12-18"]);
    // Not before today: nothing says the past ones took place.
    expect(
      refinementSchedule({ sprints, day: "mid", ...all, today: "2026-11-20" }).map((r) => r.date),
    ).toEqual(["2026-11-20", "2026-12-04", "2026-12-18"]);
    expect(refinementSchedule({ sprints, day: "none", ...all, today: "2026-11-01" })).toEqual([]);
    expect(
      refinementSchedule({
        sprints,
        day: 2,
        from: "2026-12-01",
        to: "2026-12-20",
        today: "2026-11-01",
      }).map((r) => `${r.date} ${r.milestone.id}`),
    ).toEqual(["2026-12-09 s3"]);
  });
});

const dow = (d: string) =>
  ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
    new Date(`${d}T00:00:00Z`).getUTCDay()
  ] as string;
