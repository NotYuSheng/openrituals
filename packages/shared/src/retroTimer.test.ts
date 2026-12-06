import { describe, expect, it } from "vitest";
import { NO_TIMER, timerAfter, timerLeft, withoutEmptyParts } from "./retro.js";

const T0 = Date.parse("2026-12-07T10:00:00Z");
const s = (n: number) => T0 + n * 1000;

describe("retro timer (#281)", () => {
  it("starts, pauses keeping the time left, resumes from it, and stops", () => {
    const started = timerAfter(NO_TIMER, { minutes: 5 }, T0);
    expect(started).toEqual({ endsAt: "2026-12-07T10:05:00.000Z", pausedLeft: null, total: 300 });
    expect(timerLeft(started, s(60))).toBe(240);
    const paused = timerAfter(started, { action: "pause" }, s(60));
    expect(paused).toEqual({ endsAt: null, pausedLeft: 240, total: 300 });
    // Paused, time doesn't pass.
    expect(timerLeft(paused, s(600))).toBe(240);
    const resumed = timerAfter(paused, { action: "resume" }, s(600));
    expect(resumed).toEqual({ endsAt: "2026-12-07T10:14:00.000Z", pausedLeft: null, total: 300 });
    expect(timerAfter(resumed, { action: "stop" }, s(700))).toEqual(NO_TIMER);
    expect(timerAfter(resumed, { minutes: 0 }, s(700))).toEqual(NO_TIMER);
  });

  it("nudges the time left by seconds, never below zero, growing the length past it", () => {
    const started = timerAfter(NO_TIMER, { minutes: 1 }, T0);
    expect(timerLeft(timerAfter(started, { adjustSeconds: -5 }, T0), T0)).toBe(55);
    const longer = timerAfter(started, { adjustSeconds: 5 }, T0);
    expect(timerLeft(longer, T0)).toBe(65);
    expect(longer.total).toBe(65);
    expect(timerLeft(timerAfter(started, { adjustSeconds: -600 }, T0), T0)).toBe(0);
    const paused = timerAfter(started, { action: "pause" }, s(10));
    expect(timerAfter(paused, { adjustSeconds: 5 }, s(20))).toEqual({
      endsAt: null,
      pausedLeft: 55,
      total: 60,
    });
  });

  it("changes a running or paused timer's length, keeping the time used (#283)", () => {
    const started = timerAfter(NO_TIMER, { minutes: 5 }, T0);
    // 2 minutes used, then made 10 minutes long: 8 left.
    const longer = timerAfter(started, { totalMinutes: 10 }, s(120));
    expect(longer.total).toBe(600);
    expect(timerLeft(longer, s(120))).toBe(480);
    // Shorter than what's used: none left.
    expect(timerLeft(timerAfter(started, { totalMinutes: 1 }, s(120)), s(120))).toBe(0);
    const paused = timerAfter(started, { action: "pause" }, s(60));
    expect(timerAfter(paused, { totalMinutes: 3 }, s(500))).toEqual({
      endsAt: null,
      pausedLeft: 120,
      total: 180,
    });
    expect(timerAfter(NO_TIMER, { totalMinutes: 3 }, T0)).toEqual(NO_TIMER);
    // Paused, made shorter than the time used: it's up, not "Paused 0:00".
    const late = timerAfter(
      timerAfter(started, { action: "pause" }, s(240)),
      { totalMinutes: 1 },
      s(300),
    );
    expect(late).toEqual({ endsAt: "2026-12-07T10:05:00.000Z", pausedLeft: null, total: 60 });
    expect(timerLeft(late, s(300))).toBe(0);
    // Run out: a new length doesn't restart it.
    const up = timerAfter(started, { totalMinutes: 7 }, s(400));
    expect(up).toEqual(started);
  });

  it("leaves a timer alone when a change doesn't apply", () => {
    expect(timerAfter(NO_TIMER, { action: "pause" }, T0)).toEqual(NO_TIMER);
    expect(timerAfter(NO_TIMER, { action: "resume" }, T0)).toEqual(NO_TIMER);
    expect(timerAfter(NO_TIMER, { adjustSeconds: 5 }, T0)).toEqual(NO_TIMER);
    const paused = timerAfter(timerAfter(NO_TIMER, { minutes: 2 }, T0), { action: "pause" }, T0);
    expect(timerAfter(paused, { action: "pause" }, s(30))).toEqual(paused);
    // A timer that has run out stays "Time's up": it doesn't pause at 0.
    const out = timerAfter(NO_TIMER, { minutes: 1 }, T0);
    expect(timerAfter(out, { action: "pause" }, s(90))).toEqual(out);
  });
});

describe("withoutEmptyParts (#286)", () => {
  it("drops What / So what / Now what lines left empty, keeping the rest", () => {
    expect(withoutEmptyParts("What: Reviews waited\nSo what: \nNow what:  ")).toBe(
      "What: Reviews waited",
    );
    expect(withoutEmptyParts("What: a\nSo what: b\nNow what: c")).toBe(
      "What: a\nSo what: b\nNow what: c",
    );
    expect(withoutEmptyParts("plain note")).toBe("plain note");
    expect(withoutEmptyParts("What: \nSo what: \nNow what: ")).toBe("");
  });
});

describe("retro step guidance (#289)", () => {
  it("says what each step is, what it's for and what to do, with a timebox until done", async () => {
    const { PHASE_GUIDE, RETRO_PHASES } = await import("./retro.js");
    for (const p of RETRO_PHASES) {
      const g = PHASE_GUIDE[p];
      expect([g.what, g.why, g.everyone, g.lead].every((t) => t.length > 10)).toBe(true);
    }
    expect(RETRO_PHASES.map((p) => PHASE_GUIDE[p].minutes)).toEqual([5, 7, 3, 10, null]);
    expect(PHASE_GUIDE.write.everyone).toContain("So what");
  });
});
