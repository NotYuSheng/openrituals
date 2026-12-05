import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { lastRun, startJobs } from "./jobs.js";
import {
  audit,
  availability,
  checkMember,
  config,
  isMigrated,
  push,
  sessions,
  sprints,
  sql,
} from "./runtime.js";

/**
 * The worker (#194): runs the background jobs (GitLab sync refresh, standup reminders,
 * deadline notices, cleanup) away from the API, which then only serves requests
 * (BACKGROUND_JOBS=worker). Same image as the API: `node dist/worker.js`.
 */
const stop = startJobs({
  sql,
  isMigrated,
  sprints,
  availability,
  push,
  sessions,
  audit,
  checkMember,
  syncIntervalMs: config.sync.intervalMs,
  auditRetentionDays: config.auditRetentionDays,
});
console.log(`OpenRituals worker started: ${Object.keys(lastRun).join(", ") || "no jobs"}`);

// Health, for the image's healthcheck: the database, and when each job last ran.
const health = new Hono().get("/healthz", async (c) => {
  let database: "ok" | "unreachable" | "migrating" | "none" = "none";
  if (sql) {
    try {
      await sql`select 1`;
      database = isMigrated() ? "ok" : "migrating";
    } catch {
      database = "unreachable";
    }
  }
  const ok = database === "ok" || database === "none";
  return c.json({ ok, database, jobs: lastRun }, ok ? 200 : 503);
});
serve({ fetch: health.fetch, port: config.workerPort }, (info) => {
  console.log(`Worker health on :${info.port}/healthz`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    stop();
    await sql?.end({ timeout: 5 });
    process.exit(0);
  });
}
