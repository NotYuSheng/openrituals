import { describe, expect, it, vi } from "vitest";
import { DELETE_REPLY_QUESTION, deleteReply, shouldRecordSeen } from "./StandupResponses.js";

describe("deleteReply (#169)", () => {
  it("asks first and deletes nothing when cancelled", async () => {
    const confirm = vi.fn(() => false);
    const remove = vi.fn(async () => {});
    expect(await deleteReply(confirm, remove)).toBe(false);
    expect(confirm).toHaveBeenCalledWith(DELETE_REPLY_QUESTION);
    expect(remove).not.toHaveBeenCalled();
  });

  it("deletes once confirmed", async () => {
    const remove = vi.fn(async () => {});
    expect(await deleteReply(() => true, remove)).toBe(true);
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("shouldRecordSeen (#171)", () => {
  const entry = { gitlabUserId: 1, date: "2026-11-24", notWorking: false };
  const feed = (
    readReceipts: "auto" | "manual" | "off",
    responses: { author: number; kind: "seen" | "reply" }[] = [],
  ) => ({
    me: { gitlabUserId: 3 },
    people: [
      { gitlabUserId: 1, name: "Alex" },
      { gitlabUserId: 3, name: "Sam" },
    ],
    conversation: { readReceipts, reactions: [], deadline: null, timeZone: null },
    responses: responses.map((r, i) => ({
      id: `r${i}`,
      owner: 1,
      date: "2026-11-24",
      text: "",
      on: null,
      replyTo: null,
      editedAt: null,
      createdAt: "2026-11-24T10:00:00Z",
      ...r,
    })),
  });

  it("records once, on someone else's update, in automatic mode", () => {
    expect(shouldRecordSeen(feed("auto"), entry)).toBe(true);
    expect(shouldRecordSeen(feed("auto", [{ author: 3, kind: "reply" }]), entry)).toBe(true);
    expect(shouldRecordSeen(feed("auto", [{ author: 3, kind: "seen" }]), entry)).toBe(false);
  });

  it("not for your own update, a day off, or in manual or off mode", () => {
    expect(shouldRecordSeen(feed("auto"), { ...entry, gitlabUserId: 3 })).toBe(false);
    expect(shouldRecordSeen(feed("auto"), { ...entry, notWorking: true })).toBe(false);
    expect(shouldRecordSeen(feed("manual"), entry)).toBe(false);
    expect(shouldRecordSeen(feed("off"), entry)).toBe(false);
    // An account the team lists as not a person isn't in people.
    expect(shouldRecordSeen({ ...feed("auto"), me: { gitlabUserId: 9 } }, entry)).toBe(false);
  });
});

describe("the Mark as seen / unseen button (#193)", () => {
  it("shows in manual mode, and in automatic mode to take yours back or mark it again", async () => {
    const { seenToggleShown } = await import("./StandupResponses.js");
    const base = { seen: false, undone: false, onPage: true, canWatch: true };
    expect(seenToggleShown({ ...base, receipts: "manual" })).toBe(true);
    expect(seenToggleShown({ ...base, receipts: "off", seen: true })).toBe(false);
    expect(seenToggleShown({ ...base, receipts: "auto" })).toBe(false);
    expect(seenToggleShown({ ...base, receipts: "auto", seen: true })).toBe(true);
    expect(seenToggleShown({ ...base, receipts: "auto", undone: true })).toBe(true);
    expect(seenToggleShown({ ...base, receipts: "auto", onPage: false, canWatch: false })).toBe(
      true,
    );
  });
});
