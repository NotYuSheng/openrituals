import { z } from "zod";
import { availableDays, type HolidayDates, type TeamMember, type TimeOff } from "./availability.js";
import {
  MilestoneSchema,
  PersonSchema,
  type Sprint,
  type SprintItem,
  SyncInfoSchema,
} from "./sprints.js";

/**
 * Capacity per person per sprint (#19): days available in the sprint (working pattern, less
 * time off and holidays) against work estimated and spent in GitLab time tracking.
 */

/** GitLab counts a day of time tracking as 8 hours (its default; see "Capacity" in docs/architecture.md). */
export const HOURS_PER_DAY = 8;

const seconds = (description: string) => z.number().int().meta({ description });
const days = (description: string) => z.number().nullable().meta({ description });

const WorkSchema = z.object({
  estimate: seconds("Time estimates, in seconds, of tickets assigned (shared equally)"),
  spent: seconds("Time spent, in seconds, on those tickets (shared equally)"),
  remaining: seconds("Estimate not yet spent on open tickets, in seconds"),
  items: z.number().int().meta({ description: "Tickets assigned" }),
  openItems: z.number().int(),
});
export type Work = z.infer<typeof WorkSchema>;

export const CapacityPersonSchema = PersonSchema.extend({
  gitlabUserId: z.number().int().nullable().meta({ description: "Null when not in the group" }),
  inGroup: z.boolean().meta({ description: "False for assignees who aren't group members" }),
  usualDays: days("Days the working pattern gives in the sprint; null without sprint dates"),
  availableDays: days("usualDays less time off and holidays; null without sprint dates"),
  daysLeft: days("Days available from today (or the sprint start) to the due date"),
  ...WorkSchema.shape,
}).meta({ id: "CapacityPerson" });
export type CapacityPerson = z.infer<typeof CapacityPersonSchema>;

export const CapacityResponseSchema = z
  .object({
    group: z.string(),
    milestone: MilestoneSchema,
    today: z.iso.date(),
    range: z.object({ from: z.iso.date(), to: z.iso.date() }).nullable().meta({
      description: "The sprint's dates; null when the milestone has no start or due date",
    }),
    hoursPerDay: z.number().meta({ description: "Hours in a day of estimate (GitLab: 8)" }),
    people: z.array(CapacityPersonSchema).meta({
      description: "Group members, then assignees from outside the group",
    }),
    unassigned: WorkSchema,
    totals: z.object({
      usualDays: z.number().nullable(),
      availableDays: z.number().nullable(),
      daysLeft: z.number().nullable(),
      ...WorkSchema.shape,
    }),
    truncated: z.boolean().meta({ description: "The sprint has more tickets than were read" }),
    sync: SyncInfoSchema,
  })
  .meta({ id: "CapacityResponse" });
export type CapacityResponse = z.infer<typeof CapacityResponseSchema>;

const emptyWork = (): Work => ({ estimate: 0, spent: 0, remaining: 0, items: 0, openItems: 0 });

/** Adds a ticket's share of time to `w`. Shares are rounded to whole seconds. */
function addShare(w: Work, item: SprintItem, share: number) {
  w.estimate += Math.round(item.timeEstimate * share);
  w.spent += Math.round(item.timeSpent * share);
  if (item.state === "open") {
    w.remaining += Math.round(Math.max(0, item.timeEstimate - item.timeSpent) * share);
    w.openItems++;
  }
  w.items++;
}

export interface CapacityInput {
  sprint: Pick<Sprint, "milestone" | "items">;
  people: readonly TeamMember[];
  timeOff: readonly TimeOff[];
  holidays: HolidayDates;
  today: string;
}

/**
 * Capacity for each group member and each outside assignee. A ticket with several assignees
 * counts a share for each (GitLab doesn't say who estimated or spent what).
 */
export function sprintCapacity(input: CapacityInput) {
  const { milestone } = input.sprint;
  const range =
    milestone.startDate && milestone.dueDate && milestone.dueDate >= milestone.startDate
      ? { from: milestone.startDate, to: milestone.dueDate }
      : null;
  const leftFrom = range ? (input.today > range.from ? input.today : range.from) : null;

  const work = new Map<string, Work>();
  const outsiders = new Map<string, { username: string; name: string; avatarUrl: string | null }>();
  const unassigned = emptyWork();
  for (const item of input.sprint.items) {
    if (!item.assignees.length) {
      addShare(unassigned, item, 1);
      continue;
    }
    const share = 1 / item.assignees.length;
    for (const a of item.assignees) {
      const w = work.get(a.username) ?? emptyWork();
      addShare(w, item, share);
      work.set(a.username, w);
      outsiders.set(a.username, a);
    }
  }

  const days = (p: TeamMember, from: string, to: string, off: readonly TimeOff[]) =>
    from > to ? 0 : availableDays(p.pattern, off, from, to, input.holidays);
  // What the pattern alone gives: no time off, no holidays.
  const usual = (p: TeamMember, from: string, to: string) => availableDays(p.pattern, [], from, to);

  const members: CapacityPerson[] = input.people.map((p) => {
    outsiders.delete(p.username);
    const off = input.timeOff.filter((t) => t.gitlabUserId === p.gitlabUserId);
    return {
      username: p.username,
      name: p.name,
      avatarUrl: p.avatarUrl,
      gitlabUserId: p.gitlabUserId,
      inGroup: true,
      usualDays: range ? usual(p, range.from, range.to) : null,
      availableDays: range ? days(p, range.from, range.to, off) : null,
      daysLeft: range && leftFrom ? days(p, leftFrom, range.to, off) : null,
      ...(work.get(p.username) ?? emptyWork()),
    };
  });
  const others: CapacityPerson[] = [...outsiders.values()].map((a) => ({
    ...a,
    gitlabUserId: null,
    inGroup: false,
    usualDays: null,
    availableDays: null,
    daysLeft: null,
    ...(work.get(a.username) ?? emptyWork()),
  }));
  const people = [...members, ...others];

  const sum = (pick: (p: CapacityPerson) => number | null) =>
    range ? members.reduce((t, p) => t + (pick(p) ?? 0), 0) : null;
  const all = [...people.map((p): Work => p), unassigned];
  const totalWork = (k: keyof Work) => all.reduce((t, w) => t + w[k], 0);
  return {
    range,
    people,
    unassigned,
    totals: {
      usualDays: sum((p) => p.usualDays),
      availableDays: sum((p) => p.availableDays),
      daysLeft: sum((p) => p.daysLeft),
      estimate: totalWork("estimate"),
      spent: totalWork("spent"),
      remaining: totalWork("remaining"),
      // Tickets, not shares: a ticket with two assignees is one ticket.
      items: input.sprint.items.length,
      openItems: input.sprint.items.filter((i) => i.state === "open").length,
    },
  };
}

/** Seconds of estimate as days, at HOURS_PER_DAY. */
export const toDays = (s: number) => s / (HOURS_PER_DAY * 3600);
