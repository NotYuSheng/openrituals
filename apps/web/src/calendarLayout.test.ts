import type { CalendarEvent } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import {
  dateRange,
  type FilterKind,
  monthGrid,
  monthRange,
  shiftMonth,
  shown,
  VISIBLE_LANES,
  weekSegments,
  withKind,
} from "./calendarLayout.js";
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

describe("multi-day bars (#136)", () => {
  const week = [
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
    "2026-12-04",
    "2026-12-05",
    "2026-12-06",
  ];
  const ev = (id: string, kind: CalendarEvent["kind"], start: string, end: string) => ({
    id,
    kind,
    start,
    end,
    title: id,
    person: null,
    ref: null,
    url: null,
  });
  it("clips each event to the week and packs lanes so nothing overlaps", () => {
    const { segments, more } = weekSegments(week, [
      ev("t1", "ticket", "2026-12-01", "2026-12-02"),
      ev("sprint", "sprint", "2026-11-11", "2026-12-07"),
      ev("t2", "ticket", "2026-12-02", "2026-12-04"),
      ev("off", "time_off", "2026-12-03", "2026-12-03"),
      ev("t3", "ticket", "2026-12-02", "2026-12-02"),
    ]);
    const by = (id: string) => segments.find((g) => g.event.id === id);
    // The sprint first, across the whole week, going on both sides.
    expect(by("sprint")).toMatchObject({
      lane: 0,
      startCol: 1,
      endCol: 7,
      continuesBefore: true,
      continuesAfter: true,
    });
    expect(by("t2")).toMatchObject({ lane: 1, startCol: 3, endCol: 5 });
    expect(by("t1")).toMatchObject({ lane: 2, startCol: 2, endCol: 3 });
    // No two in a lane overlap.
    for (const a of segments)
      for (const b of segments)
        if (a !== b && a.lane === b.lane)
          expect(a.endCol < b.startCol || b.endCol < a.startCol).toBe(true);
    // No row free on its day: counted as "+N more" there, not drawn.
    expect(by("t3")).toBeUndefined();
    expect(more[2]).toBe(1);
    expect(segments.every((g) => g.lane < VISIBLE_LANES)).toBe(true);
  });

  it("shows a crowded event on the days it fits, and counts only the full ones", () => {
    const { segments, more } = weekSegments(week, [
      // Sprint first (Wed), then longer ones: b all week, c Tue–Sun; "long" (Mon–Fri) last.
      ev("a", "sprint", "2026-12-02", "2026-12-02"),
      ev("b", "ticket", "2026-11-30", "2026-12-06"),
      ev("c", "ticket", "2026-12-01", "2026-12-06"),
      ev("long", "ticket", "2026-11-30", "2026-12-04"),
    ]);
    const long = segments.filter((g) => g.event.id === "long").map((g) => g.startCol);
    // Mon, Tue, Thu, Fri drawn; Wed (full) in "+1 more".
    expect(long).toEqual([1, 2, 4, 5]);
    expect(more).toEqual([0, 0, 1, 0, 0, 0, 0]);
  });

  it("filters kinds and writes date ranges", () => {
    const hidden = new Set<FilterKind>(["tickets"]);
    expect(shown({ kind: "ticket" }, hidden)).toBe(false);
    expect(shown({ kind: "due" }, hidden)).toBe(false);
    expect(shown({ kind: "sprint" }, hidden)).toBe(true);
    // Rituals (#361) have a filter of their own.
    expect(shown({ kind: "ritual" }, hidden)).toBe(true);
    expect(shown({ kind: "ritual" }, new Set<FilterKind>(["ritual"]))).toBe(false);
    expect(dateRange("2026-12-01", "2026-12-04")).toBe("Tue 1 – Fri 4 Dec");
    expect(dateRange("2026-11-30", "2026-12-02")).toBe("Mon 30 Nov – Wed 2 Dec");
    expect(dateRange("2026-12-01", "2026-12-01")).toBe("Tue 1 Dec");
  });
});
