import { describe, expect, it } from "vitest";
import { keepsTokens } from "./assist.js";

describe("keepsTokens (#277)", () => {
  it("needs the same references and mentions, in any order and case", () => {
    expect(keepsTokens("core#5 slow, @Jordan away", "@jordan was away; core#5 slipped")).toBe(true);
    expect(keepsTokens("core#5", "core#6")).toBe(false);
    expect(keepsTokens("core#5", "core#5 and !34")).toBe(false);
    expect(keepsTokens("no refs", "still none")).toBe(true);
  });
});

describe("goal coach answers (#319)", () => {
  it("take some context, up to a limit", async () => {
    const { GoalAnswerSchema, GOAL_ANSWER_MAX } = await import("./assist.js");
    const answer = (n: number) => ({ id: "product", question: "Q?", answer: "x".repeat(n) });
    expect(GoalAnswerSchema.safeParse(answer(1500)).success).toBe(true);
    expect(GoalAnswerSchema.safeParse(answer(GOAL_ANSWER_MAX + 1)).success).toBe(false);
  });
});
