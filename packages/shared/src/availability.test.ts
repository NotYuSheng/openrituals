import { describe, expect, it } from "vitest";
import {
  availableDays,
  DEFAULT_PATTERN,
  DEFAULT_TIME_OFF_TYPES,
  dayAvailability,
  daysPerWeekIn,
  eachDay,
  freeMark,
  HolidayImportSchema,
  holidayDates,
  holidaysNamed,
  holidayTitle,
  LEGACY_TIME_OFF_TYPES,
  patternOn,
  patternSecond,
  patternsOf,
  planTypeMerge,
  TIME_OFF_COLOURS,
  TimeOffInputSchema,
  TimeOffTypeSchema,
  TimeOffTypesChangeSchema,
  timeOffType,
  weekdayIndex,
  withPattern,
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
    expect(d).toEqual({ usual: 1, holiday: false, halfHoliday: null, off: 1, available: 0 });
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
      halfHoliday: null,
      off: 1,
      available: 0,
    });
  });

  it("takes half a day off everyone on a half-day holiday (#599)", () => {
    // 16 Nov: the afternoon off; 17 Nov: off whole in one calendar and half in another; 18 Nov:
    // a half in each.
    const holidays = holidayDates([
      { date: "2026-11-16", off: "pm" },
      { date: "2026-11-17", off: "am" },
      { date: "2026-11-17", off: "all" },
      { date: "2026-11-18", off: "am" },
      { date: "2026-11-18", off: "pm" },
      { date: "2026-11-19" },
    ]);
    const on = (date: string, leave: Parameters<typeof dayAvailability>[2] = []) =>
      dayAvailability(date, DEFAULT_PATTERN, leave, holidays);
    expect(on("2026-11-16")).toMatchObject({ holiday: false, halfHoliday: "pm", available: 0.5 });
    expect(on("2026-11-17")).toMatchObject({ holiday: true, halfHoliday: null, available: 0 });
    expect(on("2026-11-18").available).toBe(0);
    expect(on("2026-11-19").available).toBe(0);
    // Leave on the same half takes nothing more; on the other, the rest of the day.
    expect(on("2026-11-16", [off("2026-11-16", "2026-11-16", "pm")]).available).toBe(0.5);
    expect(on("2026-11-16", [off("2026-11-16", "2026-11-16", "am")]).available).toBe(0);
    expect(availableDays(DEFAULT_PATTERN, [], "2026-11-16", "2026-11-20", holidays)).toBe(1.5);
    // Someone who works half that day anyway keeps it; a whole holiday still takes it.
    const halves = [0.5, 0.5, 1, 1, 1, 0, 0] as const;
    expect(dayAvailability("2026-11-16", [...halves], [], holidays).available).toBe(0.5);
    expect(dayAvailability("2026-11-17", [...halves], [], holidays).available).toBe(0);
  });

  it("names a holiday by the half it takes, whatever else is off that day (#601)", () => {
    const names = (list: Parameters<typeof holidaysNamed>[0]) =>
      holidaysNamed(list).map(holidayTitle);
    const eve = { date: "2026-12-24", name: "Eve" };
    expect(names([{ ...eve, off: "pm" }])).toEqual(["Eve (afternoon off)"]);
    expect(
      names([
        { ...eve, off: "all" },
        { ...eve, off: "pm" },
      ]),
    ).toEqual(["Eve"]);
    expect(
      names([
        { ...eve, off: "am" },
        { ...eve, name: "Party", off: "pm" },
      ]),
    ).toEqual(["Eve (morning off)", "Party (afternoon off)"]);
  });

  it("takes holidays off everyone, without counting leave on a holiday twice", () => {
    const holidays = new Set(["2026-11-18"]);
    expect(dayAvailability("2026-11-18", DEFAULT_PATTERN, [], holidays)).toEqual({
      usual: 1,
      holiday: true,
      halfHoliday: null,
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

describe("working patterns over time (#315)", () => {
  const MON_WED = [1, 1, 1, 0, 0, 0, 0] as const;
  const NONE = [0, 0, 0, 0, 0, 0, 0] as const;
  const WEEK = [...DEFAULT_PATTERN];
  it("finds the pattern in effect on a day", () => {
    const changes = [
      { from: null, days: WEEK },
      { from: "2026-12-08", days: [...MON_WED] },
    ];
    expect(patternOn(changes, "2026-12-07")).toEqual(WEEK);
    expect(patternOn(changes, "2026-12-08")).toEqual([...MON_WED]);
    expect(patternOn(changes, "2027-01-01")).toEqual([...MON_WED]);
    // A plain pattern is the same every day; none set is the default.
    expect(patternOn([...MON_WED], "2026-01-01")).toEqual([...MON_WED]);
    expect(patternOn([], "2026-12-08")).toEqual(DEFAULT_PATTERN);
    expect(patternsOf({ pattern: [...NONE], changes: [] })).toEqual([...NONE]);
    expect(patternsOf({ pattern: [...NONE], changes })).toBe(changes);
  });

  it("counts each day with the pattern in effect then", () => {
    const changes = [
      { from: null, days: WEEK },
      { from: "2026-12-09", days: [...NONE] },
    ];
    // Mon 7 and Tue 8 at five days a week, then nothing.
    expect(availableDays(changes, [], "2026-12-07", "2026-12-11")).toBe(2);
    expect(dayAvailability("2026-12-09", changes, []).usual).toBe(0);
  });

  it("averages days a week over a range, a change counting for its part", () => {
    const changes = [
      { from: null, days: WEEK },
      { from: "2026-11-23", days: [...MON_WED] },
    ];
    // 16–27 Nov: Thu and Fri worked one week of two.
    expect(daysPerWeekIn(changes, "2026-11-16", "2026-11-27")).toBe(4);
    expect(daysPerWeekIn(changes, null, null)).toBe(3);
    expect(daysPerWeekIn([1, 1, 1, 1, 0.5, 0, 0], "2026-11-16", "2026-11-27")).toBe(4.5);
  });

  it("sets a pattern from a date, keeping earlier days' patterns", () => {
    // The first one, or one without a date: from the start, the only one.
    expect(withPattern([], [...MON_WED], "2026-12-08")).toEqual([
      { from: null, days: [...MON_WED] },
    ]);
    const two = withPattern([{ from: null, days: WEEK }], [...MON_WED], "2026-12-08");
    expect(two).toEqual([
      { from: null, days: WEEK },
      { from: "2026-12-08", days: [...MON_WED] },
    ]);
    expect(withPattern(two, [...NONE], null)).toEqual([{ from: null, days: [...NONE] }]);
    // An earlier date replaces any set for later.
    expect(withPattern(two, [...NONE], "2026-12-01")).toEqual([
      { from: null, days: WEEK },
      { from: "2026-12-01", days: [...NONE] },
    ]);
    // The same as already in effect: nothing new kept (and a later change it replaces goes).
    expect(withPattern(two, WEEK, "2026-12-08")).toEqual([{ from: null, days: WEEK }]);
  });
});
