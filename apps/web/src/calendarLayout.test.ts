import type { CalendarEvent } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { monthGrid, monthRange, shiftMonth, withKind } from "./calendarLayout.js";
import { holidaySummary } from "./HolidayCalendars.js";
import { nextRitualText } from "./NextRitual.js";
import { everyOf } from "./TeamSettings.js";

const ev = (over: Partial<CalendarEvent>): CalendarEvent => ({
  id: "x",
  kind: "due",
  start: "2026-12-04",
  end: "2026-12-04",
  title: "Due: Ticket",
  person: null,
  ref: null,
  url: null,
  timeOffType: null,
  ...over,
});

describe("calendar layout", () => {
  it("covers whole weeks, Monday to Sunday", () => {
    expect(monthRange("2026-12")).toEqual({ from: "2026-11-30", to: "2027-01-03" });
    expect(monthRange("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("places sprints on their first and last day, and time off on every day", () => {
    const weeks = monthGrid(
      "2026-12",
      [
        ev({ id: "s", kind: "sprint", start: "2026-11-30", end: "2026-12-11", title: "Sprint 3" }),
        ev({
          id: "t",
          kind: "time_off",
          start: "2026-12-02",
          end: "2026-12-03",
          title: "Alex: Exam",
        }),
        ev({ id: "d" }),
      ],
      "2026-12-02",
    );
    expect(weeks).toHaveLength(5);
    const day = (date: string) => weeks.flat().find((d) => d.date === date);
    expect(day("2026-11-30")?.entries.map((e) => e.label)).toEqual(["Sprint 3 starts"]);
    expect(day("2026-11-30")?.inMonth).toBe(false);
    expect(day("2026-12-03")?.entries.map((e) => e.label)).toEqual(["Alex: Exam"]);
    expect(day("2026-12-04")?.entries.map((e) => e.kind)).toEqual(["due"]);
    expect(day("2026-12-11")?.entries.map((e) => e.label)).toEqual(["Sprint 3 ends"]);
    expect(day("2026-12-02")?.isToday).toBe(true);
  });

  it("names the kind only where the label doesn't already", () => {
    expect(withKind("due", "Due: Ticket")).toBe("Due: Ticket");
    expect(withKind("holiday", "Founders' Day")).toBe("Holiday: Founders' Day");
    expect(withKind("time_off", "Alex: Exam")).toBe("Time off: Alex: Exam");
  });
});

describe("calendar entries as drafted", () => {
  it("shortens starts and dues, and marks open ones past due", async () => {
    const { entryView } = await import("./Calendar.js");
    expect(
      entryView(
        { kind: "start", label: "Starts: Load-test harness", ref: "my-team/core#46" },
        "2026-11-12",
        "2026-11-29",
      ),
    ).toEqual({ style: "start", text: "▸ core#46 Load-test harness" });
    expect(
      entryView(
        { kind: "due", label: "Due: Load-test harness", ref: "my-team/core#46" },
        "2026-11-18",
        "2026-11-29",
      ),
    ).toEqual({ style: "late", text: "core#46 due · open: Load-test harness" });
    expect(
      entryView(
        { kind: "due", label: "Due: Clustering", ref: "my-team/app#108" },
        "2026-12-04",
        "2026-11-29",
      ),
    ).toEqual({ style: "due", text: "app#108 due: Clustering" });
    expect(
      entryView({ kind: "holiday", label: "Founders' Day", ref: null }, "2026-12-02", "2026-11-29"),
    ).toEqual({ style: "holiday", text: "Holiday: Founders' Day" });
  });
});

describe("holiday summary on Availability (#141)", () => {
  it("names each calendar with its days, singular when one", () => {
    expect(holidaySummary([])).toBe("none yet");
    expect(
      holidaySummary([
        { name: "Singapore", holidays: 22 },
        { name: "Company day", holidays: 1 },
      ]),
    ).toBe("Singapore (22 days), Company day (1 day)");
  });
});

describe("next retro and session (#133)", () => {
  it("says when, and how often", () => {
    expect(
      nextRitualText("retro", {
        milestone: { id: "m", title: "Sprint 4" },
        date: "2026-12-25",
        every: 2,
      }),
    ).toBe("Next retro: Sprint 4 · Fri 25 Dec (every 2 sprints).");
    expect(nextRitualText("sprint session", null)).toBe(
      "No sprint is planned for the next sprint session yet.",
    );
  });
});

describe("every N sprints as typed (#133)", () => {
  it("reads a whole number from 1 to 6", () => {
    expect([everyOf(""), everyOf("3"), everyOf("13"), everyOf("0"), everyOf("2.6")]).toEqual([
      1, 3, 6, 1, 3,
    ]);
  });
});
