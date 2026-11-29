import type { Session, SessionStore } from "../auth/sessions.js";
import { GitLabError, type GitLabOAuth } from "./oauth.js";

/** Refresh a minute early so a request never starts with a token about to expire. */
const REFRESH_MARGIN_MS = 60_000;

export class SessionExpiredError extends Error {}

type TokenSet = Pick<Session, "accessToken" | "refreshToken" | "accessExpiresAt">;

/**
 * Calls the GitLab API as the signed-in person, refreshing their access token when needed.
 * There is deliberately no service token: OpenRituals only ever sees what the person can see.
 */
export class GitLabClient {
  constructor(
    private readonly oauth: GitLabOAuth,
    private readonly sessions: SessionStore,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async fetch(
    session: Session,
    path: string,
    init: RequestInit = {},
    now = new Date(),
  ): Promise<Response> {
    let token = await this.#freshToken(session, now);
    let res = await this.#call(token, path, init);
    if (res.status === 401 && session.refreshToken) {
      // Revoked or expired early: try one refresh, then give up.
      token = await this.#refresh(session, now);
      res = await this.#call(token, path, init);
    }
    if (res.status === 401) throw new SessionExpiredError("GitLab rejected the session's token");
    return res;
  }

  async json<T>(session: Session, path: string, now = new Date()): Promise<T> {
    const res = await this.fetch(session, path, {}, now);
    if (!res.ok) throw new GitLabError(`GitLab ${path} returned ${res.status}`, res.status);
    return (await res.json()) as T;
  }

  #call(token: string, path: string, init: RequestInit) {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    return this.fetchImpl(new URL(path, this.oauth.config.url), { ...init, headers });
  }

  async #freshToken(session: Session, now: Date): Promise<string> {
    const expires = session.accessExpiresAt?.getTime();
    if (
      expires !== undefined &&
      expires - REFRESH_MARGIN_MS <= now.getTime() &&
      session.refreshToken
    ) {
      return this.#refresh(session, now);
    }
    return session.accessToken;
  }

  /**
   * One refresh per session at a time. GitLab rotates refresh tokens, so two parallel
   * refreshes with the same token would make the second fail and sign the person out.
   * Across API replicas, a failed refresh re-reads the session: if another replica already
   * rotated the tokens, those are used instead.
   */
  #refresh(session: Session, now: Date): Promise<string> {
    const pending = this.#inflight.get(session.idHash);
    if (pending) return pending.then((t) => this.#adopt(session, t));
    const run = this.#doRefresh(session, now).finally(() => this.#inflight.delete(session.idHash));
    this.#inflight.set(session.idHash, run);
    return run.then((t) => this.#adopt(session, t));
  }

  readonly #inflight = new Map<string, Promise<TokenSet>>();

  #adopt(session: Session, t: TokenSet): string {
    Object.assign(session, t);
    return t.accessToken;
  }

  async #doRefresh(session: Session, now: Date): Promise<TokenSet> {
    if (!session.refreshToken) throw new SessionExpiredError("No refresh token");
    const used = session.refreshToken;
    try {
      const tokens = await this.oauth.refresh(used, now);
      const update: TokenSet = {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken ?? used,
        accessExpiresAt: tokens.accessExpiresAt,
      };
      await this.sessions.updateTokens(session.idHash, update);
      return update;
    } catch (err) {
      if (err instanceof GitLabError && err.status >= 400 && err.status < 500) {
        const latest = await this.sessions.get(session.idHash);
        if (latest?.refreshToken && latest.refreshToken !== used) {
          // Someone else (another replica) refreshed first; their tokens are valid.
          return {
            accessToken: latest.accessToken,
            refreshToken: latest.refreshToken,
            accessExpiresAt: latest.accessExpiresAt,
          };
        }
        throw new SessionExpiredError("GitLab refused to refresh the token");
      }
      throw err;
    }
  }
}
