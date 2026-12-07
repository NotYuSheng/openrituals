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
