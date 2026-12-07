import { describe, expect, it } from "vitest";
import { itemSecondsLeft, leftText } from "./Session.js";

describe("session timer", () => {
  const s = {
    agenda: [
      { id: "a", title: "Review", minutes: 10, steps: [] },
      { id: "b", title: "Retro", minutes: 5, steps: [] },
    ],
    current: 1,
    itemStartedAt: "2026-11-23T09:00:00.000Z",
  };
  it("counts down the running item and shows an overrun", () => {
    expect(itemSecondsLeft(s, Date.parse("2026-11-23T09:01:00Z"))).toBe(240);
    expect(leftText(240)).toBe("4:00");
    expect(itemSecondsLeft(s, Date.parse("2026-11-23T09:06:30Z"))).toBe(-90);
    expect(leftText(-90)).toBe("1:30 over");
    expect(itemSecondsLeft({ ...s, current: -1 }, 0)).toBeNull();
  });
});

describe("session summary helpers", () => {
  const t = (ref: string, state: "open" | "closed", inMilestone = true) => ({
    ref,
    title: ref,
    webUrl: "",
    assignees: [],
    state,
    planned: true,
    inMilestone,
    estimate: 0,
    spent: 0,
    outcome: state === "closed" ? ("done" as const) : ("not_started" as const),
    pastDue: false,
    blocked: false,
    blocker: null,
  });

  it("says when the session is and how long it runs", async () => {
    const { scheduleText } = await import("./Session.js");
    expect(scheduleText(null, 120)).toBe("2 h");
    expect(scheduleText(null, 95)).toBe("1 h 35 min");
    expect(scheduleText("2026-12-08T13:30:00Z", 120, "UTC")).toBe("Tue 8 Dec, 1:30 PM · 2 h");
  });

  it("shows done tickets as closed, and counts only decisions that change something", async () => {
    const { pendingDecisions, shownDecision } = await import("./Session.js");
    const tickets = [t("a", "closed"), t("b", "open"), t("c", "closed"), t("d", "open", false)];
    const s = {
      tickets: [...tickets, t("e", "closed")],
      decisions: { a: "close", b: "move", c: "backlog", d: "move", e: "move" } as const,
      // c was sent back while done; e was decided while open, then closed by its owner.
      sendBack: ["c"],
    };
    expect(shownDecision({ decisions: {}, sendBack: [] }, t("x", "closed"))).toBe("close");
    expect(shownDecision({ decisions: {}, sendBack: [] }, t("y", "open"))).toBeNull();
    expect(shownDecision(s, t("c", "closed"))).toBe("backlog");
    expect(shownDecision(s, t("e", "closed"))).toBe("close");
    // a: closing a closed ticket changes nothing; d: no longer in the milestone; e: finished.
    expect(pendingDecisions(s)).toBe(2);
  });
});

describe("step IDs when editing (#235)", () => {
  it("keeps an unchanged step's ID, so its tick stays, even with a new line above it", async () => {
    const { stepsFrom } = await import("./Session.js");
    const before = [
      { id: "review-1", text: "A", link: null },
      { id: "review-2", text: "B", link: null },
    ];
    const out = stepsFrom("X\nA\nB", "review", before, new Set(["review-1"]));
    expect(out.find((st) => st.text === "A")?.id).toBe("review-1");
    expect(out.find((st) => st.text === "B")?.id).toBe("review-2");
    // The new line gets an ID no step, old step or tick has.
    expect(["review-1", "review-2"]).not.toContain(out.find((st) => st.text === "X")?.id);
  });

  it("never reuses an ID taken elsewhere in the agenda", async () => {
    const { stepsFrom } = await import("./Session.js");
    const out = stepsFrom("New", "review", [], new Set(["review-1"]));
    expect(out[0]?.id).toBe("review-2");
  });
});

describe("a built-in part added back (#357)", () => {
  it("never comes back with a step ticked, or an ID another part uses", async () => {
    const { partBack } = await import("./Session.js");
    const { BUILT_IN_PARTS, DEFAULT_AGENDA } = await import("@openrituals/shared");
    const refine = BUILT_IN_PARTS.find((p) => p.id === "refine");
    if (!refine) throw new Error("no refine part");
    const back = partBack(refine, DEFAULT_AGENDA, ["refine-present", "review-goal"]);
    expect(back.steps?.map((s) => s.id)).toEqual([
      "refine-present-2",
      "refine-each-2",
      "refine-more-2",
      "refine-ready-2",
    ]);
    // Its texts as they ship, and the built-in part itself untouched.
    expect(back.steps?.map((s) => s.text)).toEqual(refine.steps?.map((s) => s.text));
    expect(refine.steps?.[0]?.id).toBe("refine-present");
  });
});
