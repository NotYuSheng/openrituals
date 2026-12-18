import { describe, expect, it } from "vitest";
import { chatTarget, sendChat } from "./chat.js";
import { MemoryAvailabilityStore } from "./store.js";

describe("the team chat adapter (#543)", () => {
  const app = { token: "sealed", channel: "C0123ABCD", workspace: null };

  it("prefers the Slack app, and falls back to the webhook, or nothing", async () => {
    const store = new MemoryAvailabilityStore();
    const secrets = { seal: (t: string) => t, open: () => "xoxb-1" };
    expect(await chatTarget({ store, secrets }, 5)).toBeNull();
    await store.setChatWebhook(5, "https://chat.example/hook", 1);
    expect(await chatTarget({ store, secrets }, 5)).toEqual({
      kind: "webhook",
      url: "https://chat.example/hook",
    });
    await store.setSlackApp(5, app, 1);
    expect(await chatTarget({ store, secrets }, 5)).toEqual({
      kind: "slack",
      token: "xoxb-1",
      channel: "C0123ABCD",
    });
  });

  it("refuses to post with a token it can't open, rather than using the webhook", async () => {
    const store = new MemoryAvailabilityStore();
    await store.setChatWebhook(5, "https://chat.example/hook", 1);
    await store.setSlackApp(5, app, 1);
    const posted: string[] = [];
    const connect = {
      store,
      secrets: { seal: (t: string) => t, open: () => null },
      postWebhook: async (url: string) => void posted.push(url),
    };
    const target = await chatTarget(connect, 5);
    expect(target).toMatchObject({ kind: "slack", token: null });
    await expect(sendChat(connect, target!, { text: "hi" })).rejects.toThrow(/save it again/);
    expect(posted).toEqual([]);
  });

  it("turns Slack's error codes into what a lead can do", async () => {
    const slack = async () => ({ ok: false, error: "channel_not_found" });
    await expect(
      sendChat({ slack }, { kind: "slack", token: "xoxb-1", channel: "C1" }, { text: "hi" }),
    ).rejects.toThrow(
      "Slack refused the post: Slack can't find that channel; check the channel ID",
    );
    const odd = async () => ({ ok: false, error: "something_new" });
    await expect(
      sendChat({ slack: odd }, { kind: "slack", token: "xoxb-1", channel: "C1" }, { text: "hi" }),
    ).rejects.toThrow("Slack refused the post: something_new");
  });
});
