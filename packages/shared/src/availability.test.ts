import { describe, expect, it } from "vitest";
import {
  availableDays,
  DEFAULT_PATTERN,
  dayAvailability,
  eachDay,
  HolidayImportSchema,
  TimeOffInputSchema,
  weekdayIndex,
} from "./availability.js";

// 2026-11-16 is a Monday.
const off = (startDate: string, endDate: string, portion: "full" | "am" | "pm" = "full") => ({
  startDate,
  endDate,
  portion,
});

describe("calendar helpers", () => {
  it("numbers weekdays from Monday", () => {
    expect(weekdayIndex("2026-11-16")).toBe(0);
    expect(weekdayIndex("2026-11-22")).toBe(6);
  });

  it("lists days inclusively across a month end", () => {
    expect(eachDay("2026-11-29", "2026-12-02")).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
    ]);
  });
});

describe("availability", () => {
  it("counts the working pattern", () => {
    expect(availableDays(DEFAULT_PATTERN, [], "2026-11-16", "2026-11-29")).toBe(10);
    expect(availableDays([1, 1, 1, 1, 0.5, 0, 0], [], "2026-11-16", "2026-11-22")).toBe(4.5);
  });

  it("takes whole and half days off", () => {
    expect(
      availableDays(DEFAULT_PATTERN, [off("2026-11-17", "2026-11-18")], "2026-11-16", "2026-11-22"),
    ).toBe(3);
    expect(
      availableDays(
        DEFAULT_PATTERN,
        [off("2026-11-17", "2026-11-17", "am")],
        "2026-11-16",
        "2026-11-22",
      ),
    ).toBe(4.5);
  });

  it("applies a half-day portion to every day of a range", () => {
    expect(
      availableDays(
        DEFAULT_PATTERN,
        [off("2026-11-16", "2026-11-20", "pm")],
        "2026-11-16",
        "2026-11-22",
      ),
    ).toBe(2.5);
  });

  it("doesn't double count overlapping entries", () => {
    const d = dayAvailability("2026-11-17", DEFAULT_PATTERN, [
      off("2026-11-16", "2026-11-18"),
      off("2026-11-17", "2026-11-17"),
    ]);
    expect(d).toEqual({ usual: 1, holiday: false, off: 1, available: 0 });
    // Morning plus afternoon is a whole day.
    expect(
      dayAvailability("2026-11-17", DEFAULT_PATTERN, [
        off("2026-11-17", "2026-11-17", "am"),
        off("2026-11-17", "2026-11-17", "pm"),
      ]).available,
    ).toBe(0);
  });

  it("never goes below zero on a half working day or a day off", () => {
    const pattern = [1, 1, 1, 1, 0.5, 0, 0] as const;
    expect(
      dayAvailability("2026-11-20", [...pattern], [off("2026-11-20", "2026-11-20")]).available,
    ).toBe(0);
    expect(dayAvailability("2026-11-21", [...pattern], [off("2026-11-21", "2026-11-21")])).toEqual({
      usual: 0,
      holiday: false,
      off: 1,
      available: 0,
    });
  });

  it("takes holidays off everyone, without counting leave on a holiday twice", () => {
    const holidays = new Set(["2026-11-18"]);
    expect(dayAvailability("2026-11-18", DEFAULT_PATTERN, [], holidays)).toEqual({
      usual: 1,
      holiday: true,
      off: 1,
      available: 0,
    });
    // Mon–Fri with Wednesday a holiday and leave Tue–Thu: 2 days available, not 1.
    expect(
      availableDays(
        DEFAULT_PATTERN,
        [off("2026-11-17", "2026-11-19")],
        "2026-11-16",
        "2026-11-22",
        holidays,
      ),
    ).toBe(2);
    // A holiday on a weekend changes nothing.
    expect(
      availableDays(DEFAULT_PATTERN, [], "2026-11-16", "2026-11-22", new Set(["2026-11-21"])),
    ).toBe(5);
  });

  it("ignores time off outside the range", () => {
    expect(
      availableDays(DEFAULT_PATTERN, [off("2026-11-01", "2026-11-13")], "2026-11-16", "2026-11-22"),
    ).toBe(5);
  });
});

describe("HolidayImportSchema", () => {
  it("takes a url or file contents, not both or neither", () => {
    const name = "Public holidays";
    expect(HolidayImportSchema.safeParse({ name, url: "https://example.com/h.ics" }).success).toBe(
      true,
    );
    expect(HolidayImportSchema.safeParse({ name, ics: "BEGIN:VCALENDAR" }).success).toBe(true);
    expect(HolidayImportSchema.safeParse({ name }).success).toBe(false);
    expect(
      HolidayImportSchema.safeParse({ name, ics: "x", url: "https://example.com/h.ics" }).success,
    ).toBe(false);
  });

  it("limits pasted files by UTF-8 bytes, as fetched feeds are", () => {
    const ics = "é".repeat(1_000_001); // 1,000,001 characters, 2,000,002 bytes
    expect(HolidayImportSchema.safeParse({ name: "x", ics }).success).toBe(false);
  });

  it("only fetches https", () => {
    const r = HolidayImportSchema.safeParse({ name: "x", url: "http://example.com/h.ics" });
    expect(r.success).toBe(false);
    expect(HolidayImportSchema.safeParse({ name: "x", url: "file:///etc/passwd" }).success).toBe(
      false,
    );
  });
});

describe("TimeOffInputSchema", () => {
  const base = { gitlabUserId: 3, kind: "exam", startDate: "2026-11-17", endDate: "2026-11-17" };

  it("fills defaults", () => {
    expect(TimeOffInputSchema.parse(base)).toMatchObject({
      portion: "full",
      reachable: false,
      note: "",
    });
  });

  it("rejects an end before the start, and very long ranges", () => {
    expect(TimeOffInputSchema.safeParse({ ...base, endDate: "2026-11-16" }).success).toBe(false);
    expect(TimeOffInputSchema.safeParse({ ...base, endDate: "2027-12-01" }).success).toBe(false);
  });

  it("rejects unknown kinds and bad dates", () => {
    expect(TimeOffInputSchema.safeParse({ ...base, kind: "holiday" }).success).toBe(false);
    expect(TimeOffInputSchema.safeParse({ ...base, startDate: "2026-02-30" }).success).toBe(false);
  });
});
