import { describe, expect, it } from "vitest";
import {
  applyReview,
  EMPTY_REVIEW,
  outcomeFromParts,
  sessionSummary,
  taskList,
} from "./session.js";

describe("the Sprint Review's record (#236)", () => {
  it("reads acceptance criteria from a task list", () => {
    expect(taskList("Why.\n\n- [x] Keeps rows\n* [ ] Times out\n- not a task")).toEqual([
      { text: "Keeps rows", done: true },
      { text: "Times out", done: false },
    ]);
  });

  it("applies changes: deviations, flags, follow-ups and feedback", () => {
    let r = applyReview(EMPTY_REVIEW, { deviation: { ref: "a#1", note: "45 s" } });
    r = applyReview(r, { flag: { ref: "a#2", on: true } });
    r = applyReview(r, { flag: { ref: "a#2", on: true } }); // once
    r = applyReview(r, {
      followup: { id: "f", text: "Agree it", owner: "sam", due: null, done: false },
    });
    expect(r).toMatchObject({ deviations: { "a#1": "45 s" }, flags: ["a#2"] });
    r = applyReview(r, { deviation: { ref: "a#1", note: " " } });
    r = applyReview(r, { followup: { id: "f", remove: true } });
    expect(r).toEqual({ ...EMPTY_REVIEW, flags: ["a#2"] });
  });

  it("puts it in the summary for stakeholders who weren't there", () => {
    const text = sessionSummary({
      milestone: { title: "Sprint 2" },
      delivery: {
        basis: "plan",
        planned: 2,
        delivered: 1,
        added: 0,
        addedDelivered: 0,
        dropped: 0,
        plannedEstimate: 0,
        deliveredEstimate: 0,
        plannedSpent: 0,
        pastDue: 0,
      },
      decisions: {},
      tickets: [],
      notes: "",
      hoursPerDay: 8,
      people: [{ username: "sam", name: "Sam" }],
      review: {
        deviations: { "my-team/core#1": "Timeout is 45 s" },
        flags: ["my-team/core#2"],
        feedback: [
          {
            id: "1",
            kind: "comment",
            ref: "my-team/core#1",
            text: "Show the count",
            url: null,
            at: "2026-12-08T06:00:00Z",
          },
        ],
        followups: [
          { id: "f", text: "Agree the timeout", owner: "sam", due: "2026-12-11", done: false },
        ],
      },
    });
    expect(text).toContain("### Deviations from the requirements");
    expect(text).toContain("my-team/core#1: Timeout is 45 s");
    expect(text).toContain("### For refinement or the next planning");
    // Follow-ups are the retro's now (#417): old ones aren't summed up.
    expect(text).not.toContain("Agree the timeout");
    expect(text).toContain("On my-team/core#1: Show the count");
  });
});

describe("the review's suggested time (#240)", () => {
  it("grows with presenters to 45, and stakeholders add 10", async () => {
    const { suggestReviewMinutes } = await import("./session.js");
    expect(suggestReviewMinutes(0, false)).toBe(15);
    expect(suggestReviewMinutes(3, false)).toBe(24);
    expect(suggestReviewMinutes(8, false)).toBe(39);
    expect(suggestReviewMinutes(20, false)).toBe(45);
    expect(suggestReviewMinutes(20, true)).toBe(55);
  });
});

describe("where unfinished tickets can move (#471)", () => {
  const m = (id: string, state: string, dueDate: string | null) => ({
    id,
    title: id,
    state,
    startDate: null,
    dueDate,
  });
  it("offers open sprints after this one, never this one", async () => {
    const { moveTargets } = await import("./session.js");
    const all = [
      m("s3", "active", "2026-12-31"),
      m("s2", "active", "2026-12-07"),
      m("s1", "closed", "2026-11-06"),
      m("old", "active", "2026-11-20"),
      m("undated", "active", null),
      m("s4", "closed", "2027-01-15"),
    ];
    const here = { id: "s2", startDate: "2026-11-11", dueDate: "2026-12-07" };
    expect(moveTargets(all, here).map((x) => x.id)).toEqual(["s3", "undated"]);
    // A next sprint with a start but no end yet, starting before this one ends, is offered.
    const overlapping = { ...m("next", "active", null), startDate: "2026-12-05" };
    expect(moveTargets([overlapping], here).map((x) => x.id)).toEqual(["next"]);
    // On Sprint 3, Sprint 2 isn't offered: it's earlier.
    expect(
      moveTargets(all, { id: "s3", startDate: null, dueDate: "2026-12-31" }).map((x) => x.id),
    ).toEqual(["undated"]);
  });
});

describe("a sprint goal's parts (#480)", () => {
  it("suggests the goal's outcome once every part has one", () => {
    const p = (...o: ("met" | "partly" | "not_met" | null)[]) => o.map((outcome) => ({ outcome }));
    expect(outcomeFromParts([])).toBeNull();
    expect(outcomeFromParts(p("met", null))).toBeNull();
    expect(outcomeFromParts(p("met", "met"))).toBe("met");
    expect(outcomeFromParts(p("not_met", "not_met"))).toBe("not_met");
    expect(outcomeFromParts(p("met", "not_met"))).toBe("partly");
    expect(outcomeFromParts(p("partly", "partly"))).toBe("partly");
  });

  it("records each part's outcome and what's left, one at a time", () => {
    let r = applyReview(EMPTY_REVIEW, { goalPart: { text: "Path A", outcome: "met" } });
    r = applyReview(r, { goalPart: { text: "Path B", outcome: "partly" } });
    r = applyReview(r, { goalPart: { text: "Path B", left: " Retest on the deployment " } });
    expect(r.goalParts).toEqual({
      "Path A": { outcome: "met", left: "" },
      "Path B": { outcome: "partly", left: "Retest on the deployment" },
    });
    // Older records have none.
    const old = { ...EMPTY_REVIEW } as Partial<typeof EMPTY_REVIEW>;
    delete old.goalParts;
    expect(
      applyReview(old as typeof EMPTY_REVIEW, { flag: { ref: "a#1", on: true } }).goalParts,
    ).toEqual({});
    // A part named like an object's own members is a part too (#480 review).
    let odd = applyReview(EMPTY_REVIEW, { goalPart: { text: "constructor", left: "x" } });
    odd = applyReview(odd, { goalPart: { text: "__proto__", outcome: "met" } });
    expect(odd.goalParts.constructor).toEqual({ outcome: null, left: "x" });
    expect(Object.keys(odd.goalParts)).toEqual(["constructor", "__proto__"]);
  });

  it("lists them in the summary, with what's left", () => {
    const text = sessionSummary({
      milestone: { title: "Sprint 2" },
      goal: "Imports survive timeouts",
      goalOutcome: "partly",
      goalParts: [
        { text: "Path A", outcome: "met", left: "" },
        { text: "Path B", outcome: "partly", left: "Retest on the deployment" },
      ],
      delivery: {
        basis: "plan",
        planned: 0,
        delivered: 0,
        added: 0,
        addedDelivered: 0,
        dropped: 0,
        plannedEstimate: 0,
        deliveredEstimate: 0,
        plannedSpent: 0,
        pastDue: 0,
      },
      decisions: {},
      tickets: [],
      notes: "",
      hoursPerDay: 8,
    });
    expect(text).toContain("- Path A: **met**");
    expect(text).toContain("- Path B: **partly met**. What's left: Retest on the deployment");
  });
});
