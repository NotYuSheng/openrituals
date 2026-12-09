import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { jobStatus, startJobs } from "./jobs.js";
import {
  audit,
  availability,
  checkMember,
  config,
  isMigrated,
  objects,
  push,
  sessions,
  sprints,
  sql,
  standups,
} from "./runtime.js";

/**
 * The worker (#194): runs the background jobs (GitLab sync refresh, standup reminders,
 * deadline notices, cleanup) away from the API, which then only serves requests
 * (BACKGROUND_JOBS=worker). Same image as the API: `node dist/worker.js`.
 */
// Jobs and the API must see the same data: in memory, each process would have its own.
if (!sql) {
  console.error("The worker needs a database: set DATABASE_URL (or the PG* variables).");
  process.exit(1);
}
// Without GitLab sign-in there's no sync, team or reminders to run.
const gitlabJobs = Boolean(sprints && availability);
if (!gitlabJobs) {
  console.warn(
    "The worker has no GitLab sign-in settings (GITLAB_URL, GITLAB_CLIENT_ID, GITLAB_CLIENT_SECRET, SESSION_SECRET): only cleanup will run. Restart it after setting them.",
  );
}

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
  standups,
  objects,
});
console.log(`OpenRituals worker started: ${Object.keys(jobStatus).join(", ") || "no jobs"}`);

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
  // Healthy when it can do its work: the database, and GitLab's jobs scheduled.
  const ok = database === "ok" && gitlabJobs;
  return c.json(
    { ok, database, gitlab: gitlabJobs ? "configured" : "not configured", jobs: jobStatus },
    ok ? 200 : 503,
  );
});
serve({ fetch: health.fetch, port: config.port }, (info) => {
  console.log(`Worker health on :${info.port}/healthz`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await stop();
    await sql?.end({ timeout: 5 });
    process.exit(0);
  });
}
