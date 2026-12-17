import type { SprintItem } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { amberRules } from "./Health.js";
import { unestimatedFor } from "./Today.js";

const item = (n: number): SprintItem => ({
  ref: `my-team/core#${n}`,
  iid: n,
  projectPath: "my-team/core",
  title: `Ticket ${n}`,
  type: "Issue",
  state: "open",
  webUrl: `https://gitlab.example.com/my-team/core/-/issues/${n}`,
  assignees: [],
  labels: [],
  startDate: null,
  dueDate: null,
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: null,
});

describe("Today's no-estimate to-do (#532)", () => {
  const items = [item(1), item(2), item(3)];
  it("lists your tickets Health flags as unestimated, in the sprint's order", () => {
    const me = {
      reasons: [
        {
          rule: "overdue" as const,
          level: "amber" as const,
          message: "",
          refs: ["my-team/core#1"],
        },
        {
          rule: "unestimated" as const,
          level: "amber" as const,
          message: "2 tickets with no estimate",
          refs: ["my-team/core#3", "my-team/core#2"],
        },
      ],
    };
    expect(unestimatedFor(items, me).map((i) => i.iid)).toEqual([2, 3]);
    // One estimated since Health was read isn't listed.
    const estimated = items.map((i) => (i.iid === 3 ? { ...i, timeEstimate: 3600 } : i));
    expect(unestimatedFor(estimated, me).map((i) => i.iid)).toEqual([2]);
  });

  it("lists nothing without Health, or when nothing is flagged", () => {
    expect(unestimatedFor(items, null)).toEqual([]);
    expect(unestimatedFor(items, { reasons: [] })).toEqual([]);
  });
});

describe("Health's amber rules in words (#532)", () => {
  const rag = {
    amberOverdueTickets: 1,
    amberLoad: 1,
    redLoad: 1.5,
    redUnfit: true,
    redBlocked: true,
    amberWaitingDays: 5,
    amberUnestimatedHours: 4,
  };
  it("say the no-estimate rule with its hours, and the waiting one", () => {
    expect(amberRules(rag)).toContain("a ticket has no estimate 4 hours after it's created");
    expect(amberRules(rag)).toContain("a waiting ticket has had no change for 5 days");
    expect(amberRules({ ...rag, amberUnestimatedHours: 0 })).toContain("a ticket has no estimate");
  });
  it("leave out a rule the team turned off", () => {
    const off = amberRules({ ...rag, amberUnestimatedHours: null, amberWaitingDays: 0 });
    expect(off.join(" ")).not.toMatch(/no estimate|waiting/);
  });
});
