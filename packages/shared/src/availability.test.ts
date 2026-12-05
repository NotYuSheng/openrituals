import { describe, expect, it } from "vitest";
import {
  availableDays,
  DEFAULT_PATTERN,
  DEFAULT_TIME_OFF_TYPES,
  dayAvailability,
  eachDay,
  freeMark,
  HolidayImportSchema,
  LEGACY_TIME_OFF_TYPES,
  patternSecond,
  planTypeMerge,
  TIME_OFF_COLOURS,
  TimeOffInputSchema,
  TimeOffTypeSchema,
  TimeOffTypesChangeSchema,
  timeOffType,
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

  it("rejects malformed type ids and bad dates (whether a type exists is the server's check)", () => {
    expect(TimeOffInputSchema.safeParse({ ...base, kind: "Sick Leave!" }).success).toBe(false);
    expect(TimeOffInputSchema.safeParse({ ...base, startDate: "2026-02-30" }).success).toBe(false);
  });
});

describe("time-off types (#95)", () => {
  /** WCAG relative luminance and contrast ratio. */
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
    const l = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * (l[0] ?? 0) + 0.7152 * (l[1] ?? 0) + 0.0722 * (l[2] ?? 0);
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
    return (x + 0.05) / (y + 0.05);
  };

  it("keeps every palette colour's mark at 4.5:1, and on white for outlines", () => {
    for (const [name, c] of Object.entries(TIME_OFF_COLOURS)) {
      expect(ratio(c.ink, c.fill), name).toBeGreaterThanOrEqual(4.5);
      // Outlined cells draw the mark on white in the line colour or the ink, whichever is darker.
      expect(
        Math.max(ratio(c.ink, "#ffffff"), ratio(c.line, "#ffffff")),
        name,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws stripes and dots that stand out from every fill (#150)", () => {
    // The mark keeps ink-on-fill contrast (a fill halo); the pattern must be visible too.
    for (const [name, c] of Object.entries(TIME_OFF_COLOURS)) {
      expect(ratio(c.fill, patternSecond(c)), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("accepts the defaults and the legacy kinds as they are", () => {
    for (const t of [...DEFAULT_TIME_OFF_TYPES, ...LEGACY_TIME_OFF_TYPES]) {
      expect(TimeOffTypeSchema.parse(t)).toEqual(t);
    }
  });

  it("refuses an empty name, a long mark, an unknown colour and duplicates", () => {
    const ok = { name: "Leave", mark: "L", colour: "grey", pattern: "solid" };
    const check = (types: unknown[]) => TimeOffTypesChangeSchema.safeParse({ types }).success;
    expect(check([ok])).toBe(true);
    expect(check([{ ...ok, name: " " }])).toBe(false);
    expect(check([{ ...ok, mark: "ABC" }])).toBe(false);
    expect(check([{ ...ok, colour: "neon" }])).toBe(false);
    expect(check([ok, { ...ok, name: "leave", mark: "X" }])).toBe(false);
    expect(check([])).toBe(false);
  });

  it("reads an unknown id as plain time off", () => {
    expect(timeOffType(LEGACY_TIME_OFF_TYPES, "exam").name).toBe("Exam");
    expect(timeOffType(LEGACY_TIME_OFF_TYPES, "gone").name).toBe("Time off");
  });

  it("refuses two types with the same mark", () => {
    const a = { name: "Sick leave", mark: "S", colour: "rose", pattern: "solid" };
    const b = { name: "Study day", mark: "s", colour: "lilac", pattern: "hatched" };
    expect(TimeOffTypesChangeSchema.safeParse({ types: [a, b] }).success).toBe(false);
  });

  it("plans a scope merge: same names fold, clashing ids and marks are renamed", () => {
    const into = LEGACY_TIME_OFF_TYPES;
    const plan = planTypeMerge(into, [
      { id: "pto", name: "leave", mark: "P", colour: "grey", pattern: "solid" },
      { id: "training", name: "Conference", mark: "C", colour: "teal", pattern: "solid" },
      { id: "sick", name: "Sick leave", mark: "S", colour: "rose", pattern: "solid" },
    ]);
    expect(plan.moves).toEqual([
      ["pto", "leave"],
      ["training", "training-2"],
    ]);
    expect(plan.adds.map((x) => [x.id, x.name, x.mark])).toEqual([
      ["training-2", "Conference", "C"],
      ["sick", "Sick leave", "Si"],
    ]);
  });

  it("finds a free mark", () => {
    expect(freeMark("Sick leave", new Set(["s"]))).toBe("Si");
    expect(freeMark("Sick leave", new Set(["s", "si"]))).toBe("S2");
  });
});
