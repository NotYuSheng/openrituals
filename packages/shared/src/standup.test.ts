import { describe, expect, it } from "vitest";
import type { TimeOff, WorkingPattern } from "./availability.js";
import {
  chatSafe,
  commentSafe,
  describeDays,
  hasBlockers,
  latenessOf,
  markdownToMrkdwn,
  namesTicket,
  noQuickActions,
  StandupInputSchema,
  standupComment,
  standupDigest,
  standupHistoryOf,
  standupMarks,
  taggedTickets,
} from "./standup.js";

const leave: TimeOff = {
  id: "t",
  gitlabUserId: 2,
  kind: "leave",
  startDate: "2026-11-19",
  endDate: "2026-11-19",
  portion: "full",
  reachable: false,
  note: "",
  createdBy: 2,
  updatedAt: "2026-11-01T00:00:00Z",
};
const days = ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24"];

describe("standupMarks", () => {
  it("marks posted, off, missed, due and upcoming days", () => {
    const marks = standupMarks({
      people: [
        { gitlabUserId: 2, pattern: [1, 1, 1, 1, 1, 0, 0] },
        { gitlabUserId: 3, pattern: [1, 1, 1, 1, 0, 0, 0] }, // never works Fridays
      ],
      timeOff: [leave],
      holidays: new Set(["2026-11-18"]),
      entries: [
        { gitlabUserId: 2, date: "2026-11-20", notWorking: false },
        { gitlabUserId: 3, date: "2026-11-19", notWorking: true },
      ],
      days,
      today: "2026-11-23",
    });
    // Wed holiday, Thu leave, Fri posted, Mon (today) not yet, Tue ahead.
    expect(marks.get(2)).toEqual(["off", "off", "posted", "due", "upcoming"]);
    // Wed holiday, Thu posted as not working, Fri not a working day, Mon due.
    expect(marks.get(3)).toEqual(["off", "not_working", "off", "due", "upcoming"]);
  });

  it("marks days that aren't someone's standup days as off, never missed (#133)", () => {
    const marks = standupMarks({
      people: [{ gitlabUserId: 2, pattern: [1, 1, 1, 1, 1, 0, 0] }],
      timeOff: [],
      holidays: new Set(),
      entries: [],
      days,
      today: "2026-11-23",
      // Mon, Wed, Fri: Thu 19 is off, Wed 18 and Fri 20 missed, Mon due.
      standupDays: new Map([[2, [true, false, true, false, true, false, false]]]),
    });
    expect(marks.get(2)).toEqual(["missed", "off", "missed", "due", "upcoming"]);
    expect(describeDays([true, true, true, true, true, false, false])).toBe("Mon–Fri");
    expect(describeDays([true, false, true, false, true, false, false])).toBe("Mon, Wed, Fri");
    expect(describeDays([false, false, false, false, false, false, false])).toBe("none");
  });

  it("counts a past working day with nothing posted as missed", () => {
    const marks = standupMarks({
      people: [{ gitlabUserId: 2, pattern: [1, 1, 1, 1, 1, 0, 0] }],
      timeOff: [],
      holidays: new Set(),
      entries: [],
      days: ["2026-11-20"],
      today: "2026-11-23",
    });
    expect(marks.get(2)).toEqual(["missed"]);
  });
});

describe("StandupInputSchema", () => {
  it("needs a RAG answer unless not working", () => {
    expect(StandupInputSchema.safeParse({ done: "x" }).success).toBe(false);
    expect(StandupInputSchema.safeParse({ rag: "green" }).success).toBe(true);
    expect(StandupInputSchema.safeParse({ notWorking: true }).success).toBe(true);
  });
});

describe("standup messages", () => {
  const s = {
    tickets: ["my-team/core#5"],
    done: "Parser",
    next: "Tests",
    blockers: "",
    rag: "red" as const,
    notWorking: false,
  };
  it("writes a chat digest and a ticket comment, leaving out empty parts", () => {
    expect(standupDigest(s, "Sam", "Mon 23 Nov")).toBe(
      // A picked ticket named nowhere is the last update's (#404).
      "*Sam* · standup, Mon 23 Nov · due dates: Red\nTickets: my-team/core#5 (last update)\nDone: Parser\nNext: Tests",
    );
    expect(standupDigest({ ...s, notWorking: true }, "Sam", "Mon 23 Nov")).toBe(
      "*Sam* · Mon 23 Nov: not working today",
    );
    const c = standupComment(s, "Mon 23 Nov");
    expect(c).toContain("- **Next:** Tests");
    expect(c).not.toContain("Blockers");
    // Amber and red ask what would help (#134); green keeps blockers.
    expect(standupComment({ ...s, blockers: "Staging access" }, "Mon 23 Nov")).toContain(
      "- **What would help:** Staging access",
    );
    expect(
      standupComment({ ...s, rag: "green", blockers: "Staging access" }, "Mon 23 Nov"),
    ).toContain("- **Blockers:** Staging access");
  });

  it("writes basic Markdown as chat formatting (#179)", () => {
    expect(
      markdownToMrkdwn("## Plan\n**ship** it, *soon*, ~~not~~ [docs](https://x.example/a)"),
    ).toBe("*Plan*\n*ship* it, _soon_, ~not~ <https://x.example/a|docs>");
    expect(markdownToMrkdwn("~2h on it")).toBe("~2h on it");
    // Only web links become chat links.
    expect(markdownToMrkdwn("[x](javascript:alert(1))")).toBe("[x](javascript:alert(1))");
  });

  it("escapes quick actions outside code only (#179)", () => {
    expect(noQuickActions("/close\n```\n/etc/hosts\n```\n  /assign @x")).toBe(
      "\\/close\n```\n/etc/hosts\n```\n  \\/assign @x",
    );
  });

  it("carries the notes, as Markdown in the comment (#179)", () => {
    const notes = "- Decided: ship Friday\n/close isn't a command here";
    expect(standupDigest({ ...s, notes }, "Sam", "Mon 23 Nov")).toContain(
      "Notes: - Decided: ship Friday",
    );
    const c = standupComment({ ...s, notes }, "Mon 23 Nov");
    expect(c).toContain("**Notes**\n\n- Decided: ship Friday\n\\/close");
    expect(standupComment(s, "Mon 23 Nov")).not.toContain("Notes");
  });

  it("defuses chat mentions and links people type", () => {
    expect(chatSafe("<!channel> help & <https://evil.example|fix>")).toBe(
      "&lt;!channel&gt; help &amp; &lt;https://evil.example|fix&gt;",
    );
    expect(chatSafe("@channel and @Here")).toBe("@\u200bchannel and @\u200bHere");
  });

  it("keeps GitLab from running a line as a quick action", () => {
    expect(commentSafe("Reviewed parser\n/close once CI is green\n  /assign @sam")).toBe(
      "Reviewed parser\n  \\/close once CI is green\n    \\/assign @sam",
    );
    const c = standupComment({ done: "/close", next: "", blockers: "", rag: null }, "Mon 23 Nov");
    expect(c.split("\n").some((line) => line.trimStart().startsWith("/"))).toBe(false);
  });
});

describe("session helpers", () => {
  it("counts planned vs delivered, and writes a summary into a description once", async () => {
    const { delivery, sessionSummary, withSummary } = await import("./session.js");
    const t = (ref: string, over: Record<string, unknown>) => ({
      ref,
      title: ref,
      webUrl: "",
      assignees: [],
      state: "open" as const,
      planned: true,
      inMilestone: true,
      estimate: 8 * 3600,
      spent: 4 * 3600,
      outcome: "partly" as const,
      pastDue: false,
      ...over,
    });
    const tickets = [
      t("a", { state: "closed", pastDue: true }),
      t("b", {}),
      t("c", { planned: false, state: "closed" }),
      t("d", { inMilestone: false }),
    ];
    const d = delivery(tickets, "plan");
    expect(d).toMatchObject({
      planned: 3,
      delivered: 1,
      added: 1,
      addedDelivered: 1,
      dropped: 1,
      plannedSpent: 3 * 4 * 3600,
      pastDue: 1,
    });
    const summary = sessionSummary({
      milestone: { title: "Sprint 2" },
      goal: "Alerts reach the chat",
      goalOutcome: "partly",
      goalNote: "Staging only <!-- sneaky -->",
      delivery: d,
      decisions: { b: "move" },
      tickets,
      notes: "Ship it",
      hoursPerDay: 8,
    });
    expect(summary).toContain(
      "Delivered **1 of 3** planned tickets (1 of 3 days estimated, 1.5 days logged)",
    );
    expect(summary).toContain("Sprint goal: Alerts reach the chat: **partly met**. Staging only");
    expect(summary).not.toContain("<!-- sneaky");
    expect(summary).toContain("- Went past due: 1");
    expect(summary).toContain("- b b: move to next sprint");
    const once = withSummary("By hand", summary);
    const twice = withSummary(once, "Newer");
    expect(twice.startsWith("By hand")).toBe(true);
    expect(twice).toContain("Newer");
    expect(twice).not.toContain("Ship it");
    expect(withSummary("", "x")).toBe(
      "<!-- openrituals:session -->\nx\n<!-- /openrituals:session -->",
    );
  });

  it("doesn't count a planned ticket moved out and closed as delivered", async () => {
    const { delivery } = await import("./session.js");
    const d = delivery(
      [
        {
          ref: "x",
          title: "x",
          webUrl: "",
          assignees: [],
          state: "closed",
          planned: true,
          inMilestone: false,
          estimate: 0,
          spent: 0,
          outcome: "done",
          pastDue: false,
        },
      ],
      "plan",
    );
    expect(d).toMatchObject({ delivered: 0, dropped: 1 });
  });

  it("keeps markers out of the notes, and finds the end after the start", async () => {
    const { sessionSummary, withSummary } = await import("./session.js");
    const summary = sessionSummary({
      milestone: { title: "S" },
      delivery: {
        basis: "milestone",
        planned: 0,
        delivered: 0,
        added: 0,
        addedDelivered: 0,
        dropped: 0,
        plannedEstimate: 0,
        deliveredEstimate: 0,
      },
      decisions: {},
      tickets: [],
      notes: "see <!-- /openrituals:session --> here",
      hoursPerDay: 8,
    });
    expect(summary).not.toContain("<!--");
    // A stray end marker before the block doesn't confuse the next export.
    const once = withSummary("note <!-- /openrituals:session --> stray", "first");
    expect(withSummary(once, "second")).toBe(
      "note <!-- /openrituals:session --> stray\n\n<!-- openrituals:session -->\nsecond\n<!-- /openrituals:session -->",
    );
  });

  it("says how far a ticket got, and whether it went past due", async () => {
    const { ticketOutcome, wentPastDue } = await import("./session.js");
    const { DEFAULT_STATUS_LABELS: L } = await import("./status.js");
    const item = { state: "open" as const, labels: [] as string[], timeSpent: 0 };
    expect(ticketOutcome({ ...item, state: "closed" }, L)).toBe("done");
    expect(ticketOutcome(item, L)).toBe("not_started");
    expect(ticketOutcome({ ...item, timeSpent: 60 }, L)).toBe("partly");
    expect(ticketOutcome({ ...item, labels: [L.in_progress[0] as string] }, L)).toBe("partly");
    const due = { state: "open" as const, dueDate: "2026-12-04", closedAt: null };
    expect(wentPastDue(due, "2026-12-04")).toBe(false);
    expect(wentPastDue(due, "2026-12-05")).toBe(true);
    expect(wentPastDue({ ...due, state: "closed", closedAt: "2026-12-05T09:00:00Z" }, "x")).toBe(
      true,
    );
    expect(wentPastDue({ ...due, state: "closed", closedAt: "2026-12-03T09:00:00Z" }, "x")).toBe(
      false,
    );
    expect(wentPastDue({ ...due, dueDate: null }, "2027-01-01")).toBe(false);
  });
});

describe("lateness against a deadline (#183)", () => {
  const base = { date: "2026-11-23", postBy: "09:30", timeZone: "Asia/Singapore" };
  it("is late once the deadline passes with nothing posted", () => {
    const at = (iso: string) => new Date(iso);
    // 09:29 and 09:30 in Singapore are 01:29 and 01:30 UTC.
    expect(
      latenessOf({ ...base, mark: "due", postedAt: null, now: at("2026-11-23T01:29:00Z") }),
    ).toBeNull();
    expect(
      latenessOf({ ...base, mark: "due", postedAt: null, now: at("2026-11-23T01:30:00Z") }),
    ).toBe("late");
    expect(
      latenessOf({ ...base, mark: "missed", postedAt: null, now: at("2026-11-25T00:00:00Z") }),
    ).toBe("late");
    expect(
      latenessOf({ ...base, mark: "off", postedAt: null, now: at("2026-11-25T00:00:00Z") }),
    ).toBeNull();
  });
  it("says posted late when it came after the deadline, and nothing without one", () => {
    const now = new Date("2026-11-23T10:00:00Z");
    expect(
      latenessOf({ ...base, mark: "posted", postedAt: "2026-11-23T01:00:00Z", now }),
    ).toBeNull();
    expect(latenessOf({ ...base, mark: "posted", postedAt: "2026-11-23T02:00:00Z", now })).toBe(
      "posted_late",
    );
    expect(latenessOf({ ...base, postBy: null, mark: "due", postedAt: null, now })).toBeNull();
    // A team that doesn't flag late posts (#261): posted is posted; not posted is still late.
    expect(
      latenessOf({
        ...base,
        mark: "posted",
        postedAt: "2026-11-23T02:00:00Z",
        flagPosted: false,
        now,
      }),
    ).toBeNull();
    expect(latenessOf({ ...base, mark: "due", postedAt: null, flagPosted: false, now })).toBe(
      "late",
    );
    // Not before the deadline took effect.
    expect(
      latenessOf({ ...base, from: "2026-11-24", mark: "missed", postedAt: null, now }),
    ).toBeNull();
  });
});

describe("standupHistoryOf (#321)", () => {
  const WEEK = [1, 1, 1, 1, 1, 0, 0] as WorkingPattern;
  const MON_FRI = [true, true, true, true, true, false, false];
  const posted = (gitlabUserId: number, date: string, over: Record<string, unknown> = {}) => ({
    gitlabUserId,
    date,
    notWorking: false,
    rag: "green" as const,
    postedAt: `${date}T01:00:00Z`,
    updatedAt: `${date}T01:00:00Z`,
    ...over,
  });
  const base = {
    people: [{ gitlabUserId: 7, pattern: WEEK, standupDays: MON_FRI }],
    timeOff: [],
    holidays: new Set<string>(),
    // Mon 16 – Fri 27 Nov; today Wed 25.
    from: "2026-11-16",
    to: "2026-11-27",
    today: "2026-11-25",
    firstStandups: new Map([[7, "2026-11-16"]]),
    deadline: { postBy: "09:30", timeZone: "Asia/Singapore" },
    now: new Date("2026-11-25T03:00:00Z"),
  };
  it("counts expected, posted, late, missed and not working days, up to today", () => {
    const r = standupHistoryOf({
      ...base,
      entries: [
        posted(7, "2026-11-16"),
        // 10:00 in Singapore: after the 09:30 deadline.
        posted(7, "2026-11-17", { postedAt: "2026-11-17T02:00:00Z", rag: "amber" }),
        posted(7, "2026-11-18", { notWorking: true, rag: null }),
        posted(7, "2026-11-20"),
        posted(7, "2026-11-23"),
        posted(7, "2026-11-24"),
        // Saturday: not a standup day, posted anyway (late in the day, but nothing was due).
        posted(7, "2026-11-21", { postedAt: "2026-11-21T06:00:00Z" }),
      ],
    }).get(7);
    // Mon 16 – Tue 24 is 7 weekdays; Wed 18 not working; today (25) still to come.
    expect(r).toMatchObject({
      expected: 6,
      posted: 5,
      extra: 1,
      postedLate: 1,
      lateDays: ["2026-11-17"],
      missed: 1,
      missedDays: ["2026-11-19"],
      notWorking: 1,
      rag: { green: 5, amber: 1, red: 0 },
      firstStandup: "2026-11-16",
    });
  });

  it("counts from the team's first standup, for everyone, unless asked", () => {
    const people = [...base.people, { gitlabUserId: 8, pattern: WEEK, standupDays: MON_FRI }];
    // The team started on the 23rd; 8 has never posted.
    const later = {
      ...base,
      people,
      entries: [posted(7, "2026-11-23")],
      firstStandups: new Map([[7, "2026-11-23"]]),
    };
    const r = standupHistoryOf(later);
    expect(r.get(7)).toMatchObject({ expected: 2, missed: 1, missedDays: ["2026-11-24"] });
    // Never posted: still missed from the team's start (the 23rd), not left out.
    expect(r.get(8)).toMatchObject({ expected: 2, missed: 2, firstStandup: null });
    expect(standupHistoryOf({ ...later, countBeforeFirst: true }).get(8)?.missed).toBe(7);
    // Nobody has posted yet: nothing counted.
    expect(
      standupHistoryOf({ ...later, entries: [], firstStandups: new Map() }).get(8)?.expected,
    ).toBe(0);
  });

  it("judges each day with the pattern in effect then, and skips days off", () => {
    const r = standupHistoryOf({
      ...base,
      people: [
        {
          gitlabUserId: 7,
          pattern: WEEK,
          // Mon–Wed only from the 23rd (#315).
          changes: [
            { from: null, days: WEEK },
            { from: "2026-11-23", days: [1, 1, 1, 0, 0, 0, 0] as WorkingPattern },
          ],
          standupDays: MON_FRI,
        },
      ],
      timeOff: [
        {
          id: "t",
          gitlabUserId: 7,
          kind: "leave",
          startDate: "2026-11-19",
          endDate: "2026-11-20",
          portion: "full",
          reachable: false,
          note: "",
          createdBy: 7,
          updatedAt: "2026-11-01T00:00:00Z",
        },
      ] as TimeOff[],
      entries: [posted(7, "2026-11-16")],
      today: "2026-11-28",
      now: new Date("2026-11-28T03:00:00Z"),
    }).get(7);
    // 16, 17, 18 (19–20 leave), 23, 24, 25 (26–27 no longer worked): 6 expected, 1 posted.
    expect(r).toMatchObject({ expected: 6, posted: 1, missed: 5 });
  });
});

describe("tickets with their tags (#404)", () => {
  it("names a ticket by its whole reference or its end", () => {
    expect(namesTicket("Fixed core#5 today", "my-team/core#5")).toBe(true);
    expect(namesTicket("see my-team/core#5", "my-team/core#5")).toBe(true);
    expect(namesTicket("core#51 is next", "my-team/core#5")).toBe(false);
    expect(namesTicket("xcore#5", "my-team/core#5")).toBe(false);
  });

  it("are as stored, else where the text names them", () => {
    const s = {
      tickets: ["my-team/core#5", "my-team/core#6"],
      done: "Finished core#5",
      next: "core#5 tests, then core#6",
    };
    expect(taggedTickets(s)).toEqual([
      { ref: "my-team/core#5", done: true, next: true },
      { ref: "my-team/core#6", done: false, next: true },
    ]);
    expect(taggedTickets({ ...s, doneTickets: ["my-team/core#6"], nextTickets: [] })).toEqual([
      { ref: "my-team/core#5", done: false, next: false },
      { ref: "my-team/core#6", done: true, next: false },
    ]);
    // Said as none: kept as none, not guessed from the text.
    expect(taggedTickets({ ...s, doneTickets: [], nextTickets: [] }).some((t) => t.done)).toBe(
      false,
    );
    // Never said and named nowhere: picked, so the last update's (as the form has it).
    expect(taggedTickets({ tickets: ["my-team/core#9"], done: "x", next: "y" })).toEqual([
      { ref: "my-team/core#9", done: true, next: false },
    ]);
  });

  it("show in the chat digest", () => {
    expect(
      standupDigest(
        {
          tickets: ["my-team/core#5"],
          doneTickets: ["my-team/core#5"],
          nextTickets: ["my-team/core#5"],
          done: "Parser",
          next: "Tests",
          blockers: "",
          rag: "green",
          notWorking: false,
        },
        "Sam",
        "Mon 23 Nov",
      ),
    ).toContain("Tickets: my-team/core#5 (last update, doing next)");
  });
});

describe("hasBlockers (#564)", () => {
  it("counts any text but words that say there are none", () => {
    for (const t of [
      "",
      "  ",
      "None",
      "none.",
      "N/A",
      "na",
      "nil",
      "-",
      "—",
      "No blockers",
      "- None",
      "**None**",
      "Not blocked",
    ]) {
      expect(hasBlockers(t), t).toBe(false);
    }
    for (const t of [
      "Waiting on infra#2",
      "None of the tests pass on core",
      "No access to the runner",
    ]) {
      expect(hasBlockers(t), t).toBe(true);
    }
  });
});

describe("blockers in chat and GitLab (#564)", () => {
  const base = { tickets: [], done: "Parser", next: "Harness", notWorking: false };
  it("puts a blocker on green first, and leaves None out", () => {
    const blocked = standupDigest(
      { ...base, blockers: "Waiting on infra#2", rag: "green" },
      "Sam",
      "today",
    );
    expect(blocked.split("\n")[1]).toBe("*Blocked:* Waiting on infra#2");
    const none = standupDigest({ ...base, blockers: "None.", rag: "green" }, "Sam", "today");
    expect(none).not.toMatch(/None|Blocke/);
    expect(
      standupComment({ done: "Parser", next: "Harness", blockers: "n/a", rag: null }, "today"),
    ).not.toMatch(/Blockers/);
  });
});
