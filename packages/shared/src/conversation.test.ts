import { describe, expect, it } from "vitest";
import { threadCursor, threadPage } from "./conversation.js";

const threads = ["a", "b", "c", "d", "e"].map((id, i) => ({
  id,
  createdAt: `2026-11-2${i}T09:00:00.000Z`,
}));
const at = (id: string) => threadCursor(threads.find((t) => t.id === id) as (typeof threads)[0]);

describe("threadPage (#538)", () => {
  it("gives the newest, then the ones before, until there are none", () => {
    const first = threadPage(threads, { limit: 2 });
    expect(first).toEqual({ ids: ["d", "e"], start: at("d"), hasOlder: true });
    const second = threadPage(threads, { limit: 2, before: at("d") });
    expect(second).toEqual({ ids: ["b", "c"], start: at("b"), hasOlder: true });
    expect(threadPage(threads, { limit: 2, before: at("b") })).toEqual({
      ids: ["a"],
      start: at("a"),
      hasOlder: false,
    });
  });

  it("gives everything without a limit", () => {
    expect(threadPage(threads, {}).ids).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("reaches back to what's loaded, or to a linked message's thread", () => {
    expect(threadPage(threads, { limit: 2, from: at("c") }).ids).toEqual(["c", "d", "e"]);
    expect(threadPage(threads, { limit: 2, thread: "b" }).ids).toEqual(["b", "c", "d", "e"]);
    // Newer than the page already, or not there: the page as it is.
    expect(threadPage(threads, { limit: 2, thread: "e" }).ids).toEqual(["d", "e"]);
    expect(threadPage(threads, { limit: 2, thread: "x" }).ids).toEqual(["d", "e"]);
  });

  it("keeps its place when the message a cursor points at is deleted", () => {
    const left = threads.filter((t) => t.id !== "c");
    expect(threadPage(left, { limit: 1, from: at("c") }).ids).toEqual(["d", "e"]);
    expect(threadPage(left, { limit: 1, before: at("c") }).ids).toEqual(["b"]);
  });

  it("is empty for an empty conversation", () => {
    expect(threadPage([], { limit: 2 })).toEqual({ ids: [], start: null, hasOlder: false });
  });
});
