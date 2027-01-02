import type { Sprint, SprintItem } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import {
  buildRoadmap,
  closedUndated,
  isNotStarted,
  isOverdue,
  isRealDay,
  rangeWindow,
  roadmapPeople,
  shiftWindow,
  shownLanes,
  statusOf,
  ticketsOf,
  trayItems,
  windowAtToday,
} from "./roadmapLayout.js";

const person = (username: string, name: string) => ({ username, name, avatarUrl: null });
const alex = person("alex", "Alex");
const sam = person("sam", "Sam");

const item = (iid: number, over: Partial<SprintItem> = {}): SprintItem => ({
  ref: `my-team/core#${iid}`,
  iid,
  projectPath: "my-team/core",
  title: `Ticket ${iid}`,
  type: "Issue",
  state: "open",
  webUrl: `http://gitlab/my-team/core/-/issues/${iid}`,
  assignees: [sam],
  labels: [],
  startDate: "2026-11-12",
  dueDate: "2026-11-18",
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: null,
  ...over,
});

const sprint = (items: SprintItem[]): Sprint => ({
  group: "my-team",
  milestone: {
    id: "gid://gitlab/Milestone/1",
    title: "Sprint 2",
    state: "active",
    startDate: "2026-11-11",
    dueDate: "2026-12-07",
    webUrl: null,
  },
  items,
  truncated: false,
});

describe("statusOf", () => {
  it("prefers closed, then review, then in progress", () => {
    expect(statusOf(item(1, { state: "closed", labels: ["status::Review"] }))).toBe("done");
    expect(statusOf(item(1, { labels: ["status::In Progress", "status::Review"] }))).toBe("review");
    expect(statusOf(item(1, { labels: ["status::In Progress"] }))).toBe("in_progress");
    expect(statusOf(item(1, { labels: ["status::New"] }))).toBe("not_started");
  });
});

describe("buildRoadmap", () => {
  it("spans the milestone, marks weekends, today and the sprint end", () => {
    const r = buildRoadmap(sprint([item(1)]), "2026-11-29");
    expect(r.days).toHaveLength(27); // 11 Nov – 7 Dec
    expect(r.days[0]).toMatchObject({ date: "2026-11-11", weekend: false, monthStart: true });
    expect(r.days.find((d) => d.date === "2026-11-14")?.weekend).toBe(true); // Saturday
    expect(r.days.find((d) => d.date === "2026-12-01")?.monthStart).toBe(true);
    expect(r.todayCol).toBe(19);
    expect(r.sprintEndCol).toBe(27);
  });

  it("places a bar from start to due date inclusive", () => {
    const [bar] =
      buildRoadmap(sprint([item(1, { labels: ["status::Review"] })]), "2026-11-15").lanes[0]
        ?.bars ?? [];
    expect(bar).toMatchObject({
      startCol: 2,
      endCol: 9,
      status: "review",
      tail: null,
      overdueDays: 0,
    });
  });

  it("adds a tail from the missed due date to today for open tickets, not closed ones", () => {
    const r = buildRoadmap(
      sprint([item(1), item(2, { state: "closed", closedAt: "2026-11-20T00:00:00Z" })]),
      "2026-11-29",
    );
    const [open, closed] = r.lanes[0]?.bars ?? [];
    expect(open?.tail).toEqual({ startCol: 9, endCol: 20 });
    expect(open?.overdueDays).toBe(11);
    expect(closed?.tail).toBeNull();
  });

  it("never calls a waiting ticket overdue: no tail, not in the overdue filter (#273)", () => {
    const s = sprint([item(1), item(2, { labels: ["status::waiting"] })]);
    const r = buildRoadmap(s, "2026-11-29");
    const [late, waiting] = r.lanes[0]?.bars ?? [];
    expect(late?.overdueDays).toBe(11);
    expect(waiting?.overdueDays).toBe(0);
    expect(waiting?.tail).toBeNull();
    expect(waiting?.status).toBe("waiting");
    expect(r.counts.overdue).toBe(1);
    const filtered = buildRoadmap(s, "2026-11-29", { filter: "overdue" });
    expect(filtered.lanes.flatMap((l) => l.bars.map((b) => b.item.iid))).toEqual([1]);
  });

  it("starts a bar without a start date at the sprint start and flags it", () => {
    const [bar] =
      buildRoadmap(sprint([item(1, { startDate: null })]), "2026-11-15").lanes[0]?.bars ?? [];
    expect(bar).toMatchObject({ startCol: 1, startEstimated: true });
  });

  it("groups by first assignee, people by name, unassigned last", () => {
    const r = buildRoadmap(
      sprint([item(1), item(2, { assignees: [alex] }), item(3, { assignees: [] })]),
      "2026-11-15",
    );
    expect(r.lanes.map((l) => l.person?.name ?? null)).toEqual(["Alex", "Sam", null]);
  });

  it("keeps a ticket without a due date in its row, with no bar (#625)", () => {
    const r = buildRoadmap(sprint([item(1), item(2, { dueDate: null })]), "2026-11-15");
    expect(r.lanes.flatMap((l) => l.undated.map((u) => [u.item.iid, u.missing]))).toEqual([
      [2, ["due date"]],
    ]);
    expect(r.tray.map((t) => t.item.iid)).toEqual([2]);
    expect(r.lanes.flatMap((l) => l.bars.map((b) => b.item.iid))).toEqual([1]);
  });

  it("says all an undated ticket lacks, whatever the rows are (#626 review)", () => {
    const bare = item(1, { startDate: null, dueDate: null, assignees: [] });
    const r = buildRoadmap(sprint([bare]), "2026-11-15", { groupBy: "project" });
    expect(r.lanes[0]?.undated[0]?.missing).toEqual(["start date", "due date", "assignee"]);
  });

  it("widens to include today and bars outside the milestone, within a cap", () => {
    const r = buildRoadmap(sprint([item(1, { startDate: "2026-11-01" })]), "2026-12-10");
    expect(r.days[0]?.date).toBe("2026-11-01");
    expect(r.days.at(-1)?.date).toBe("2026-12-10");
    const far = buildRoadmap(sprint([item(1, { dueDate: "2027-12-31" })]), "2026-11-15");
    expect(far.days).toHaveLength(120);
    expect(far.lanes[0]?.bars[0]?.clippedEnd).toBe(true);
  });

  it("keeps the sprint and today in view when one ticket starts far in the past", () => {
    const r = buildRoadmap(sprint([item(1), item(2, { startDate: "2025-06-01" })]), "2026-11-29");
    expect(r.days).toHaveLength(120);
    expect(r.todayCol).not.toBeNull();
    expect(r.sprintEndCol).not.toBeNull();
    const outlier = r.lanes[0]?.bars.find((b) => b.item.iid === 2);
    expect(outlier).toMatchObject({ startCol: 1, clippedStart: true, offRange: null });
    const normal = r.lanes[0]?.bars.find((b) => b.item.iid === 1);
    expect(normal?.tail).not.toBeNull();
  });

  it("draws a bar wholly outside the range as a marker at that edge", () => {
    const r = buildRoadmap(
      sprint([item(1, { startDate: "2028-06-01", dueDate: "2028-06-30" }), item(2)]),
      "2026-11-29",
    );
    const off = r.lanes[0]?.bars.find((b) => b.item.iid === 1);
    expect(off).toMatchObject({
      offRange: "after",
      startCol: r.days.length,
      endCol: r.days.length + 1,
    });
  });

  it("widens the range for a ticket with no start date due before the sprint", () => {
    const r = buildRoadmap(
      sprint([item(1, { startDate: null, dueDate: "2026-11-05" })]),
      "2026-11-29",
    );
    expect(r.days[0]?.date).toBe("2026-11-05");
    expect(r.lanes[0]?.bars[0]).toMatchObject({
      startCol: 1,
      endCol: 2,
      startEstimated: true,
      offRange: null,
    });
  });

  it("keeps today in view when the milestone and today are more than 120 days apart", () => {
    const longSprint = sprint([item(1, { startDate: "2026-01-01", dueDate: "2026-01-10" })]);
    longSprint.milestone.startDate = "2026-01-01";
    longSprint.milestone.dueDate = "2026-03-31";
    const r = buildRoadmap(longSprint, "2026-11-29");
    // Long anchor (milestone + today > 120 days): the window centres on today.
    expect(r.todayCol).not.toBeNull();
  });
});

describe("filters, grouping and the tray", () => {
  const items = [
    item(1, { labels: ["status::In Progress"] }), // overdue at 29 Nov, in progress
    item(2, { labels: ["status::New"], startDate: "2026-11-20", dueDate: "2026-12-04" }), // not started
    item(3, {
      labels: [],
      startDate: "2026-12-01",
      dueDate: "2026-12-04",
      projectPath: "my-team/app",
      ref: "my-team/app#3",
    }), // no status, future
    item(4, { dueDate: null, assignees: [] }), // no due date, unassigned, no status
    item(5, { state: "closed", labels: ["status::Done"] }),
  ];
  const s = sprint(items);
  const today = "2026-11-29";

  it("counts each chip", () => {
    expect(buildRoadmap(s, today).counts).toEqual({
      overdue: 1, // #1 (#5 is closed)
      need_dates: 1, // #4 (open, no due date: in its row with no bar)
      no_status: 3, // #2 ("status::New" isn't a status the team maps), #3 and #4
      not_started: 2, // #2 and #4 (#3 starts in the future)
    });
  });

  it("'not started' means open, past its start date, and not in progress or review", () => {
    expect(isNotStarted(items[1] as never, today)).toBe(true);
    expect(isNotStarted(items[0] as never, today)).toBe(false); // in progress
    expect(isNotStarted(items[2] as never, today)).toBe(false); // starts later
    expect(isNotStarted(items[4] as never, today)).toBe(false); // closed
  });

  it("uses the team's status labels, including blocked", () => {
    const map = {
      in_progress: ["wip"],
      review: ["review"],
      blocked: ["on-hold"],
      waiting: [],
      done: ["done"],
    };
    const r = buildRoadmap(
      sprint([item(1, { labels: ["WIP"] }), item(2, { labels: ["on-hold"] })]),
      "2026-11-15",
      { groupBy: "status", statusLabels: map },
    );
    expect(r.lanes.map((l) => [l.title, l.bars.map((b) => b.item.iid)])).toEqual([
      ["Blocked", [2]],
      ["In progress", [1]],
    ]);
  });

  it("filters bars but keeps the date range stable", () => {
    const all = buildRoadmap(s, today);
    const overdue = buildRoadmap(s, today, { filter: "overdue" });
    expect(overdue.lanes.flatMap((l) => l.bars.map((b) => b.item.iid))).toEqual([1]);
    expect(overdue.days).toEqual(all.days);
  });

  it("groups by project and by status in workflow order", () => {
    expect(buildRoadmap(s, today, { groupBy: "project" }).lanes.map((l) => l.title)).toEqual([
      "my-team/app",
      "my-team/core",
    ]);
    expect(buildRoadmap(s, today, { groupBy: "status" }).lanes.map((l) => l.title)).toEqual([
      "In progress",
      "Not started",
      "Done",
    ]);
  });

  it("lists tickets missing a start date, due date or assignee, saying what is missing", () => {
    const t = trayItems([
      item(10, { startDate: null }),
      item(11, { dueDate: null, assignees: [] }),
      item(12),
    ]);
    expect(t.map((x) => [x.item.iid, x.missing])).toEqual([
      [10, ["start date"]],
      [11, ["due date", "assignee"]],
    ]);
  });

  it("leaves closed tickets out of the tray and the need-dates count", () => {
    const closed = item(20, { state: "closed", startDate: null, assignees: [] });
    expect(trayItems([closed])).toEqual([]);
    expect(buildRoadmap(sprint([closed]), today).counts.need_dates).toBe(0);
  });

  it("treats any status:: label as a status, and an open status::Done ticket as done", () => {
    const blocked = item(21, { labels: ["status::Blocked"] });
    const doneButOpen = item(22, { labels: ["status::Done"] });
    const r = buildRoadmap(sprint([blocked, doneButOpen]), today);
    expect(r.counts.no_status).toBe(0);
    expect(statusOf(doneButOpen)).toBe("done");
    expect(isNotStarted(doneButOpen, today)).toBe(false);
  });

  it("counts a ticket starting today as due to have started", () => {
    expect(isNotStarted(item(23, { startDate: today, dueDate: "2026-12-04" }), today)).toBe(true);
  });
});

describe("accounts that aren't people (#132)", () => {
  it("never makes a lane for them: the next assignee, else Unassigned", () => {
    const bot = person("Renovate", "Renovate Bot");
    const r = buildRoadmap(
      sprint([item(1, { assignees: [bot, alex] }), item(2, { assignees: [bot] })]),
      "2026-11-15",
      { notPeople: ["renovate"] },
    );
    expect(r.lanes.map((l) => `${l.title}: ${l.bars.map((b) => b.item.iid).join(",")}`)).toEqual([
      "Alex: 1",
      "Unassigned: 2",
    ]);
    // A bot-only ticket is a planning gap: nobody (who's a person) has it.
    expect(r.tray.map((t) => `${t.item.iid} ${t.missing.join(",")}`)).toEqual(["2 assignee"]);
  });
});

describe("choosing the range (#140)", () => {
  const s = sprint([item(1), item(2, { startDate: "2026-10-01", dueDate: "2026-10-05" })]);
  it("works out each range's days", () => {
    expect(rangeWindow({ kind: "fit" }, s, "2026-11-15")).toBeNull();
    expect(rangeWindow({ kind: "sprint" }, s, "2026-11-15")).toEqual({
      from: s.milestone.startDate,
      to: s.milestone.dueDate,
    });
    // From this week's Monday (Sun 15 Nov → Mon 9 Nov).
    expect(rangeWindow({ kind: "weeks", weeks: 2 }, s, "2026-11-15")).toEqual({
      from: "2026-11-09",
      to: "2026-11-22",
    });
    // Chosen dates, in either order, at most what one availability request covers (186 days).
    expect(rangeWindow({ kind: "custom", from: "2026-12-10", to: "2026-12-01" }, s, "x")).toEqual({
      from: "2026-12-01",
      to: "2026-12-10",
    });
    // Reversed and huge: put in order, then capped.
    expect(rangeWindow({ kind: "custom", from: "2030-01-01", to: "0002-12-31" }, s, "x")).toEqual({
      from: "0002-12-31",
      to: "0003-07-04",
    });
    expect(rangeWindow({ kind: "custom", from: "2026-01-01", to: "2028-01-01" }, s, "x")?.to).toBe(
      "2026-07-05",
    );
  });

  it("moves by its own length, and draws exactly the window", () => {
    expect(shiftWindow({ from: "2026-11-09", to: "2026-11-22" }, 1)).toEqual({
      kind: "custom",
      from: "2026-11-23",
      to: "2026-12-06",
    });
    const r = buildRoadmap(s, "2026-11-15", { window: { from: "2026-11-09", to: "2026-11-22" } });
    expect(r.days.map((d) => d.date)).toHaveLength(14);
    expect(r.days[0]?.date).toBe("2026-11-09");
    // The October ticket is before the window: an edge marker, not a reason to widen.
    const early = r.lanes.flatMap((l) => l.bars).find((b) => b.item.iid === 2);
    expect(early?.offRange).toBe("before");
    // A window after the sprint has no sprint-end line.
    const later = buildRoadmap(s, "2026-11-15", {
      window: { from: "2027-01-04", to: "2027-01-17" },
    });
    expect(later.sprintEndCol).toBeNull();
    // "Today": the same length from this week's Monday.
    expect(windowAtToday({ from: "2027-01-04", to: "2027-01-17" }, "2026-11-15")).toEqual({
      kind: "custom",
      from: "2026-11-09",
      to: "2026-11-22",
    });
    expect([isRealDay("2026-02-28"), isRealDay("2026-02-31"), isRealDay("2026-2-1")]).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("day or week columns (#140)", () => {
  const s = sprint([item(1, { startDate: "2026-11-12", dueDate: "2026-11-18" })]);
  const w = { from: "2026-11-02", to: "2026-11-29" };
  it("draws a column per day, or per week, as chosen", () => {
    const days = buildRoadmap(s, "2026-11-15", { window: w, columns: "days" });
    expect(days.unit).toBe("day");
    expect(days.days).toHaveLength(28);
    const weeks = buildRoadmap(s, "2026-11-15", { window: w, columns: "weeks" });
    expect(weeks.unit).toBe("week");
    expect(weeks.days.map((d) => d.date)).toEqual([
      "2026-11-02",
      "2026-11-09",
      "2026-11-16",
      "2026-11-23",
    ]);
    // The ticket (12–18 Nov) covers weeks 2 and 3; today (15 Nov) is in week 2.
    const bar = weeks.lanes.flatMap((l) => l.bars)[0];
    expect([bar?.startCol, bar?.endCol]).toEqual([2, 4]);
    expect(weeks.todayCol).toBe(2);
    // Today (Sun 15 Nov) is near the end of week 2: its line sits inside the column.
    expect(weeks.todayAt).toBeCloseTo(13 / 7);
    expect(weeks.lastDay).toBe("2026-11-29");
    // Auto: days up to 120, then weeks.
    expect(buildRoadmap(s, "2026-11-15", { window: w }).unit).toBe("day");
    expect(
      buildRoadmap(s, "2026-11-15", { window: { from: "2026-07-01", to: "2026-12-31" } }).unit,
    ).toBe("week");
  });
  it("labels a week by the month its 1st starts", () => {
    const r = buildRoadmap(s, "2026-11-15", {
      window: { from: "2026-11-23", to: "2026-12-13" },
      columns: "weeks",
    });
    expect(r.days.map((d) => `${d.date} ${d.month} ${d.monthStart}`)).toEqual([
      "2026-11-23 2026-11 true",
      "2026-11-30 2026-12 true",
      "2026-12-07 2026-12 false",
    ]);
  });
});

describe("closed tickets with no due date (#436)", () => {
  it("are listed apart; open or dated ones aren't", () => {
    expect(
      closedUndated([
        item(1, { state: "closed", dueDate: null }),
        item(2, { state: "closed", dueDate: "2026-11-06" }),
        item(3, { state: "open", dueDate: null }),
      ]).map((t) => t.item.iid),
    ).toEqual([1]);
  });
});

describe("where the due date means the day it was finished (#533)", () => {
  const today = "2026-11-20";
  const open = (iid: number, over: Partial<SprintItem> = {}) =>
    item(iid, { dueDate: null, startDate: null, ...over });
  const build = (items: SprintItem[]) =>
    buildRoadmap(sprint(items), today, { dueDateMeans: "finished" });
  const bar = (i: SprintItem) => build([i]).lanes[0]?.bars[0];

  it("draws an open ticket from its start to today, whatever its due date says", () => {
    expect(bar(open(1, { startDate: "2026-11-12" }))).toMatchObject({
      from: "2026-11-12",
      to: today,
      ongoing: "running",
      tail: null,
      overdueDays: 0,
    });
    expect(bar(open(1, { startDate: "2026-11-12", dueDate: "2026-11-13" }))).toMatchObject({
      to: today,
      overdueDays: 0,
    });
    expect(bar(open(1, { startDate: "2026-11-25" }))).toMatchObject({
      from: "2026-11-25",
      to: "2026-11-25",
      ongoing: "ahead",
    });
  });

  it("draws a finished one from its start to its due date, else the day it was closed", () => {
    const closed = { state: "closed" as const, startDate: "2026-11-12" };
    expect(bar(open(1, { ...closed, dueDate: "2026-11-16" }))).toMatchObject({
      from: "2026-11-12",
      to: "2026-11-16",
      ongoing: null,
    });
    const byClosing = open(2, { ...closed, closedAt: "2026-11-17T12:00:00Z" });
    expect(bar(byClosing)).toMatchObject({ to: "2026-11-17" });
    expect(closedUndated([byClosing], "finished")).toEqual([]);
    expect(closedUndated([byClosing])).toHaveLength(1);
  });

  it("asks for a start date only once work has started, and never for a due date", () => {
    const waiting = open(1);
    const labelled = open(2, { labels: ["status::In Progress"] });
    const logged = open(3, { timeSpent: 3600 });
    const r = build([waiting, labelled, logged]);
    expect(r.counts.need_dates).toBe(2);
    // In their rows, saying so; the one nobody has started isn't.
    expect(r.lanes.flatMap((l) => l.undated.map((u) => [u.item.iid, u.missing]))).toEqual([
      [2, ["start date"]],
      [3, ["start date"]],
    ]);
    expect(r.tray.map((t) => [t.item.iid, t.missing])).toEqual([
      [2, ["start date"]],
      [3, ["start date"]],
    ]);
    expect(r.notStartedYet.map((t) => t.item.iid)).toEqual([1]);
    // With no assignee it's in the tray for that, so it isn't listed twice.
    expect(build([open(4, { assignees: [] })]).notStartedYet).toEqual([]);
  });

  it("calls nothing overdue, and leaves a planned due date as it was", () => {
    const late = item(1, { dueDate: "2026-11-13" });
    expect(isOverdue(late, today, undefined, "finished")).toBe(false);
    expect(isOverdue(late, today)).toBe(true);
    expect(build([late]).counts.overdue).toBe(0);
    expect(buildRoadmap(sprint([late]), today).counts.overdue).toBe(1);
    expect(buildRoadmap(sprint([open(2)]), today).lanes[0]?.undated).toHaveLength(1);
  });
});

describe("a row for everyone (#573)", () => {
  const alex = person("alex", "Alex");
  const sam = person("sam", "Sam");
  const jordan = person("jordan", "Jordan");
  const bot = person("renovate", "Renovate Bot");
  const items = [
    item(1, { assignees: [alex] }),
    item(2, { assignees: [sam], state: "closed" }),
    item(3, { assignees: [sam], startDate: null, dueDate: null }),
    item(4, { assignees: [], state: "closed" }),
  ];
  const full = buildRoadmap(sprint(items), "2026-11-20", {});
  const rows = (over: Partial<Parameters<typeof shownLanes>[1]> = {}) =>
    shownLanes(full, {
      items,
      state: "open",
      groupBy: "person",
      filter: "all",
      people: [sam, jordan, alex, bot],
      notPeople: ["Renovate"],
      ...over,
    }).map(
      (l) =>
        `${l.title} ${l.bars.length}${l.undated.length ? `+${l.undated.length}` : ""}${l.note ? `: ${l.note}` : ""}`,
    );

  it("lists everyone, says why a row is empty, and leaves out accounts that aren't people", () => {
    expect(rows()).toEqual([
      "Alex 1",
      "Jordan 0: No tickets in this sprint.",
      // No bar, but in the row (#625).
      "Sam 0+1",
    ]);
  });
  it("shows only completed tickets, or all", () => {
    expect(rows({ state: "closed" })).toEqual([
      "Alex 0: Nothing to draw here. 1 ticket incomplete, not shown.",
      "Jordan 0: No tickets in this sprint.",
      "Sam 1",
      "Unassigned 1",
    ]);
    expect(rows({ state: "all" }).map((r) => r.split(":")[0])).toEqual([
      "Alex 1",
      "Jordan 0",
      "Sam 1+1",
      "Unassigned 1",
    ]);
  });
  it("says a ticket shared with a teammate is on their row", () => {
    const shared = [item(1, { assignees: [alex, jordan] })];
    const lanes = shownLanes(buildRoadmap(sprint(shared), "2026-11-20", {}), {
      items: shared,
      state: "open",
      groupBy: "person",
      filter: "all",
      people: [alex, jordan],
    });
    expect(lanes.map((l) => l.note)).toEqual([
      undefined,
      "1 ticket shared with a teammate, on their row.",
    ]);
  });
  it("adds no empty rows with a filter on or another grouping", () => {
    expect(rows({ filter: "overdue" })).toEqual(["Alex 1", "Sam 0+1"]);
    expect(
      shownLanes(buildRoadmap(sprint(items), "2026-11-20", { groupBy: "project" }), {
        items,
        state: "open",
        groupBy: "project",
        filter: "all",
        people: [jordan],
      }),
    ).toHaveLength(1);
  });
});

describe("one person's roadmap (#585)", () => {
  const jordan = { username: "jordan", name: "Jordan", avatarUrl: null };
  const shared = item(1, { assignees: [alex, jordan] });
  it("has their tickets, shared ones on their own row", () => {
    const theirs = ticketsOf([shared, item(2, { assignees: [alex] })], jordan.username);
    expect(theirs.map((i) => [i.iid, i.assignees[0]?.username])).toEqual([[1, "jordan"]]);
    const lanes = shownLanes(buildRoadmap(sprint(theirs), "2026-11-20", {}), {
      items: theirs,
      state: "all",
      groupBy: "person",
      filter: "all",
      people: [jordan],
    });
    expect(lanes.map((l) => [l.title, l.bars.length])).toEqual([["Jordan", 1]]);
  });
  it("finds them whatever the case, under the spelling asked for", () => {
    expect(ticketsOf([shared], "Jordan")[0]?.assignees[0]?.username).toBe("Jordan");
  });
  it("can be picked for the team and anyone with a ticket, but not accounts left out", () => {
    const bot = { username: "renovate", name: "Renovate", avatarUrl: null };
    const names = roadmapPeople(
      [shared, item(3, { assignees: [bot] })],
      [jordan, sam],
      ["Renovate"],
    );
    expect(names.map((p) => p.name)).toEqual(["Alex", "Jordan", "Sam"]);
  });
});
