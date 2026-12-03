import { describe, expect, it } from "vitest";
import { syncedAgo } from "./SprintPanel.js";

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
    (date) => ({ date, weekend: false, today: false, monthStart: false }),
  );
  it("puts time off on the person's lane, clipped to the chart", async () => {
    const { laneTimeOff } = await import("./SprintPanel.js");
    const off = laneTimeOff(
      { days },
      {
        people: [{ gitlabUserId: 2, username: "alex" }] as never,
        timeOff: [
          { gitlabUserId: 2, kind: "exam", startDate: "2026-12-02", endDate: "2026-12-09" },
          { gitlabUserId: 2, kind: "leave", startDate: "2026-11-01", endDate: "2026-11-02" },
          { gitlabUserId: 9, kind: "leave", startDate: "2026-12-01", endDate: "2026-12-01" },
        ] as never,
      },
    );
    expect(off.get("@alex")).toEqual([{ startCol: 3, endCol: 6, label: "Exam" }]);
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
