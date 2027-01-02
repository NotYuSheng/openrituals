import type { TeamConversation, TeamMessage } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { newestOf, othersSince, quoteOf, withOlder } from "./conversationLayout.js";

const m = (id: string, minute: number, author = 2): TeamMessage => ({
  id,
  author,
  milestone: null,
  text: id,
  replyTo: null,
  quotes: null,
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
  quoted: [],
  start: null,
  hasOlder: false,
  pinned: [],
  canPin: false,
  people: [],
  reactions: [],
  ...over,
});

describe("the team conversation's layout (#538)", () => {
  it("finds what an answer quotes, here or further back, or says it's gone (#623)", () => {
    const [a, b] = [m("a", 1), m("b", 2)];
    const data = page({ messages: [a], quoted: [b] });
    expect(quoteOf({ quotes: "a", replyTo: "a" }, data)).toBe(a);
    expect(quoteOf({ quotes: "b", replyTo: "a" }, data)).toBe(b);
    expect(quoteOf({ quotes: null, replyTo: "a" }, data)).toBe("gone");
    expect(quoteOf({ quotes: null, replyTo: null }, data)).toBeNull();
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

describe("messages in a row (#614)", () => {
  const m = (author: number, at: string) => ({ author, createdAt: `2026-11-23T${at}:00` });
  it("carry on for the same person within five minutes", async () => {
    const { carriesOn } = await import("./conversationLayout.js");
    expect(carriesOn(m(2, "09:00"), m(2, "09:05"))).toBe(true);
    expect(carriesOn(m(2, "09:00"), m(2, "09:06"))).toBe(false);
    expect(carriesOn(m(2, "09:00"), m(3, "09:01"))).toBe(false);
    expect(carriesOn(undefined, m(2, "09:00"))).toBe(false);
    expect(carriesOn(m(2, "23:58"), { author: 2, createdAt: "2026-11-24T00:01:00" })).toBe(false);
  });
});
