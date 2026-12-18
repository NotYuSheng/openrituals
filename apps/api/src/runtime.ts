/**
 * What the API and the worker share (#194): configuration, the database (migrated in the
 * background), sessions, GitLab, the stores and push. Built once, on import.
 */
import { Agent } from "node:https";
import postgres from "postgres";
// web-push 4 is an ES module with named exports only.
import { sendNotification } from "web-push";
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
import { type ObjectStore, S3ObjectStore } from "./storage.js";
import { membersFrom, NotAMemberError, TeamDirectory } from "./team/directory.js";
import { MemoryDraftStore, PgDraftStore } from "./team/drafts.js";
import { fetchIcs, guardedLookup, postWebhook } from "./team/fetch-ics.js";
import { type MemberCheck, type PushSender, pushEndpointProblem } from "./team/push.js";
import { type AvailabilityDeps, stored } from "./team/routes.js";
import { standupService } from "./team/standup.js";
import { MemoryAvailabilityStore, PgAvailabilityStore } from "./team/store.js";

export const config = loadConfig();

// DATABASE_URL, or the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE).
// Ten connections: a running job holds one for its lock (#194), and requests need the rest.
const databaseUrl = process.env.DATABASE_URL;
export const sql = databaseUrl
  ? postgres(databaseUrl, { max: 10 })
  : process.env.PGHOST
    ? postgres({ max: 10 })
    : undefined;

/**
 * Migrate in the background with backoff so the API starts (and /healthz reports the database
 * as unreachable) even while Postgres is still coming up or restarting.
 */
let migrated = false;
/** Whether the database is migrated (always true without one). */
export const isMigrated = () => !sql || migrated;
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

export let sessions: SessionStore | undefined;
export let auth: AuthDeps | undefined;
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

export let sprints: SprintService | undefined;
export let client: GitLabClient | undefined;
export let availability: AvailabilityDeps | undefined;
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
      membersFrom({ getSettings: (g) => stored(teamStore.getSettings(g)) }),
    ),
    store: teamStore,
    fetchIcs: (url) => fetchIcs(url, { allowPrivate: config.holidayFetchAllowPrivate }),
    postWebhook: (url, body) =>
      postWebhook(url, body, { allowPrivate: config.chatWebhookAllowPrivate }),
    secrets: auth.sealer,
  };
}

// File attachments (#506), when an S3-compatible bucket is set.
export const objects: ObjectStore | undefined = config.storage
  ? new S3ObjectStore(config.storage)
  : undefined;
if (!config.storage)
  console.log("No S3 storage set (S3_ENDPOINT, S3_BUCKET…): attachments are off.");

// Push reminders, when VAPID keys are set.
export let push: PushSender | undefined;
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

export const audit = sql ? new PgAuditStore(sql) : null;

// Posting updates written ahead on their day (#214), as the routes post them. An update
// written ahead never makes drafts (an agent can't share it that way), so the store here is
// only for the type.
export const standups = availability
  ? standupService({
      availability,
      sprints: sprints ?? null,
      gitlab: client ?? null,
      gitlabUrl: config.gitlab.publicUrl,
      drafts: sql ? new PgDraftStore(sql) : new MemoryDraftStore(),
    })
  : undefined;

// Reminders go only to people still signed in somewhere and still in the team.
const team = availability;
export const checkMember: MemberCheck | undefined =
  sessions && team
    ? async (sub) => {
        const session = await sessions?.latestForUser(sub.gitlabUserId);
        if (!session) return "gone";
        try {
          const { team: t, me } = await team.directory.team(session, sub.groupPath, {
            fresh: true,
          });
          // An account the team says isn't a person (#132) gets no reminders. A stakeholder (#298)
          // isn't one of the team's people either, but keeps their subscription: they're still in
          // the team, and their role can change back.
          // One of the team's people; "idle" when not asked for standups by default (#313).
          if (t.members.some((m) => m.gitlabUserId === me.gitlabUserId)) {
            return me.works ? "member" : "idle";
          }
          return me.roles.includes("stakeholder") ? "skip" : "gone";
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
