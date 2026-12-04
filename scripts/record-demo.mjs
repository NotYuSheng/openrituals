#!/usr/bin/env node
// Records the README's tour of OpenRituals as a WebM (encoded to a GIF by record-demo.sh).
// Playwright drives the sample team's app the way a person would: the roadmap and its views,
// today's standup, health, availability, the calendar and planning. Nothing is saved: the tour
// types into the standup form but never posts it.
//
// Signs in outside the recording (GitLab's pages aren't part of the tour), then records a fresh
// page with that session. Headless video doesn't draw the mouse, so a dot stands in for it.
//
// Needs playwright-core (not a project dependency), like scripts/ui-audit.mjs:
//   npm i --no-save --prefix /tmp/ui-audit playwright-core
//   NODE_PATH=/tmp/ui-audit/node_modules BASE_URL=http://127.0.0.1:8080 GROUP=my-team \
//   DEMO_USER=… DEMO_PASSWORD=… CHROME_PATH=/path/to/chrome node scripts/record-demo.mjs out/
// Use the sample team on the dev GitLab (see the README's quick start); credentials only ever
// come from the environment.
import { mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(`${process.env.NODE_PATH ?? process.cwd()}/`);
const { chromium } = require("playwright-core");

const out = process.argv[2] ?? "demo-video";
const base = process.env.BASE_URL ?? "http://127.0.0.1:8080";
const group = process.env.GROUP ?? "my-team";
const { DEMO_USER: user, DEMO_PASSWORD: password, CHROME_PATH: executablePath } = process.env;
if (!user || !password) throw new Error("Set DEMO_USER and DEMO_PASSWORD");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const SIZE = { width: 1280, height: 720 };
/** A pause to read what just appeared, and a shorter one between steps. */
const LOOK = 2200;
const BEAT = 700;

const browser = await chromium.launch(executablePath ? { executablePath } : {});

// 1. Sign in, unrecorded.
const login = await browser.newContext({ viewport: SIZE });
const lp = await login.newPage();
await lp.goto(`${base}/today?group=${group}`);
await lp.getByRole("link", { name: "Sign in with GitLab" }).click();
await lp.locator("#user_login").fill(user);
await lp.locator("#user_password").fill(password);
await lp.locator('button[type=submit], [data-testid="sign-in-button"]').first().click();
const authorize = lp.getByRole("button", { name: /Authorize/ });
if (await authorize.isVisible({ timeout: 3000 }).catch(() => false)) await authorize.click();
await lp.waitForURL((u) => u.href.startsWith(base), { timeout: 30_000 });
const state = await login.storageState();
await login.close();

// 2. The tour, recorded.
const ctx = await browser.newContext({
  viewport: SIZE,
  storageState: state,
  recordVideo: { dir: out, size: SIZE },
});
await ctx.addInitScript(() => {
  window.addEventListener("DOMContentLoaded", () => {
    const dot = document.createElement("div");
    dot.id = "demo-pointer";
    dot.style.cssText =
      "position:fixed;left:-40px;top:-40px;width:22px;height:22px;margin:-11px 0 0 -11px;" +
      "border-radius:50%;background:rgba(37,87,214,.22);border:2px solid #2557d6;" +
      "pointer-events:none;z-index:2147483647;transition:transform .12s ease-out";
    document.body.append(dot);
    window.addEventListener("mousemove", (e) => {
      dot.style.left = `${e.clientX}px`;
      dot.style.top = `${e.clientY}px`;
    });
    window.addEventListener("mousedown", () => (dot.style.transform = "scale(.7)"));
    window.addEventListener("mouseup", () => (dot.style.transform = ""));
  });
});
const page = await ctx.newPage();
const wait = (ms) => page.waitForTimeout(ms);
let pointer = { x: 640, y: 360 };

/** Glides the pointer to an element (so a viewer sees where it goes), then clicks it. */
async function press(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Not on screen: ${locator}`);
  const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.move(to.x, to.y, { steps: 18 });
  pointer = to;
  await wait(250);
  await page.mouse.down();
  await page.mouse.up();
}

/** Moves to a page through the sidebar, as a person would. */
async function open(name) {
  await press(page.getByRole("navigation").getByRole("link", { name, exact: true }).first());
  await page.waitForLoadState("networkidle");
  await wait(BEAT);
}

/** Smooth scroll by a distance, for the parts of a page below the fold. */
async function scroll(by) {
  await page.evaluate((y) => window.scrollBy({ top: y, behavior: "smooth" }), by);
  await wait(1200);
}

await page.goto(`${base}/?group=${group}`);
await page.waitForLoadState("networkidle");
await page.mouse.move(pointer.x, pointer.y);
await wait(LOOK);

// Roadmap: the lanes by person, then by project and by status, and back.
await press(page.getByRole("radio", { name: "Project" }));
await wait(LOOK);
await press(page.getByRole("radio", { name: "Status" }));
await wait(LOOK);
await press(page.getByRole("radio", { name: "Person" }));
await wait(BEAT);

// Today: the standup form, filled in but not posted.
await open("Today");
await press(page.getByLabel("Done since last update"));
await page.keyboard.type("Merged the webhook retry fix; staging alerts now reach chat.", {
  delay: 28,
});
await press(page.getByLabel("Doing next"));
await page.keyboard.type("Load-test harness, then review Sam's MR.", { delay: 28 });
await press(page.getByRole("radio", { name: /Amber/ }));
await wait(LOOK);

// Health: what people report next to what their tickets say.
await open("Health");
await wait(BEAT);
await scroll(380);
await wait(LOOK);

// Availability: working patterns, time off and holidays.
await open("Availability");
await wait(LOOK);

// Calendar: the month at a glance.
await open("Calendar");
await wait(LOOK);

// Planning: the sprint against each person's capacity.
await open("Planning");
await wait(LOOK);

await page.close();
await ctx.close();
await browser.close();
console.log(`Recorded to ${out}/`);
