#!/usr/bin/env node
// UI audit (#78): signs in through GitLab, then on every page at 1440 px and 390 px:
// - takes a full-page screenshot (the phone bars set static, so they cover nothing);
// - runs axe-core (contrast, names, labels, ARIA, nesting);
// - measures every visible control against 44 x 44 px (its label counts, as tapping it
//   works; links inside running text are exempt, as in WCAG);
// - tabs through the whole page until focus comes back round, checking each stop shows a
//   focus indicator: an outline or a solid ring, at least 3:1 against what is behind it.
// The signed-out sign-in page is audited first, then every page signed in.
//
// Needs playwright-core and axe-core (not project dependencies):
//   npm i --no-save --prefix /tmp/ui-audit playwright-core axe-core
//   NODE_PATH=/tmp/ui-audit/node_modules BASE_URL=http://127.0.0.1:8080 GROUP=my-team \
//   AUDIT_USER=… AUDIT_PASSWORD=… CHROME_PATH=/path/to/chrome node scripts/ui-audit.mjs out/
// Use a sample-team account on a dev GitLab; credentials only ever come from the environment.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(`${process.env.NODE_PATH ?? process.cwd()}/`);
const { chromium } = require("playwright-core");
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const out = process.argv[2] ?? "ui-audit";
const base = process.env.BASE_URL ?? "http://127.0.0.1:8080";
const group = process.env.GROUP ?? "my-team";
const { AUDIT_USER: user, AUDIT_PASSWORD: password, CHROME_PATH: executablePath } = process.env;
if (!user || !password) throw new Error("Set AUDIT_USER and AUDIT_PASSWORD");
mkdirSync(out, { recursive: true });

const PAGES = {
  today: "/today",
  standup: "/rituals/standup",
  prep: "/rituals/prep",
  refine: "/rituals/refinement",
  review: "/rituals/review",
  roadmap: "/",
  health: "/health",
  calendar: "/calendar",
  planning: "/rituals/planning",
  retro: "/rituals/retro",
  session: "/rituals",
  availability: "/team",
  settings: "/team/settings",
  inbox: "/inbox",
  audit: "/team/audit",
};
const WIDTHS = [
  { width: 1440, height: 1000 },
  { width: 390, height: 844 },
];
const AXE_RULES = [
  "color-contrast",
  "label",
  "button-name",
  "link-name",
  "select-name",
  "aria-allowed-attr",
  "aria-required-children",
  "duplicate-id-aria",
  "nested-interactive",
  "region",
];

const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: WIDTHS[0] });

/**
 * Reads the focused element: a ring counts only if it's visible: an outline, or a box-shadow
 * with some spread, in a colour with at least 3:1 contrast against what's behind the element.
 */
const FOCUS_PROBE = () => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const s = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  // Any CSS colour (rgb, oklab, named…) as RGBA, by painting it onto a 1x1 canvas.
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (c) => {
    if (!c || c === "transparent") return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0,0,0,0)";
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const [r1, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return { r: r1, g, b, a: a / 255 };
  };
  const lum = ({ r: r1, g, b }) => {
    const ch = (v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(r1) + 0.7152 * ch(g) + 0.0722 * ch(b);
  };
  const contrast = (a, b) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  // What's behind: the nearest ancestor with an opaque background.
  let behind = { r: 255, g: 255, b: 255, a: 1 };
  for (let p = el.parentElement; p; p = p.parentElement) {
    const c = rgba(getComputedStyle(p).backgroundColor);
    if (c && c.a > 0.9) {
      behind = c;
      break;
    }
  }
  // An outline drawn inside the element (negative offset) sits on the element's own background.
  const own = rgba(s.backgroundColor);
  if (Number.parseFloat(s.outlineOffset) < 0 && own && own.a > 0.9) behind = own;
  // A half-transparent control shows a half-transparent ring: count the opacity on the way up.
  let opacity = 1;
  for (let p = el; p; p = p.parentElement) opacity *= Number(getComputedStyle(p).opacity);
  let ring = false;
  let why = "no outline or ring";
  const oc = rgba(s.outlineColor);
  if (
    s.outlineStyle !== "none" &&
    Number.parseFloat(s.outlineWidth) >= 2 &&
    oc &&
    oc.a * opacity > 0.9
  ) {
    ring = contrast(oc, behind) >= 3;
    why = ring ? "" : `outline contrast ${contrast(oc, behind).toFixed(1)}:1`;
  }
  if (!ring && s.boxShadow !== "none") {
    // Each shadow: colour, then x y blur spread. A ring is a solid colour with spread.
    for (const part of s.boxShadow.split(/,(?![^(]*\))/)) {
      const colour = part.match(/[a-z]+\([^)]*\)|#[0-9a-f]{3,8}/i)?.[0];
      const c = colour ? rgba(colour) : null;
      const nums = part
        .replace(colour ?? "", "")
        .trim()
        .split(/\s+/)
        .map(Number.parseFloat);
      const spread = nums[3] ?? 0;
      if (c && c.a * opacity > 0.9 && spread >= 2 && contrast(c, behind) >= 3) ring = true;
    }
    if (!ring && why === "no outline or ring") why = "only a faint or transparent shadow";
  }
  return {
    key: `${el.tagName}#${el.id}|${el.getAttribute("aria-label") ?? ""}|${el.textContent?.slice(0, 40)}|${Math.round(r.x)},${Math.round(r.y + window.scrollY)}`,
    label: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)}"`,
    shown: r.width > 0 && r.height > 0,
    ring,
    why,
  };
};

/** Every check on the page as it stands: screenshot, axe, 44 px targets, and a full Tab loop. */
async function audit(name, viewport) {
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(1500);

  const shot = await page.addStyleTag({
    // The phone bars only; the desktop sidebar stays pinned beside the content.
    content: ".fixed:not(aside), .sticky { position: static !important; }",
  });
  await page.screenshot({ path: `${out}/${name}-${viewport.width}.png`, fullPage: true });
  await shot.evaluate((el) => el.remove());

  await page.addScriptTag({ content: axeSource });
  const axe = await page.evaluate(async (rules) => {
    const r = await window.axe.run(document, { runOnly: { type: "rule", values: rules } });
    return r.violations.map((v) => ({
      rule: v.id,
      count: v.nodes.length,
      examples: v.nodes.slice(0, 3).map((n) => n.target.join(" ")),
    }));
  }, AXE_RULES);

  const small = await page.evaluate(() => {
    const controls = document.querySelectorAll(
      'a[href], button, input:not([type="hidden"]), select, textarea, [role="radio"], [role="checkbox"], [tabindex="0"]',
    );
    const fails = [];
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      if (el.closest('[aria-hidden="true"]')) continue;
      // Visually hidden until focused (the skip link): not a target while hidden.
      const cs = getComputedStyle(el);
      if (cs.clipPath.startsWith("inset(50%") || (cs.clip !== "auto" && cs.clip !== "")) continue;
      // A link inside running text is exempt (WCAG 2.5.5 "inline"): its parent has words of
      // its own around it. A link standing alone in a list item or a row is not.
      const inline = [...(el.parentElement?.childNodes ?? [])].some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim(),
      );
      if (el.tagName === "A" && inline && r.height < 30) continue;
      const label =
        el.closest("label") ??
        (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
      const lr = label?.getBoundingClientRect();
      const w = Math.max(r.width, lr?.width ?? 0);
      const h = Math.max(r.height, lr?.height ?? 0);
      if (w < 43.5 || h < 43.5) {
        const text = (el.getAttribute("aria-label") || el.textContent || el.type || "").trim();
        fails.push(
          `${el.tagName.toLowerCase()} "${text.slice(0, 30)}" ${Math.round(w)}x${Math.round(h)}`,
        );
      }
    }
    return [...new Set(fails)];
  });

  await page.evaluate(() => document.activeElement?.blur());
  let first = null;
  let stops = 0;
  const noRing = [];
  for (let i = 0; i < 400; i++) {
    await page.keyboard.press("Tab");
    // Let a focus transition (150 ms in the kit) finish before reading the style.
    await page.waitForTimeout(300);
    const f = await page.evaluate(FOCUS_PROBE);
    if (!f) break;
    if (f.key === first) break; // back round to the start: every stop seen
    first ??= f.key;
    stops++;
    if (f.shown && !f.ring) noRing.push(`${f.label} (${f.why})`);
  }

  const row = {
    page: name,
    width: viewport.width,
    axe,
    under44: small,
    tabStops: stops,
    noFocusRing: [...new Set(noRing)],
  };
  console.log(
    `${viewport.width} ${name}: axe ${axe.length ? axe.map((v) => `${v.rule}x${v.count}`).join(",") : "clean"}; under 44px ${small.length}; tab stops ${stops}; no ring ${row.noFocusRing.length}`,
  );
  return row;
}

const report = [];

// Signed out first: the sign-in page at each width.
for (const viewport of WIDTHS) {
  await page.setViewportSize(viewport);
  await page.goto(`${base}/today?group=${encodeURIComponent(group)}`);
  report.push(await audit("signin", viewport));
}

// Sign in: the app's button, GitLab's form, and GitLab's Authorize screen on first use.
await page.goto(`${base}/today?group=${group}`);
await page.getByRole("link", { name: "Sign in with GitLab" }).click();
await page.locator("#user_login").fill(user);
await page.locator("#user_password").fill(password);
await page.locator('button[type=submit], [data-testid="sign-in-button"]').first().click();
const authorize = page.getByRole("button", { name: /Authorize/ });
// GitLab asks to authorise the app on a person's first sign-in only: either the Authorize
// button appears or GitLab sends us straight back. (isVisible doesn't wait, so race the two.)
const back = page.waitForURL((u) => u.href.startsWith(base), { timeout: 30_000 });
await Promise.race([
  back,
  authorize
    .waitFor({ timeout: 30_000 })
    .then(() => authorize.click())
    .catch(() => {}),
]);
await back;

for (const viewport of WIDTHS) {
  await page.setViewportSize(viewport);
  for (const [name, path] of Object.entries(PAGES)) {
    await page.goto(`${base}${path}?group=${encodeURIComponent(group)}`);
    report.push(await audit(name, viewport));
  }
}
writeFileSync(`${out}/audit.json`, `${JSON.stringify(report, null, 2)}\n`);
await browser.close();
