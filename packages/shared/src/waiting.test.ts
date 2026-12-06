import { describe, expect, it } from "vitest";
import { DEFAULT_STATUS_LABELS, ticketStatus } from "./status.js";
import { dayOf, followUpDue, followUpText, isWaiting, quietDays } from "./waiting.js";

const open = (labels: string[]) => ({ labels, state: "open" as const });

describe("waiting (#273)", () => {
  it("is a status of its own, outranked only by blocked", () => {
    expect(ticketStatus(open(["Status::Waiting"]), DEFAULT_STATUS_LABELS).status).toBe("waiting");
    expect(ticketStatus(open(["waiting", "doing"]), DEFAULT_STATUS_LABELS)).toEqual({
      status: "waiting",
      conflict: ["in_progress", "waiting"],
    });
    expect(ticketStatus(open(["waiting", "blocked"]), DEFAULT_STATUS_LABELS).status).toBe(
      "blocked",
    );
    expect(isWaiting(open(["waiting"]), DEFAULT_STATUS_LABELS)).toBe(true);
    expect(isWaiting({ labels: ["waiting"], state: "closed" }, DEFAULT_STATUS_LABELS)).toBe(false);
    expect(isWaiting(open(["waiting", "blocked"]), DEFAULT_STATUS_LABELS)).toBe(false);
  });

  it("counts quiet days on the team's calendar", () => {
    // 23:30 UTC on the 1st is already the 2nd in Singapore.
    expect(dayOf("2026-12-01T23:30:00Z", "Asia/Singapore")).toBe("2026-12-02");
    expect(dayOf("2026-12-01T23:30:00Z", null)).toBe("2026-12-01");
    expect(dayOf("2026-12-01T23:30:00Z", "Not/AZone")).toBe("2026-12-01");
    expect(quietDays({ updatedAt: "2026-12-01T23:30:00Z" }, "2026-12-07", "Asia/Singapore")).toBe(
      5,
    );
    expect(quietDays({ updatedAt: "2026-12-01T23:30:00Z" }, "2026-12-07", null)).toBe(6);
    expect(quietDays({ updatedAt: null }, "2026-12-07", null)).toBeNull();
    expect(quietDays({}, "2026-12-07", null)).toBeNull();
  });

  it("asks for a follow-up once quiet for the team's days, never with 0", () => {
    expect(followUpDue(4, 5)).toBe(false);
    expect(followUpDue(5, 5)).toBe(true);
    expect(followUpDue(40, 0)).toBe(false);
    expect(followUpDue(null, 5)).toBe(false);
    expect(followUpText(1)).toBe("No change in 1 day: follow up?");
    expect(followUpText(6)).toBe("No change in 6 days: follow up?");
  });
});
