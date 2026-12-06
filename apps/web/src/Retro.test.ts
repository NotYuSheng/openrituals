import type { RetroCard } from "@openrituals/shared";
import { timerLeft } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { clockText, grouped } from "./Retro.js";

const card = (id: string, over: Partial<RetroCard> = {}): RetroCard => ({
  id,
  column: "change",
  text: id,
  hidden: false,
  mine: false,
  fact: false,
  author: null,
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
    const { cardMarkdown } = await import("./Retro.js");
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
  const m = (id: string, startDate: string, dueDate: string, state = "active") =>
    ({ id, title: id, state, startDate, dueDate, webUrl: null }) as never;
  // GitLab's order: newest due first.
  const milestones = [
    m("s3", "2026-12-08", "2026-12-31"),
    m("s2", "2026-11-11", "2026-12-07"),
    m("s1", "2026-10-14", "2026-11-10", "closed"),
  ];
  const retro = (id: string, milestone: string) => ({
    id,
    milestone: { id: milestone, title: "" },
  });

  it("opens the sprint being closed, not the newest retro", async () => {
    const { retroToOpen } = await import("./Retro.js");
    const retros = [retro("r1", "s1"), retro("r2", "s2")];
    expect(retroToOpen(retros, milestones, "2026-12-06")).toBe("r2");
    expect(retroToOpen([retro("r1", "s1")], milestones, "2026-12-06")).toBe("r1");
    expect(retroToOpen([], milestones, "2026-12-06")).toBeNull();
  });

  it("suggests the sprint being closed first for a new retro", async () => {
    const { startable } = await import("./Retro.js");
    expect(startable(milestones, [], "2026-12-06").map((x) => x.id)).toEqual(["s2", "s3", "s1"]);
    expect(startable(milestones, [retro("r2", "s2")], "2026-12-06")[0]?.id).toBe("s3");
  });
});
