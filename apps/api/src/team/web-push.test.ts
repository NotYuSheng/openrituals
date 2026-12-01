import { describe, expect, it } from "vitest";
// The API imports web-push this way; a default import fails at runtime with version 4.
import { generateVAPIDKeys, sendNotification } from "web-push";

describe("web-push", () => {
  it("is imported by name, as an ES module", () => {
    expect(typeof sendNotification).toBe("function");
    expect(generateVAPIDKeys().publicKey.length).toBeGreaterThan(40);
  });
});
