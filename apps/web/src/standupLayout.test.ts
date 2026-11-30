import type { AvailabilityResponse } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { MARK, offReason } from "./standupLayout.js";

const data = (over: Partial<AvailabilityResponse> = {}): AvailabilityResponse => ({
  group: { id: 5, path: "my-team", name: "My Team" },
  from: "2026-11-23",
  to: "2026-11-29",
  me: { gitlabUserId: 3, lead: false },
  people: [
    {
      gitlabUserId: 3,
      username: "sam",
      name: "Sam",
      avatarUrl: null,
      lead: false,
      pattern: [1, 1, 1, 1, 0, 0, 0],
      patternSet: true,
    },
  ],
  timeOff: [],
  holidays: [],
  ...over,
});

describe("offReason", () => {
  it("says why someone isn't working, or null when they are", () => {
    expect(offReason(data(), 3, "2026-11-23")).toBeNull();
    expect(offReason(data(), 3, "2026-11-27")).toBe("not one of your working days");
    expect(
      offReason(
        data({ holidays: [{ date: "2026-11-24", name: "Founders' Day", calendarId: "c" }] }),
        3,
        "2026-11-24",
      ),
    ).toBe("a public holiday (Founders' Day)");
    const exam = {
      id: "t",
      gitlabUserId: 3,
      kind: "exam" as const,
      startDate: "2026-11-25",
      endDate: "2026-11-25",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy: 3,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    expect(offReason(data({ timeOff: [exam] }), 3, "2026-11-25")).toBe("exam");
    // A morning off still leaves the afternoon to work.
    expect(offReason(data({ timeOff: [{ ...exam, portion: "am" }] }), 3, "2026-11-25")).toBeNull();
  });

  it("gives every mark words, not just a colour", () => {
    for (const m of Object.values(MARK)) expect(m.label.length).toBeGreaterThan(0);
  });
});
