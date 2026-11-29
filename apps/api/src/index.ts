import { serve } from "@hono/node-server";
import postgres from "postgres";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const databaseUrl = process.env.DATABASE_URL;
// DATABASE_URL, or the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
const sql = databaseUrl
  ? postgres(databaseUrl, { max: 5 })
  : process.env.PGHOST
    ? postgres({ max: 5 })
    : undefined;

const app = createApp({
  version: process.env.OPENRITUALS_VERSION ?? "0.0.0-dev",
  gitlabUrl: process.env.GITLAB_URL ?? null,
  ...(sql && {
    pingDatabase: async () => {
      await sql`select 1`;
      return true;
    },
  }),
});

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`OpenRituals API listening on :${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await sql?.end({ timeout: 5 });
    process.exit(0);
  });
}
