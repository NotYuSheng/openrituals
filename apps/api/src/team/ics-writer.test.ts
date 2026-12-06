import type { WorkingPattern } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { nearestSprints } from "./calendar.js";
import { parseIcs } from "./ics.js";
import { toIcs } from "./ics-writer.js";
import { PgRetroBus } from "./retro-bus.js";
import { recordDays } from "./standup.js";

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
  timeOffType: null,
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
    expect(out).toContain("SUMMARY:Due: Fix login\\, signup\\; and");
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

describe("nearestSprints", () => {
  it("keeps the sprints nearest today, not the earliest, and leaves out undated ones", () => {
    // Two-week sprints from Nov 2026 to mid 2027; the feed window holds all of them.
    const sprints = Array.from({ length: 16 }, (_, i) => {
      const start = new Date(Date.UTC(2026, 10, 2) + i * 14 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const due = new Date(Date.UTC(2026, 10, 13) + i * 14 * 86_400_000).toISOString().slice(0, 10);
      return { title: `S${i}`, startDate: start, dueDate: due };
    });
    const kept = nearestSprints(
      [...sprints, { title: "undated", startDate: null, dueDate: null }],
      {
        from: "2026-10-23",
        to: "2027-06-01",
        focus: "2026-12-10",
        maxSprints: 5,
      },
    );
    // S2 runs over 10 Dec; then S3 (4 days on), S1 (13 back), S4 (18 on), S0 (27 back).
    expect(kept.map((s) => s.title)).toEqual(["S2", "S3", "S1", "S4", "S0"]);
  });
});

describe("recordDays", () => {
  it("uses the days someone in the team works, and always today", () => {
    const monFri = [1, 1, 1, 1, 1, 0, 0] as WorkingPattern;
    expect(recordDays("2026-11-23", [monFri])).toEqual([
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-23",
    ]);
    // A Sunday–Thursday team: Sundays count, Fridays don't.
    const sunThu = [1, 1, 1, 1, 0, 0, 1] as WorkingPattern;
    expect(recordDays("2026-11-23", [sunThu])).toEqual([
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-22",
      "2026-11-23",
    ]);
    // Posting on a Saturday: today shows even though nobody works Saturdays.
    expect(recordDays("2026-11-21", [monFri]).at(-1)).toBe("2026-11-21");
    // Each day with its own pattern (#315): Mon–Thu from today keeps last Friday.
    const changed = [
      { from: null, days: monFri },
      { from: "2026-11-23", days: [1, 1, 1, 1, 0, 0, 0] as WorkingPattern },
    ];
    expect(recordDays("2026-11-23", [changed])).toContain("2026-11-20");
  });
});

describe("PgRetroBus", () => {
  it("tries LISTEN again after it failed, instead of staying broken", async () => {
    let calls = 0;
    const sql = {
      listen: async () => {
        calls++;
        if (calls === 1) throw new Error("database unreachable");
        return {};
      },
      notify: async () => undefined,
    };
    const bus = new PgRetroBus(sql as never);
    await expect(bus.subscribe("r", () => undefined)).rejects.toThrow("unreachable");
    const off = await bus.subscribe("r", () => undefined);
    off();
    expect(calls).toBe(2);
  });
});
