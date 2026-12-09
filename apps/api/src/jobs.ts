import type { Sql } from "postgres";
import { sweepAttachments } from "./attachments.js";
import type { AuditStore } from "./audit.js";
import type { SessionStore } from "./auth/sessions.js";
import type { SprintService } from "./sprints/service.js";
import type { ObjectStore } from "./storage.js";
import { noteLateStandups, remindInChat } from "./team/deadline.js";
import { postWebhook } from "./team/fetch-ics.js";
import { type MemberCheck, type PushSender, remindStandups } from "./team/push.js";
import { sendReminders } from "./team/reminders.js";
import type { AvailabilityDeps } from "./team/routes.js";
import type { standupService } from "./team/standup.js";

/** What the background jobs need (#194): the same things the API is built from. */
export interface JobDeps {
  sql: Sql | undefined;
  isMigrated: () => boolean;
  sprints: SprintService | undefined;
  availability: AvailabilityDeps | undefined;
  push: PushSender | undefined;
  sessions: SessionStore | undefined;
  audit: AuditStore | null;
  checkMember: MemberCheck | undefined;
  syncIntervalMs: number;
  auditRetentionDays: number;
  /** Attachments' bucket (#506): files nothing uses, or past retention, are removed. */
  objects?: ObjectStore | undefined;
  /** Posts updates written ahead on their day (#214). */
  standups?: Pick<ReturnType<typeof standupService>, "publishAhead"> | undefined;
}

/** Each job's last run, attempt and failure, for the worker's /healthz. */
export interface JobStatus {
  lastRun: string | null;
  lastAttempt: string | null;
  lastError: string | null;
}
export const jobStatus: Record<string, JobStatus> = {};

/**
 * Runs a job only where nobody else is running it (#194): with Postgres, an advisory lock named
 * for the job, held on a connection of its own (not in a transaction, so a server's idle-in-
 * transaction timeout can't end it mid-job), so several workers (or a worker and an API) never
 * run it at once; without one, it just runs. Returns whether it ran.
 */
export async function runExclusive(
  sql: Sql | undefined,
  name: string,
  job: () => Promise<void>,
): Promise<boolean> {
  if (!sql) {
    await job();
    return true;
  }
  const key = `openrituals:job:${name}`;
  const conn = await sql.reserve();
  try {
    const [row] = await conn<{ locked: boolean }[]>`
      select pg_try_advisory_lock(hashtext(${key})) as locked`;
    if (!row?.locked) return false;
    try {
      await job();
      return true;
    } finally {
      await conn`select pg_advisory_unlock(hashtext(${key}))`.catch(() => undefined);
    }
  } finally {
    conn.release();
  }
}

/**
 * Starts the scheduled jobs (#194): the GitLab sync refresh, standup reminders, deadline
 * notices, and session and audit cleanup. Each runs one at a time, and only once the database
 * is migrated. Returns a function that stops them and waits (up to 30 s) for runs in progress,
 * so a deploy doesn't cut off a reminder run halfway.
 */
export function startJobs(deps: JobDeps): () => Promise<void> {
  const running = new Map<string, Promise<void>>();
  const every = (name: string, ms: number, job: () => Promise<void>) => {
    jobStatus[name] = { lastRun: null, lastAttempt: null, lastError: null };
    return setInterval(() => {
      if (!deps.isMigrated() || running.has(name)) return;
      const status = jobStatus[name] as JobStatus;
      status.lastAttempt = new Date().toISOString();
      const run = runExclusive(deps.sql, name, job)
        .then((ran) => {
          if (ran) {
            status.lastRun = new Date().toISOString();
            status.lastError = null;
          }
        })
        .catch((err) => {
          status.lastError = String(err);
          console.warn(`Job ${name} failed:`, String(err));
        })
        .finally(() => running.delete(name));
      running.set(name, run);
    }, ms);
  };

  const timers: ReturnType<typeof setInterval>[] = [];
  const { sprints, availability, push, sessions, audit, checkMember } = deps;

  if (sprints && deps.syncIntervalMs > 0) {
    timers.push(
      every("sync", deps.syncIntervalMs, async () => {
        const n = await sprints.refreshRecent();
        if (n) console.log(`Background sync refreshed ${n} cached view(s)`);
      }),
    );
  }
  // Standup reminders: each subscription at most once a day.
  if (push && availability) {
    timers.push(
      every("reminders", 60_000, async () => {
        const n = await remindStandups(availability.store, push, new Date(), checkMember);
        if (n) console.log(`Sent ${n} standup reminder(s)`);
      }),
    );
  }
  // Standup deadlines (#183): each team's once a day.
  if (availability) {
    timers.push(
      every("deadlines", 60_000, async () => {
        const n = await noteLateStandups(availability.store, new Date(), push, checkMember);
        if (n) console.log(`Sent ${n} late-standup notification(s)`);
      }),
    );
    // Remind me (#518): due reminders become notifications (and pushes), each once.
    timers.push(
      every("remind-me", 60_000, async () => {
        const n = await sendReminders(availability.store, new Date(), push, checkMember);
        if (n) console.log(`Sent ${n} reminder(s)`);
      }),
    );
    // The team chat's reminder (#93): each team's once a day, at its time; posted as other
    // chat posts are, with the same fallback.
    const post = availability.postWebhook ?? postWebhook;
    timers.push(
      every("chat-reminders", 60_000, async () => {
        const n = await remindInChat(availability.store, new Date(), post);
        if (n) console.log(`Posted ${n} standup reminder(s) to team chats`);
      }),
    );
  }
  // Attachments (#506): keep the bucket to what's used, hourly.
  if (deps.availability && deps.objects) {
    const { store } = deps.availability;
    const objects = deps.objects;
    timers.push(
      every("attachments", 60 * 60_000, async () => {
        const n = await sweepAttachments(store, objects, new Date());
        if (n) console.log(`Removed or expired ${n} attachment(s)`);
      }),
    );
  }
  // Updates written ahead (#214): each posted once, when its day starts.
  if (deps.standups) {
    const standups = deps.standups;
    timers.push(
      every("ahead", 60_000, async () => {
        const n = await standups.publishAhead(new Date(), { sessions, audit });
        if (n) console.log(`Posted ${n} update(s) written ahead`);
      }),
    );
  }
  if (sessions || audit) {
    timers.push(
      every("cleanup", 3_600_000, async () => {
        await sessions?.deleteExpired().catch(() => undefined);
        // Audit entries are kept for the configured days (#32).
        await audit
          ?.prune(new Date(Date.now() - deps.auditRetentionDays * 86_400_000))
          .catch((err: Error) => console.warn("Pruning the audit log failed:", err.message));
      }),
    );
  }
  return async () => {
    for (const t of timers) clearInterval(t);
    await Promise.race([
      Promise.allSettled(running.values()),
      new Promise((r) => setTimeout(r, 30_000)),
    ]);
  };
}
