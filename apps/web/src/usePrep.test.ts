import { describe, expect, it } from "vitest";
import { freshIn } from "./usePrep.js";

describe("reading the checklist from GitLab again (#577)", () => {
  it("waits out the server's gap after a fresh read, and no longer", () => {
    expect(freshIn(undefined, 50_000)).toBe(0);
    expect(freshIn(50_000, 57_000)).toBe(3_500);
    expect(freshIn(50_000, 60_500)).toBe(0);
    expect(freshIn(50_000, 90_000)).toBe(0);
  });
});
