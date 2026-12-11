import { describe, expect, it } from "vitest";
import { expiryChoices, expiryText } from "./ApiTokens.js";

describe("API token expiry (#522)", () => {
  it("offers Never only where the instance allows it", () => {
    expect(expiryChoices(false).map((c) => c.label)).toEqual(["30 days", "90 days", "1 year"]);
    expect(expiryChoices(true).at(-1)).toEqual({ value: "never", label: "Never" });
  });

  it("says when a token expires, or that it never does", () => {
    expect(expiryText(null)).toBe("never expires");
    expect(expiryText("2027-03-01T09:00:00Z")).toMatch(/^expires .*2027$/);
  });
});
