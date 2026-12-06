import { describe, expect, it } from "vitest";
import {
  FetchIcsError,
  fetchIcs,
  isLinkLocalAddress,
  isPrivateAddress,
  postWebhook,
  WebhookError,
} from "./fetch-ics.js";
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

  it("treats a timed event ending at midnight as ending the day before", () => {
    const r = parseIcs(
      cal(
        "BEGIN:VEVENT",
        "DTSTART:20261225T000000",
        "DTEND:20261226T000000",
        "SUMMARY:Winter Day",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "DTSTART:20261228T090000",
        "DTEND:20261229T120000",
        "SUMMARY:Into the next day",
        "END:VEVENT",
      ),
    );
    expect(r.holidays.map((h) => h.date)).toEqual(["2026-12-25", "2026-12-28", "2026-12-29"]);
  });

  it("reads durations with times, and skips huge ones without losing the rest", () => {
    const ev = (start: string, duration: string, name: string) => [
      "BEGIN:VEVENT",
      `DTSTART:${start}`,
      `DURATION:${duration}`,
      `SUMMARY:${name}`,
      "END:VEVENT",
    ];
    const r = parseIcs(
      cal(
        ...ev("20261201T000000", "PT24H", "One day"),
        ...ev("20261203T000000", "P1DT12H", "Day and a half"),
        ...ev("20261207T000000", "P999999999D", "Forever"),
        ...ev("20261209T000000", "PT", "Nothing"),
      ),
    );
    expect(r.holidays.map((h) => `${h.date} ${h.name}`)).toEqual([
      "2026-12-01 One day",
      "2026-12-03 Day and a half",
      "2026-12-04 Day and a half",
    ]);
    expect(r.skipped.invalid).toBe(2);
  });

  it("reads a leap second as the second before", () => {
    const r = parseIcs(
      cal("BEGIN:VEVENT", "DTSTART:20161231T235960Z", "DURATION:P1D", "SUMMARY:Leap", "END:VEVENT"),
    );
    expect(r.holidays.map((h) => h.date)).toEqual(["2016-12-31", "2017-01-01"]);
  });

  it("rejects impossible times instead of rolling them over", () => {
    const r = parseIcs(
      cal(
        "X-WR-TIMEZONE:UTC",
        "BEGIN:VEVENT",
        "DTSTART:20261225T240000Z",
        "SUMMARY:Bad",
        "END:VEVENT",
      ),
    );
    expect(r.holidays).toEqual([]);
    expect(r.skipped.invalid).toBe(1);
  });

  it("moves UTC times into the calendar's own zone", () => {
    const event = [
      "BEGIN:VEVENT",
      "DTSTART:20261224T230000Z",
      "DTEND:20261225T230000Z",
      "SUMMARY:Winter Day",
      "END:VEVENT",
    ];
    // Midnight to midnight in Paris (UTC+1) is one day, the 25th.
    expect(parseIcs(cal("X-WR-TIMEZONE:Europe/Paris", ...event)).holidays).toEqual([
      { date: "2026-12-25", name: "Winter Day" },
    ]);
    // Without a zone, or with one this runtime doesn't know, the UTC dates stand.
    expect(parseIcs(cal(...event)).holidays.map((h) => h.date)).toEqual([
      "2026-12-24",
      "2026-12-25",
    ]);
    expect(parseIcs(cal("X-WR-TIMEZONE:Mars/Olympus", ...event)).holidays).toHaveLength(2);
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

describe("isLinkLocalAddress (#266)", () => {
  it("catches link-local and metadata addresses, in any form, and nothing else", () => {
    for (const a of [
      "169.254.169.254",
      "169.254.0.1",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "fe80::1",
      "fd00:ec2::254",
    ]) {
      expect(isLinkLocalAddress(a), a).toBe(true);
    }
    for (const a of ["10.0.0.5", "192.168.1.10", "127.0.0.1", "::1", "fd00::1", "8.8.8.8"]) {
      expect(isLinkLocalAddress(a), a).toBe(false);
    }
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
      // The same, as URLs normalise it: new URL("https://[::ffff:127.0.0.1]/").hostname
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "::ffff:0:7f00:1",
      "::7f00:1",
      "2002:7f00:1::",
      "64:ff9b::a00:1",
    ]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
  });

  it("allows public addresses", () => {
    for (const a of [
      "93.184.215.14",
      "8.8.8.8",
      "172.32.0.1",
      "2606:4700::1111",
      "::ffff:808:808",
      "2002:808:808::",
    ]) {
      expect(isPrivateAddress(a), a).toBe(false);
    }
  });
});

describe("fetchIcs", () => {
  it("refuses private addresses, however they're written, before connecting", async () => {
    for (const url of [
      "https://127.0.0.1/a.ics",
      "https://[::ffff:127.0.0.1]/a.ics",
      "https://[::1]/a.ics",
      "https://localhost/a.ics",
    ]) {
      await expect(fetchIcs(url), url).rejects.toThrow(FetchIcsError);
      await expect(fetchIcs(url), url).rejects.toThrow(/private network/);
    }
  });

  it("reports a URL that can't be turned into a request as a calendar error", async () => {
    await expect(fetchIcs("https://%ZZ@example.com/a.ics")).rejects.toThrow(FetchIcsError);
  });

  it("only fetches https", async () => {
    await expect(fetchIcs("http://example.com/a.ics")).rejects.toThrow(/Only https/);
  });
});

describe("postWebhook", () => {
  it("refuses plain http and private addresses before connecting", async () => {
    await expect(postWebhook("http://chat.example.com/h", {})).rejects.toThrow(/Only https/);
    await expect(postWebhook("https://127.0.0.1/h", {})).rejects.toThrow(WebhookError);
    await expect(postWebhook("https://[::ffff:7f00:1]/h", {})).rejects.toThrow(/private/);
    await expect(postWebhook("https://localhost/h", {})).rejects.toThrow(/private/);
  });
});
