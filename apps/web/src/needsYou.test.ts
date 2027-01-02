import { describe, expect, it } from "vitest";
import { type Needs, needsYou } from "./needsYou.js";

const none: Needs = {
  standup: false,
  standupLate: false,
  overdue: 0,
  asks: 0,
  reviews: 0,
  checklist: false,
  checklistToday: null,
  drafts: 0,
  followUps: 0,
  noEstimate: 0,
  unread: 0,
};

describe("what needs you on Today (#603)", () => {
  it("says each part, and the parts add up to the total", () => {
    expect(needsYou(none)).toEqual({ count: 0, parts: [], late: false });
    expect(needsYou({ ...none, standup: true, checklist: true, reviews: 2, unread: 1 })).toEqual({
      count: 5,
      parts: [
        "Your standup",
        "2 merge requests to review",
        "Your checklist",
        "1 unread notification",
      ],
      late: false,
    });
    const all = { ...none, standup: true, checklist: true };
    for (const k of [
      "overdue",
      "asks",
      "reviews",
      "drafts",
      "followUps",
      "noEstimate",
      "unread",
    ] as const)
      all[k] = 1;
    expect(needsYou(all)).toMatchObject({ count: 9 });
    expect(needsYou(all).parts).toHaveLength(9);
  });

  it("is late for an overdue ticket, or a standup past its time that's still due", () => {
    expect(needsYou({ ...none, overdue: 1 }).late).toBe(true);
    expect(needsYou({ ...none, standup: true, standupLate: true })).toMatchObject({
      parts: ["Your standup, which is late"],
      late: true,
    });
    expect(needsYou({ ...none, standupLate: true }).late).toBe(false);
    expect(needsYou({ ...none, checklist: true, checklistToday: "Retro" })).toMatchObject({
      parts: ["Your checklist, for today's retro"],
      late: true,
    });
    expect(needsYou({ ...none, checklistToday: "Retro" }).late).toBe(false);
  });
});
