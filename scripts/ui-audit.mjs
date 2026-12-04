#!/usr/bin/env node
// UI audit (#78): signs in through GitLab, then on every page at 1440 px and 390 px:
// - takes a full-page screenshot (the phone bars set static, so they cover nothing);
// - runs axe-core (contrast, names, labels, ARIA, nesting);
// - measures every visible control against 44 x 44 px (its label counts, as tapping it
//   works; links inside running text are exempt, as in WCAG);
// - tabs through the whole page until focus comes back round, checking each stop shows a
//   focus outline or ring.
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
  roadmap: "/",
  health: "/health",
  calendar: "/calendar",
  planning: "/rituals/planning",
  retro: "/rituals/retro",
  session: "/rituals",
  availability: "/team",
  settings: "/team/settings",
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

const report = [];
for (const viewport of WIDTHS) {
  await page.setViewportSize(viewport);
  for (const [name, path] of Object.entries(PAGES)) {
    await page.goto(`${base}${path}?group=${encodeURIComponent(group)}`);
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
      const f = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          key: `${el.tagName}#${el.id}|${el.getAttribute("aria-label") ?? ""}|${el.textContent?.slice(0, 40)}|${Math.round(r.x)},${Math.round(r.y + window.scrollY)}`,
          label: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)}"`,
          shown: r.width > 0 && r.height > 0,
          ring:
            (s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0) ||
            (s.boxShadow !== "none" && /rgb/.test(s.boxShadow)),
        };
      });
      if (!f) break;
      if (f.key === first) break; // back round to the start: every stop seen
      first ??= f.key;
      stops++;
      if (f.shown && !f.ring) noRing.push(f.label);
    }

    const row = {
      page: name,
      width: viewport.width,
      axe,
      under44: small,
      tabStops: stops,
      noFocusRing: [...new Set(noRing)],
    };
    report.push(row);
    console.log(
      `${viewport.width} ${name}: axe ${axe.length ? axe.map((v) => `${v.rule}x${v.count}`).join(",") : "clean"}; under 44px ${small.length}; tab stops ${stops}; no ring ${row.noFocusRing.length}`,
    );
  }
}
writeFileSync(`${out}/audit.json`, `${JSON.stringify(report, null, 2)}\n`);
await browser.close();
