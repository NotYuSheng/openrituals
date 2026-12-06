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
