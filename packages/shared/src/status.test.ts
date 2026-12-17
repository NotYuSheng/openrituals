import { describe, expect, it } from "vitest";
import {
  DEFAULT_STATUS_LABELS,
  isStarted,
  labelledStatuses,
  StatusLabelsSchema,
  ticketStatus,
} from "./status.js";

const open = (labels: string[]) => ({ state: "open" as const, labels });

describe("isStarted", () => {
  it("counts a held-up ticket as started, but not one only blocked (#533)", () => {
    const L = DEFAULT_STATUS_LABELS;
    const at = (labels: string[], timeSpent = 0) =>
      isStarted({ state: "open", labels, timeSpent }, L);
    const [doing, blocked, waiting] = [L.in_progress[0], L.blocked[0], L.waiting[0]] as string[];
    expect(at([])).toBe(false);
    expect(at([], 60)).toBe(true);
    expect(at([doing as string])).toBe(true);
    expect(at([doing as string, blocked as string])).toBe(true);
    expect(at([waiting as string])).toBe(true);
    expect(at([blocked as string])).toBe(false);
  });
});

describe("ticketStatus", () => {
  it("maps labels to statuses in any case", () => {
    expect(ticketStatus(open(["Status::Review"]), DEFAULT_STATUS_LABELS)).toEqual({
      status: "review",
      conflict: [],
    });
    expect(ticketStatus(open(["frontend"]), DEFAULT_STATUS_LABELS).status).toBe("not_started");
    expect(ticketStatus({ state: "closed", labels: [] }, DEFAULT_STATUS_LABELS).status).toBe(
      "done",
    );
  });

  it("uses the team's own labels", () => {
    const map = { ...DEFAULT_STATUS_LABELS, in_progress: ["wip"] };
    expect(ticketStatus(open(["WIP"]), map).status).toBe("in_progress");
    expect(ticketStatus(open(["doing"]), map).status).toBe("not_started");
  });

  it("refuses a label under two statuses, in any case", () => {
    const r = StatusLabelsSchema.safeParse({ review: ["review"], done: ["Review"] });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toBe('"Review" is already a Review label');
  });

  it("flags more than one status, showing the most urgent", () => {
    const r = ticketStatus(open(["status::done", "blocked", "doing"]), DEFAULT_STATUS_LABELS);
    expect(r).toEqual({ status: "blocked", conflict: ["in_progress", "blocked", "done"] });
    // Two labels for the same status aren't a conflict.
    expect(
      ticketStatus(open(["blocked", "status::blocked"]), DEFAULT_STATUS_LABELS).conflict,
    ).toEqual([]);
    expect(labelledStatuses(open([]), DEFAULT_STATUS_LABELS)).toEqual([]);
  });
});
