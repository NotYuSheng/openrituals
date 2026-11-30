import { describe, expect, it } from "vitest";
import { itemSecondsLeft, leftText } from "./Session.js";

describe("session timer", () => {
  const s = {
    agenda: [
      { id: "a", title: "Review", minutes: 10 },
      { id: "b", title: "Retro", minutes: 5 },
    ],
    current: 1,
    itemStartedAt: "2026-11-23T09:00:00.000Z",
  };
  it("counts down the running item and shows an overrun", () => {
    expect(itemSecondsLeft(s, Date.parse("2026-11-23T09:01:00Z"))).toBe(240);
    expect(leftText(240)).toBe("4:00");
    expect(itemSecondsLeft(s, Date.parse("2026-11-23T09:06:30Z"))).toBe(-90);
    expect(leftText(-90)).toBe("1:30 over");
    expect(itemSecondsLeft({ ...s, current: -1 }, 0)).toBeNull();
  });
});
