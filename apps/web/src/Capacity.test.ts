import { describe, expect, it } from "vitest";
import { fmt, loadNote } from "./Capacity.js";

const H = 3600;

describe("loadNote", () => {
  it("says how far remaining work is over or under the days left", () => {
    expect(loadNote({ remaining: 40 * H, daysLeft: 4 })).toEqual({
      text: "1 day over",
      over: true,
    });
    expect(loadNote({ remaining: 12 * H, daysLeft: 4 })).toEqual({
      text: "2.5 days spare",
      over: false,
    });
  });

  it("calls a gap that rounds to zero on track", () => {
    expect(loadNote({ remaining: 32 * H + 600, daysLeft: 4 })).toEqual({
      text: "on track",
      over: false,
    });
  });

  it("says nothing without dates, or with nothing left on either side", () => {
    expect(loadNote({ remaining: 8 * H, daysLeft: null })).toBeNull();
    expect(loadNote({ remaining: 0, daysLeft: 0 })).toBeNull();
  });

  it("rounds to one decimal", () => {
    expect(fmt(1.875)).toBe("1.9");
    expect(fmt(2)).toBe("2");
  });
});
