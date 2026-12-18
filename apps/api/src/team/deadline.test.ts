import { LEGACY_TIME_OFF_TYPES } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { namesList, noteLateStandups, remindInChat } from "./deadline.js";
import { pushAll } from "./notify.js";
import { remindStandups } from "./push.js";
import { MemoryAvailabilityStore } from "./store.js";

const roster = {
  groupId: 5,
  groupPath: "my-team",
  scope: "my-team",
  members: [
    { gitlabUserId: 1, username: "alex", name: "Alex", lead: false },
    { gitlabUserId: 2, username: "jordan", name: "Jordan", lead: true },
    { gitlabUserId: 3, username: "sam", name: "Sam", lead: false },
  ],
};

async function team(standup: Record<string, unknown>) {
  const store = new MemoryAvailabilityStore(LEGACY_TIME_OFF_TYPES);
  await store.saveRoster(roster);
  await store.setSettings(5, { standup: { timeZone: "UTC", ...standup } }, 2);
  // Sam posted on Monday 23 November.
  await store.saveStandup(5, {
    gitlabUserId: 3,
    date: "2026-11-23",
    milestone: null,
    tickets: [],
    done: "a",
    next: "b",
    blockers: "",
    notes: "",
    rag: "green",
    notWorking: false,
  });
  return store;
}
const kinds = async (store: MemoryAvailabilityStore, who: number) =>
  (await store.notifications(who, 10)).map((n) => `${n.kind}: ${n.text}`);

describe("standup deadlines (#183)", () => {
  it("tells people who haven't posted, once, at the deadline", async () => {
    const store = await team({ postBy: "09:30" });
    expect(await noteLateStandups(store, new Date("2026-11-23T09:29:00Z"))).toBe(0);
    expect(await noteLateStandups(store, new Date("2026-11-23T09:31:00Z"))).toBe(2);
    expect(await kinds(store, 1)).toEqual(["late: Due by 09:30"]);
    expect(await kinds(store, 2)).toEqual(["late: Due by 09:30"]);
    expect(await kinds(store, 3)).toEqual([]);
    // Once a day.
    expect(await noteLateStandups(store, new Date("2026-11-23T10:00:00Z"))).toBe(0);
  });

  it("tells leads who's late when the team asks, and nobody on a day off", async () => {
    const store = await team({ postBy: "09:30", lateToLeads: true });
    await noteLateStandups(store, new Date("2026-11-23T09:31:00Z"));
    expect(await kinds(store, 2)).toEqual(["team_late: Alex (due by 09:30)", "late: Due by 09:30"]);
    // Saturday isn't a standup day.
    expect(await noteLateStandups(store, new Date("2026-11-28T10:00:00Z"))).toBe(0);
  });

  it("sends no late notice to the person when the team turns it off, leads' still (#550)", async () => {
    const store = await team({ postBy: "09:30", lateToLeads: true, lateToPerson: false });
    expect(await noteLateStandups(store, new Date("2026-11-23T09:31:00Z"))).toBe(1);
    expect(await kinds(store, 1)).toEqual([]);
    expect(await kinds(store, 2)).toEqual(["team_late: Alex (due by 09:30)"]);
    const quiet = await team({ postBy: "09:30", lateToPerson: false });
    expect(await noteLateStandups(quiet, new Date("2026-11-23T09:31:00Z"))).toBe(0);
    expect(await kinds(quiet, 1)).toEqual([]);
  });

  it("leaves out people who don't do the work when the team says so (#313)", async () => {
    const store = await team({ postBy: "09:30" });
    // Jordan leads (product owner and facilitator, not a developer).
    await store.setSettings(
      5,
      { standup: { timeZone: "UTC", postBy: "09:30" }, members: { developersOnly: true } },
      2,
    );
    expect(await noteLateStandups(store, new Date("2026-11-23T09:31:00Z"))).toBe(1);
    expect(await kinds(store, 1)).toEqual(["late: Due by 09:30"]);
    expect(await kinds(store, 2)).toEqual([]);
    // Days Jordan chooses still count; so does a reminder on one.
    await store.setStandupDays(5, 2, [false, true, false, false, false, false, false], 2);
    // Alex and Sam (who posted only on Monday) too.
    expect(await noteLateStandups(store, new Date("2026-11-24T09:31:00Z"))).toBe(3);
    expect(await kinds(store, 2)).toEqual(["late: Due by 09:30"]);
    const sub = {
      gitlabUserId: 2,
      groupId: 5,
      groupPath: "my-team",
      scope: "my-team",
      endpoint: "https://push.example.com/jordan",
      p256dh: "K",
      auth: "A",
      standupTime: "09:00",
      timeZone: "UTC",
      activity: false,
    };
    await store.savePush(sub);
    const push = { publicKey: "K", send: async () => "sent" as const };
    expect(await remindStandups(store, push, new Date("2026-11-24T09:05:00Z"))).toBe(1);
    // Without them, no reminder on Wednesday.
    await store.setStandupDays(5, 2, null, 2);
    expect(await remindStandups(store, push, new Date("2026-11-25T09:05:00Z"))).toBe(0);
    // A live check wins over the kept roster: "idle", none; a developer now, reminded.
    expect(
      await remindStandups(store, push, new Date("2026-11-26T09:05:00Z"), async () => "idle"),
    ).toBe(0);
    expect(
      await remindStandups(store, push, new Date("2026-11-27T09:05:00Z"), async () => "member"),
    ).toBe(1);
  });

  it("does nothing without a deadline", async () => {
    const store = await team({});
    expect(await noteLateStandups(store, new Date("2026-11-23T23:00:00Z"))).toBe(0);
  });

  it("only just after the deadline, from the day it took effect", async () => {
    const store = await team({ postBy: "09:30" });
    // Hours later (a deadline set mid-afternoon, an outage): nothing.
    expect(await noteLateStandups(store, new Date("2026-11-23T16:00:00Z"))).toBe(0);
    const later = await team({ postBy: "09:30", postByFrom: "2026-11-24" });
    expect(await noteLateStandups(later, new Date("2026-11-23T09:31:00Z"))).toBe(0);
  });

  it("tries again next minute when a run fails partway", async () => {
    const store = await team({ postBy: "09:30" });
    const real = store.addNotifications.bind(store);
    let fail = true;
    store.addNotifications = async (list) => {
      if (fail) {
        fail = false;
        throw new Error("database blip");
      }
      return real(list);
    };
    expect(await noteLateStandups(store, new Date("2026-11-23T09:31:00Z"))).toBe(0);
    expect(await noteLateStandups(store, new Date("2026-11-23T09:32:00Z"))).toBe(2);
  });

  it("doesn't trust a team list nobody has loaded for days", async () => {
    const store = await team({ postBy: "09:30" });
    // The list was kept now; a week on, it's too old.
    expect(await noteLateStandups(store, new Date(Date.now() + 7 * 86_400_000))).toBe(0);
  });

  it("pushes late notices to browsers that take them, never as a reminder (#173)", async () => {
    const store = await team({ postBy: "09:30" });
    await store.savePush({
      gitlabUserId: 1,
      groupId: 5,
      groupPath: "my-team",
      scope: "my-team",
      endpoint: "https://push.example.com/alex",
      p256dh: "K",
      auth: "A",
      standupTime: null,
      timeZone: "UTC",
      activity: true,
    });
    const sent: { endpoint: string; payload: { title: string; body: string; url: string } }[] = [];
    const push = {
      publicKey: "K",
      send: async (
        sub: { endpoint: string },
        payload: { title: string; body: string; url: string },
      ) => {
        sent.push({ endpoint: sub.endpoint, payload });
        return "sent" as const;
      },
    };
    await noteLateStandups(store, new Date("2026-11-23T09:31:00Z"), push);
    await new Promise((r) => setTimeout(r, 20)); // pushed in the background
    expect(sent).toEqual([
      {
        endpoint: "https://push.example.com/alex",
        payload: expect.objectContaining({
          title: "OpenRituals",
          body: "Your standup isn't posted yet (due by 09:30)",
          url: "/today?group=my-team",
        }),
      },
    ]);
    // Notifications only: no standup reminder from this subscription.
    expect(await remindStandups(store, push, new Date("2026-11-23T23:00:00Z"))).toBe(0);
  });

  it("unsubscribes a browser whose owner left instead of pushing to it (#173)", async () => {
    const store = await team({});
    const sub = {
      gitlabUserId: 1,
      groupId: 5,
      groupPath: "my-team",
      scope: "my-team",
      endpoint: "https://push.example.com/left",
      p256dh: "K",
      auth: "A",
      standupTime: null,
      timeZone: "UTC",
      activity: true,
    };
    await store.savePush(sub);
    let sends = 0;
    const push = { publicKey: "K", send: async () => (sends++, "sent" as const) };
    const [added] = await store.addNotifications([
      {
        groupId: 5,
        groupPath: "my-team",
        recipient: 1,
        kind: "late",
        actor: { gitlabUserId: 0, name: "OpenRituals" },
        owner: { gitlabUserId: 1, username: "alex", name: "Alex" },
        date: "2026-11-23",
        responseId: null,
        onReply: false,
        text: "Due by 09:30",
      },
    ]);
    await pushAll(store, push, added ? [added] : [], async () => "gone");
    expect(sends).toBe(0);
    expect(await store.getPush(1, 5, sub.endpoint)).toBeNull();
  });
});

describe("the team chat's standup reminder (#93)", () => {
  const chat = () => {
    const posts: { url: string; body: unknown }[] = [];
    return { posts, post: async (url: string, body: unknown) => void posts.push({ url, body }) };
  };

  it("names who works today and hasn't posted, once, at its time", async () => {
    const store = await team({ chatReminderAt: "09:00", postBy: "09:30" });
    await store.setChatWebhook(5, "https://chat.example/hook", 2);
    const { posts, post } = chat();
    expect(await remindInChat(store, new Date("2026-11-23T08:59:00Z"), { postWebhook: post })).toBe(
      0,
    );
    expect(await remindInChat(store, new Date("2026-11-23T09:01:00Z"), { postWebhook: post })).toBe(
      1,
    );
    // Sam posted on Monday.
    expect(posts).toEqual([
      {
        url: "https://chat.example/hook",
        body: { text: "Standup: still waiting on Alex and Jordan (due by 09:30)." },
      },
    ]);
    expect(await remindInChat(store, new Date("2026-11-23T09:10:00Z"), { postWebhook: post })).toBe(
      0,
    );
  });

  it("goes through the team's Slack app when one is set (#543)", async () => {
    const store = await team({ chatReminderAt: "09:00", postBy: "09:30" });
    await store.setChatWebhook(5, "https://chat.example/hook", 2);
    await store.setSlackApp(
      5,
      { token: "sealed:xoxb-1", channel: "C0123ABCD", workspace: null },
      2,
    );
    const { posts, post } = chat();
    const calls: { method: string; token: string; body: Record<string, unknown> }[] = [];
    const connect = {
      postWebhook: post,
      secrets: {
        seal: (t: string) => `sealed:${t}`,
        open: (s: string) => s.replace(/^sealed:/, ""),
      },
      slack: async (method: string, token: string, body: Record<string, unknown>) => {
        calls.push({ method, token, body });
        return { ok: true };
      },
    };
    expect(await remindInChat(store, new Date("2026-11-23T09:01:00Z"), connect)).toBe(1);
    expect(posts).toEqual([]);
    expect(calls).toEqual([
      {
        method: "chat.postMessage",
        token: "xoxb-1",
        body: expect.objectContaining({
          channel: "C0123ABCD",
          text: "Standup: still waiting on Alex and Jordan (due by 09:30).",
        }),
      },
    ]);
  });

  it("sends nothing when everyone has posted or is away, and never names someone off", async () => {
    const store = await team({ chatReminderAt: "09:00" });
    await store.setChatWebhook(5, "https://chat.example/hook", 2);
    const { posts, post } = chat();
    // Saturday isn't a standup day.
    expect(await remindInChat(store, new Date("2026-11-28T09:01:00Z"), { postWebhook: post })).toBe(
      0,
    );
    // Alex is off on Tuesday; Jordan and Sam post.
    await store.createTimeOff("my-team", {
      gitlabUserId: 1,
      kind: "leave",
      startDate: "2026-11-24",
      endDate: "2026-11-24",
      portion: "full",
      reachable: false,
      note: "",
      createdBy: 1,
    } as never);
    for (const id of [2, 3]) {
      await store.saveStandup(5, {
        gitlabUserId: id,
        date: "2026-11-24",
        milestone: null,
        tickets: [],
        done: "a",
        next: "b",
        blockers: "",
        notes: "",
        rag: "green",
        notWorking: false,
      });
    }
    expect(await remindInChat(store, new Date("2026-11-24T09:01:00Z"), { postWebhook: post })).toBe(
      0,
    );
    expect(posts).toEqual([]);
  });

  it("is off without a time or a webhook, and isn't repeated after a failed post", async () => {
    const off = await team({});
    await off.setChatWebhook(5, "https://chat.example/hook", 2);
    const { post } = chat();
    expect(await remindInChat(off, new Date("2026-11-23T09:01:00Z"), { postWebhook: post })).toBe(
      0,
    );
    const noHook = await team({ chatReminderAt: "09:00" });
    expect(
      await remindInChat(noHook, new Date("2026-11-23T09:01:00Z"), { postWebhook: post }),
    ).toBe(0);
    const store = await team({ chatReminderAt: "09:00" });
    await store.setChatWebhook(5, "https://chat.example/hook", 2);
    const failing = async () => {
      throw new Error("down");
    };
    // A failed post isn't repeated (#93 review): it may have reached the chat.
    expect(
      await remindInChat(store, new Date("2026-11-23T09:01:00Z"), { postWebhook: failing }),
    ).toBe(0);
    expect(await remindInChat(store, new Date("2026-11-23T09:02:00Z"), { postWebhook: post })).toBe(
      0,
    );
    // A reminder that starts tomorrow (set after its time) doesn't post today.
    const later = await team({ chatReminderAt: "09:00", chatReminderFrom: "2026-11-24" });
    await later.setChatWebhook(5, "https://chat.example/hook", 2);
    expect(await remindInChat(later, new Date("2026-11-23T09:01:00Z"), { postWebhook: post })).toBe(
      0,
    );
    expect(await remindInChat(later, new Date("2026-11-24T09:01:00Z"), { postWebhook: post })).toBe(
      1,
    );
  });

  it("leaves out accounts now listed as not people, and names are plain text (#93 review)", async () => {
    const store = await team({ chatReminderAt: "09:00" });
    await store.setChatWebhook(5, "https://chat.example/hook", 2);
    await store.setSettings(
      5,
      { standup: { timeZone: "UTC", chatReminderAt: "09:00" }, members: { notPeople: ["Alex"] } },
      2,
    );
    await store.saveRoster({
      ...roster,
      members: roster.members.map((m) => (m.gitlabUserId === 2 ? { ...m, name: "<!channel>" } : m)),
    });
    const { posts, post } = chat();
    expect(await remindInChat(store, new Date("2026-11-23T09:01:00Z"), { postWebhook: post })).toBe(
      1,
    );
    const text = (posts[0]?.body as { text: string }).text;
    expect(text).not.toContain("Alex");
    expect(text).not.toContain("<!channel>");
  });

  it("lists names in plain English", () => {
    expect(namesList(["Alex"])).toBe("Alex");
    expect(namesList(["Alex", "Sam"])).toBe("Alex and Sam");
    expect(namesList(["Alex", "Jordan", "Sam"])).toBe("Alex, Jordan and Sam");
  });
});
