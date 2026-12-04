import { describe, expect, it } from "vitest";
import { LEGACY_TIME_OFF_TYPES, type TimeOff } from "./availability.js";
import { buildCalendar } from "./calendar.js";
import type { SprintItem } from "./sprints.js";

const item = (iid: number, over: Partial<SprintItem> = {}): SprintItem => ({
  ref: `my-team/core#${iid}`,
  iid,
  projectPath: "my-team/core",
  title: `Ticket ${iid}`,
  type: "Issue",
  state: "open",
  webUrl: `https://gitlab.example.com/my-team/core/-/issues/${iid}`,
  assignees: [{ username: "sam", name: "Sam", avatarUrl: null }],
  labels: [],
  startDate: "2026-12-01",
  dueDate: "2026-12-04",
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: null,
  ...over,
});
const sprint = (items: SprintItem[]) => ({
  milestone: {
    id: "gid://gitlab/Milestone/3",
    title: "Sprint 3",
    state: "active" as const,
    startDate: "2026-11-30",
    dueDate: "2026-12-11",
    webUrl: null,
  },
  items,
});
const people = [
  { gitlabUserId: 2, username: "alex", name: "Alex" },
  { gitlabUserId: 3, username: "sam", name: "Sam" },
];
const leave: TimeOff = {
  id: "t1",
  gitlabUserId: 2,
  kind: "exam",
  startDate: "2026-12-02",
  endDate: "2026-12-03",
  portion: "am",
  reachable: false,
  note: "Private: hospital appointment",
  createdBy: 2,
  updatedAt: "2026-11-01T00:00:00Z",
};
const base = {
  types: LEGACY_TIME_OFF_TYPES,
  sprints: [
    sprint([
      item(1),
      item(2, { state: "closed" }),
      item(3, {
        assignees: [{ username: "alex", name: "Alex", avatarUrl: null }],
        startDate: null,
      }),
    ]),
  ],
  people,
  timeOff: [leave],
  holidays: [
    { date: "2026-12-25", name: "Winter Day", calendarId: "c" },
    { date: "2026-12-03", name: "Founders' Day", calendarId: "c" },
    { date: "2026-12-03", name: "Makers' Day", calendarId: "d" },
  ],
  from: "2026-11-30",
  to: "2026-12-06",
};

describe("buildCalendar", () => {
  it("lists sprints, starts, dues, time off and holidays in the range, by date", () => {
    const events = buildCalendar(base);
    expect(events.map((e) => [e.start, e.kind, e.title])).toEqual([
      ["2026-11-30", "sprint", "Sprint 3"],
      ["2026-12-01", "start", "Starts: Ticket 1 (Sam)"],
      ["2026-12-02", "time_off", "Alex: Exam (morning)"],
      ["2026-12-03", "holiday", "Founders' Day, Makers' Day"],
      ["2026-12-04", "due", "Due: Ticket 1 (Sam)"],
      ["2026-12-04", "due", "Due: Ticket 3 (Alex)"],
    ]);
  });

  it("never includes time-off notes", () => {
    expect(JSON.stringify(buildCalendar(base))).not.toContain("hospital");
  });

  it("keeps to one person's tickets and time off when asked", () => {
    const sam = buildCalendar({ ...base, username: "sam" });
    expect(sam.map((e) => e.kind)).toEqual(["sprint", "start", "holiday", "due"]);
    expect(sam.find((e) => e.kind === "due")?.person).toEqual({ username: "sam", name: "Sam" });
  });

  it("gives time off its type, for the look, and every other event none", () => {
    const events = buildCalendar(base);
    expect(events.find((e) => e.kind === "time_off")?.timeOffType).toMatchObject({
      id: "exam",
      name: "Exam",
      mark: expect.any(String),
    });
    expect(events.filter((e) => e.kind !== "time_off").every((e) => e.timeOffType === null)).toBe(
      true,
    );
    // A type that no longer exists still gets a plain look, never a crash.
    const lost = buildCalendar({ ...base, types: [] }).find((e) => e.kind === "time_off");
    expect(lost?.timeOffType).toMatchObject({ name: "Time off", colour: "grey" });
  });

  it("gives stable IDs", () => {
    const ids = buildCalendar(base).map((e) => e.id);
    expect(ids).toContain("due:my-team/core#1");
    expect(ids).toContain("time_off:t1");
    expect(new Set(ids).size).toBe(ids.length);
  });
});
