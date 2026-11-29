import { serve } from "@hono/node-server";
import postgres from "postgres";
import { createApp } from "./app.js";
import { Sealer } from "./auth/crypto.js";
import type { AuthDeps } from "./auth/routes.js";
import { MemorySessionStore, PgSessionStore, type SessionStore } from "./auth/sessions.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { GitLabOAuth } from "./gitlab/oauth.js";

const config = loadConfig();

// DATABASE_URL, or the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl
  ? postgres(databaseUrl, { max: 5 })
  : process.env.PGHOST
    ? postgres({ max: 5 })
    : undefined;

if (sql) {
  const applied = await migrate(sql);
  if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
}

let sessions: SessionStore | undefined;
let auth: AuthDeps | undefined;
if (config.oauthReady && config.sessionSecret && config.gitlab.url && config.gitlab.publicUrl) {
  const sealer = new Sealer(config.sessionSecret);
  if (sql) {
    sessions = new PgSessionStore(sql, sealer);
  } else {
    console.warn("No database configured: sessions are kept in memory and lost on restart.");
    sessions = new MemorySessionStore();
  }
  auth = {
    oauth: new GitLabOAuth({
      url: config.gitlab.url,
      publicUrl: config.gitlab.publicUrl,
      clientId: config.gitlab.clientId ?? "",
      clientSecret: config.gitlab.clientSecret ?? "",
      scopes: config.gitlab.scopes,
      redirectUri: `${config.publicUrl}/auth/callback`,
    }),
    sessions,
    sealer,
    publicUrl: config.publicUrl,
    cookieSecure: config.cookieSecure,
    sessionTtlDays: config.sessionTtlDays,
  };
} else {
  console.warn(
    "GitLab sign-in is off: set GITLAB_URL, GITLAB_CLIENT_ID, GITLAB_CLIENT_SECRET and SESSION_SECRET.",
  );
}

const app = createApp({
  version: config.version,
  gitlabUrl: config.gitlab.publicUrl,
  ...(sql && {
    pingDatabase: async () => {
      await sql`select 1`;
      return true;
    },
  }),
  ...(auth && { auth }),
});

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`OpenRituals API listening on :${info.port}`);
});

const cleanup = sessions
  ? setInterval(() => void sessions?.deleteExpired().catch(() => undefined), 3_600_000)
  : undefined;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    clearInterval(cleanup);
    await sql?.end({ timeout: 5 });
    process.exit(0);
  });
}
