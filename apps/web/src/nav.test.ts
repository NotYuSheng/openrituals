import { describe, expect, it } from "vitest";
import { pageHref, pageOf, readGroup } from "./nav.js";

describe("navigation", () => {
  it("maps paths to pages", () => {
    expect(pageOf("/")).toBe("sprint");
    expect(pageOf("/team")).toBe("team");
    expect(pageOf("/team/")).toBe("team");
    expect(pageOf("/health")).toBe("health");
    expect(pageOf("/today/")).toBe("today");
    expect(pageOf("/rituals")).toBe("rituals");
    expect(pageOf("/anything-else")).toBe("sprint");
  });

  it("reads the group from the URL, falling back to the default", () => {
    expect(readGroup("?group=my-org%2Fapp&by=status", "my-team")).toBe("my-org/app");
    expect(readGroup("?group=", "my-team")).toBe("my-team");
    expect(readGroup("", null)).toBe("");
  });

  it("builds page links that carry only the group", () => {
    expect(pageHref("team", "my-org/app")).toBe("/team?group=my-org%2Fapp");
    expect(pageHref("sprint", "")).toBe("/");
  });
});
