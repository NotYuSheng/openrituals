import { describe, expect, it, vi } from "vitest";
import { DELETE_REPLY_QUESTION, deleteReply } from "./StandupResponses.js";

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
