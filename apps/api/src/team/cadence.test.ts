import { describe, expect, it } from "vitest";
import { ownMilestone } from "./planning.js";

describe("the team's own milestones (#133)", () => {
  it("leaves out a parent group's milestones", () => {
    const at = (path: string) => ({
      webUrl: `https://gitlab.example.com/groups/${path}/-/milestones/3`,
    });
    expect(ownMilestone(at("my-org/my-team"), "My-Org/My-Team")).toBe(true);
    expect(ownMilestone(at("my-org"), "my-org/my-team")).toBe(false);
    expect(ownMilestone({ webUrl: null }, "my-org/my-team")).toBe(true);
  });
});
