import { describe, expect, it } from "vitest";
import { reminderWhen } from "./Remind.js";

describe("reminderWhen (#518)", () => {
  it("says today, tomorrow, or the day, with the time", () => {
    const now = new Date(2026, 10, 25, 15, 30);
    expect(reminderWhen(new Date(2026, 10, 25, 16, 30), now)).toBe("today 16:30");
    expect(reminderWhen(new Date(2026, 10, 26, 9, 0), now)).toBe("tomorrow 09:00");
    expect(reminderWhen(new Date(2026, 10, 30, 9, 0), now)).toBe("Mon 30 Nov, 09:00");
    // Another year says so.
    expect(reminderWhen(new Date(2027, 11, 5, 9, 0), now)).toBe("Sun 5 Dec 2027, 09:00");
  });
});
