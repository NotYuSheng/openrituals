import { type AvailabilityResponse, LEGACY_TIME_OFF_TYPES } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { responsesForMe, unhelpedAsks } from "./StandupResponses.js";
import {
  asksFor,
  currentSprint,
  MARK,
  offReason,
  oldestOpenSprint,
  openingSprint,
  pastFeed,
  sprintOn,
  ticketChoices,
} from "./standupLayout.js";
import { writesRef } from "./Today.js";

const data = (over: Partial<AvailabilityResponse> = {}): AvailabilityResponse => ({
  group: { id: 5, path: "my-team", name: "My Team" },
  from: "2026-11-23",
  to: "2026-11-29",
  me: { gitlabUserId: 3, lead: false },
  people: [
    {
      gitlabUserId: 3,
      username: "sam",
      name: "Sam",
      avatarUrl: null,
      lead: false,
      pattern: [1, 1, 1, 1, 0, 0, 0],
      patternSet: true,
    },
  ],
  timeOff: [],
  holidays: [],
  types: LEGACY_TIME_OFF_TYPES,
  ...over,
});

describe("offReason", () => {
  it("says why someone isn't working, or null when they are", () => {
    expect(offReason(data(), 3, "2026-11-23")).toBeNull();
    expect(offReason(data(), 3, "2026-11-27")).toBe("not one of your working days");
    expect(
      offReason(
        data({
          holidays: [{ date: "2026-11-24", name: "Founders' Day", off: "all", calendarId: "c" }],
        }),
        3,
        "2026-11-24",
      ),
    ).toBe("a day off for everyone (Founders' Day)");
    const exam = {
      id: "t",
      gitlabUserId: 3,
      kind: "exam" as const,
      startDate: "2026-11-25",
      endDate: "2026-11-25",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy: 3,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    expect(offReason(data({ timeOff: [exam] }), 3, "2026-11-25")).toBe("exam");
    // A morning off still leaves the afternoon to work.
    expect(offReason(data({ timeOff: [{ ...exam, portion: "am" }] }), 3, "2026-11-25")).toBeNull();
  });

  it("gives the pattern as the reason before any time off on that day", () => {
    const leave = {
      id: "t",
      gitlabUserId: 3,
      kind: "leave" as const,
      startDate: "2026-11-23",
      endDate: "2026-11-29",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy: 3,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    expect(offReason(data({ timeOff: [leave] }), 3, "2026-11-27")).toBe(
      "not one of your working days",
    );
    expect(offReason(data({ timeOff: [leave] }), 3, "2026-11-24")).toBe("leave");
  });

  it("gives every mark words, not just a colour", () => {
    for (const m of Object.values(MARK)) expect(m.label.length).toBeGreaterThan(0);
  });
});

describe("currentSprint", () => {
  const m = (
    title: string,
    startDate: string | null,
    dueDate: string | null,
    state = "active",
  ) => ({
    title,
    state,
    startDate,
    dueDate,
  });
  it("picks the sprint running today, not the latest one", () => {
    // GitLab's order: latest due first.
    const list = [
      m("Sprint 13", "2026-11-30", "2026-12-11"),
      m("Sprint 12", "2026-11-16", "2026-11-27"),
      m("Sprint 11", "2026-11-02", "2026-11-13", "closed"),
    ];
    expect(currentSprint(list, "2026-11-23")?.title).toBe("Sprint 12");
    // Between sprints: the next one due.
    expect(currentSprint(list, "2026-11-28")?.title).toBe("Sprint 13");
    expect(currentSprint([m("Undated", null, null)], "2026-11-23")?.title).toBe("Undated");
    expect(currentSprint([], "2026-11-23")).toBeNull();
    // A longer milestone covering today too: the latest to start (#311).
    expect(currentSprint([m("Q4", "2026-10-01", "2026-12-31"), ...list], "2026-11-23")?.title).toBe(
      "Sprint 12",
    );
    // Started without a due date: running.
    expect(
      currentSprint(
        [m("Sprint 13", "2026-11-30", "2026-12-11"), m("Sprint 12", "2026-11-16", null)],
        "2026-11-23",
      )?.title,
    ).toBe("Sprint 12");
  });
  it("opens pages on the running sprint once the next is created (#311)", () => {
    // The next sprint created early, active, listed first.
    const list = [
      m("Sprint 3", "2026-12-08", "2026-12-31"),
      m("Sprint 2", "2026-11-11", "2026-12-07"),
      m("Sprint 1", "2026-10-26", "2026-11-06", "closed"),
    ];
    expect(openingSprint(list, "2026-12-06")?.title).toBe("Sprint 2");
    expect(openingSprint(list, "2026-12-08")?.title).toBe("Sprint 3");
    // Only closed ones: the first.
    expect(openingSprint([m("Sprint 1", null, null, "closed")], "2026-12-06")?.title).toBe(
      "Sprint 1",
    );
    expect(openingSprint([], "2026-12-06")).toBeNull();
    // A quarter milestone also covering today: the sprint, the latest to start.
    const withQuarter = [m("Q4", "2026-10-01", "2026-12-31"), ...list];
    expect(openingSprint(withQuarter, "2026-12-06")?.title).toBe("Sprint 2");
    // Started, no due date: running, not the later sprint.
    const undated = [m("Sprint 3", "2026-12-08", "2026-12-31"), m("Sprint 2", "2026-11-11", null)];
    expect(openingSprint(undated, "2026-12-06")?.title).toBe("Sprint 2");
    // Between sprints: the open one that just ended, not the one yet to start...
    const gap = [
      m("Sprint 3", "2026-12-07", "2026-12-18"),
      m("Sprint 2", "2026-11-23", "2026-12-04"),
    ];
    expect(openingSprint(gap, "2026-12-05")?.title).toBe("Sprint 2");
    expect(openingSprint(gap, "2026-12-06")?.title).toBe("Sprint 2");
    // ...unless it ended over a week ago.
    const stale = [
      m("Sprint 3", "2026-12-20", "2026-12-31"),
      m("Sprint 2", "2026-11-23", "2026-12-04"),
    ];
    expect(openingSprint(stale, "2026-12-15")?.title).toBe("Sprint 3");
  });
});

describe("postedMessage", () => {
  it("says where the standup went, and what failed", async () => {
    const { postedMessage } = await import("./Today.js");
    const base = {
      gitlabUserId: 3,
      date: "2026-11-23",
      milestone: null,
      tickets: [],
      done: "",
      next: "",
      blockers: "",
      rag: "green" as const,
      notWorking: false,
      updatedAt: "2026-11-23T09:00:00Z",
      editedAt: null,
      notes: "",
      ahead: false,
    };
    expect(postedMessage({ ...base, shared: { chat: null, comments: [] } })).toBe("Posted.");
    expect(
      postedMessage({
        ...base,
        shared: {
          chat: { ok: true, error: null, draftId: null },
          comments: [
            { ref: "my-team/core#1", ok: true, error: null, draftId: null },
            { ref: "my-team/core#2", ok: false, error: "GitLab answered 403", draftId: null },
          ],
        },
      }),
    ).toBe(
      "Posted. Sent to the chat. Commented on my-team/core#1. No comment on my-team/core#2: GitLab answered 403.",
    );
    // An agent's shares became drafts (#31).
    expect(
      postedMessage({
        ...base,
        shared: {
          chat: { ok: false, error: null, draftId: "d1" },
          comments: [{ ref: "my-team/core#1", ok: false, error: null, draftId: "d2" }],
        },
      }),
    ).toBe(
      "Posted. The chat post is waiting for approval in the Inbox. Comments on my-team/core#1 are waiting in the Inbox.",
    );
  });
});

describe("standup page texts", () => {
  it("names the day and counts the sprint's working days", async () => {
    const { longDay, sprintDay } = await import("./Today.js");
    expect(longDay("2026-12-01")).toBe("Tue 1 Dec");
    const sprint = { startDate: "2026-11-09", dueDate: "2026-12-04" };
    expect(sprintDay(sprint, "2026-12-01")).toEqual({ n: 17, total: 20 });
    expect(sprintDay(sprint, "2026-12-05")).toBeNull();
    expect(sprintDay({ startDate: null, dueDate: null }, "2026-12-01")).toBeNull();
  });
});

describe("ticket choices", () => {
  const issue = (n: number, who: string[]) => ({
    ref: `my-team/core#${n}`,
    title: n === 7 ? "Parser retry" : `Ticket ${n}`,
    assignees: who.map((username) => ({ username })),
  });
  const items = Array.from({ length: 30 }, (_, i) => issue(i + 1, i < 12 ? ["sam"] : ["alex"]));
  const mrs = [{ ref: "my-team/core!3", title: "Docs" }];
  const missing = (ref: string) => ({ ref, title: "gone" });
  const base = {
    items,
    mergeRequests: mrs,
    picked: [] as string[],
    pinned: [] as string[],
    myUsername: "sam",
    showAll: false,
    query: "",
    expanded: false,
    missing,
  };
  const refs = (r: { shown: { ref: string }[] }) => r.shown.map((c) => c.ref);

  it("offers yours first, a few at a time, and the rest on request", () => {
    const r = ticketChoices(base);
    expect(r.shown).toHaveLength(8);
    expect(r.total).toBe(13); // 12 of Sam's issues and one merge request
    expect(r.more).toBe(5);
    expect(ticketChoices({ ...base, expanded: true }).shown).toHaveLength(13);
    expect(ticketChoices({ ...base, showAll: true }).total).toBe(31);
  });

  it("puts yours in the order given: what you're on, then soonest due (#404)", () => {
    // Even numbers in progress; due dates fall as the number rises.
    const rank = (i: { ref: string }) => {
      const n = Number(i.ref.split("#")[1]);
      return [n % 2 === 0 ? 0 : 1, `2026-12-${String(40 - n).padStart(2, "0")}`] as [
        number,
        string,
      ];
    };
    const shown = refs(ticketChoices({ ...base, rank, expanded: true }));
    expect(shown.slice(0, 3)).toEqual(["my-team/core#12", "my-team/core#10", "my-team/core#8"]);
    expect(shown[6]).toBe("my-team/core#11");
  });

  it("never treats everyone's tickets as yours when your username is unknown", () => {
    expect(ticketChoices({ ...base, myUsername: undefined }).total).toBe(1); // just the MR
  });

  it("keeps its order while you tap, and a picked ticket always in view", () => {
    const before = refs(ticketChoices(base));
    // Picking the 11th (past the limit) shows it where it is, without moving the others.
    const after = refs(ticketChoices({ ...base, picked: ["my-team/core#11"] }));
    expect(after.slice(0, 8)).toEqual(before);
    expect(after).toContain("my-team/core#11");
    // Pinned (picked when the form opened) lead.
    expect(
      refs(ticketChoices({ ...base, pinned: ["my-team/core#20"], picked: ["my-team/core#20"] }))[0],
    ).toBe("my-team/core#20");
  });

  it("filters the whole sprint by number or title, keeping picked ones in view", () => {
    expect(refs(ticketChoices({ ...base, query: "retry" }))).toEqual(["my-team/core#7"]);
    // A teammate's ticket is found by its number without "Show everyone's".
    expect(refs(ticketChoices({ ...base, query: "core#25" }))).toEqual(["my-team/core#25"]);
    expect(refs(ticketChoices({ ...base, query: "retry", picked: ["my-team/core#20"] }))).toEqual([
      "my-team/core#7",
      "my-team/core#20",
    ]);
  });

  it("still shows a picked ticket that isn't offered any more, so it can be unpicked", () => {
    const r = ticketChoices({ ...base, pinned: ["my-team/core#99"], picked: ["my-team/core#99"] });
    expect(r.shown[0]).toEqual({ ref: "my-team/core#99", title: "gone" });
  });
});

describe("asks for help (#134)", () => {
  const person = (gitlabUserId: number, username: string) => ({
    gitlabUserId,
    username,
    name: username,
    avatarUrl: null,
    marks: [],
    standupDays: [true, true, true, true, true, false, false],
    ownDays: false,
    works: true,
    late: [],
  });
  const entry = (
    gitlabUserId: number,
    date: string,
    rag: "green" | "amber" | "red",
    blockers: string,
  ) => ({
    gitlabUserId,
    date,
    milestone: null,
    tickets: [],
    done: "",
    next: "",
    blockers,
    rag,
    notWorking: false,
    updatedAt: `${date}T09:00:00Z`,
    editedAt: null,
    notes: "",
  });
  const feed = (today: string, days: string[], entries: ReturnType<typeof entry>[]) => ({
    group: { id: 5, path: "my-team", name: "My Team" },
    today,
    me: {
      gitlabUserId: 3,
      standupDays: [true, true, true, true, true, false, false],
      ownDays: false,
      works: true,
      nextDay: null,
      ahead: null,
      aheads: [],
      aheadDays: [],
    },
    days,
    people: [person(1, "alex"), person(2, "jordan"), person(3, "sam")],
    entries,
    responses: [],
    conversation: { readReceipts: "auto" as const, reactions: [], deadline: null, timeZone: null },
    views: [],
  });
  const ids = (asks: { gitlabUserId: number; date: string }[]) =>
    asks.map((e) => `${e.gitlabUserId} ${e.date}`);

  it("lists each teammate's newest amber or red standup that mentions you", () => {
    const f = feed(
      "2026-11-24",
      ["2026-11-20", "2026-11-23", "2026-11-24"],
      [
        entry(1, "2026-11-24", "red", "Review from @Sam please"),
        entry(1, "2026-11-23", "amber", "Pair with @sam"), // older from the same person
        entry(2, "2026-11-23", "amber", "Pair with @sam on the parser"),
        entry(1, "2026-11-20", "red", "@sam old ask"),
        entry(3, "2026-11-24", "red", "Need @sam"), // your own
      ],
    );
    expect(ids(asksFor(f, "sam", "2026-11-24"))).toEqual(["1 2026-11-24", "2 2026-11-23"]);
  });

  it("keeps Friday's ask on Monday, and drops one its author has moved on from", () => {
    const f = feed(
      "2026-11-23",
      ["2026-11-19", "2026-11-20", "2026-11-23"],
      [
        entry(1, "2026-11-20", "red", "Review from @sam by Mon"),
        entry(2, "2026-11-23", "green", "Sorted, thanks"),
        entry(2, "2026-11-20", "amber", "Pair with @sam"),
        entry(2, "2026-11-19", "amber", "`@sam` in code only"),
      ],
    );
    expect(ids(asksFor(f, "sam", "2026-11-23"))).toEqual(["1 2026-11-20"]);
  });
});

describe("at-risk quick picks (#134)", () => {
  it("knows a ticket is written only as a whole reference, any case", () => {
    expect(writesRef("core#12: needs review", "core#1")).toBe(false);
    expect(writesRef("CORE#1: blocked", "core#1")).toBe(true);
    expect(writesRef("see my-team/core#1", "core#1")).toBe(true);
  });
});

describe("responses to standups (#146)", () => {
  const base = {
    group: { id: 5, path: "my-team", name: "My Team" },
    today: "2026-11-24",
    me: {
      gitlabUserId: 3,
      standupDays: [true, true, true, true, true, false, false],
      ownDays: false,
      works: true,
      nextDay: null,
      ahead: null,
      aheads: [],
      aheadDays: [],
    },
    days: ["2026-11-20", "2026-11-23", "2026-11-24"],
    people: [],
    conversation: { readReceipts: "auto" as const, reactions: [], deadline: null, timeZone: null },
    views: [],
  };
  const entry = (gitlabUserId: number, rag: "green" | "amber" | "red") => ({
    gitlabUserId,
    date: "2026-11-24",
    milestone: null,
    tickets: [],
    done: "",
    next: "",
    blockers: "",
    rag,
    notWorking: false,
    updatedAt: "2026-11-24T09:00:00Z",
    editedAt: null,
    notes: "",
  });
  const r = (
    owner: number,
    author: number,
    kind: "reply" | "help" | "seen",
    date = "2026-11-24",
  ) => ({
    id: `${owner}${author}${kind}${date}`,
    owner,
    date,
    author,
    kind,
    text: kind === "reply" ? "ok" : "",
    on: null,
    replyTo: null,
    editedAt: null,
    createdAt: `${date}T10:00:00Z`,
  });
  it("finds asks nobody helps with, and what others left on your update", () => {
    const feed = {
      ...base,
      entries: [entry(1, "red"), entry(2, "amber"), entry(3, "red")],
      responses: [
        r(1, 2, "help"),
        r(3, 1, "reply"),
        r(3, 2, "seen"),
        r(3, 2, "help"),
        r(3, 3, "reply"),
        r(3, 1, "reply", "2026-11-20"),
      ],
    };
    expect(unhelpedAsks(feed, "2026-11-24").map((e) => e.gitlabUserId)).toEqual([2]);
    expect(responsesForMe(feed, "2026-11-24").map((x) => `${x.author} ${x.kind}`)).toEqual([
      "1 reply",
      "2 help",
    ]);
  });
});

describe("what's new to you (#182)", () => {
  it("is everything until you open it, then what's posted or edited since", async () => {
    const { newnessOf, viewedAtOf } = await import("./standupLayout.js");
    const at = (createdAt: string, editedAt: string | null = null) => ({ createdAt, editedAt });
    expect(newnessOf(at("2026-11-24T09:00:00Z"), null, false)).toBe("new");
    expect(newnessOf(at("2026-11-24T09:00:00Z"), null, true)).toBeNull();
    const seen = "2026-11-24T10:00:00Z";
    expect(newnessOf(at("2026-11-24T09:00:00Z"), seen, false)).toBeNull();
    // The same millisecond as the view may be just after it.
    expect(newnessOf(at(seen), seen, false)).toBe("new");
    expect(newnessOf(at("2026-11-24T11:00:00Z"), seen, false)).toBe("new");
    expect(newnessOf(at("2026-11-24T09:00:00Z", "2026-11-24T10:30:00Z"), seen, false)).toBe(
      "edited",
    );
    const feed = { views: [{ owner: 1, date: "2026-11-24", viewedAt: seen }] };
    expect(viewedAtOf(feed, 1, "2026-11-24")).toBe(seen);
    expect(viewedAtOf(feed, 2, "2026-11-24")).toBeNull();
  });
});

describe("Today's to-do list (#189)", () => {
  it("says whether your standup is due, done or not today", async () => {
    const { standupTodo } = await import("./standupLayout.js");
    const days = [true, true, true, true, true, false, false];
    expect(standupTodo({ posted: false, standupDays: days, weekday: 0, off: false })).toBe("due");
    expect(standupTodo({ posted: true, standupDays: days, weekday: 0, off: false })).toBe("posted");
    expect(standupTodo({ posted: false, standupDays: days, weekday: 5, off: false })).toBe(
      "not_due",
    );
    expect(standupTodo({ posted: false, standupDays: days, weekday: 0, off: true })).toBe(
      "not_due",
    );
  });

  it("keeps asks you haven't answered or opened, and your overdue tickets", async () => {
    const { openAsks, overdueFor } = await import("./standupLayout.js");
    const ask = (owner: number) =>
      ({ gitlabUserId: owner, date: "2026-11-24" }) as unknown as Parameters<typeof openAsks>[1][0];
    const feed = {
      me: { gitlabUserId: 3 },
      responses: [
        {
          id: "r",
          owner: 1,
          date: "2026-11-24",
          author: 3,
          kind: "help" as const,
          text: "",
          on: null,
          replyTo: null,
          editedAt: null,
          createdAt: "2026-11-24T10:00:00Z",
        },
      ],
      views: [{ owner: 2, date: "2026-11-24", viewedAt: "2026-11-24T11:00:00Z" }],
    };
    expect(openAsks(feed, [ask(1), ask(2), ask(4)]).map((e) => e.gitlabUserId)).toEqual([4]);
    const item = (dueDate: string | null, who: string, state = "open") => ({
      state,
      dueDate,
      assignees: [{ username: who }],
    });
    expect(
      overdueFor(
        [
          item("2026-11-20", "sam"),
          item("2026-11-30", "sam"),
          item("2026-11-20", "alex"),
          item("2026-11-20", "sam", "closed"),
          item(null, "sam"),
        ],
        "sam",
        "2026-11-24",
      ),
    ).toHaveLength(1);
    // A ticket waiting on others isn't overdue (#273).
    const waiting = { ...item("2026-11-20", "sam"), ref: "my-team/core#8" };
    expect(overdueFor([waiting], "sam", "2026-11-24")).toHaveLength(1);
    expect(overdueFor([waiting], "sam", "2026-11-24", new Set(["my-team/core#8"]))).toEqual([]);
  });

  it("says how long a waiting ticket has been quiet (#273)", async () => {
    const { quietText } = await import("./standupLayout.js");
    expect(quietText(null)).toBe("");
    expect(quietText(0)).toBe("Changed today");
    expect(quietText(1)).toBe("Changed yesterday");
    expect(quietText(11)).toBe("No change in 11 days");
  });
});

describe("what's next when all's clear (#189)", () => {
  it("names the soonest ritual from today on", async () => {
    const { nextRitualLine } = await import("./Today.js");
    const sprint = { id: "m", title: "Sprint 3" };
    expect(
      nextRitualLine(
        {
          retro: { milestone: sprint, date: "2026-12-11", every: 1 },
          session: { milestone: sprint, date: "2026-12-10", every: 1 },
          refinement: null,
          refinementDay: "none",
        },
        "2026-12-07",
      ),
    ).toMatch(/^Next: Sprint session on .+ \(Sprint 3\)\.$/);
    expect(
      nextRitualLine(
        {
          retro: { milestone: sprint, date: "2026-12-07", every: 1 },
          session: null,
          refinement: null,
          refinementDay: "none",
        },
        "2026-12-07",
      ),
    ).toBe("Next: Retro today (Sprint 3).");
    expect(nextRitualLine(null, "2026-12-07")).toBeNull();
    // A refinement meeting (#358) when it's the soonest.
    expect(
      nextRitualLine(
        {
          retro: { milestone: sprint, date: "2026-12-11", every: 1 },
          session: { milestone: sprint, date: "2026-12-11", every: 1 },
          refinement: { milestone: sprint, date: "2026-12-09", every: 1 },
          refinementDay: 2,
        },
        "2026-12-07",
      ),
    ).toMatch(/^Next: Refinement meeting on .+ \(Sprint 3\)\.$/);
  });
});

describe("unread on Today, counted once (#189)", () => {
  it("leaves out an ask's mention and a late notice already listed", async () => {
    const { unreadToShow } = await import("./standupLayout.js");
    const n = (kind: string, owner: number, read = false) => ({
      kind,
      read,
      update: { gitlabUserId: owner, date: "2026-11-24" },
    });
    const fetched = [n("mention", 1), n("late", 3), n("reply", 3), n("reply", 3, true)];
    const out = unreadToShow(
      fetched,
      5,
      [{ gitlabUserId: 1, date: "2026-11-24" }],
      true,
      "2026-11-24",
    );
    expect(out.list.map((x) => x.kind)).toEqual(["reply"]);
    // 5 unread in all, less the 2 already listed elsewhere.
    expect(out.count).toBe(3);
    expect(unreadToShow(fetched, 3, [], false, "2026-11-24").list).toHaveLength(3);
  });
});

describe("Team today's roster (#199)", () => {
  it("groups people by what's needed, with a one-line summary", async () => {
    const { rosterGroups } = await import("./standupLayout.js");
    const person = (id: number, name: string, mark: string, late: string | null = null) => ({
      gitlabUserId: id,
      username: name.toLowerCase(),
      name,
      avatarUrl: null,
      marks: [mark],
      standupDays: [true, true, true, true, true, false, false],
      ownDays: false,
      works: true,
      late: [late],
    });
    const entry = (
      id: number,
      rag: "green" | "amber" | "red",
      over: Record<string, unknown> = {},
    ) => ({
      gitlabUserId: id,
      date: "2026-12-07",
      milestone: null,
      tickets: [],
      done: "**Merged** the parser fix",
      next: "Harness",
      blockers: "- Review of core#6 from @jordan",
      notes: "",
      rag,
      notWorking: false,
      updatedAt: "2026-12-07T09:00:00Z",
      editedAt: null,
      ...over,
    });
    const feed = {
      group: { id: 5, path: "my-team", name: "My Team" },
      today: "2026-12-07",
      me: {
        gitlabUserId: 2,
        standupDays: [true, true, true, true, true, false, false],
        ownDays: false,
        works: true,
        nextDay: null,
        ahead: null,
        aheads: [],
        aheadDays: [],
      },
      days: ["2026-12-07"],
      people: [
        person(1, "Alex", "due", "late"),
        person(2, "Jordan", "posted"),
        person(3, "Sam", "posted"),
      ],
      entries: [entry(2, "green", { blockers: "None." }), entry(3, "amber")],
      responses: [],
      conversation: {
        readReceipts: "auto" as const,
        reactions: [],
        deadline: "09:30",
        timeZone: null,
      },
      views: [],
    } as unknown as Parameters<typeof rosterGroups>[0];
    const g = rosterGroups(feed, "2026-12-07", () => null);
    // "None." isn't a blocker (#564).
    expect(g.help.map((r) => `${r.name}: ${r.summary}${r.blocked ? " (blocked)" : ""}`)).toEqual([
      "Sam: Review of core#6 from @jordan (blocked)",
    ]);
    // A blocker on green counts too, after amber and red (#564).
    const blockedGreen = rosterGroups(
      {
        ...feed,
        entries: [
          entry(2, "green", { blockers: "Waiting on infra#2 access" }),
          entry(3, "amber"),
          entry(1, "red"),
        ],
      } as unknown as Parameters<typeof rosterGroups>[0],
      "2026-12-07",
      () => null,
    );
    expect(blockedGreen.help.map((r) => `${r.name}: ${r.summary}`)).toEqual([
      "Alex: Review of core#6 from @jordan",
      "Sam: Review of core#6 from @jordan",
      "Jordan: Waiting on infra#2 access",
    ]);
    expect(blockedGreen.posted).toEqual([]);
    expect(g.posted.map((r) => `${r.name}: ${r.summary}`)).toEqual([
      "Jordan: Merged the parser fix",
    ]);
    expect(g.notPosted.map((r) => `${r.name} ${r.late}: ${r.summary}`)).toEqual([
      "Alex late: No recent update",
    ]);
    expect(g.off).toEqual([]);
    // A Saturday, not in the record (#317): off, not "not posted"; someone who posts no
    // standups isn't listed at all.
    const sat = rosterGroups(
      {
        ...feed,
        people: [
          person(1, "Alex", "due"),
          { ...person(4, "Lead", "due"), standupDays: Array(7).fill(false) },
        ],
        entries: [],
      } as unknown as Parameters<typeof rosterGroups>[0],
      "2026-12-05",
      () => null,
    );
    expect(sat.notPosted).toEqual([]);
    expect(sat.off.map((r) => `${r.name}: ${r.summary}`)).toEqual(["Alex: Not a standup day"]);
    // Standups every day, but a Saturday nobody works (not in the record): off too.
    const everyDay = rosterGroups(
      {
        ...feed,
        people: [{ ...person(1, "Alex", "due"), standupDays: Array(7).fill(true) }],
        entries: [],
      } as unknown as Parameters<typeof rosterGroups>[0],
      "2026-12-05",
      () => null,
    );
    expect(everyDay.off.map((r) => `${r.name}: ${r.summary}`)).toEqual(["Alex: Not a working day"]);
    // Someone off is listed with why.
    const offFeed = {
      ...feed,
      people: [person(1, "Alex", "off")],
      entries: [],
    } as unknown as Parameters<typeof rosterGroups>[0];
    expect(
      rosterGroups(offFeed, "2026-12-07", () => "Exam (morning)").off.map(
        (r) => `${r.name}: ${r.summary}`,
      ),
    ).toEqual(["Alex: Exam (morning)"]);
    // Grouped by why (#257): each reason once, capitalised, in the order first met.
    const { offByReason } = await import("./standupLayout.js");
    const row = (name: string, summary: string) =>
      ({ name, summary }) as unknown as Parameters<typeof offByReason>[0][number];
    expect(
      offByReason([
        row("Alex", "not a working day"),
        row("Sam", "annual leave"),
        row("Jordan", "Not a working day"),
        row("Riley", "Off"),
      ]).map((g) => `${g.reason}: ${g.rows.map((r) => r.name).join(", ")}`),
    ).toEqual(["Not a working day: Alex, Jordan", "Annual leave: Sam", "null: Riley"]);
    // New to you: Sam's (never opened); never your own.
    expect(g.help[0]?.fresh).toBe("new");
    expect(g.posted[0]?.fresh).toBeNull();
  });
});

describe("one-line summaries (#199)", () => {
  it("drops Markdown's marks but keeps underscores in names", async () => {
    const { firstLine } = await import("./standupLayout.js");
    expect(firstLine("- **Review** of `core#6` from @alex_b in parse_config")).toBe(
      "Review of core#6 from @alex_b in parse_config",
    );
    expect(firstLine("\n\n## Plan\nmore")).toBe("Plan");
  });
});

describe("Today's late reminder (#261)", () => {
  it("says so once the deadline passes with your update still due", async () => {
    const { lateReminder } = await import("./standupLayout.js");
    const base = {
      due: true,
      today: "2026-11-23",
      postBy: "09:30",
      timeZone: "Asia/Singapore",
      from: null,
      // 09:29 and 09:30 in Singapore.
      now: new Date("2026-11-23T01:29:00Z"),
    };
    expect(lateReminder(base)).toBeNull();
    const at930 = { ...base, now: new Date("2026-11-23T01:30:00Z") };
    expect(lateReminder(at930)).toEqual({ postBy: "09:30", timeZone: "Asia/Singapore" });
    // Posted (not due), no deadline, or before the deadline took effect: nothing.
    expect(lateReminder({ ...at930, due: false })).toBeNull();
    expect(lateReminder({ ...at930, postBy: null })).toBeNull();
    expect(lateReminder({ ...at930, from: "2026-11-24" })).toBeNull();
  });
});

describe("Today's cards (#265)", () => {
  it("lists overdue tickets most overdue first, with days overdue", async () => {
    const { overdueRows, overdueText } = await import("./standupLayout.js");
    const rows = overdueRows(
      [
        { ref: "core#1", dueDate: "2026-12-04" },
        { ref: "core#2", dueDate: "2026-11-27" },
        { ref: "core#3", dueDate: null },
      ],
      "2026-12-06",
    );
    expect(rows.map((r) => `${r.ref} ${r.daysOver}`)).toEqual(["core#2 9", "core#1 2"]);
    expect(overdueText(1)).toBe("1 day overdue");
    expect(overdueText(9)).toBe("9 days overdue");
  });

  it("groups the checklist by part, in the session's order, splitting done from to do", async () => {
    const { prepGroups } = await import("./standupLayout.js");
    const groups = prepGroups([
      { id: "a", part: "retro", done: true },
      { id: "b", part: "review", done: false },
      { id: "c", part: null, done: false },
      { id: "d", part: "review", done: true },
    ]);
    expect(
      groups.map(
        (g) =>
          `${g.title}: ${g.todo.map((i) => i.id).join("")}|${g.done.map((i) => i.id).join("")} of ${g.total}`,
      ),
    ).toEqual([
      "For the Sprint Review: b|d of 2",
      "For the Retro: |a of 1",
      "For the whole session: c| of 1",
    ]);
  });
});

describe("tickets at risk link to their ticket (#400)", () => {
  it("from the sprint, else from the reference, else not at all", async () => {
    const { atRiskLinks } = await import("./standupLayout.js");
    const items = [{ ref: "my-team/core#5", webUrl: "https://gitlab.example.com/x/5" }];
    expect(
      atRiskLinks(
        ["my-team/core#5", "my-team/core#9", "my-team/app!3", "odd"],
        items,
        "https://gitlab.example.com/",
      ),
    ).toEqual([
      { ref: "my-team/core#5", url: "https://gitlab.example.com/x/5" },
      { ref: "my-team/core#9", url: "https://gitlab.example.com/my-team/core/-/issues/9" },
      { ref: "my-team/app!3", url: "https://gitlab.example.com/my-team/app/-/merge_requests/3" },
      { ref: "odd", url: null },
    ]);
    // No GitLab address known: only the sprint's own.
    expect(atRiskLinks(["my-team/core#9"], items, null)).toEqual([
      { ref: "my-team/core#9", url: null },
    ]);
  });
});

describe("the sprint Health opens on (#446)", () => {
  const m = (id: string, state: string, startDate: string, dueDate: string) => ({
    id,
    state,
    startDate,
    dueDate,
  });
  const s1 = m("s1", "closed", "2026-10-26", "2026-11-06");
  const s2 = m("s2", "active", "2026-11-11", "2026-12-07");
  const s3 = m("s3", "active", "2026-12-08", "2026-12-31");
  it("is the oldest one past due and still open; else the opening sprint", () => {
    // Sprint 2 ended but isn't closed: it, not Sprint 3 running today.
    expect(oldestOpenSprint([s3, s2, s1], "2026-12-09")?.id).toBe("s2");
    // Two not closed: the older.
    expect(oldestOpenSprint([s3, s2, { ...s1, state: "active" }], "2026-11-20")?.id).toBe("s1");
    // Closed: today's.
    expect(oldestOpenSprint([s3, { ...s2, state: "closed" }, s1], "2026-12-09")?.id).toBe("s3");
  });
  it("never a stale one nobody closed, nor a quarter (#447 review)", () => {
    const old = m("old", "active", "2025-03-03", "2025-03-14");
    const q3 = m("q3", "active", "2026-07-01", "2026-09-30");
    expect(oldestOpenSprint([s3, old, { ...s2, state: "closed" }], "2026-12-09")?.id).toBe("s3");
    expect(oldestOpenSprint([s3, q3, s2], "2026-12-09")?.id).toBe("s2");
  });
});

describe("pastFeed (#452)", () => {
  it("reads a far day's feed as past: nobody still due, today still today", () => {
    const f = {
      today: "2026-11-02",
      days: ["2026-10-29", "2026-10-30", "2026-11-02"],
      people: [{ username: "sam", marks: ["posted", "off", "due"] }],
    } as unknown as Parameters<typeof pastFeed>[0];
    const p = pastFeed(f, "2026-11-23");
    expect(p.today).toBe("2026-11-23");
    expect(p.days).toEqual(f.days);
    expect(p.people[0]?.marks).toEqual(["posted", "off", "missed"]);
  });
});

describe("sprintOn (#452)", () => {
  const m = (id: string, state: string, startDate: string, dueDate: string) => ({
    id,
    state,
    startDate,
    dueDate,
  });
  it("finds a closed sprint's day, and no sprint (not the quarter) between sprints", () => {
    const ms = [
      m("q4", "active", "2026-10-01", "2026-12-31"),
      m("s1", "closed", "2026-11-09", "2026-11-20"),
      m("s2", "active", "2026-11-23", "2026-12-04"),
    ];
    expect(sprintOn(ms, "2026-11-19")?.id).toBe("s1");
    expect(sprintOn(ms, "2026-11-24")?.id).toBe("s2");
    // Between sprints: no sprint, and never the quarter.
    expect(sprintOn(ms, "2026-11-21")).toBeNull();
  });
});
