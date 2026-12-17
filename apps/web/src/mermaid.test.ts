import type { Sprint, SprintItem } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { toMermaid } from "./mermaid.js";

const item = (iid: number, over: Partial<SprintItem> = {}): SprintItem => ({
  ref: `my-team/core#${iid}`,
  iid,
  projectPath: "my-team/core",
  title: `Ticket ${iid}`,
  type: "Issue",
  state: "open",
  webUrl: "",
  assignees: [{ username: "sam", name: "Sam", avatarUrl: null }],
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
    id: "m",
    title: "Sprint 2",
    state: "active",
    startDate: "2026-11-11",
    dueDate: "2026-12-07",
    webUrl: null,
  },
  items,
  truncated: false,
});

describe("toMermaid", () => {
  const out = toMermaid(
    sprint([
      item(1, { state: "closed" }),
      item(2, { labels: ["status::In Progress"] }), // overdue and active
      item(3, { labels: ["status::Review"], dueDate: "2026-12-04" }), // active
      item(4, {
        startDate: null,
        dueDate: "2026-12-01",
        assignees: [{ username: "alex", name: "Alex", avatarUrl: null }],
      }),
      item(5, { dueDate: null }), // left out
      item(6, { title: "Fix: colons; and #12; entities" }),
    ]),
    "2026-11-29",
  );

  it("is a fenced gantt block with a title and date format", () => {
    expect(
      out.startsWith("```mermaid\ngantt\n  title Sprint 2 (my-team)\n  dateFormat YYYY-MM-DD"),
    ).toBe(true);
    expect(out.endsWith("\n```")).toBe(true);
  });

  it("groups by person, alphabetically", () => {
    expect([...out.matchAll(/section (.+)/g)].map((m) => m[1])).toEqual(["Alex", "Sam"]);
  });

  it("maps states and makes due dates inclusive", () => {
    expect(out).toContain("core#1 Ticket 1 :done, t");
    expect(out).toMatch(/core#2 Ticket 2 :crit, active, t\d+, 2026-11-12, 2026-11-19/);
    expect(out).toMatch(/core#3 Ticket 3 :active, t\d+, 2026-11-12, 2026-12-05/);
  });

  it("starts tickets without a start date at the sprint start and skips undated ones", () => {
    expect(out).toMatch(/core#4 Ticket 4 :t\d+, 2026-11-11, 2026-12-02/);
    expect(out).not.toContain("core#5");
  });

  it("strips characters that break Mermaid task lines", () => {
    expect(out).toContain("core#6 Fix colons and #12 entities :crit,");
  });

  it("never starts a task after its due date, and strips backticks", () => {
    const odd = toMermaid(
      sprint([
        item(7, { startDate: "2026-11-20", dueDate: "2026-11-15", title: "Remove ``` blocks" }),
      ]),
      "2026-11-10",
    );
    expect(odd).toMatch(/core#7 Remove blocks :t\d+, 2026-11-15, 2026-11-16/);
    expect(odd.match(/```/g)).toHaveLength(2); // only the fence itself
  });

  it("keeps people with the same name in separate sections", () => {
    const twins = toMermaid(
      sprint([
        item(8, { assignees: [{ username: "alex1", name: "Alex", avatarUrl: null }] }),
        item(9, { assignees: [{ username: "alex2", name: "Alex", avatarUrl: null }] }),
      ]),
      "2026-11-10",
    );
    expect(twins.match(/section Alex/g)).toHaveLength(2);
  });

  it("exports only the given items (the filtered view)", () => {
    const s = sprint([item(1), item(2)]);
    const one = toMermaid(s, "2026-11-10", [item(2)]);
    expect(one).toContain("core#2");
    expect(one).not.toContain("core#1 ");
  });
});

describe("toMermaid and accounts that aren't people (#132)", () => {
  it("groups as the Roadmap does: never a section for them", () => {
    const bot = { username: "renovate", name: "Renovate Bot", avatarUrl: null };
    const s = sprint([
      item(1, { assignees: [bot, { username: "alex", name: "Alex", avatarUrl: null }] }),
    ]);
    const out = toMermaid(s, "2026-11-15", s.items, undefined, ["Renovate"]);
    expect(out).toContain("section Alex");
    expect(out).not.toContain("Renovate");
  });
});

describe("toMermaid where the due date means finished (#533)", () => {
  it("runs an open ticket to today, never critical for its date", () => {
    const text = toMermaid(
      sprint([item(1, { labels: ["status::In Progress"], dueDate: null })]),
      "2026-11-20",
      undefined,
      undefined,
      [],
      "finished",
    );
    expect(text).toContain(":active, t1, 2026-11-12, 2026-11-21");
    expect(text).not.toContain("crit");
  });
});
