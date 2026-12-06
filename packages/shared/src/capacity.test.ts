import { describe, expect, it } from "vitest";
import type { TeamMember, TimeOff } from "./availability.js";
import { sprintCapacity, toDays } from "./capacity.js";
import type { SprintItem } from "./sprints.js";

const H = 3600;
const person = (id: number, username: string, over: Partial<TeamMember> = {}): TeamMember => ({
  gitlabUserId: id,
  username,
  name: username[0]?.toUpperCase() + username.slice(1),
  avatarUrl: null,
  lead: false,
  pattern: [1, 1, 1, 1, 1, 0, 0],
  patternSet: false,
  ...over,
});
const who = (username: string) => ({ username, name: username, avatarUrl: null });
const item = (iid: number, over: Partial<SprintItem> = {}): SprintItem => ({
  ref: `my-team/core#${iid}`,
  iid,
  projectPath: "my-team/core",
  title: `Ticket ${iid}`,
  type: "Issue",
  state: "open",
  webUrl: "",
  assignees: [],
  labels: [],
  startDate: null,
  dueDate: null,
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: null,
  ...over,
});
const leave = (gitlabUserId: number, startDate: string, endDate: string): TimeOff => ({
  id: `${gitlabUserId}-${startDate}`,
  gitlabUserId,
  kind: "leave",
  startDate,
  endDate,
  portion: "full",
  reachable: false,
  note: "",
  createdBy: gitlabUserId,
  updatedAt: "2026-11-01T00:00:00Z",
});

// Two weeks: Mon 16 Nov to Fri 27 Nov 2026.
const milestone = {
  id: "gid://gitlab/Milestone/1",
  title: "Sprint 2",
  state: "active" as const,
  startDate: "2026-11-16",
  dueDate: "2026-11-27",
  webUrl: null,
};
const people = [
  person(2, "alex", { pattern: [1, 1, 1, 0.5, 0, 0, 0] }),
  person(3, "sam"),
  person(4, "jordan"),
];

describe("sprintCapacity", () => {
  it("counts available days: pattern, less time off and holidays", () => {
    const r = sprintCapacity({
      sprint: { milestone, items: [] },
      people,
      timeOff: [leave(3, "2026-11-18", "2026-11-20")],
      holidays: new Set(["2026-11-26"]),
      today: "2026-11-23",
    });
    const [alex, sam, jordan] = r.people;
    expect(r.range).toEqual({ from: "2026-11-16", to: "2026-11-27" });
    // Alex: 3.5 a week → 7; Thursday 26th is a holiday (½ day for Alex) → 6.5.
    expect(alex).toMatchObject({ usualDays: 7, availableDays: 6.5 });
    // Sam: 10, less 3 days' leave and the holiday → 6. From Mon 23rd: 4.
    expect(sam).toMatchObject({ usualDays: 10, availableDays: 6, daysLeft: 4 });
    expect(jordan).toMatchObject({ availableDays: 9, daysLeft: 4 });
    expect(r.totals).toMatchObject({ usualDays: 27, availableDays: 21.5 });
  });

  it("counts days left from the start before the sprint, and none after it", () => {
    const at = (today: string) =>
      sprintCapacity({
        sprint: { milestone, items: [] },
        people,
        timeOff: [],
        holidays: new Set(),
        today,
      }).people[1]?.daysLeft;
    expect(at("2026-11-01")).toBe(10);
    expect(at("2026-11-27")).toBe(1);
    expect(at("2026-12-01")).toBe(0);
  });

  it("shares estimates and time spent between assignees, and counts remaining on open tickets", () => {
    const r = sprintCapacity({
      sprint: {
        milestone,
        items: [
          item(1, { assignees: [who("sam")], timeEstimate: 16 * H, timeSpent: 4 * H }),
          item(2, { assignees: [who("sam"), who("alex")], timeEstimate: 8 * H, timeSpent: 2 * H }),
          item(3, {
            assignees: [who("alex")],
            timeEstimate: 8 * H,
            timeSpent: 10 * H,
            state: "closed",
          }),
          item(4, { timeEstimate: 4 * H }),
          item(5, { assignees: [who("contractor")], timeEstimate: 8 * H }),
        ],
      },
      people,
      timeOff: [],
      holidays: new Set(),
      today: "2026-11-16",
    });
    const by = Object.fromEntries(r.people.map((p) => [p.username, p]));
    expect(by.sam).toMatchObject({ estimate: 20 * H, spent: 5 * H, remaining: 15 * H, items: 2 });
    // Closed tickets have nothing remaining, even when overspent.
    expect(by.alex).toMatchObject({
      estimate: 12 * H,
      spent: 11 * H,
      remaining: 3 * H,
      openItems: 1,
    });
    expect(by.contractor).toMatchObject({ inGroup: false, availableDays: null, estimate: 8 * H });
    expect(r.unassigned).toMatchObject({ estimate: 4 * H, items: 1 });
    expect(r.totals).toMatchObject({ estimate: 44 * H, items: 5, openItems: 4 });
    expect(toDays(by.sam?.remaining ?? 0)).toBe(1.875);
  });

  it("lists people whose days aren't counted with their work, without days (#313)", () => {
    const input = {
      sprint: { milestone, items: [item(1, { assignees: [who("alex")], timeEstimate: 8 * H })] },
      people,
      timeOff: [],
      holidays: new Set<string>(),
      today: "2026-11-16",
    };
    const all = sprintCapacity(input);
    const r = sprintCapacity({ ...input, notCounted: ["alex"] });
    const alex = r.people.find((p) => p.username === "alex");
    expect(alex).toMatchObject({
      inGroup: true,
      counted: false,
      usualDays: null,
      availableDays: null,
      daysLeft: null,
      estimate: 8 * H,
    });
    expect(r.people.find((p) => p.username === "sam")).toMatchObject({ counted: true });
    // Their days leave the totals; their work stays.
    const alexDays = all.people.find((p) => p.username === "alex")?.availableDays ?? 0;
    expect(alexDays).toBeGreaterThan(0);
    expect(r.totals.availableDays).toBe((all.totals.availableDays ?? 0) - alexDays);
    expect(r.totals.estimate).toBe(8 * H);
  });

  it("totals the tickets themselves, not rounded shares", () => {
    const r = sprintCapacity({
      sprint: {
        milestone,
        items: [item(1, { assignees: [who("sam"), who("alex"), who("jordan")], timeEstimate: 10 })],
      },
      people,
      timeOff: [],
      holidays: new Set(),
      today: "2026-11-16",
    });
    expect(r.people[1]?.estimate).toBe(3);
    expect(r.totals.estimate).toBe(10);
  });

  it("gives no day counts when the milestone has no dates", () => {
    const r = sprintCapacity({
      sprint: { milestone: { ...milestone, startDate: null }, items: [] },
      people,
      timeOff: [],
      holidays: new Set(),
      today: "2026-11-16",
    });
    expect(r.range).toBeNull();
    expect(r.people[0]).toMatchObject({ availableDays: null, daysLeft: null });
    expect(r.totals.availableDays).toBeNull();
  });
});
