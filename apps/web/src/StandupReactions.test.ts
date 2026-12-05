import type { StandupResponse } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { nameList, parseReactionSet, reactionGroups } from "./StandupReactions.js";

const reaction = (id: string, author: number, text: string, on: string | null = null) =>
  ({
    id,
    owner: 1,
    date: "2026-11-24",
    author,
    kind: "reaction",
    text,
    on,
    editedAt: null,
    replyTo: null,
    createdAt: "2026-11-24T10:00:00Z",
  }) satisfies StandupResponse;

describe("reactions (#172)", () => {
  const all: StandupResponse[] = [
    reaction("a", 2, "👍"),
    reaction("b", 3, "🎉"),
    reaction("c", 3, "👍"),
    reaction("d", 2, "🙏", "reply-1"),
    { ...reaction("e", 2, "Nice"), kind: "reply" },
  ];

  it("groups a target's reactions by emoji, in first-used order, with yours", () => {
    const update = reactionGroups(all, null, 3);
    expect(update.map((g) => `${g.emoji} ${g.authors.join(",")}`)).toEqual(["👍 2,3", "🎉 3"]);
    expect(update.map((g) => g.mine?.id)).toEqual(["c", "b"]);
    expect(reactionGroups(all, "reply-1", 3)).toEqual([{ emoji: "🙏", authors: [2], mine: null }]);
    expect(reactionGroups(all, "reply-2", 3)).toEqual([]);
  });

  it("lists names in words", () => {
    expect(nameList([])).toBe("");
    expect(nameList(["Alex"])).toBe("Alex");
    expect(nameList(["Alex", "Sam"])).toBe("Alex and Sam");
    expect(nameList(["Alex", "Sam", "Jordan"])).toBe("Alex, Sam and Jordan");
  });

  it("reads the quick set as typed, each emoji once", () => {
    expect(parseReactionSet("👍 🎉, 👀")).toEqual(["👍", "🎉", "👀"]);
    expect(parseReactionSet("👍🎉👍")).toEqual(["👍", "🎉"]);
    expect(parseReactionSet("🧑‍💻 👍🏽")).toEqual(["🧑‍💻", "👍🏽"]);
    expect(parseReactionSet("  ")).toEqual([]);
    // Other separators, and a heart typed without its emoji form.
    expect(parseReactionSet("👍；🎉、👀; ❤")).toEqual(["👍", "🎉", "👀", "❤️"]);
    // Not emoji: left in for the API to name.
    expect(parseReactionSet("👍 ok")).toEqual(["👍", "o", "k"]);
  });
});
