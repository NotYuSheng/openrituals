import { describe, expect, it } from "vitest";
import type { TimeOff } from "./availability.js";
import {
  chatSafe,
  commentSafe,
  StandupInputSchema,
  standupComment,
  standupDigest,
  standupMarks,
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
      "*Sam* · standup, Mon 23 Nov · due dates: Red\nTickets: my-team/core#5\nDone: Parser\nNext: Tests",
    );
    expect(standupDigest({ ...s, notWorking: true }, "Sam", "Mon 23 Nov")).toBe(
      "*Sam* · Mon 23 Nov: not working today",
    );
    const c = standupComment(s, "Mon 23 Nov");
    expect(c).toContain("- **Next:** Tests");
    expect(c).not.toContain("Blockers");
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
      ...over,
    });
    const tickets = [
      t("a", { state: "closed" }),
      t("b", {}),
      t("c", { planned: false, state: "closed" }),
      t("d", { inMilestone: false }),
    ];
    const d = delivery(tickets, "plan");
    expect(d).toMatchObject({ planned: 3, delivered: 1, added: 1, addedDelivered: 1, dropped: 1 });
    const summary = sessionSummary({
      milestone: { title: "Sprint 2" },
      delivery: d,
      decisions: { b: "move" },
      tickets,
      notes: "Ship it",
      hoursPerDay: 8,
    });
    expect(summary).toContain("Delivered **1 of 3** planned tickets (1 of 3 days estimated)");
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
});
