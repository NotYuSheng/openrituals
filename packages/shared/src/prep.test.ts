import { describe, expect, it } from "vitest";
import { ownWorkingDaysBefore, type Prep, PrepSchema, prepWarning } from "./prep.js";

const none = new Set<string>();
const off = (startDate: string, endDate: string, portion: "full" | "am" | "pm" = "full") => ({
  startDate,
  endDate,
  portion,
});

describe("days to get ready in (#579)", () => {
  // Thu 31 Dec 2026.
  const day = "2026-12-31";
  const from = (
    pattern: Parameters<typeof ownWorkingDaysBefore>[2] = [],
    timeOff: Parameters<typeof ownWorkingDaysBefore>[3] = [],
    holidays = none,
    n = 3,
  ) => ownWorkingDaysBefore(day, n, pattern, timeOff, holidays);

  it("counts back in weekdays when nothing else is set", () => {
    // Mon 28 Dec, and the weekend before it.
    expect(from()).toBe("2026-12-26");
    expect(from([], [], none, 2)).toBe("2026-12-29");
    expect(from([], [], none, 0)).toBe(day);
  });
  it("skips public holidays, leave and days they don't work", () => {
    expect(from([], [], new Set(["2026-12-29"]))).toBe("2026-12-25");
    // A holiday right before the first day shows it too.
    expect(from([], [], new Set(["2026-12-29"]), 1)).toBe("2026-12-29");
    expect(from([], [], new Set(["2026-12-29"]), 2)).toBe("2026-12-26");
    expect(from([], [], new Set(["2026-12-25"]))).toBe("2026-12-25");
    // Away from the Monday up to the session: shown before they go.
    expect(from([], [off("2026-12-28", day)], new Set(["2026-12-25"]))).toBe("2026-12-22");
    // Mondays and Tuesdays only.
    expect(from([1, 1, 0, 0, 0, 0, 0])).toBe("2026-12-22");
  });
  it("counts a part day", () => {
    expect(from([], [off("2026-12-30", "2026-12-30", "am")])).toBe("2026-12-26");
    expect(from([1, 1, 0.5, 1, 1, 0, 0])).toBe("2026-12-26");
  });
  it("counts weekdays for someone with no working days set, or away all along", () => {
    expect(from([0, 0, 0, 0, 0, 0, 0], [], new Set(["2026-12-30"]))).toBe("2026-12-25");
    expect(from([], [off("2026-01-01", day)])).toBe("2026-12-28");
  });
});

describe("warning that the session is close (#581)", () => {
  const prep = (done: boolean[], over: Partial<Prep> = {}) =>
    PrepSchema.parse({
      ritual: {
        kind: "session",
        name: "Sprint session",
        date: "2027-01-06",
        milestone: { id: "m", title: "Sprint 2" },
      },
      from: "2026-12-31",
      shown: true,
      lastDay: "2027-01-05",
      items: done.map((d, i) => ({
        id: `i${i}`,
        part: "review",
        who: "everyone",
        text: "Do it",
        link: null,
        done: d,
      })),
      ...over,
    });
  it("warns from the last working day, and more on the day", () => {
    expect(prepWarning(prep([true, false]), "2027-01-04")).toBeNull();
    expect(prepWarning(prep([true, false]), "2027-01-05")).toEqual({
      level: "soon",
      left: 1,
      total: 2,
    });
    expect(prepWarning(prep([false]), "2027-01-06")?.level).toBe("today");
    // Left open overnight: the session's over.
    expect(prepWarning(prep([false]), "2027-01-07")).toBeNull();
    // Away up to the session: from the day before they go.
    expect(prepWarning(prep([false], { lastDay: "2026-12-31" }), "2026-12-31")?.level).toBe("soon");
  });
  it("says nothing once it's done, or they're ready", () => {
    expect(prepWarning(prep([true, true]), "2027-01-06")).toBeNull();
    const ready = { readyAt: "2027-01-05T09:00:00Z" };
    expect(prepWarning(prep([false], ready), "2027-01-06")).toBeNull();
    expect(prepWarning(prep([false], { shown: false }), "2027-01-06")).toBeNull();
  });
});
