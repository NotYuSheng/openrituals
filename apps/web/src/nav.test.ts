import { describe, expect, it } from "vitest";
import { pageHref, pageOf, readGroup, SECTIONS, sectionOf } from "./nav.js";

describe("navigation", () => {
  it("maps paths to pages", () => {
    expect(pageOf("/")).toBe("roadmap");
    expect(pageOf("/team")).toBe("availability");
    expect(pageOf("/team/")).toBe("availability");
    expect(pageOf("/team/settings")).toBe("settings");
    expect(pageOf("/health")).toBe("health");
    expect(pageOf("/calendar")).toBe("calendar");
    expect(pageOf("/today/")).toBe("today");
    expect(pageOf("/rituals")).toBe("session");
    expect(pageOf("/rituals/standup")).toBe("standup");
    expect(pageOf("/rituals/planning")).toBe("planning");
    expect(pageOf("/rituals/retro")).toBe("retro");
    expect(pageOf("/anything-else")).toBe("roadmap");
  });

  it("still opens links from before the sections existed", () => {
    expect(pageOf("/sprint")).toBe("roadmap");
    expect(pageOf("/", "?group=x&view=plan")).toBe("planning");
    expect(pageOf("/sprint", "?view=plan")).toBe("planning");
    expect(pageOf("/rituals", "?view=retro")).toBe("retro");
    expect(pageOf("/team", "?view=calendar")).toBe("calendar");
  });

  it("puts each page in one section, Today in none", () => {
    expect(sectionOf("today")).toBeNull();
    expect(sectionOf("planning")).toBe("rituals");
    expect(sectionOf("calendar")).toBe("sprint");
    expect(sectionOf("settings")).toBe("team");
    const all = SECTIONS.flatMap((s) => s.pages);
    expect(new Set(all).size).toBe(all.length);
  });

  it("reads the group from the URL, falling back to the default", () => {
    expect(readGroup("?group=my-org%2Fapp&by=status", "my-team")).toBe("my-org/app");
    expect(readGroup("?group=", "my-team")).toBe("my-team");
    expect(readGroup("", null)).toBe("");
  });

  it("builds page links that carry only the group", () => {
    expect(pageHref("availability", "my-org/app")).toBe("/team?group=my-org%2Fapp");
    expect(pageHref("roadmap", "")).toBe("/");
    expect(pageHref("planning", "g")).toBe("/rituals/planning?group=g");
  });
});
