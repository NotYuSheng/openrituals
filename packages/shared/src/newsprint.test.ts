import { describe, expect, it } from "vitest";
import { nextTitle, overlappingSprints, suggestNextSprint } from "./newsprint.js";

describe("the next sprint (#175)", () => {
  it("numbers on from the last title", () => {
    expect(nextTitle("Sprint 13")).toBe("Sprint 14");
    expect(nextTitle("Sprint 09")).toBe("Sprint 10");
    expect(nextTitle("2026-S4 (core)")).toBe("2026-S5 (core)");
    expect(nextTitle("Launch")).toBe("Launch 2");
    expect(nextTitle("Sprint 13 (2026)")).toBe("Sprint 14 (2026)");
    expect(nextTitle("S7 core")).toBe("S8 core");
    expect(nextTitle("Sprint 99999999999999999999")).toBe("Sprint 100000000000000000000");
  });

  it("starts the working day after the latest sprint ends, as long as it was", () => {
    const sprints = [
      { title: "Sprint 1", startDate: "2026-11-02", dueDate: "2026-11-13" },
      // Ends on a Friday; two weeks long (a Monday to the Friday after).
      { title: "Sprint 2", startDate: "2026-11-16", dueDate: "2026-11-27" },
      { title: "Release", startDate: null, dueDate: "2026-12-31" },
    ];
    expect(suggestNextSprint(sprints, "2026-11-20")).toEqual({
      title: "Sprint 3",
      startDate: "2026-11-30",
      dueDate: "2026-12-11",
    });
  });

  it("follows sprints, not a release or quarter that ends later", () => {
    const m = [
      { title: "Sprint 13", startDate: "2026-11-16", dueDate: "2026-11-27" },
      { title: "Q4 Release", startDate: "2026-10-01", dueDate: "2026-12-31" },
    ];
    expect(suggestNextSprint(m, "2026-11-20").title).toBe("Sprint 14");
  });

  it("never ends on a weekend, even with nothing to go on", () => {
    // A Wednesday start: two weeks on is a Tuesday.
    expect(suggestNextSprint([], "2026-12-02")).toEqual({
      title: "Sprint 1",
      startDate: "2026-12-02",
      dueDate: "2026-12-15",
    });
  });

  it("never ends on a weekend", () => {
    // Wednesday to Monday, 26 days: the next one would end on a Sunday.
    const s = [{ title: "Sprint 2", startDate: "2026-11-11", dueDate: "2026-12-07" }];
    expect(suggestNextSprint(s, "2026-12-05")).toEqual({
      title: "Sprint 3",
      startDate: "2026-12-08",
      dueDate: "2027-01-01",
    });
  });

  it("starts from today with nothing to go on, and finds overlaps", () => {
    expect(suggestNextSprint([], "2026-12-05")).toMatchObject({
      title: "Sprint 1",
      startDate: "2026-12-07",
    });
    const s = [{ title: "Sprint 2", startDate: "2026-11-16", dueDate: "2026-11-27" }];
    expect(overlappingSprints(s, "2026-11-27", "2026-12-11")).toHaveLength(1);
    expect(overlappingSprints(s, "2026-11-30", "2026-12-11")).toHaveLength(0);
  });
});
