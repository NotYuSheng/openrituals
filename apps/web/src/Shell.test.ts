import { DEFAULT_TEAM_SETTINGS } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { ruleRows } from "./Shell.js";

describe("team rules on Settings", () => {
  it("reads the defaults in plain words", () => {
    expect(ruleRows(DEFAULT_TEAM_SETTINGS)).toEqual([
      { name: "Planning load limit", value: "80%" },
      { name: "Spike timebox", value: "none" },
      { name: "Amber when past due", value: "1 or more tickets" },
      { name: "Amber when work left is over", value: "1 × days left" },
      { name: "Red when work left is over", value: "1.5 × days left" },
      { name: "Red when a ticket can't fit", value: "on" },
      { name: "Red when a ticket is blocked", value: "on" },
    ]);
  });
});
