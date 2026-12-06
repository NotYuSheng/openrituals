import type { RetroCard } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { clockText, grouped, secondsLeft } from "./Retro.js";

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
  ...over,
});

describe("retro helpers", () => {
  it("counts a timer down and formats it", () => {
    expect(secondsLeft(null, 0)).toBeNull();
    expect(secondsLeft("2026-11-23T09:05:00.000Z", Date.parse("2026-11-23T09:03:30Z"))).toBe(90);
    expect(secondsLeft("2026-11-23T09:05:00.000Z", Date.parse("2026-11-23T09:06:00Z"))).toBe(0);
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
