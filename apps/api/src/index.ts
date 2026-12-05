import { Agent } from "node:https";
import { serve } from "@hono/node-server";
import postgres from "postgres";
// web-push 4 is an ES module with named exports only.
import { sendNotification } from "web-push";
import { createApp } from "./app.js";
import { HttpLlm } from "./assist/llm.js";
import { PgAuditStore } from "./audit.js";
import { Sealer } from "./auth/crypto.js";
import type { AuthDeps } from "./auth/routes.js";
import { MemorySessionStore, PgSessionStore, type SessionStore } from "./auth/sessions.js";
import { MemoryTokenStore, PgTokenStore } from "./auth/tokens.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { GitLabClient } from "./gitlab/client.js";
import { GitLabOAuth } from "./gitlab/oauth.js";
import { type GitLabCache, MemoryGitLabCache, PgGitLabCache } from "./sprints/cache.js";
import { GitLabSprintSource } from "./sprints/gitlab-source.js";
import { DEFAULT_SYNC, SprintService } from "./sprints/service.js";
import { noteLateStandups } from "./team/deadline.js";
import { NotAMemberError, notPeopleFrom, TeamDirectory } from "./team/directory.js";
import { PgDraftStore } from "./team/drafts.js";
import { fetchIcs, guardedLookup, postWebhook } from "./team/fetch-ics.js";
import {
  type MemberCheck,
  type PushSender,
  pushEndpointProblem,
  remindStandups,
} from "./team/push.js";
import { MemoryRetroBus, PgRetroBus } from "./team/retro-bus.js";
import { MemoryRetroStore, PgRetroStore } from "./team/retro-store.js";
import { type AvailabilityDeps, stored } from "./team/routes.js";
import { MemoryAvailabilityStore, PgAvailabilityStore } from "./team/store.js";

const config = loadConfig();

// DATABASE_URL, or the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
const databaseUrl = process.env.DATABASE_URL;
const sql = databaseUrl
  ? postgres(databaseUrl, { max: 5 })
  : process.env.PGHOST
    ? postgres({ max: 5 })
    : undefined;

/**
 * Migrate in the background with backoff so the API starts (and /healthz reports the database
 * as unreachable) even while Postgres is still coming up or restarting.
 */
let migrated = false;
async function migrateWithRetry(db: NonNullable<typeof sql>) {
  for (let attempt = 1; ; attempt++) {
    try {
      const applied = await migrate(db);
      if (applied.length) console.log(`Applied migrations: ${applied.join(", ")}`);
      migrated = true;
      return;
    } catch (err) {
      const wait = Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5));
      console.error(
        `Database not ready (attempt ${attempt}), retrying in ${wait / 1000}s:`,
        String(err),
      );
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
if (sql) void migrateWithRetry(sql);

// In production a database is required: in-memory sessions would sign people out on every
// restart and differ between replicas. ALLOW_IN_MEMORY=true overrides for demos.
if (!sql && process.env.NODE_ENV === "production" && process.env.ALLOW_IN_MEMORY !== "true") {
  console.error(
    "No database configured. Set DATABASE_URL (or PGHOST/PGUSER/PGPASSWORD/PGDATABASE). " +
      "For a throwaway demo without a database, set ALLOW_IN_MEMORY=true.",
  );
  process.exit(1);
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
    tokens: sql ? new PgTokenStore(sql) : new MemoryTokenStore(),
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

let sprints: SprintService | undefined;
let client: GitLabClient | undefined;
let availability: AvailabilityDeps | undefined;
if (auth && sessions && config.gitlab.publicUrl) {
  const cache: GitLabCache = sql ? new PgGitLabCache(sql) : new MemoryGitLabCache();
  client = new GitLabClient(auth.oauth, sessions);
  sprints = new SprintService(
    new GitLabSprintSource(client, config.gitlab.publicUrl),
    cache,
    sessions,
    { ...DEFAULT_SYNC, freshForMs: config.sync.freshForMs },
  );
  if (!sql)
    console.warn("No database configured: availability is kept in memory and lost on restart.");
  const teamStore = sql ? new PgAvailabilityStore(sql) : new MemoryAvailabilityStore();
  availability = {
    // Through stored(), so a database failure reads as one (503), not as GitLab's (502).
    directory: new TeamDirectory(
      client,
      Date.now,
      notPeopleFrom({ getSettings: (g) => stored(teamStore.getSettings(g)) }),
    ),
    store: teamStore,
    fetchIcs: (url) => fetchIcs(url, { allowPrivate: config.holidayFetchAllowPrivate }),
    postWebhook: (url, body) =>
      postWebhook(url, body, { allowPrivate: config.chatWebhookAllowPrivate }),
  };
}

// Push reminders, when VAPID keys are set.
let push: PushSender | undefined;
if (config.vapid) {
  const { publicKey, privateKey, subject } = config.vapid;
  // Endpoints come from browsers: only public addresses, checked as each connection is made.
  const agent = new Agent({ lookup: guardedLookup(false), keepAlive: true });
  push = {
    publicKey,
    async send(sub, payload) {
      const problem = pushEndpointProblem(sub.endpoint);
      if (problem) return "gone";
      try {
        await sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payload),
          // A push service that doesn't answer in 10 s is given up on.
          { vapidDetails: { subject, publicKey, privateKey }, TTL: 3600, agent, timeout: 10_000 },
        );
        return "sent";
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // 403: made with another VAPID key; the browser subscribes again when it next opens.
        if (status === 403 || status === 404 || status === 410) return "gone";
        throw err;
      }
    },
  };
} else if (config.vapidKeysWithoutSubject) {
  console.warn(
    "Push reminders are off: set VAPID_SUBJECT (mailto: or https:) or an https PUBLIC_URL",
  );
}

const audit = sql ? new PgAuditStore(sql) : null;

const app = createApp({
  version: config.version,
  gitlabUrl: config.gitlab.publicUrl,
  ...(sql && {
    pingDatabase: async () => {
      await sql`select 1`;
      return migrated;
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

const syncTimer =
  sprints && config.sync.intervalMs > 0
    ? setInterval(() => {
        if (sql && !migrated) return;
        void sprints
          ?.refreshRecent()
          .then((n) => n && console.log(`Background sync refreshed ${n} cached view(s)`))
          .catch((err) => console.warn("Background sync failed:", String(err)));
      }, config.sync.intervalMs)
    : undefined;

// Reminders go only to people still signed in somewhere and still in the team.
const checkMember: MemberCheck | undefined =
  sessions && availability
    ? async (sub) => {
        const session = await sessions?.latestForUser(sub.gitlabUserId);
        if (!session) return "gone";
        try {
          const { team, me } = await availability.directory.team(session, sub.groupPath, {
            fresh: true,
          });
          // An account the team says isn't a person (#132) gets no reminders.
          return team.members.some((m) => m.gitlabUserId === me.gitlabUserId) ? "member" : "gone";
        } catch (err) {
          if (err instanceof NotAMemberError) return "gone";
          throw err; // GitLab unreachable: try again next run
        }
      }
    : undefined;

// Notifications are pushed as they're made (#173), only to people still signed in somewhere
// and still in the team (as reminders are).
if (availability && push) {
  availability.push = push;
  if (checkMember) availability.pushMember = checkMember;
}

// Standup reminders: checked every minute, one run at a time; each subscription fires at
// most once a day.
let reminding = false;
const reminders =
  push && availability
    ? setInterval(() => {
        if ((sql && !migrated) || !push || !availability || reminding) return;
        reminding = true;
        void remindStandups(availability.store, push, new Date(), checkMember)
          .then((n) => n && console.log(`Sent ${n} standup reminder(s)`))
          .catch((err) => console.warn("Standup reminders failed:", String(err)))
          .finally(() => {
            reminding = false;
          });
      }, 60_000)
    : undefined;

// Standup deadlines (#183): checked every minute; each team's runs once a day.
let deadlining = false;
const deadlines = availability
  ? setInterval(() => {
      if ((sql && !migrated) || !availability || deadlining) return;
      deadlining = true;
      void noteLateStandups(availability.store, new Date(), push, checkMember)
        .then((n) => n && console.log(`Sent ${n} late-standup notification(s)`))
        .catch((err) => console.warn("Standup deadlines failed:", String(err)))
        .finally(() => {
          deadlining = false;
        });
    }, 60_000)
  : undefined;

const cleanup =
  sessions || audit
    ? setInterval(() => {
        void sessions?.deleteExpired().catch(() => undefined);
        // Audit entries are kept for the configured days (#32).
        void audit
          ?.prune(new Date(Date.now() - config.auditRetentionDays * 86_400_000))
          .catch((err: Error) => console.warn("Pruning the audit log failed:", err.message));
      }, 3_600_000)
    : undefined;

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    clearInterval(cleanup);
    clearInterval(syncTimer);
    clearInterval(reminders);
    clearInterval(deadlines);
    await sql?.end({ timeout: 5 });
    process.exit(0);
  });
}
