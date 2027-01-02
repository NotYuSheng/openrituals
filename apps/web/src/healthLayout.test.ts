import {
  type AvailabilityResponse,
  type HealthResponse,
  LEGACY_TIME_OFF_TYPES,
} from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { dayStrip, healthSummary, stripLabel } from "./healthLayout.js";

const availability: AvailabilityResponse = {
  group: { id: 5, path: "my-team", name: "My Team" },
  from: "2026-11-23",
  to: "2026-11-29",
  me: { gitlabUserId: 3, lead: false },
  people: [
    {
      gitlabUserId: 3,
      username: "sam",
      name: "Sam",
      avatarUrl: null,
      lead: false,
      pattern: [1, 1, 1, 1, 0.5, 0, 0],
      patternSet: true,
    },
  ],
  timeOff: [
    {
      id: "a",
      gitlabUserId: 3,
      kind: "leave",
      startDate: "2026-11-24",
      endDate: "2026-11-24",
      portion: "full",
      reachable: false,
      note: "",
      createdBy: 3,
      updatedAt: "2026-11-01T00:00:00Z",
    },
  ],
  holidays: [{ date: "2026-11-26", name: "Founders' Day", off: "all", calendarId: "c" }],
  types: LEGACY_TIME_OFF_TYPES,
};

describe("dayStrip", () => {
  it("gives each day's availability, with time off, holidays and half days", () => {
    const s = dayStrip(availability, 3, "2026-11-23", "2026-11-29");
    expect(s.map((d) => d.available)).toEqual([1, 0, 1, 0, 0.5, 0, 0]);
    expect(s[3]?.holiday).toBe(true);
    expect(s[5]?.usualOff).toBe(true);
    expect(stripLabel(s)).toBe("2.5 days left: Mon 23, Wed 25, Fri 27 (half)");
    expect(dayStrip(availability, 99, "2026-11-23", "2026-11-29")).toEqual([]);
    expect(stripLabel([])).toBe("No days left in the sprint");
  });
});

describe("healthSummary", () => {
  it("writes the team, people and tickets needing attention as plain text", () => {
    const person = {
      username: "sam",
      name: "Sam",
      avatarUrl: null,
      gitlabUserId: 3,
      inGroup: true,
      counted: true,
      usualDays: 10,
      availableDays: 8,
      daysLeft: 4,
      estimate: 48 * 3600,
      spent: 8 * 3600,
      remaining: 40 * 3600,
      items: 2,
      openItems: 2,
    };
    const h = {
      milestone: {
        id: "m",
        title: "Sprint 2",
        state: "active",
        startDate: null,
        dueDate: null,
        webUrl: null,
      },
      today: "2026-11-23",
      team: {
        level: "amber",
        reasons: [
          { rule: "overdue", level: "amber", message: "1 ticket past its due date", refs: [] },
        ],
      },
      people: [
        {
          ...person,
          level: "amber",
          reasons: [
            {
              rule: "overloaded",
              level: "amber",
              message: "5 days of work left, 4 days to do it",
              refs: [],
            },
          ],
          reported: { level: "green", note: "", updatedAt: "2026-11-23T09:00:00Z" },
        },
        // In the group, days not counted (#313), no work: not listed (#326).
        {
          ...person,
          username: "lead",
          name: "Lead",
          counted: false,
          items: 0,
          openItems: 0,
          estimate: 0,
          spent: 0,
          remaining: 0,
          level: "green",
          reasons: [],
          reported: null,
        },
        {
          ...person,
          username: "x",
          name: "Contractor",
          inGroup: false,
          counted: false,
          level: "green",
          reasons: [],
          reported: null,
        },
      ],
      tickets: [
        {
          ref: "my-team/core#5",
          title: "Fix login",
          webUrl: "",
          dueDate: "2026-11-20",
          assignees: [{ username: "sam", name: "Sam", avatarUrl: null }],
          remaining: 0,
          level: "amber",
          reasons: [{ rule: "overdue", level: "amber", message: "Due 2026-11-20", refs: [] }],
          fix: "Agree a new due date, or finish and close it",
        },
      ],
    } as unknown as HealthResponse;
    expect(healthSummary(h)).toBe(
      [
        "Sprint 2 health, Mon 23 Nov: Amber",
        "- 1 ticket past its due date",
        "",
        "People",
        "- Sam: reported Green, computed Amber (5 days of work left, 4 days to do it)",
        "",
        "Needs attention",
        "- my-team/core#5 Fix login (Sam): Due 2026-11-20. Agree a new due date, or finish and close it",
      ].join("\n"),
    );
  });
});

describe("listedPerson (#326)", () => {
  it("lists counted people, and uncounted ones with work, a report, or who are you", async () => {
    const { listedPerson } = await import("./healthLayout.js");
    const p = { counted: false, items: 0, gitlabUserId: 1, reported: null };
    expect(listedPerson({ ...p, counted: true })).toBe(true);
    expect(listedPerson(p)).toBe(false);
    expect(listedPerson({ ...p, items: 1 })).toBe(true);
    expect(listedPerson({ ...p, reported: { level: "red" } })).toBe(true);
    expect(listedPerson(p, 1)).toBe(true);
    expect(listedPerson(p, 2)).toBe(false);
  });
});

describe("splitLabels", () => {
  it("splits on commas and trims, keeping spaces inside labels", async () => {
    const { splitLabels } = await import("./TeamSettings.js");
    expect(splitLabels(" status::in progress, doing ,, WIP")).toEqual([
      "status::in progress",
      "doing",
      "WIP",
    ]);
  });
});

describe("health page texts", () => {
  it("says when, how many days are left and when the sprint ends", async () => {
    const { asOfText } = await import("./Health.js");
    expect(
      asOfText({
        today: "2026-11-29",
        range: { from: "2026-11-11", to: "2026-12-07" },
      }),
    ).toBe("As of Sun 29 Nov · 6 working days left · sprint ends Mon 7 Dec");
    expect(asOfText({ today: "2026-11-29", range: null })).toBe("As of Sun 29 Nov");
  });

  it("tags a ticket by its worst problem", async () => {
    const { problemTag } = await import("./Health.js");
    const r = (rule: string) => ({ rule, level: "amber", message: "", refs: [] }) as never;
    expect(problemTag({ reasons: [r("overdue"), r("blocked")] }).text).toBe("Blocked");
    expect(problemTag({ reasons: [r("status_conflict")] }).text).toBe("Two statuses");
  });

  it("says what a remaining day holds", async () => {
    const { dayWhat } = await import("./Health.js");
    const day = (over: Record<string, unknown>) =>
      ({
        date: "2026-12-01",
        weekday: "Tue",
        available: 1,
        holiday: false,
        usualOff: false,
        ...over,
      }) as never;
    const timeOff = [
      { gitlabUserId: 2, kind: "exam", startDate: "2026-12-01", endDate: "2026-12-01" },
    ] as never;
    expect(dayWhat(day({ available: 0 }), timeOff, 2, LEGACY_TIME_OFF_TYPES)).toBe("Exam");
    expect(dayWhat(day({ available: 0.5 }), timeOff, 2, LEGACY_TIME_OFF_TYPES)).toBe("Exam (half)");
    expect(dayWhat(day({}), timeOff, 3, LEGACY_TIME_OFF_TYPES)).toBe("Work");
    expect(dayWhat(day({ holiday: true, available: 0 }), timeOff, 3, LEGACY_TIME_OFF_TYPES)).toBe(
      "Off for everyone",
    );
  });
});

describe("health page review fixes", () => {
  it("leaves public holidays out of the days left", async () => {
    const { asOfText } = await import("./Health.js");
    const h = { today: "2026-11-29", range: { from: "2026-11-11", to: "2026-12-07" } };
    expect(asOfText(h, new Set(["2026-12-02"]))).toBe(
      "As of Sun 29 Nov · 5 working days left · sprint ends Mon 7 Dec",
    );
  });

  it("names every kind of time off on a day, and tags unknown problems neutrally", async () => {
    const { dayWhat, problemTag, orList, redRules } = await import("./Health.js");
    const day = {
      date: "2026-12-01",
      weekday: "Tue",
      available: 0,
      holiday: false,
      usualOff: false,
    };
    const timeOff = [
      { gitlabUserId: 2, kind: "exam", startDate: "2026-12-01", endDate: "2026-12-01" },
      { gitlabUserId: 2, kind: "leave", startDate: "2026-12-01", endDate: "2026-12-01" },
    ] as never;
    expect(dayWhat(day as never, timeOff, 2, LEGACY_TIME_OFF_TYPES)).toBe("Exam + Leave");
    expect(problemTag({ reasons: [{ rule: "new_rule" } as never] }).text).toBe("At risk");
    expect(orList(["a", "b", "c"])).toBe("a, b or c");
    expect(orList(redRules({ redLoad: 1.2, redUnfit: true, redBlocked: false } as never))).toBe(
      "the work left is over 120% of the days left or a ticket can't be finished before it's due",
    );
  });
});
