import {
  type AvailabilityResponse,
  LEGACY_TIME_OFF_TYPES,
  type TeamMember,
  type TimeOff,
} from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import {
  buildGrid,
  impactText,
  patternNow,
  patternSummary,
  previewImpact,
  startOfWeek,
  usualOn,
  whoIsOut,
} from "./availabilityLayout.js";

const person = (id: number, name: string, over: Partial<TeamMember> = {}): TeamMember => ({
  gitlabUserId: id,
  username: name.toLowerCase(),
  name,
  avatarUrl: null,
  lead: false,
  pattern: [1, 1, 1, 1, 1, 0, 0],
  patternSet: false,
  ...over,
});

const off = (id: string, gitlabUserId: number, over: Partial<TimeOff> = {}): TimeOff => ({
  id,
  gitlabUserId,
  kind: "leave",
  startDate: "2026-11-17",
  endDate: "2026-11-17",
  portion: "full",
  reachable: false,
  note: "",
  createdBy: gitlabUserId,
  updatedAt: "2026-11-01T00:00:00Z",
  ...over,
});

// 16–22 Nov 2026, Monday to Sunday.
const data = (over: Partial<AvailabilityResponse> = {}): AvailabilityResponse => ({
  group: { id: 5, path: "my-team", name: "My Team" },
  from: "2026-11-16",
  to: "2026-11-22",
  me: { gitlabUserId: 3, lead: false },
  people: [person(2, "Alex"), person(3, "Sam", { pattern: [1, 1, 1, 1, 0.5, 0, 0] })],
  timeOff: [
    off("a", 2, { kind: "exam", portion: "am", note: "Paper 1" }),
    off("b", 2, { startDate: "2026-11-17", endDate: "2026-11-18" }),
    off("c", 3, { kind: "study", startDate: "2026-11-20", endDate: "2026-11-20" }),
  ],
  holidays: [],
  types: LEGACY_TIME_OFF_TYPES,
  ...over,
});

describe("buildGrid", () => {
  it("lays out days with weekday names, weekends and today", () => {
    const g = buildGrid(data(), "2026-11-18");
    expect(g.days.map((d) => d.weekday)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(g.days.filter((d) => d.isWeekend).map((d) => d.dayOfMonth)).toEqual([21, 22]);
    expect(g.days.find((d) => d.isToday)?.date).toBe("2026-11-18");
  });

  it("codes cells by kind, half days and overlaps, never by colour alone", () => {
    const [alex, sam] = buildGrid(data(), "2026-11-18").rows;
    // Tue: exam (am) + leave (all day) overlap → whole day off, two entries.
    expect(alex?.cells[1]).toMatchObject({ code: "E+", kind: "exam", available: 0 });
    expect(alex?.cells[1]?.label).toBe(
      "Alex, Tuesday 17 November: Exam, morning (Paper 1); Leave, all day",
    );
    expect(alex?.cells[2]?.code).toBe("L");
    expect(alex?.cells[5]).toMatchObject({
      code: "–",
      label: expect.stringContaining("not a working day"),
    });
    expect(alex?.cells[0]?.code).toBe("");
    // Sam works half of Friday and takes the day off: a whole-day entry, nothing left.
    expect(sam?.cells[4]).toMatchObject({ code: "S", available: 0 });
  });

  it("shows holidays on every row and takes them out of capacity", () => {
    const g = buildGrid(
      data({
        holidays: [
          { date: "2026-11-19", name: "Founders' Day", off: "all", calendarId: "c1" },
          { date: "2026-11-18", name: "Makers' Day", off: "all", calendarId: "c1" },
        ],
      }),
      "2026-11-18",
    );
    expect(g.days[3]?.holiday).toBe("Founders' Day");
    const [alex, sam] = g.rows;
    expect(alex?.cells[3]).toMatchObject({ code: "H", available: 0, holidays: ["Founders' Day"] });
    expect(sam?.cells[3]?.label).toBe(
      "Sam, Thursday 19 November: Off for everyone (Founders' Day)",
    );
    // Alex's leave on Wednesday falls on a holiday: "+" says there's an entry as well.
    expect(alex?.cells[2]?.code).toBe("H+");
    // Alex: 5 usual, Tue (exam + leave) off, Wed and Thu holidays → 2. Sam: 4.5 − 2 − Fri ½ → 2.
    expect(g.rows.map((r) => r.available)).toEqual([2, 2]);
  });

  it("says which half is worked on a half-day holiday (#599)", () => {
    const d = data({
      holidays: [{ date: "2026-11-19", name: "Eve", off: "pm", calendarId: "c1" }],
    });
    const alex = buildGrid(d, "2026-11-18").rows[0];
    expect(alex?.cells[3]).toMatchObject({
      code: "H½",
      available: 0.5,
      label: "Alex, Thursday 19 November: Off for everyone (Eve (afternoon off))",
    });
    expect(whoIsOut(d, "2026-11-19").find((x) => x.person.name === "Alex")?.why).toBe(
      "Off for everyone: Eve (afternoon off)",
    );
  });

  it("totals availability and who can edit each row", () => {
    const g = buildGrid(data(), "2026-11-18");
    expect(g.rows.map((r) => [r.person.name, r.usual, r.available, r.canEdit])).toEqual([
      ["Alex", 5, 3, false],
      ["Sam", 4.5, 4, true],
    ]);
    const lead = buildGrid(data({ me: { gitlabUserId: 3, lead: true } }), "2026-11-18");
    expect(lead.rows.every((r) => r.canEdit)).toBe(true);
  });
});

describe("previewImpact", () => {
  const range = { from: "2026-11-16", to: "2026-11-22" };

  it("shows what a new entry takes off, on top of existing time off", () => {
    const alex = person(2, "Alex");
    const existing = [off("b", 2, { startDate: "2026-11-17", endDate: "2026-11-18" })];
    const impact = previewImpact(
      alex,
      existing,
      { startDate: "2026-11-18", endDate: "2026-11-21", portion: "full" },
      range,
    );
    // Wed already off; Thu and Fri are new; Sat isn't a working day.
    expect(impact).toEqual({ takes: 2, before: 3, after: 1 });
    expect(impactText(impact as NonNullable<typeof impact>, range)).toBe(
      "Takes 2 working days off. 16 Nov – 22 Nov: 3 → 1 day available.",
    );
  });

  it("counts half days and says when nothing changes", () => {
    const alex = person(2, "Alex");
    expect(
      previewImpact(
        alex,
        [],
        { startDate: "2026-11-16", endDate: "2026-11-16", portion: "pm" },
        range,
      ),
    ).toEqual({
      takes: 0.5,
      before: 5,
      after: 4.5,
    });
    const weekend = previewImpact(
      alex,
      [],
      { startDate: "2026-11-21", endDate: "2026-11-22", portion: "full" },
      range,
    );
    expect(impactText(weekend as NonNullable<typeof weekend>, range)).toMatch(
      /^Takes no working days off/,
    );
  });

  it("doesn't count a holiday as a day taken off", () => {
    const alex = person(2, "Alex");
    const impact = previewImpact(
      alex,
      [],
      { startDate: "2026-11-18", endDate: "2026-11-20", portion: "full" },
      range,
      new Set(["2026-11-19"]),
    );
    // Wed and Fri are taken; Thu is a holiday anyway. The week has 4 days, not 5.
    expect(impact).toEqual({ takes: 2, before: 4, after: 2 });
  });

  it("returns nothing for an incomplete or reversed range", () => {
    const alex = person(2, "Alex");
    expect(
      previewImpact(alex, [], { startDate: "", endDate: "2026-11-16", portion: "full" }, range),
    ).toBeNull();
    expect(
      previewImpact(
        alex,
        [],
        { startDate: "2026-11-18", endDate: "2026-11-16", portion: "full" },
        range,
      ),
    ).toBeNull();
  });
});

describe("helpers", () => {
  it("finds the Monday of a week", () => {
    expect(startOfWeek("2026-11-22")).toBe("2026-11-16");
    expect(startOfWeek("2026-11-16")).toBe("2026-11-16");
  });

  it("summarises a working pattern", () => {
    expect(patternSummary([1, 1, 1, 1, 0.5, 0, 0])).toBe(
      "4.5 days a week (Mon, Tue, Wed, Thu, Fri ½)",
    );
    expect(patternSummary([0, 0, 0, 0, 0, 0, 0])).toBe("0 days a week");
    expect(patternSummary([1, 1, 1, 1, 1, 0, 0])).toBe("5 days a week (Mon–Fri)");
  });
});

describe("coming up", () => {
  it("lists days off in a row once, so they don't push out someone's leave (#602 review)", async () => {
    const { comingUp } = await import("./Team.js");
    const day = (n: number) => `2027-03-${String(n).padStart(2, "0")}`;
    const items = comingUp(
      {
        types: LEGACY_TIME_OFF_TYPES,
        people: [{ gitlabUserId: 2, name: "Alex" }],
        timeOff: [
          { gitlabUserId: 2, kind: "leave", startDate: day(16), endDate: day(16), portion: "full" },
        ],
        holidays: Array.from({ length: 12 }, (_, i) => ({
          date: day(i + 1),
          name: "Shutdown",
          off: "all",
          calendarId: "event:e1",
        })),
      } as never,
      "2027-02-20",
    );
    expect(items.map((i) => `${i.when} ${i.what}`)).toEqual([
      "1–12 Mar Off for everyone: Shutdown",
      "16 Mar Alex: Leave",
    ]);
  });

  it("lists time off and holidays from today, in date order", async () => {
    const { comingUp } = await import("./Team.js");
    const items = comingUp(
      {
        types: LEGACY_TIME_OFF_TYPES,
        people: [{ gitlabUserId: 2, name: "Alex" }],
        timeOff: [
          {
            gitlabUserId: 2,
            kind: "exam",
            startDate: "2026-12-16",
            endDate: "2026-12-18",
            portion: "full",
          },
          {
            gitlabUserId: 2,
            kind: "leave",
            startDate: "2026-11-01",
            endDate: "2026-11-02",
            portion: "full",
          },
          {
            gitlabUserId: 2,
            kind: "leave",
            startDate: "2026-12-04",
            endDate: "2026-12-04",
            portion: "am",
          },
        ],
        // From the group's calendar and its parent's: listed once.
        holidays: [
          { date: "2026-12-25", name: "Christmas Day" },
          { date: "2026-12-25", name: "Christmas Day" },
        ],
      } as never,
      "2026-12-03",
    );
    expect(items.map((i) => `${i.when} ${i.what}`)).toEqual([
      "4 Dec Alex: Leave (morning)",
      "16–18 Dec Alex: Exam",
      "25 Dec Off for everyone: Christmas Day",
    ]);
  });
});

describe("whoIsOut (#264)", () => {
  it("says who isn't working on a day and why", () => {
    const say = (date: string, over: Partial<AvailabilityResponse> = {}) =>
      whoIsOut(data(over), date).map((o) => `${o.person.name}: ${o.why}`);
    // Mon 16: everyone in.
    expect(say("2026-11-16")).toEqual([]);
    // Tue 17: Alex has an exam that morning and leave all day: out all day, both named.
    const name = (id: string) => LEGACY_TIME_OFF_TYPES.find((t) => t.id === id)?.name;
    expect(say("2026-11-17")).toEqual([`Alex: ${name("exam")} and ${name("leave")}`]);
    // Only the exam: the morning.
    expect(say("2026-11-17", { timeOff: [off("a", 2, { kind: "exam", portion: "am" })] })).toEqual([
      `Alex: ${name("exam")} (morning)`,
    ]);
    // Fri 20: Sam's study day (Sam only works half on Fridays anyway).
    expect(say("2026-11-20")).toEqual([
      `Sam: ${LEGACY_TIME_OFF_TYPES.find((t) => t.id === "study")?.name}`,
    ]);
    // Without that time off, Sam's Friday is a half day by pattern.
    expect(say("2026-11-20", { timeOff: [] })).toEqual(["Sam: Works half this day"]);
    // Saturday: nobody works it.
    expect(say("2026-11-21")).toEqual([
      "Alex: Doesn't work this day",
      "Sam: Doesn't work this day",
    ]);
    // A public holiday.
    expect(
      say("2026-11-16", { holidays: [{ date: "2026-11-16", name: "Founders' Day" }] as never }),
    ).toEqual(["Alex: Off for everyone: Founders' Day", "Sam: Off for everyone: Founders' Day"]);
    // Two holidays the same day: both named.
    expect(
      say("2026-11-16", {
        holidays: [
          { date: "2026-11-16", name: "Founders' Day" },
          { date: "2026-11-16", name: "Harvest" },
        ] as never,
      })[0],
    ).toBe("Alex: Off for everyone: Founders' Day, Harvest");
    expect(usualOn([1, 1, 1, 1, 0.5, 0, 0], "2026-11-20")).toBe(0.5);
  });
});

describe("patterns over time (#315)", () => {
  const changes = [
    { from: null, days: [1, 1, 1, 1, 1, 0, 0] as TeamMember["pattern"] },
    { from: "2026-12-08", days: [1, 1, 1, 0, 0, 0, 0] as TeamMember["pattern"] },
  ];
  it("shows today's pattern and the next change, and counts each day with its own", () => {
    const alex = person(1, "Alex", { changes });
    expect(patternNow(alex, "2026-12-06")).toEqual({
      days: [1, 1, 1, 1, 1, 0, 0],
      next: changes[1],
    });
    expect(patternNow(alex, "2026-12-08")).toEqual({ days: [1, 1, 1, 0, 0, 0, 0], next: null });
    // Thursday: works before the change, off after.
    expect(usualOn(changes, "2026-12-03")).toBe(1);
    expect(usualOn(changes, "2026-12-10")).toBe(0);
    // Without changes, the one pattern.
    expect(patternNow(person(2, "Sam"), "2026-12-06").next).toBeNull();
  });
});

describe("availability by sprint (#347)", () => {
  const m = (id: string, startDate: string | null, dueDate: string | null) => ({
    id,
    state: "active",
    startDate,
    dueDate,
  });

  it("keeps milestones with both dates, in order", async () => {
    const { datedSprints } = await import("./availabilityLayout.js");
    const list = [
      m("s3", "2026-12-08", "2026-12-31"),
      m("none", null, "2026-12-31"),
      m("s2", "2026-11-11", "2026-12-07"),
      m("backwards", "2026-12-10", "2026-12-01"),
      m("year", "2026-01-01", "2026-12-31"),
    ];
    expect(datedSprints(list).map((x) => x.id)).toEqual(["s2", "s3"]);
  });

  it("finds the sprint a day falls in, a sprint before a longer milestone", async () => {
    const { datedSprints, sprintOn } = await import("./availabilityLayout.js");
    const list = datedSprints([
      m("q4", "2026-10-01", "2026-12-31"),
      m("s2", "2026-11-11", "2026-12-07"),
      m("s3", "2026-12-08", "2026-12-31"),
    ]);
    expect(sprintOn(list, "2026-12-07")?.id).toBe("s2");
    expect(sprintOn(list, "2026-12-08")?.id).toBe("s3");
    expect(sprintOn(list, "2026-10-05")?.id).toBe("q4");
    expect(sprintOn(list, "2027-01-04")).toBeNull();
    // A quarter starting after the sprint still loses to it (review).
    const late = datedSprints([
      m("s", "2026-09-28", "2026-10-09"),
      m("q", "2026-10-01", "2026-12-31"),
    ]);
    expect(sprintOn(late, "2026-10-05")?.id).toBe("s");
  });
});

describe("the pattern a sprint shows (#421)", () => {
  it("is today's in the current one, else the one at the start of the sprint shown", async () => {
    const { shownPatternDay, patternNow } = await import("./availabilityLayout.js");
    expect(shownPatternDay("2026-12-09", "2026-12-08", "2026-12-31")).toBe("2026-12-09");
    // Sprint 2, looked back at: its own days, not today's.
    expect(shownPatternDay("2026-12-09", "2026-11-11", "2026-12-07")).toBe("2026-11-11");
    // Sprint 4, ahead: from its start.
    expect(shownPatternDay("2026-12-09", "2027-01-01", "2027-01-15")).toBe("2027-01-01");
    // A pattern changed from Sprint 3's first day leaves Sprint 2's as it was.
    const person = {
      pattern: [1, 1, 0, 1, 0, 0, 0] as const,
      changes: [
        { from: null, days: [1, 1, 0, 1, 0, 0, 0] as const },
        { from: "2026-12-08", days: [1, 1, 1, 1, 1, 0, 0] as const },
      ],
    };
    const p = person as unknown as Parameters<typeof patternNow>[0];
    expect(patternNow(p, shownPatternDay("2026-12-09", "2026-11-11", "2026-12-07")).days).toEqual([
      1, 1, 0, 1, 0, 0, 0,
    ]);
    expect(patternNow(p, shownPatternDay("2026-12-09", "2026-12-08", "2026-12-31")).days).toEqual([
      1, 1, 1, 1, 1, 0, 0,
    ]);
  });
});

describe("a person's declared working days (#610)", () => {
  it("says how many they declared and how many are off", async () => {
    const { declaredText } = await import("./availabilityLayout.js");
    expect(declaredText({ usual: 23, available: 17.5 })).toBe("23 declared, 5.5 off");
    expect(declaredText({ usual: 1, available: 1 })).toBe("1 declared, none off");
    expect(declaredText({ usual: 0, available: 0 })).toBe("none declared");
  });
});
