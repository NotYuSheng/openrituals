import { LEGACY_TIME_OFF_TYPES } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { chartHolidays, syncedAgo } from "./SprintPanel.js";

describe("syncedAgo", () => {
  const now = Date.parse("2026-12-01T09:00:00Z");
  it("reads naturally", () => {
    expect(syncedAgo("2026-12-01T08:59:30Z", now)).toBe("just now");
    expect(syncedAgo("2026-12-01T08:57:00Z", now)).toBe("3 min ago");
    expect(syncedAgo("2026-12-01T07:00:00Z", now)).toBe("2 h ago");
    expect(syncedAgo("2026-11-28T09:00:00Z", now)).toBe("3 days ago");
  });
});

describe("roadmap lane extras", () => {
  const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map(
    (date) => ({ date, weekend: false, today: false, monthStart: false, month: date.slice(0, 7) }),
  );
  const colOf = (date: string) => days.findIndex((d) => d.date === date) + 1;
  it("puts time off on the person's lane, clipped, stacked and with half days named", async () => {
    const { laneTimeOff } = await import("./SprintPanel.js");
    const t = (
      id: string,
      uid: number,
      kind: string,
      startDate: string,
      endDate: string,
      portion = "full",
    ) => ({
      id,
      gitlabUserId: uid,
      kind,
      startDate,
      endDate,
      portion,
    });
    const off = laneTimeOff(
      { days, colOf, unit: "day", lastDay: "2026-12-04" },
      {
        people: [{ gitlabUserId: 2, username: "alex" }] as never,
        types: LEGACY_TIME_OFF_TYPES,
        timeOff: [
          t("a", 2, "exam", "2026-12-02", "2026-12-09"),
          t("b", 2, "leave", "2026-11-01", "2026-11-02"),
          t("c", 9, "leave", "2026-12-01", "2026-12-01"),
          t("d", 2, "leave", "2026-12-03", "2026-12-03", "am"),
        ] as never,
      },
    );
    expect(off.get("@alex")).toEqual([
      expect.objectContaining({
        id: "a",
        startCol: 3,
        endCol: 6,
        row: 1,
        label: "Exam",
        // Its own end, past the chart (#573).
        dates: "2026-12-02 to 2026-12-09",
      }),
      // Overlaps the exam: the next row down.
      expect.objectContaining({
        id: "d",
        startCol: 4,
        endCol: 5,
        row: 2,
        label: "Leave (morning)",
        dates: "2026-12-03",
      }),
    ]);
    // Each in its type's look (#150).
    // Found among the team's types (a stand-in would have the plain "?" mark).
    expect(off.get("@alex")?.map((o) => o.type.mark)).toEqual(["E", "L"]);
    expect(off.size).toBe(1);
  });

  it("says each person's capacity, and flags more estimated than available", async () => {
    const { laneCapacity } = await import("./SprintPanel.js");
    const cap = laneCapacity({
      hoursPerDay: 8,
      people: [
        { username: "alex", availableDays: 10, estimate: 15 * 8 * 3600, spent: 2 * 8 * 3600 },
        { username: "sam", availableDays: null, estimate: 0, spent: 0 },
      ] as never,
    });
    expect(cap.get("@alex")).toEqual({
      text: "10 d available · ~15 d estimated · 2 d logged",
      over: true,
    });
    expect(cap.get("@sam")).toEqual({ text: "~0 d estimated", over: false });
  });

  it("names the sprint's span", async () => {
    const { sprintSpan } = await import("./SprintPanel.js");
    expect(sprintSpan("2026-11-11", "2026-12-07")).toBe("11 Nov – 7 Dec · 4 weeks");
    expect(sprintSpan(null, "2026-12-07")).toBeNull();
  });
});

describe("chartHolidays (#599)", () => {
  it("lists the chart's own, by date, one in two calendars once", () => {
    const h = (date: string, name: string, off: "all" | "am" | "pm", calendarId = "c1") => ({
      date,
      name,
      off,
      calendarId,
    });
    expect(
      chartHolidays(
        { days: [{ date: "2026-12-21" }] as never, lastDay: "2026-12-31" },
        {
          holidays: [
            h("2026-12-25", "Christmas Day", "all"),
            h("2026-12-25", "Christmas Day", "all", "c2"),
            h("2026-12-24", "Christmas Eve", "pm"),
            h("2027-01-01", "New Year's Day", "all"),
          ],
        },
      ),
    ).toEqual([
      { date: "2026-12-24", name: "Christmas Eve", off: "pm" },
      { date: "2026-12-25", name: "Christmas Day", off: "all" },
    ]);
  });
});
