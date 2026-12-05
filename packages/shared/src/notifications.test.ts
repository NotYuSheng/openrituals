import { describe, expect, it } from "vitest";
import { clip, notificationRecipients, updateMentions } from "./notifications.js";

const people = [
  { gitlabUserId: 1, username: "alex" },
  { gitlabUserId: 2, username: "sam" },
  { gitlabUserId: 3, username: "jordan" },
];
const base = { author: 3, owner: 2, text: "", earlierRepliers: [], people };
const as = (m: Map<number, string>) => Object.fromEntries(m);

describe("who hears about a response (#173)", () => {
  it("tells the update's author about a reply, help or reaction, never yourself", () => {
    expect(as(notificationRecipients({ ...base, kind: "reply", text: "On it" }))).toEqual({
      2: "reply",
    });
    expect(as(notificationRecipients({ ...base, kind: "help" }))).toEqual({ 2: "help" });
    expect(as(notificationRecipients({ ...base, kind: "reaction", text: "👍" }))).toEqual({
      2: "reaction",
    });
    expect(as(notificationRecipients({ ...base, kind: "seen" }))).toEqual({});
    expect(as(notificationRecipients({ ...base, owner: 3, kind: "reply", text: "x" }))).toEqual({});
  });

  it("tells a comment's author when it's answered, below a mention (#206)", () => {
    // Jordan answers Alex's comment on Sam's update; Alex had replied before.
    const reply = { ...base, kind: "reply" as const, text: "Yes", earlierRepliers: [1] };
    expect(as(notificationRecipients({ ...reply, answeredAuthor: 1 }))).toEqual({
      1: "comment_reply",
      2: "reply",
    });
    // Answering Sam's own comment: "replied to your comment" for Sam.
    expect(as(notificationRecipients({ ...reply, answeredAuthor: 2 }))).toEqual({
      1: "thread_reply",
      2: "comment_reply",
    });
    // A mention wins; answering yourself tells you nothing.
    expect(
      as(notificationRecipients({ ...reply, text: "@alex yes", answeredAuthor: 1 })),
    ).toMatchObject({ 1: "mention" });
    expect(as(notificationRecipients({ ...reply, answeredAuthor: 3 }))).toEqual({
      1: "thread_reply",
      2: "reply",
    });
  });

  it("tells a reply's author about a reaction to it", () => {
    expect(
      as(notificationRecipients({ ...base, kind: "reaction", text: "🙏", replyAuthor: 1 })),
    ).toEqual({ 1: "reaction" });
  });

  it("tells others in the conversation, and mentions win", () => {
    expect(
      as(
        notificationRecipients({
          ...base,
          kind: "reply",
          text: "@alex can you look? cc @SAM",
          earlierRepliers: [1, 3],
        }),
      ),
    ).toEqual({ 1: "mention", 2: "mention" });
    expect(
      as(notificationRecipients({ ...base, kind: "reply", text: "ok", earlierRepliers: [1, 3] })),
    ).toEqual({ 2: "reply", 1: "thread_reply" });
  });

  it("leaves out anyone who isn't one of the team's people", () => {
    expect(
      as(
        notificationRecipients({
          ...base,
          kind: "reply",
          text: "@bot hi",
          earlierRepliers: [9],
          people: [...people, { gitlabUserId: 8, username: "other" }].slice(1),
        }),
      ),
    ).toEqual({ 2: "reply" });
  });
});

describe("mentions in an update (#173)", () => {
  it("finds each mentioned person once, with the field that mentions them", () => {
    expect(
      updateMentions(["Parser with @alex", "Review from @jordan and @alex", ""], 2, people),
    ).toEqual([
      { gitlabUserId: 1, text: "Parser with @alex" },
      { gitlabUserId: 3, text: "Review from @jordan and @alex" },
    ]);
    expect(updateMentions(["Talked to @sam"], 2, people)).toEqual([]); // yourself
  });
});

describe("clip (#173)", () => {
  it("cuts by characters, never inside an emoji", () => {
    expect(clip(`${"a".repeat(199)}🎉🎉`)).toBe(`${"a".repeat(199)}🎉`);
    expect(clip("short")).toBe("short");
  });
});

describe("mentions Markdown leaves alone (#179)", () => {
  it("skips a link's label and ~~~ and indented code, as the page does", () => {
    const people = [{ gitlabUserId: 1, username: "alex" }];
    expect(updateMentions(["See [@alex's doc](https://example.com)"], 9, people)).toEqual([]);
    expect(updateMentions(["~~~\n@alex\n~~~"], 9, people)).toEqual([]);
    expect(updateMentions(["Before\n\n    @alex in code"], 9, people)).toEqual([]);
    expect(updateMentions(["Ask @alex"], 9, people)).toHaveLength(1);
  });
});
