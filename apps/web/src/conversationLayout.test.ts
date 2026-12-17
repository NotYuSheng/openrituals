import type { TeamConversation, TeamMessage } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { foldAnswers, newestOf, othersSince, withOlder } from "./conversationLayout.js";

const m = (id: string, minute: number, author = 2): TeamMessage => ({
  id,
  author,
  milestone: null,
  text: id,
  replyTo: null,
  reactions: [],
  createdAt: `2026-11-23T09:${String(minute).padStart(2, "0")}:00.000Z`,
  editedAt: null,
  pinned: null,
});
const person = (gitlabUserId: number, name: string) => ({
  gitlabUserId,
  username: name.toLowerCase(),
  name,
  avatarUrl: null,
});
const page = (over: Partial<TeamConversation>): TeamConversation => ({
  group: { id: 5, path: "my-team", name: "My team" },
  milestone: null,
  messages: [],
  start: null,
  hasOlder: false,
  pinned: [],
  canPin: false,
  people: [],
  reactions: [],
  ...over,
});

describe("the team conversation's layout (#538)", () => {
  it("folds a long thread's earlier answers, never just one", () => {
    expect(foldAnswers([1, 2, 3, 4])).toEqual({ folded: [], shown: [1, 2, 3, 4] });
    expect(foldAnswers([1, 2, 3, 4, 5])).toEqual({ folded: [1, 2], shown: [3, 4, 5] });
  });

  it("puts an older page before what's loaded, each message and person once", () => {
    const now = page({
      messages: [m("c", 3)],
      people: [person(2, "Alex")],
      start: "c",
      hasOlder: true,
    });
    const older = page({
      messages: [m("a", 1, 3), m("c", 3)],
      people: [person(2, "Alex"), person(3, "Sam")],
      start: "a",
    });
    const both = withOlder(now, older);
    expect(both.messages.map((x) => x.id)).toEqual(["a", "c"]);
    expect(both.people.map((x) => x.name)).toEqual(["Alex", "Sam"]);
    expect(both).toMatchObject({ start: "a", hasOlder: false });
  });

  it("counts others' messages since, not yours, in the order written", () => {
    const all = [m("a", 1), m("d", 4), m("mine", 5, 4), m("b", 2)];
    expect(newestOf(all)).toBe(m("mine", 5).createdAt);
    expect(othersSince(all, m("a", 1).createdAt, 4).map((x) => x.id)).toEqual(["b", "d"]);
    expect(othersSince(all, null, 4)).toEqual([]);
  });
});
