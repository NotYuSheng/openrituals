import type { Sql } from "postgres";
import type { AuditStore } from "./audit.js";
import type { SessionStore } from "./auth/sessions.js";
import type { SprintService } from "./sprints/service.js";
import { noteLateStandups } from "./team/deadline.js";
import { type MemberCheck, type PushSender, remindStandups } from "./team/push.js";
import type { AvailabilityDeps } from "./team/routes.js";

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
}

/** When each job last finished a run, for the worker's /healthz. */
export const lastRun: Record<string, string | null> = {};

/**
 * Runs a job only where nobody else is running it (#194): with Postgres, a transaction-scoped
 * advisory lock named for the job, so several workers (or a worker and an API) never run it
 * at once; without one, it just runs. Returns whether it ran.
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
  let ran = false;
  await sql.begin(async (tx) => {
    const [row] = await tx<{ locked: boolean }[]>`
      select pg_try_advisory_xact_lock(hashtext(${`openrituals:job:${name}`})) as locked`;
    if (!row?.locked) return;
    await job();
    ran = true;
  });
  return ran;
}

/**
 * Starts the scheduled jobs (#194): the GitLab sync refresh, standup reminders, deadline
 * notices, and session and audit cleanup. Each runs one at a time, and only once the database
 * is migrated. Returns a function that stops them.
 */
export function startJobs(deps: JobDeps): () => void {
  const busy = new Set<string>();
  const every = (name: string, ms: number, job: () => Promise<void>) =>
    setInterval(() => {
      if (!deps.isMigrated() || busy.has(name)) return;
      busy.add(name);
      void runExclusive(deps.sql, name, job)
        .then((ran) => {
          if (ran) lastRun[name] = new Date().toISOString();
        })
        .catch((err) => console.warn(`Job ${name} failed:`, String(err)))
        .finally(() => busy.delete(name));
    }, ms);

  const timers: ReturnType<typeof setInterval>[] = [];
  const { sprints, availability, push, sessions, audit, checkMember } = deps;

  if (sprints && deps.syncIntervalMs > 0) {
    lastRun.sync = null;
    timers.push(
      every("sync", deps.syncIntervalMs, async () => {
        const n = await sprints.refreshRecent();
        if (n) console.log(`Background sync refreshed ${n} cached view(s)`);
      }),
    );
  }
  // Standup reminders: each subscription at most once a day.
  if (push && availability) {
    lastRun.reminders = null;
    timers.push(
      every("reminders", 60_000, async () => {
        const n = await remindStandups(availability.store, push, new Date(), checkMember);
        if (n) console.log(`Sent ${n} standup reminder(s)`);
      }),
    );
  }
  // Standup deadlines (#183): each team's once a day.
  if (availability) {
    lastRun.deadlines = null;
    timers.push(
      every("deadlines", 60_000, async () => {
        const n = await noteLateStandups(availability.store, new Date(), push, checkMember);
        if (n) console.log(`Sent ${n} late-standup notification(s)`);
      }),
    );
  }
  if (sessions || audit) {
    lastRun.cleanup = null;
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
  return () => {
    for (const t of timers) clearInterval(t);
  };
}
