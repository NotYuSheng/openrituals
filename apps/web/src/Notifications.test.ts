import type { Notification } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { notificationSentence } from "./Notifications.js";

const n = (over: Partial<Notification>): Notification => ({
  id: "n1",
  kind: "reply",
  group: "my-team",
  actor: { gitlabUserId: 1, name: "Alex", avatarUrl: null },
  update: { gitlabUserId: 3, username: "sam", name: "Sam", date: "2026-11-24" },
  message: null,
  onReply: false,
  inReply: true,
  text: "",
  createdAt: "2026-11-24T10:00:00Z",
  read: false,
  ...over,
});

describe("notification sentences (#173)", () => {
  it("says what happened in the team conversation, and leads to the message (#323)", async () => {
    const { notificationUrl } = await import("@openrituals/shared");
    const m = n({ kind: "team_mention", message: "m1" });
    expect(notificationSentence(m, 3)).toBe("mentioned you in the team conversation");
    expect(notificationSentence(n({ kind: "team_reply", message: "m1" }), 3)).toBe(
      "replied to your message in the team conversation",
    );
    expect(notificationUrl(m)).toBe("/rituals/standup?group=my-team&message=m1");
  });

  it("says what happened, from your side", () => {
    expect(notificationSentence(n({}), 3)).toBe("replied to your update");
    expect(notificationSentence(n({ kind: "help" }), 3)).toBe("offered to help with your update");
    expect(notificationSentence(n({ kind: "reaction", text: "👍" }), 3)).toBe(
      "reacted 👍 to your update",
    );
    expect(notificationSentence(n({ kind: "reaction", text: "🙏", onReply: true }), 2)).toBe(
      "reacted 🙏 to your reply on Sam's update",
    );
    expect(notificationSentence(n({ kind: "thread_reply" }), 2)).toBe("replied on Sam's update");
    expect(notificationSentence(n({ kind: "mention" }), 2)).toBe(
      "mentioned you in a reply on Sam's update",
    );
    expect(notificationSentence(n({ kind: "mention", inReply: false }), 2)).toBe(
      "mentioned you in Sam's update",
    );
  });
});
