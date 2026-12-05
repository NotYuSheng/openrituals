import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { HttpLlm } from "./assist/llm.js";
import { startJobs } from "./jobs.js";
import {
  audit,
  auth,
  availability,
  checkMember,
  client,
  config,
  isMigrated,
  push,
  sessions,
  sprints,
  sql,
} from "./runtime.js";
import { PgDraftStore } from "./team/drafts.js";
import { MemoryRetroBus, PgRetroBus } from "./team/retro-bus.js";
import { MemoryRetroStore, PgRetroStore } from "./team/retro-store.js";

const db = sql;
const app = createApp({
  version: config.version,
  gitlabUrl: config.gitlab.publicUrl,
  ...(db && {
    pingDatabase: async () => {
      await db`select 1`;
      return isMigrated();
    },
  }),
  ...(auth && { auth }),
  ...(sprints && { sprints }),
  ...(client && { gitlab: client }),
  ...(availability && { availability }),
  ...(sql && { drafts: new PgDraftStore(sql) }),
  ...(audit && { audit }),
  ...(config.llm && { llm: new HttpLlm(config.llm) }),
  ...(push && { push }),
  ...(availability && {
    retros: sql
      ? { store: new PgRetroStore(sql), bus: new PgRetroBus(sql) }
      : { store: new MemoryRetroStore(), bus: new MemoryRetroBus() },
  }),
  defaultGroup: config.defaultGroup,
});

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`OpenRituals API listening on :${info.port}`);
});

// Background jobs (#194): here, unless the worker container runs them.
const stopJobs =
  config.backgroundJobs === "api"
    ? startJobs({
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
      })
    : (console.log("Background jobs run in the worker (BACKGROUND_JOBS=worker)"), () => {});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    stopJobs();
    await sql?.end({ timeout: 5 });
    process.exit(0);
  });
}
