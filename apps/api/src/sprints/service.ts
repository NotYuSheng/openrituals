import type { Milestone, Sprint, SyncInfo } from "@openrituals/shared";
import type { Session, SessionStore } from "../auth/sessions.js";
import { SessionExpiredError } from "../gitlab/client.js";
import { RateLimitedError } from "../gitlab/graphql.js";
import { GitLabError } from "../gitlab/oauth.js";
import type { GitLabCache } from "./cache.js";
import type { GitLabSprintSource } from "./gitlab-source.js";

export interface SyncOptions {
  /** Data younger than this is served from the cache. */
  freshForMs: number;
  /** "Refresh" clicks within this window are served from the cache, so GitLab isn't hammered. */
  minRefreshGapMs: number;
}

export const DEFAULT_SYNC: SyncOptions = { freshForMs: 5 * 60_000, minRefreshGapMs: 10_000 };

export interface Synced<T> {
  data: T;
  sync: SyncInfo;
}

type Key = ["milestones", string] | ["sprint", string, string];

/**
 * GitLab data for the person, through their own cache. GitLab stays the source of truth:
 * the cache only saves round trips and keeps the last good copy when GitLab is unavailable.
 */
export class SprintService {
  readonly #inflight = new Map<string, Promise<unknown>>();
  /** Last GitLab attempt per person and key, successful or not, for refresh throttling. */
  readonly #lastAttempt = new Map<string, { at: number; error: unknown }>();

  constructor(
    private readonly source: GitLabSprintSource,
    private readonly cache: GitLabCache,
    private readonly sessions: SessionStore,
    private readonly options: SyncOptions = DEFAULT_SYNC,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  milestones(session: Session, group: string, refresh = false): Promise<Synced<Milestone[]>> {
    return this.#cached(session, ["milestones", group], refresh);
  }

  sprint(
    session: Session,
    group: string,
    milestone: string,
    refresh = false,
  ): Promise<Synced<Sprint>> {
    return this.#cached(session, ["sprint", group, milestone], refresh);
  }

  /** The group's backlog (open tickets with no milestone), read fresh for planning. */
  backlog(session: Session, group: string) {
    return this.source.backlog(session, group);
  }

  /** The group's labels and its parents', as GitLab spells them, read fresh. */
  groupLabels(session: Session, group: string) {
    return this.source.groupLabels(session, group);
  }

  /** Tickets closed with nothing saying why, with who closed each, read fresh. */
  unexplainedClosings(
    session: Session,
    group: string,
    where: Parameters<GitLabSprintSource["unexplainedClosings"]>[2],
  ) {
    return this.source.unexplainedClosings(session, group, where);
  }

  /** A person's open tickets across the group, in a sprint or not (#273), read fresh. */
  assigned(session: Session, group: string, username: string) {
    return this.source.assigned(session, group, username);
  }

  /** Tickets by reference (my-team/core#5), read fresh; missing or unreadable ones are left out. */
  workItemsByRef(session: Session, refs: readonly string[]) {
    return this.source.workItemsByRef(session, refs);
  }

  /**
   * The sprint straight from GitLab, bypassing the cache and its refresh throttle, and stored
   * for later views. For planning, which must not work from (or write over) an old copy.
   */
  async sprintFresh(session: Session, group: string, milestone: string): Promise<Synced<Sprint>> {
    const { data, fetchedAt } = await this.#fetchAndStore<Sprint>(session, [
      "sprint",
      group,
      milestone,
    ]);
    return { data, sync: { syncedAt: fetchedAt.toISOString(), stale: false, warning: null } };
  }

  /**
   * The milestones straight from GitLab, bypassing the cache and its refresh throttle, and
   * stored: after creating one (#175), so it shows at once.
   */
  async milestonesFresh(session: Session, group: string): Promise<Synced<Milestone[]>> {
    const { data, fetchedAt } = await this.#fetchAndStore<Milestone[]>(session, [
      "milestones",
      group,
    ]);
    return { data, sync: { syncedAt: fetchedAt.toISOString(), stale: false, warning: null } };
  }

  /** Issues' start dates by ref (#355); a ref left out couldn't be read. */
  startDates(session: Session, refs: readonly string[]) {
    return this.source.startDates(session, refs);
  }

  /** Writes a ticket's milestone, assignees or dates (needs the api scope). */
  updateWorkItem(...args: Parameters<GitLabSprintSource["updateWorkItem"]>) {
    return this.source.updateWorkItem(...args);
  }

  /** Adds and takes off an issue's labels (#335). */
  changeLabels(...args: Parameters<GitLabSprintSource["changeLabels"]>) {
    return this.source.changeLabels(...args);
  }

  /** Writes a milestone's description (needs the api scope). */
  setMilestoneDescription(...args: Parameters<GitLabSprintSource["setMilestoneDescription"]>) {
    return this.source.setMilestoneDescription(...args);
  }

  /** Drop the person's cache. Nothing is lost: the next view re-fetches from GitLab. */
  dropCache(session: Session): Promise<number> {
    return this.cache.drop(session.gitlabUserId);
  }

  /**
   * Background refresh: re-fetch what people viewed in the last day once it goes stale, using
   * each person's own most recent session. Returns how many keys were refreshed.
   */
  async refreshRecent(): Promise<number> {
    if (this.#refreshing) return 0; // previous run still going
    this.#refreshing = true;
    try {
      return await this.#refreshRecent();
    } finally {
      this.#refreshing = false;
    }
  }

  #refreshing = false;

  async #refreshRecent(): Promise<number> {
    const now = this.clock();
    const keys = await this.cache.recentlyViewed(
      new Date(now.getTime() - 24 * 3_600_000),
      new Date(now.getTime() - this.options.freshForMs),
    );
    let refreshed = 0;
    for (const { gitlabUserId, key } of keys) {
      const session = await this.sessions.latestForUser(gitlabUserId, now);
      if (!session) continue;
      try {
        await this.#fetchAndStore(session, JSON.parse(key) as Key);
        refreshed++;
      } catch (err) {
        if (err instanceof RateLimitedError) break; // back off until the next run
        console.warn(`Background refresh of ${key} for user ${gitlabUserId} failed:`, String(err));
      }
    }
    return refreshed;
  }

  async #cached<T>(session: Session, key: Key, refresh: boolean): Promise<Synced<T>> {
    const id = JSON.stringify(key);
    const now = this.clock();
    const entry = await this.cache.get<T>(session.gitlabUserId, id).catch(() => null);
    const age = entry ? now.getTime() - entry.fetchedAt.getTime() : Number.POSITIVE_INFINITY;
    const fresh = refresh ? age < this.options.minRefreshGapMs : age < this.options.freshForMs;
    const attemptId = `${session.gitlabUserId}:${id}`;
    const last = this.#lastAttempt.get(attemptId);
    const recentFailure =
      last?.error !== undefined && now.getTime() - last.at < this.options.minRefreshGapMs;

    // GitLab just failed for this view: don't ask again within the refresh gap.
    if (recentFailure) {
      if (entry) {
        void this.cache.markViewed(session.gitlabUserId, id, now).catch(() => undefined);
        return {
          data: entry.payload,
          sync: {
            syncedAt: entry.fetchedAt.toISOString(),
            stale: true,
            warning: describe(last.error),
          },
        };
      }
      throw last.error;
    }

    if (entry && fresh) {
      void this.cache.markViewed(session.gitlabUserId, id, now).catch(() => undefined);
      return {
        data: entry.payload,
        sync: { syncedAt: entry.fetchedAt.toISOString(), stale: false, warning: null },
      };
    }

    try {
      const { data, fetchedAt } = await this.#fetchAndStore<T>(session, key);
      this.#lastAttempt.set(attemptId, { at: now.getTime(), error: undefined });
      // Only people viewing data count as "viewed"; background refreshes don't, so an
      // abandoned view stops being refreshed after a day.
      void this.cache.markViewed(session.gitlabUserId, id, now).catch(() => undefined);
      return { data, sync: { syncedAt: fetchedAt.toISOString(), stale: false, warning: null } };
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) {
        this.#lastAttempt.set(attemptId, { at: now.getTime(), error: err });
      }
      // Serve the last good copy when GitLab is busy or down; never when the session is gone.
      if (entry && !(err instanceof SessionExpiredError) && isTransient(err)) {
        void this.cache.markViewed(session.gitlabUserId, id, now).catch(() => undefined);
        return {
          data: entry.payload,
          sync: { syncedAt: entry.fetchedAt.toISOString(), stale: true, warning: describe(err) },
        };
      }
      throw err;
    }
  }

  /** One GitLab fetch per person and key at a time; concurrent callers share it. */
  #fetchAndStore<T>(session: Session, key: Key): Promise<{ data: T; fetchedAt: Date }> {
    const id = JSON.stringify(key);
    const flight = `${session.gitlabUserId}:${id}`;
    const existing = this.#inflight.get(flight);
    if (existing) return existing as Promise<{ data: T; fetchedAt: Date }>;

    const run = (async () => {
      const data = (
        key[0] === "milestones"
          ? await this.source.milestones(session, key[1])
          : await this.source.sprint(session, key[1], key[2])
      ) as T;
      const fetchedAt = this.clock();
      // GitLab answered: a cache write failure must not turn that into an error.
      await this.cache
        .put(session.gitlabUserId, id, data, fetchedAt)
        .catch((err) => console.warn(`Could not cache ${id}:`, String(err)));
      return { data, fetchedAt };
    })().finally(() => this.#inflight.delete(flight));
    this.#inflight.set(flight, run);
    return run;
  }
}

/** Errors where an older copy is better than nothing. */
function isTransient(err: unknown): boolean {
  if (err instanceof RateLimitedError) return true;
  if (err instanceof GitLabError) return err.status >= 500;
  return true; // network errors, timeouts
}

export function describe(err: unknown): string {
  if (err instanceof RateLimitedError) {
    return err.retryAfterSeconds
      ? `GitLab rate limit reached; retry in ${err.retryAfterSeconds} s`
      : "GitLab rate limit reached; retry shortly";
  }
  if (err instanceof GitLabError) return `GitLab returned ${err.status}`;
  return "GitLab could not be reached";
}
