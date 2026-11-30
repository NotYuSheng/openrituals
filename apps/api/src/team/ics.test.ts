import { describe, expect, it } from "vitest";
import { isPrivateAddress } from "./fetch-ics.js";
import { IcsError, parseIcs } from "./ics.js";

const cal = (...lines: string[]) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");

describe("parseIcs", () => {
  it("reads all-day events, treating DTEND as exclusive", () => {
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261225",
        "DTEND;VALUE=DATE:20261227",
        "SUMMARY:Winter break",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20270101",
        "SUMMARY:New Year's Day",
        "END:VEVENT",
      ),
    );
    expect(r.holidays).toEqual([
      { date: "2026-12-25", name: "Winter break" },
      { date: "2026-12-26", name: "Winter break" },
      { date: "2027-01-01", name: "New Year's Day" },
    ]);
  });

  it("unfolds long lines and unescapes text", () => {
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART:20261118",
        "SUMMARY:Founders\\, Makers",
        "  and Friends Day",
        "END:VEVENT",
      ),
    );
    expect(r.holidays[0]?.name).toBe("Founders, Makers and Friends Day");
  });

  it("keeps the written date of timed events, and reads DURATION", () => {
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART;TZID=Europe/London:20261118T000000",
        "DURATION:P2D",
        "SUMMARY:Two days",
        "END:VEVENT",
      ),
    );
    expect(r.holidays.map((h) => h.date)).toEqual(["2026-11-18", "2026-11-19"]);
  });

  it("skips repeating, cancelled and undated events, and alarms inside events", () => {
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20260101",
        "RRULE:FREQ=YEARLY",
        "SUMMARY:Every year",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261118",
        "STATUS:CANCELLED",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "SUMMARY:No date",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261119",
        "BEGIN:VALARM",
        "SUMMARY:Reminder",
        "END:VALARM",
        "SUMMARY:Real",
        "END:VEVENT",
      ),
    );
    expect(r.holidays).toEqual([{ date: "2026-11-19", name: "Real" }]);
    expect(r.skipped).toEqual({ recurring: 1, invalid: 1 });
  });

  it("rejects text that isn't a calendar, impossible dates and month-long events", () => {
    expect(() => parseIcs("<html>")).toThrow(IcsError);
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20260230",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20260101",
        "DTEND;VALUE=DATE:20260301",
        "END:VEVENT",
      ),
    );
    expect(r.holidays).toEqual([]);
    expect(r.skipped.invalid).toBe(2);
  });

  it("names unnamed events and doesn't repeat the same day", () => {
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261118",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART;VALUE=DATE:20261118",
        "END:VEVENT",
      ),
    );
    expect(r.holidays).toEqual([{ date: "2026-11-18", name: "Public holiday" }]);
  });
});

describe("isPrivateAddress", () => {
  it("refuses loopback, private, link-local and metadata addresses", () => {
    for (const a of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.5",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "64:ff9b::a00:1",
    ]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const a of ["93.184.215.14", "8.8.8.8", "172.32.0.1", "2606:4700::1111"]) {
      expect(isPrivateAddress(a), a).toBe(false);
    }
  });
});
