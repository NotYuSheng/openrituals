import { describe, expect, it } from "vitest";
import {
  DEFAULT_STATUS_LABELS,
  labelledStatuses,
  StatusLabelsSchema,
  ticketStatus,
} from "./status.js";

const open = (labels: string[]) => ({ state: "open" as const, labels });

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
