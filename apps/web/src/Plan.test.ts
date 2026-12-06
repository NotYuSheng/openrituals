import { describe, expect, it } from "vitest";
import { droppedAssignees, move, nextSprint } from "./Plan.js";

describe("planning helpers", () => {
  it("picks the next sprint to start, else the one running now", () => {
    const m = (title: string, startDate: string, dueDate: string, state = "active") => ({
      title,
      state,
      startDate,
      dueDate,
    });
    const list = [m("S13", "2026-11-30", "2026-12-11"), m("S12", "2026-11-16", "2026-11-27")];
    expect(nextSprint(list, "2026-11-23")?.title).toBe("S13");
    expect(nextSprint(list, "2026-12-01")?.title).toBe("S13");
    expect(nextSprint([m("S12", "2026-11-16", "2026-11-27")], "2026-11-23")?.title).toBe("S12");
  });

  it("moves an item up or down, and not past the ends", () => {
    expect(move(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(move(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });
});

describe("planning texts", () => {
  it("says each person's availability and load in words", async () => {
    const { availabilityText, loadText, rangeText, sprintText } = await import("./Plan.js");
    expect(rangeText("2026-12-16", "2026-12-18")).toBe("16–18 Dec");
    expect(rangeText("2026-12-24", "2026-12-24")).toBe("24 Dec");
    expect(rangeText("2026-12-30", "2027-01-02")).toBe("30 Dec–2 Jan");
    expect(
      availabilityText({
        availableDays: 9,
        daysPerWeek: 5,
        timeOff: [
          {
            kind: "exam",
            name: "Exam",
            startDate: "2026-12-16",
            endDate: "2026-12-18",
            portion: "full",
          },
        ],
      }),
    ).toBe("9 working days · exam 16–18 Dec");
    expect(
      availabilityText({
        availableDays: 7,
        daysPerWeek: 3,
        timeOff: [
          {
            kind: "leave",
            name: "Leave",
            startDate: "2026-12-24",
            endDate: "2026-12-24",
            portion: "am",
          },
        ],
      }),
    ).toBe("7 working days · 3 days a week · leave 24 Dec (morning)");
    expect(loadText({ availableDays: 9, plannedDays: 7, load: 0.78 }, 0.8)).toBe(
      "7 of 9 d committed (78%) · under the 80% line",
    );
    expect(loadText({ availableDays: 7, plannedDays: 9, load: 1.29 }, 0.8)).toBe(
      "9 of 7 d committed (129%) · over capacity: move 2 d out",
    );
    // Float noise doesn't round the advice up: 9.3 of 9 is 0.3 d out.
    expect(loadText({ availableDays: 9, plannedDays: 9.3, load: 1.03 }, 0.8)).toBe(
      "9.3 of 9 d committed (103%) · over capacity: move 0.3 d out",
    );
    expect(sprintText({ startDate: "2026-12-14", dueDate: "2027-01-08" }, 13)).toBe(
      "Mon 14 Dec – Fri 8 Jan · 4 weeks · 13 working days after public holidays",
    );
  });
});

describe("droppedAssignees (#319)", () => {
  it("moves one share of a shared ticket, and leaves a drop where it is alone", () => {
    // One person: to the new one, or nobody.
    expect(droppedAssignees(["alex"], "alex", "sam")).toEqual(["sam"]);
    expect(droppedAssignees(["alex"], "alex", null)).toEqual([]);
    expect(droppedAssignees([], "", "sam")).toEqual(["sam"]);
    // Dropped back where it was: no change.
    expect(droppedAssignees(["alex"], "alex", "alex")).toBeNull();
    expect(droppedAssignees(["alex", "sam"], "alex", "alex")).toBeNull();
    // Shared: only the dragged column's share moves; already theirs, nothing.
    expect(droppedAssignees(["alex", "sam"], "alex", "jordan")).toEqual(["sam", "jordan"]);
    expect(droppedAssignees(["alex", "sam"], "alex", "sam")).toBeNull();
    // Shared, dropped on nobody's column: kept as it is.
    expect(droppedAssignees(["alex", "sam"], "alex", null)).toBeNull();
  });
});
