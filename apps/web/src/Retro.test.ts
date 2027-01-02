import type { RetroCard } from "@openrituals/shared";
import { timerLeft } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { cardTitle, clockText, grouped } from "./Retro.js";

const card = (id: string, over: Partial<RetroCard> = {}): RetroCard => ({
  id,
  column: "change",
  text: id,
  hidden: false,
  mine: false,
  fact: false,
  author: null,
  authorAvatarUrl: null,
  groupedUnder: null,
  votes: null,
  myVotes: 0,
  decision: null,
  ...over,
});

describe("retro helpers", () => {
  it("counts a timer down and formats it", () => {
    const running = { endsAt: "2026-11-23T09:05:00.000Z", pausedLeft: null, total: 300 };
    expect(timerLeft({ endsAt: null, pausedLeft: null, total: null }, 0)).toBeNull();
    expect(timerLeft(running, Date.parse("2026-11-23T09:03:30Z"))).toBe(90);
    expect(timerLeft(running, Date.parse("2026-11-23T09:06:00Z"))).toBe(0);
    expect(timerLeft({ endsAt: null, pausedLeft: 42, total: 300 }, 0)).toBe(42);
    expect(clockText(90)).toBe("1:30");
  });

  it("nests grouped cards and sorts by total votes once counted", () => {
    const cards = [
      card("a", { votes: 1 }),
      card("b", { votes: 2 }),
      card("c", { groupedUnder: "a", votes: 3 }),
      card("k", { column: "keep", votes: 5 }),
    ];
    expect(
      grouped(cards, "change").map((g) => [g.head.id, g.children.map((c) => c.id), g.votes]),
    ).toEqual([
      ["a", ["c"], 4],
      ["b", [], 2],
    ]);
    // Before counting, the order is as written.
    expect(grouped([card("x"), card("y")], "change").map((g) => g.votes)).toEqual([null, null]);
  });
});

describe("action due dates", () => {
  it("reads as 'by 14 Dec' and is overdue only after the day", async () => {
    const { dueText, overdue } = await import("./Retro.js");
    expect(dueText("2026-12-14")).toBe("by 14 Dec");
    expect(overdue("2026-12-14", "2026-12-14")).toBe(false);
    expect(overdue("2026-12-14", "2026-12-15")).toBe(true);
    expect(overdue(null, "2026-12-15")).toBe(false);
  });
});

describe("retro timer controls (#281)", () => {
  it("knows whether the timer is idle, running, paused or up", async () => {
    const { timerState } = await import("./RetroTimer.js");
    expect(timerState(null, false)).toBe("idle");
    expect(timerState(90, false)).toBe("running");
    expect(timerState(90, true)).toBe("paused");
    expect(timerState(0, false)).toBe("up");
    expect(timerState(0, true)).toBe("paused");
  });
});

describe("card placeholders (#291)", () => {
  it("shows each column's card as What / So what / Now what", async () => {
    const { CARD_PLACEHOLDER } = await import("./retroLook.js");
    for (const text of Object.values(CARD_PLACEHOLDER)) {
      expect(text.split("\n").map((l) => l.split(":")[0])).toEqual(["What", "So what", "Now what"]);
    }
    expect(CARD_PLACEHOLDER.keep).toContain("went well");
    expect(CARD_PLACEHOLDER.change).toContain("got in the way");
    expect(CARD_PLACEHOLDER.try).toContain("new to try");
  });
});

describe("cardMarkdown (#343)", () => {
  it("bolds the What / So what / Now what labels, and leaves the rest as written", async () => {
    const { cardMarkdown } = await import("./retroLook.js");
    expect(cardMarkdown("What: reviews waited\nSo what: it slipped\nnow what: book time")).toBe(
      "**What:** reviews waited\n**So what:** it slipped\n**now what:** book time",
    );
    // Already bold, or mid-line: as written.
    expect(cardMarkdown("**What:** x")).toBe("**What:** x");
    expect(cardMarkdown("I asked what: why")).toBe("I asked what: why");
    // Lists and quotes too; never inside code (review).
    expect(cardMarkdown("- What: a\n> So what: b")).toBe("- **What:** a\n> **So what:** b");
    expect(cardMarkdown("```\nWhat: stack\n```\n    What: code")).toBe(
      "```\nWhat: stack\n```\n    What: code",
    );
  });

  it("reads a card as plain words for labels (#343)", async () => {
    const { cardPlain } = await import("./Retro.js");
    expect(cardPlain("**What:** see [the doc](https://example.com/x)\n- `core#1`")).toBe(
      "What: see the doc core#1",
    );
  });
});

describe("which retro the page opens (#351)", () => {
  const m = (id: string) =>
    ({ id, title: id, state: "active", startDate: null, dueDate: null, webUrl: null }) as never;
  const milestones = [m("s3"), m("s2"), m("s1")];
  const retro = (id: string, milestone: string, phase: "write" | "done" = "done") => ({
    id,
    milestone: { id: milestone, title: "" },
    phase,
  });

  it("opens the oldest retro not finished whose sprint is open (#457)", async () => {
    const { retroToOpen } = await import("./Retro.js");
    const open = [
      { id: "s3", dueDate: "2026-12-31", state: "active" as const },
      { id: "s2", dueDate: "2026-12-07", state: "active" as const },
      // Listed, but closed: its unfinished retro is left alone (#465 review).
      { id: "s1", dueDate: "2026-11-20", state: "closed" as const },
    ];
    // Newest first, as listed: Sprint 3's opened the same day Sprint 2's is still to be run.
    const retros = [
      retro("r3", "s3", "write"),
      retro("r2", "s2", "write"),
      retro("r1", "s1", "write"),
    ];
    expect(retroToOpen(retros, "s3", open, "2026-12-08")).toBe("r2");
    // Sprint 2 ended over two weeks ago and its retro was skipped: no longer first.
    expect(retroToOpen(retros, "s3", open, "2026-12-22")).toBe("r3");
    // Sprint 2's committed: on to the closing sprint's.
    expect(
      retroToOpen([retro("r3", "s3", "write"), retro("r2", "s2")], "s3", open, "2026-12-08"),
    ).toBe("r3");
    // Sprint 1's never finished, but its sprint is closed: it's left alone.
    expect(
      retroToOpen([retro("r3", "s3"), retro("r1", "s1", "write")], "s3", open, "2026-12-08"),
    ).toBe("r3");
    // Sprints not known yet: as before.
    expect(retroToOpen(retros, "s3")).toBe("r3");
  });

  it("opens the closing sprint's retro, not the newest", async () => {
    const { retroToOpen } = await import("./Retro.js");
    const retros = [retro("r1", "s1"), retro("r2", "s2")];
    expect(retroToOpen(retros, "s2")).toBe("r2");
    // The closing sprint has none yet: the newest.
    expect(retroToOpen(retros, "s3")).toBe("r1");
    expect(retroToOpen([], "s2")).toBeNull();
  });

  it("offers the closing sprint first for a new retro", async () => {
    const { startable } = await import("./Retro.js");
    expect(startable(milestones, [], "s2").map((x) => x.id)).toEqual(["s2", "s3", "s1"]);
    expect(startable(milestones, [retro("r2", "s2")], "s2").map((x) => x.id)).toEqual(["s3", "s1"]);
  });
});

describe("a card's title (#382)", () => {
  it("is its first line, or what follows What:", () => {
    expect(cardTitle("**Reviews waited**\n- The parser slipped")).toEqual({
      title: "Reviews waited",
      rest: "- The parser slipped",
    });
    expect(cardTitle("What: Reviews waited two days\nSo what: the parser slipped")).toEqual({
      title: "Reviews waited two days",
      rest: "So what: the parser slipped",
    });
    expect(cardTitle("**What:** Pairing on core#5").title).toBe("Pairing on core#5");
    expect(cardTitle("Standups at the end of the day")).toEqual({
      title: "Standups at the end of the day",
      rest: "",
    });
    expect(cardTitle("\n\n# Heading card\nmore").title).toBe("Heading card");
  });

  it("keeps bold inside it, and drops a bolded label's marks", () => {
    expect(cardTitle("**Reviews** and **CI** were slow").title).toBe(
      "**Reviews** and **CI** were slow",
    );
    expect(cardTitle("**What: Reviews waited**\nSo what: x").title).toBe("Reviews waited");
    expect(cardTitle("**What**: Reviews waited\nSo what: x").title).toBe("Reviews waited");
    expect(cardTitle("**Reviews waited**").title).toBe("Reviews waited");
  });

  it("leaves a card that starts a block of its own whole", () => {
    for (const text of [
      "| Who | What |\n|---|---|\n| Sam | CI |",
      "Reviews waited\n===",
      "1. Slow reviews\n2. Flaky CI",
      "- a\n- b",
      "    npm ci\n    npm test",
    ]) {
      expect(cardTitle(text), text).toEqual({ title: null, rest: text });
    }
    // The rest keeps its indentation.
    expect(cardTitle("Steps\n    npm ci").rest).toBe("    npm ci");
  });

  it("has none when the first line says nothing as one", () => {
    expect(cardTitle("---\nAfter a rule").title).toBeNull();
    expect(cardTitle("```\ncode\n```").title).toBeNull();
    expect(cardTitle("What:\nSo what: nothing said").title).toBeNull();
  });
});

describe("what committing keeps at Decide (#458)", () => {
  const action = (id: string, more: Record<string, unknown> = {}) =>
    ({ id, text: id, status: "proposed", cardId: null, carriedFrom: null, ...more }) as never;
  const card = (id: string, decision: "agree" | "disagree" | null) =>
    ({ id, decision, groupedUnder: null }) as never;

  it("counts the committed cards' actions and those brought forward", async () => {
    const { commitSays } = await import("./Retro.js");
    const cards = [card("c1", "agree"), card("c2", "agree"), card("c3", "disagree")];
    expect(
      commitSays({
        cards,
        actions: [
          action("a1", { cardId: "c1" }),
          action("a2", { cardId: "c2" }),
          action("a3", { carriedFrom: "old" }),
          action("a4", { status: "approved" }),
        ],
      }),
    ).toBe("Committing keeps 3 actions: 2 from cards, 1 brought forward.");
    expect(commitSays({ cards, actions: [action("a1", { cardId: "c1" })] })).toBe(
      "Committing keeps 1 action: 1 from a card.",
    );
    expect(commitSays({ cards, actions: [] })).toMatch(/^Nothing committed yet/);
  });
});
