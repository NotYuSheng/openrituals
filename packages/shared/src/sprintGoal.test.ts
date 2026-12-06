import { describe, expect, it } from "vitest";
import { goalFromDescription, sprintGoal } from "./sprints.js";

describe("sprint goal (#309)", () => {
  it("reads a Goal: line from a milestone's description", () => {
    expect(goalFromDescription("**Goal:** ship the parser.\n\nCapacity: 8 days")).toBe(
      "ship the parser.",
    );
    // A note before the colon is left out; "Sprint goal" and any case count.
    expect(
      goalFromDescription("Intro\n**Goal (draft, to agree at the session):** reliable imports"),
    ).toBe("reliable imports");
    expect(goalFromDescription("sprint goal: faster reviews")).toBe("faster reviews");
    expect(goalFromDescription("- Goal: a bullet works too")).toBe("a bullet works too");
    // Not a goal line: none.
    expect(goalFromDescription("Kickoff (planning only): Mon, 1:30 PM")).toBeNull();
    expect(goalFromDescription("Goalkeeper: Sam")).toBeNull();
    expect(goalFromDescription("")).toBeNull();
    expect(goalFromDescription(null)).toBeNull();
  });

  it("is the plan's goal, committed or not, else the milestone's", () => {
    expect(sprintGoal("From the plan", { goal: "From GitLab" })).toBe("From the plan");
    expect(sprintGoal("  ", { goal: "From GitLab" })).toBe("From GitLab");
    expect(sprintGoal(null, { goal: null })).toBeNull();
    expect(sprintGoal(undefined, undefined)).toBeNull();
  });
});
