import { describe, expect, it } from "vitest";
import { phaseGuide, phaseWhen, RETRO_PHASES, retroPhases } from "./retro.js";

describe("the retro's step order (#374)", () => {
  it("goes through last retro's actions first, or writes first", () => {
    expect(retroPhases()).toEqual(RETRO_PHASES);
    // Deciding together, actions are agreed at Decide (#398): no Actions step.
    expect(retroPhases("write_first", "decide")).toEqual(["write", "last_actions", "vote", "done"]);
    expect(retroPhases("last_actions_first", "dots")).toContain("actions");
    expect(retroPhases("write_first")).toEqual([
      "write",
      "last_actions",
      "vote",
      "actions",
      "done",
    ]);
  });

  it("says which steps are before the session and which are in it (#376)", () => {
    expect(phaseWhen("write", "write_first")).toBe("before");
    expect(
      retroPhases("write_first").filter((p) => phaseWhen(p, "write_first") === "session"),
    ).toHaveLength(4);
    // Written in the session when the team reviews last retro's actions first.
    expect(retroPhases().every((p) => phaseWhen(p) === "session")).toBe(true);
  });

  it("tells the lead the next step in that order", () => {
    expect(phaseGuide("last_actions").lead).toContain("move to Write");
    expect(phaseGuide("write", "decide").lead).toContain("move to Decide");
    expect(phaseGuide("write", "decide", "write_first").lead).toContain("move to Last actions");
    expect(phaseGuide("write", "decide", "write_first").what).toContain("before the session");
    expect(phaseGuide("last_actions", "decide", "write_first").lead).toContain("move to Decide");
    expect(phaseGuide("last_actions", "dots", "write_first").lead).toContain("move to Vote");
    expect(phaseGuide("done", "decide", "write_first").lead).toContain("before its session");
    // Others' cards, as the retro has them (#394).
    expect(phaseGuide("write").everyone).toMatch(/Others' cards stay hidden until voting\.$/);
    expect(phaseGuide("write", "dots", "last_actions_first", true).everyone).toMatch(
      /Everyone's cards show as they're written\.$/,
    );
    // The other steps read the same either way.
    expect(phaseGuide("vote", "decide", "write_first")).toEqual(phaseGuide("vote", "decide"));
  });
});

describe("the sprint's data for the retro (#459)", () => {
  it("lists only so many, but counts them all; anonymous retros leave names out", async () => {
    const { retroSprintData } = await import("./retro.js");
    const many = Array.from({ length: 15 }, (_, n) => ({
      ref: `my-team/core#${n + 1}`,
      title: "T",
      webUrl: "",
      state: "open" as const,
      timeEstimate: 0,
      timeSpent: 0,
      labels: [],
    }));
    const d = retroSprintData({
      items: many,
      planned: null,
      hoursPerDay: 8,
      status: () => "To do",
      anonymous: true,
      standups: [
        {
          date: "2026-11-24",
          rag: "red",
          blockers: "",
          notWorking: false,
          person: { username: "sam", name: "Sam", avatarUrl: null },
        },
      ],
    });
    expect(d.topics[0]).toMatchObject({ kind: "unfinished", total: 15 });
    expect(d.topics[0]?.items).toHaveLength(12);
    expect(d.topics[1]?.items[0]).toMatchObject({ title: "Someone: red", person: null });
  });

  const H = 8 * 3600;
  const item = (n: number, state: "open" | "closed", est: number, spent: number) => ({
    ref: `my-team/core#${n}`,
    title: `Ticket ${n}`,
    webUrl: `https://gitlab.example/my-team/core/-/issues/${n}`,
    state,
    timeEstimate: est * H,
    timeSpent: spent * H,
    labels: [],
  });
  const alex = { username: "alex", name: "Alex", avatarUrl: null };
  const sam = { username: "sam", name: "Sam", avatarUrl: null };
  const items = [
    item(1, "closed", 1, 3),
    item(2, "closed", 2, 2),
    item(3, "open", 2, 1),
    item(4, "closed", 0, 1),
  ];
  const base = {
    hoursPerDay: 8,
    status: (i: { state: string }) => (i.state === "open" ? "In progress" : "Done"),
  };

  it("sums the sprint up against its plan", async () => {
    const { retroSprintData } = await import("./retro.js");
    const d = retroSprintData({
      ...base,
      items,
      planned: new Set(items.slice(0, 3).map((i) => i.ref)),
      standups: [],
    });
    expect(d.summary).toEqual({
      planned: 3,
      finished: 2,
      added: 1,
      carrying: 1,
      estimatedDays: 5,
      loggedDays: 7,
    });
    // A planned ticket moved out of the sprint still counts as planned.
    const moved = retroSprintData({
      ...base,
      items,
      planned: new Set([...items.slice(0, 3).map((i) => i.ref), "my-team/core#9"]),
      standups: [],
    });
    expect(moved.summary).toMatchObject({ planned: 4, finished: 2 });
    // Without a plan: all are counted as planned, and nothing as added.
    const free = retroSprintData({ ...base, items, planned: null, standups: [] });
    expect(free.summary).toMatchObject({ planned: 4, finished: 3, added: null });
    expect(free.topics.map((t) => t.kind)).toEqual(["over_estimate", "unfinished"]);
  });

  it("asks only about what stands out, with what's behind each", async () => {
    const { retroSprintData } = await import("./retro.js");
    const d = retroSprintData({
      ...base,
      items,
      planned: new Set(items.slice(0, 3).map((i) => i.ref)),
      standups: [
        {
          date: "2026-11-24",
          rag: "amber",
          blockers: "Staging access",
          notWorking: false,
          person: alex,
        },
        { date: "2026-11-23", rag: "red", blockers: "", notWorking: false, person: sam },
        {
          date: "2026-11-25",
          rag: "green",
          blockers: "Waiting on review",
          notWorking: false,
          person: sam,
        },
        {
          date: "2026-11-26",
          rag: "green",
          blockers: "waiting on review",
          notWorking: false,
          person: sam,
        },
        { date: "2026-11-27", rag: "green", blockers: "", notWorking: false, person: alex },
        { date: "2026-11-27", rag: null, blockers: "Laptop died", notWorking: false, person: alex },
      ],
      health: [{ message: "2 tickets have no assignee.", refs: ["my-team/core#3"] }],
    });
    expect(d.topics.map((t) => t.kind)).toEqual([
      "over_estimate",
      "added",
      "unfinished",
      "rough_days",
      "blockers",
      "health",
    ]);
    expect(d.topics[5]).toMatchObject({
      question: "Health warned: 2 tickets have no assignee. What was behind it?",
      total: 1,
    });
    const [over, added, , rough, blockers] = d.topics;
    // 3 days on a 1-day estimate; 1 day on none isn't "over".
    expect(over?.items.map((i) => [i.ref, i.note])).toEqual([
      ["my-team/core#1", "1 day estimated, 3 days logged"],
    ]);
    expect(over?.fact).toBe("1 ticket took at least half as long again as estimated");
    expect(added?.items.map((i) => i.ref)).toEqual(["my-team/core#4"]);
    // By day, with what would help.
    expect(rough?.items.map((i) => [i.date, i.title, i.note])).toEqual([
      ["2026-11-23", "Sam: red", "Nothing said about what would help"],
      ["2026-11-24", "Alex: amber", "What would help: Staging access"],
    ]);
    // The same blocker said twice is listed once; one said with no RAG counts too.
    expect(blockers?.items.map((i) => i.note)).toEqual(["Waiting on review", "Laptop died"]);
    expect(blockers?.total).toBe(2);
    expect(blockers?.total).toBe(2);
  });
});
