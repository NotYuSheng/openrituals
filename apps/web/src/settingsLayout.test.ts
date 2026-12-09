import { describe, expect, it } from "vitest";
import {
  changed,
  SETTINGS_SECTIONS,
  settingsMenu,
  settingsSectionInfo,
  settingsSectionOf,
} from "./settingsLayout.js";

describe("settings sections (#258)", () => {
  it("are in the agreed order, under Team, You and This instance", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.name)).toEqual([
      "Team & people",
      "Standups",
      "Sprints",
      "Retros & sessions",
      "Health signals",
      "Assistance",
      "Agents",
      "Attachments",
      "Time off & holidays",
      "Your standups",
      "GitLab & about",
    ]);
    expect(settingsMenu().map((m) => [m.heading, m.sections.length])).toEqual([
      ["Team", 9],
      ["You", 1],
      ["This instance", 1],
    ]);
  });

  it("reads the section from ?section=, falling back to the first", () => {
    expect(settingsSectionOf("?group=my-team&section=health")).toBe("health");
    expect(settingsSectionOf("?section=time-off")).toBe("time-off");
    expect(settingsSectionOf("?group=my-team")).toBe("team");
    expect(settingsSectionOf("?section=nonsense")).toBe("team");
    expect(settingsSectionInfo("you").name).toBe("Your standups");
  });

  it("counts a draft as changed by its data, not its key order", () => {
    expect(changed({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 })).toBe(false);
    expect(changed({ a: 1, b: [2, 1] }, { a: 1, b: [1, 2] })).toBe(true);
    expect(changed({ a: { x: "" } }, { a: { x: " " } })).toBe(true);
  });
});

describe("first-time setup (#299)", () => {
  it("walks the main sections in order, while the address says so", async () => {
    const { SETUP_STEPS, SETUP_STEP_HINT, inSetup, settingsSectionOf } = await import(
      "./settingsLayout.js"
    );
    expect(SETUP_STEPS).toEqual(["team", "standups", "rituals", "sprints", "assistance"]);
    for (const s of SETUP_STEPS) expect(SETUP_STEP_HINT[s]?.length).toBeGreaterThan(10);
    expect(inSetup("?section=team&setup=1")).toBe(true);
    expect(inSetup("?section=team")).toBe(false);
    expect(settingsSectionOf("?section=rituals&setup=1")).toBe("rituals");
  });
});
