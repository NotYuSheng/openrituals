import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isDark } from "./theme.js";

/** The tokens of a block of index.css: `:root { … }` or `.dark { … }`. */
function tokens(block: ":root" | ".dark"): Record<string, string> {
  const css = readFileSync(new URL("./index.css", import.meta.url), "utf8");
  const start = css.indexOf(`\n${block} {`);
  const body = css.slice(start, css.indexOf("\n}", start));
  return Object.fromEntries(
    [...body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]),
  );
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};

/** Text on the grounds it's drawn on: 4.5:1 (AGENTS.md). */
const TEXT: [string, string][] = [
  ["foreground", "background"],
  ["foreground", "card"],
  ["foreground", "muted"],
  ["foreground", "popover"],
  ["muted-foreground", "card"],
  ["muted-foreground", "background"],
  ["muted-foreground", "muted"],
  ["ink-2", "card"],
  ["ink-2", "muted"],
  ["primary", "card"],
  ["primary", "background"],
  ["primary-foreground", "primary"],
  ["accent-foreground", "accent"],
  ["accent-foreground", "primary-soft"],
  ["secondary-foreground", "secondary"],
  ["destructive", "card"],
  // Destructive buttons and badges: the page's ground colour on solid destructive.
  ["background", "destructive"],
  ["destructive", "danger-soft"],
  ["ok-ink", "ok-soft"],
  ["warn-ink", "warn-soft"],
  ["amber-ink", "amber-soft"],
  ["amber-ink", "amber-faint"],
  ["amber-ink", "amber-fill"],
  ["amber-text", "card"],
  ["amber-text", "amber-faint"],
  ["teal-ink", "teal-soft"],
  ["ink-2", "hatch-a"],
];

/** Marks, rings and lines that must show: 3:1 (WCAG non-text contrast). */
const MARKS: [string, string][] = [
  ["ring", "background"],
  ["ring", "card"],
  ["amber", "card"],
  ["amber", "amber-faint"],
  ["ok-mark", "card"],
  ["warn", "card"],
  ["line-stronger", "card"],
  ["bar-strong", "surface-sunk"],
  ["over-a", "muted"],
  ["over-b", "muted"],
  ["destructive", "background"],
  ...[1, 2, 3, 4, 5, 6].map((n) => [`person-${n}`, "card"] as [string, string]),
  // People's dots sit in a ring of the page's ground (Calendar).
  ...[1, 2, 3, 4, 5, 6].map((n) => [`person-${n}`, "background"] as [string, string]),
];

/** Control edges in the dark theme (#353); the light theme's are as the drafts drew them. */
const DARK_MARKS: [string, string][] = [
  ["input", "background"],
  ["input", "card"],
  ["input", "popover"],
];

describe.each([":root", ".dark"] as const)("the %s theme (#353)", (block) => {
  const t = tokens(block);
  it.each(TEXT)("%s on %s reads at 4.5:1", (fg, bg) => {
    expect(t[fg], fg).toBeDefined();
    expect(t[bg], bg).toBeDefined();
    expect(contrast(t[fg] as string, t[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });
  it.each(block === ".dark" ? [...MARKS, ...DARK_MARKS] : MARKS)(
    "%s on %s shows at 3:1",
    (fg, bg) => {
      expect(contrast(t[fg] as string, t[bg] as string)).toBeGreaterThanOrEqual(3);
    },
  );
});

describe("the dark theme defines every colour the light one does (#353)", () => {
  it("has the same names", () => {
    const light = Object.keys(tokens(":root"));
    const dark = new Set(Object.keys(tokens(".dark")));
    // Person colours that light leaves to the people palette, and none else, may be missing.
    expect(light.filter((k) => !dark.has(k))).toEqual([]);
  });
});

describe("the theme choice (#353)", () => {
  it("follows the system unless a person chose", () => {
    expect(isDark("system", true)).toBe(true);
    expect(isDark("system", false)).toBe(false);
    expect(isDark("light", true)).toBe(false);
    expect(isDark("dark", false)).toBe(true);
  });
});
