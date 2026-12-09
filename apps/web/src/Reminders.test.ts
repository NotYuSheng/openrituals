import { describe, expect, it } from "vitest";
import { suggestedReminder } from "./Reminders.js";

describe("the reminder's time offered on Today (#497)", () => {
  const here = "Asia/Singapore";
  it("is the usual standup time, else half an hour before the deadline, else 09:30", () => {
    expect(suggestedReminder({ time: "10:00", postBy: "11:00", timeZone: here }, here)).toBe(
      "10:00",
    );
    expect(suggestedReminder({ time: null, postBy: "11:00", timeZone: here }, here)).toBe("10:30");
    // Never after the deadline; one just after midnight has no half hour before it.
    expect(suggestedReminder({ time: "10:00", postBy: "09:30", timeZone: here }, here)).toBe(
      "09:00",
    );
    expect(suggestedReminder({ time: null, postBy: "00:10", timeZone: null }, here)).toBe("09:30");
    expect(suggestedReminder({ time: null, postBy: null, timeZone: null }, here)).toBe("09:30");
  });
  it("doesn't use the team's times when its time zone isn't this browser's", () => {
    expect(
      suggestedReminder({ time: "10:00", postBy: null, timeZone: "Europe/London" }, here),
    ).toBe("09:30");
    // Two names for one zone are the same zone.
    expect(
      suggestedReminder({ time: "10:00", postBy: null, timeZone: "Asia/Calcutta" }, "Asia/Kolkata"),
    ).toBe("10:00");
    // Same clock in winter, not in summer: not the same zone (#497 review).
    expect(
      suggestedReminder(
        { time: "10:00", postBy: null, timeZone: "Europe/London" },
        "Africa/Abidjan",
      ),
    ).toBe("09:30");
  });
});
