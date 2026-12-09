import { describe, expect, it } from "vitest";
import { notificationSentence } from "./notifications.js";
import { type Reminder, reminderExcerpt, reminderFor, reminderPresets } from "./reminders.js";

describe("remind me (#518)", () => {
  it("keeps the start of an item's text, plain and on one line", () => {
    expect(reminderExcerpt("**Review** the [logs](https://x.example/a)\n\nby `Friday`")).toBe(
      "Review the logs by Friday",
    );
    expect(reminderExcerpt("Fix core#12 in retry_backoff, *now*")).toBe(
      "Fix core#12 in retry_backoff, now",
    );
    expect(reminderExcerpt("> quoted\n- item")).toBe("quoted item");
    expect(reminderExcerpt("😀".repeat(140))).toBe("😀".repeat(140));
    const long = reminderExcerpt("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(140);
    expect(long.endsWith("…")).toBe(true);
  });

  it("offers an hour, three hours, tomorrow morning and next Monday morning, in local time", () => {
    // A Wednesday afternoon.
    const now = new Date(2026, 10, 25, 15, 30);
    const [hour, three, tomorrow, monday] = reminderPresets(now).map((p) => p.at);
    expect(hour?.getTime()).toBe(now.getTime() + 3_600_000);
    expect(three?.getTime()).toBe(now.getTime() + 3 * 3_600_000);
    expect(tomorrow).toEqual(new Date(2026, 10, 26, 9, 0));
    expect(monday).toEqual(new Date(2026, 10, 30, 9, 0));
    // From a Monday: the next one, a week on.
    expect(reminderPresets(new Date(2026, 10, 30, 8, 0))[3]?.at).toEqual(
      new Date(2026, 11, 7, 9, 0),
    );
  });

  it("matches a reminder to its item", () => {
    const r = {
      kind: "update",
      group: "my-team",
      owner: { username: "Sam", name: "Sam" },
      date: "2026-11-23",
      responseId: null,
      messageId: null,
    } as unknown as Reminder;
    const sam = { kind: "update", username: "sam", date: "2026-11-23" } as const;
    expect(reminderFor(r, "my-team", sam)).toBe(true);
    // Sam's update in another team is another item.
    expect(reminderFor(r, "other-team", sam)).toBe(false);
    expect(reminderFor(r, "my-team", { ...sam, date: "2026-11-24" })).toBe(false);
    expect(reminderFor(r, "my-team", { kind: "message", id: "x" })).toBe(false);
  });

  it("says what a reminder notification is about", () => {
    const n = {
      kind: "reminder",
      update: { gitlabUserId: 3, username: "sam", name: "Sam", date: "2026-11-23" },
      message: null,
      onReply: true,
    } as unknown as Parameters<typeof notificationSentence>[0];
    expect(notificationSentence(n, 4)).toBe("a reminder about a reply on Sam's update");
    expect(notificationSentence({ ...n, onReply: false }, 3)).toBe("a reminder about your update");
    expect(notificationSentence({ ...n, message: "m1" }, 4)).toBe(
      "a reminder about a message in the team conversation",
    );
  });
});
