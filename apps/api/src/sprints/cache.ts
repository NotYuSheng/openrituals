import type { Sql } from "postgres";

export interface CacheEntry<T> {
  payload: T;
  fetchedAt: Date;
}

/** What to refresh in the background: a person's recently viewed key. */
export interface RecentKey {
  gitlabUserId: number;
  key: string;
}

/**
 * Per-person cache of GitLab data. Rows are keyed by the GitLab user, because two people can
 * see different issues in the same milestone. Everything in it can be re-fetched, so dropping
 * it loses nothing.
 */
export interface GitLabCache {
  get<T>(gitlabUserId: number, key: string): Promise<CacheEntry<T> | null>;
  put<T>(gitlabUserId: number, key: string, payload: T, fetchedAt: Date): Promise<void>;
  markViewed(gitlabUserId: number, key: string, at?: Date): Promise<void>;
  /** Keys people viewed since `since` whose data is older than `olderThan`. */
  recentlyViewed(since: Date, olderThan: Date): Promise<RecentKey[]>;
  /** Drop one person's cache, or everyone's when no user is given. Returns rows removed. */
  drop(gitlabUserId?: number): Promise<number>;
}

export class PgGitLabCache implements GitLabCache {
  constructor(private readonly sql: Sql) {}

  async get<T>(gitlabUserId: number, key: string): Promise<CacheEntry<T> | null> {
    const [row] = await this.sql<{ payload: T; fetched_at: Date }[]>`
      select payload, fetched_at from gitlab_cache
      where gitlab_user_id = ${gitlabUserId} and key = ${key}`;
    return row ? { payload: row.payload, fetchedAt: row.fetched_at } : null;
  }

  async put<T>(gitlabUserId: number, key: string, payload: T, fetchedAt: Date): Promise<void> {
    await this.sql`
      insert into gitlab_cache (gitlab_user_id, key, payload, fetched_at)
      values (${gitlabUserId}, ${key}, ${this.sql.json(payload as never)}, ${fetchedAt})
      on conflict (gitlab_user_id, key)
      do update set payload = excluded.payload, fetched_at = excluded.fetched_at`;
  }

  async markViewed(gitlabUserId: number, key: string, at = new Date()): Promise<void> {
    await this.sql`
      update gitlab_cache set viewed_at = ${at}
      where gitlab_user_id = ${gitlabUserId} and key = ${key}`;
  }

  async recentlyViewed(since: Date, olderThan: Date): Promise<RecentKey[]> {
    const rows = await this.sql<{ gitlab_user_id: string; key: string }[]>`
      select gitlab_user_id, key from gitlab_cache
      where viewed_at >= ${since} and fetched_at < ${olderThan}
      order by viewed_at desc limit 200`;
    return rows.map((r) => ({ gitlabUserId: Number(r.gitlab_user_id), key: r.key }));
  }

  async drop(gitlabUserId?: number): Promise<number> {
    const res =
      gitlabUserId === undefined
        ? await this.sql`delete from gitlab_cache`
        : await this.sql`delete from gitlab_cache where gitlab_user_id = ${gitlabUserId}`;
    return res.count;
  }
}

export class MemoryGitLabCache implements GitLabCache {
  readonly rows = new Map<
    string,
    CacheEntry<unknown> & { viewedAt: Date; userId: number; key: string }
  >();

  async get<T>(gitlabUserId: number, key: string) {
    const r = this.rows.get(`${gitlabUserId}:${key}`);
    return r ? { payload: structuredClone(r.payload) as T, fetchedAt: r.fetchedAt } : null;
  }
  async put<T>(gitlabUserId: number, key: string, payload: T, fetchedAt: Date) {
    const id = `${gitlabUserId}:${key}`;
    const viewedAt = this.rows.get(id)?.viewedAt ?? new Date();
    this.rows.set(id, {
      payload: structuredClone(payload),
      fetchedAt,
      viewedAt,
      userId: gitlabUserId,
      key,
    });
  }
  async markViewed(gitlabUserId: number, key: string, at = new Date()) {
    const r = this.rows.get(`${gitlabUserId}:${key}`);
    if (r) r.viewedAt = at;
  }
  async recentlyViewed(since: Date, olderThan: Date) {
    return [...this.rows.values()]
      .filter((r) => r.viewedAt >= since && r.fetchedAt < olderThan)
      .map((r) => ({ gitlabUserId: r.userId, key: r.key }));
  }
  async drop(gitlabUserId?: number) {
    let n = 0;
    for (const [id, r] of this.rows) {
      if (gitlabUserId === undefined || r.userId === gitlabUserId) {
        this.rows.delete(id);
        n++;
      }
    }
    return n;
  }
}
