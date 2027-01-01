import { describe, expect, it } from "vitest";
import { askAgainIn, freshIn } from "./useFresh.js";

describe("reading from GitLab again (#577, #582)", () => {
  it("waits out the server's gap after a fresh read, and no longer", () => {
    expect(freshIn(undefined, 50_000)).toBe(0);
    expect(freshIn(50_000, 57_000)).toBe(3_500);
    expect(freshIn(50_000, 60_500)).toBe(0);
    expect(freshIn(50_000, 90_000)).toBe(0);
  });
  it("asks again for a copy from before, once the gap has passed", () => {
    // Read just now, for this request.
    expect(askAgainIn(50_200, 50_000, 51_000)).toBe(0);
    // Another page read it 8 s before.
    expect(askAgainIn(42_000, 50_000, 50_100)).toBe(2_400);
    // An old copy all the same: GitLab can't be reached, so no loop.
    expect(askAgainIn(10_000, 50_000, 50_100)).toBe(0);
  });
});
