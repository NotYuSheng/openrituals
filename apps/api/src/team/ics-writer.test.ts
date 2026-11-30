import { describe, expect, it } from "vitest";
import { parseIcs } from "./ics.js";
import { toIcs } from "./ics-writer.js";

const event = {
  id: "due:my-team/core#5",
  kind: "due" as const,
  start: "2026-12-04",
  end: "2026-12-04",
  title:
    "Due: Fix login, signup; and the long tail of a title that goes past seventy-five octets ✓",
  person: null,
  ref: "my-team/core#5",
  url: "https://gitlab.example.com/my-team/core/-/issues/5",
};

describe("toIcs", () => {
  const out = toIcs(
    [
      event,
      { ...event, id: "time_off:t1", kind: "time_off", start: "2026-12-07", end: "2026-12-09" },
    ],
    "OpenRituals: Sam",
    new Date("2026-11-23T09:00:00Z"),
  );

  it("writes all-day events with an exclusive end, escaped and folded", () => {
    expect(out).toContain("DTSTART;VALUE=DATE:20261204\r\nDTEND;VALUE=DATE:20261205");
    expect(out).toContain("DTEND;VALUE=DATE:20261210");
    expect(out).toContain("UID:due:my-team/core#5@openrituals");
    expect(out).toContain("SUMMARY:Due: Fix login\\, signup\; and");
    for (const line of out.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(out.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("reads back as the same dates and title", () => {
    const back = parseIcs(out);
    // Our own reader turns it back into the same days (the second event spans three).
    expect(back.holidays.map((h) => h.date)).toEqual([
      "2026-12-04",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(back.holidays[0]?.name).toBe(event.title);
  });
});
