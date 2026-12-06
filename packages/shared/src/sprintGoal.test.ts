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
    // Only a bracketed note may sit between "Goal" and the colon.
    expect(goalFromDescription("Goal-setting workshop: Tue 10:00")).toBeNull();
    expect(goalFromDescription("Goal is to ship by 10:00 Friday")).toBeNull();
    // Bold label, then the note.
    expect(goalFromDescription("**Goal** (draft): reliable imports")).toBe("reliable imports");
    // Never more than Planning can save.
    expect(goalFromDescription(`Goal: ${"x".repeat(1200)}`)?.length).toBe(1000);
    // Windows line endings.
    expect(goalFromDescription("**Goal:** ship it\r\nCapacity: 8")).toBe("ship it");
    // The summary OpenRituals writes back isn't read as the goal.
    expect(
      goalFromDescription(
        "Notes\n<!-- openrituals:session -->\n## Sprint 2: sprint session\n\nSprint goal: X: **Met**\n<!-- /openrituals:session -->",
      ),
    ).toBeNull();
    expect(goalFromDescription("")).toBeNull();
    expect(goalFromDescription(null)).toBeNull();
  });

  it("is the plan's goal, committed or not, else the milestone's", () => {
    expect(sprintGoal("From the plan", { goal: "From GitLab" })).toBe("From the plan");
    // A saved plan's goal stands, even cleared on purpose; no plan saved: the milestone's.
    expect(sprintGoal("  ", { goal: "From GitLab" })).toBeNull();
    expect(sprintGoal(undefined, { goal: "From GitLab" })).toBe("From GitLab");
    expect(sprintGoal(null, { goal: null })).toBeNull();
    expect(sprintGoal(undefined, undefined)).toBeNull();
  });
});
