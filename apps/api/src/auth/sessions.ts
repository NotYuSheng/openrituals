import type { TokenScope } from "@openrituals/shared";
import type { Sql } from "postgres";

/** What a session knows about the signed-in person and their GitLab tokens (decrypted). */
export interface Session {
  idHash: string;
  gitlabUserId: number;
  username: string;
  name: string;
  avatarUrl: string | null;
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: Date | null;
  scopes: string;
  expiresAt: Date;
  lastSeenAt: Date;
  /**
   * Set when the request came with an API token (#30) rather than a browser sign-in: what the
   * token may do. Writes that reach people or GitLab need write:direct.
   */
  via?: { kind: "token" | "gitlab_pat"; scopes: TokenScope[]; id?: string; name: string };
}

export interface SessionStore {
  create(session: Session): Promise<void>;
  get(idHash: string, now?: Date): Promise<Session | null>;
  updateTokens(
    idHash: string,
    tokens: Pick<Session, "accessToken" | "refreshToken" | "accessExpiresAt">,
  ): Promise<void>;
  touch(idHash: string, now?: Date): Promise<void>;
  delete(idHash: string): Promise<void>;
  deleteExpired(now?: Date): Promise<number>;
  /** The person's most recently used live session, for background work on their behalf. */
  latestForUser(gitlabUserId: number, now?: Date): Promise<Session | null>;
}

/** Encrypt/decrypt hooks so the store never sees plaintext tokens at rest. */
export interface TokenCodec {
  seal(value: string): string;
  open(value: string): string | null;
}

interface Row {
  id_hash: string;
  gitlab_user_id: string;
  username: string;
  name: string;
  avatar_url: string | null;
  access_token_enc: string;
  refresh_token_enc: string | null;
  access_expires_at: Date | null;
  scopes: string;
  expires_at: Date;
  last_seen_at: Date;
}

export class PgSessionStore implements SessionStore {
  constructor(
    private readonly sql: Sql,
    private readonly codec: TokenCodec,
  ) {}

  async create(s: Session): Promise<void> {
    await this.sql`
      insert into sessions (id_hash, gitlab_user_id, username, name, avatar_url,
        access_token_enc, refresh_token_enc, access_expires_at, scopes, expires_at, last_seen_at)
      values (${s.idHash}, ${s.gitlabUserId}, ${s.username}, ${s.name}, ${s.avatarUrl},
        ${this.codec.seal(s.accessToken)}, ${s.refreshToken ? this.codec.seal(s.refreshToken) : null},
        ${s.accessExpiresAt}, ${s.scopes}, ${s.expiresAt}, ${s.lastSeenAt})`;
  }

  async get(idHash: string, now = new Date()): Promise<Session | null> {
    const [row] = await this.sql<Row[]>`
      select * from sessions where id_hash = ${idHash} and expires_at > ${now}`;
    if (!row) return null;
    const accessToken = this.codec.open(row.access_token_enc);
    if (accessToken === null) return null; // sealed with a different SESSION_SECRET
    const refreshToken = row.refresh_token_enc ? this.codec.open(row.refresh_token_enc) : null;
    if (row.refresh_token_enc && refreshToken === null) return null; // corrupt: end the session now
    return {
      idHash: row.id_hash,
      gitlabUserId: Number(row.gitlab_user_id),
      username: row.username,
      name: row.name,
      avatarUrl: row.avatar_url,
      accessToken,
      refreshToken,
      accessExpiresAt: row.access_expires_at,
      scopes: row.scopes,
      expiresAt: row.expires_at,
      lastSeenAt: row.last_seen_at,
    };
  }

  async updateTokens(
    idHash: string,
    t: Pick<Session, "accessToken" | "refreshToken" | "accessExpiresAt">,
  ): Promise<void> {
    await this.sql`
      update sessions set
        access_token_enc = ${this.codec.seal(t.accessToken)},
        refresh_token_enc = ${t.refreshToken ? this.codec.seal(t.refreshToken) : null},
        access_expires_at = ${t.accessExpiresAt}
      where id_hash = ${idHash}`;
  }

  async touch(idHash: string, now = new Date()): Promise<void> {
    await this.sql`update sessions set last_seen_at = ${now} where id_hash = ${idHash}`;
  }

  async latestForUser(gitlabUserId: number, now = new Date()): Promise<Session | null> {
    const [row] = await this.sql<{ id_hash: string }[]>`
      select id_hash from sessions
      where gitlab_user_id = ${gitlabUserId} and expires_at > ${now}
      order by last_seen_at desc limit 1`;
    return row ? this.get(row.id_hash, now) : null;
  }

  async delete(idHash: string): Promise<void> {
    await this.sql`delete from sessions where id_hash = ${idHash}`;
  }

  async deleteExpired(now = new Date()): Promise<number> {
    const res = await this.sql`delete from sessions where expires_at <= ${now}`;
    return res.count;
  }
}

/** In-memory store for tests and for running without a database. */
export class MemorySessionStore implements SessionStore {
  readonly sessions = new Map<string, Session>();

  async create(s: Session) {
    this.sessions.set(s.idHash, { ...s });
  }
  async get(idHash: string, now = new Date()) {
    const s = this.sessions.get(idHash);
    return s && s.expiresAt > now ? { ...s } : null;
  }
  async updateTokens(
    idHash: string,
    t: Pick<Session, "accessToken" | "refreshToken" | "accessExpiresAt">,
  ) {
    const s = this.sessions.get(idHash);
    if (s) Object.assign(s, t);
  }
  async touch(idHash: string, now = new Date()) {
    const s = this.sessions.get(idHash);
    if (s) s.lastSeenAt = now;
  }
  async delete(idHash: string) {
    this.sessions.delete(idHash);
  }
  async latestForUser(gitlabUserId: number, now = new Date()) {
    const live = [...this.sessions.values()]
      .filter((s) => s.gitlabUserId === gitlabUserId && s.expiresAt > now)
      .sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
    return live[0] ? { ...live[0] } : null;
  }
  async deleteExpired(now = new Date()) {
    let n = 0;
    for (const [k, s] of this.sessions) if (s.expiresAt <= now && this.sessions.delete(k)) n++;
    return n;
  }
}
