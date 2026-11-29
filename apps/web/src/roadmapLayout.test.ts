import type { Sprint, SprintItem } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { buildRoadmap, statusOf } from "./roadmapLayout.js";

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

  it("leaves tickets without a due date for the tray", () => {
    const r = buildRoadmap(sprint([item(1), item(2, { dueDate: null })]), "2026-11-15");
    expect(r.unplaced.map((i) => i.iid)).toEqual([2]);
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
