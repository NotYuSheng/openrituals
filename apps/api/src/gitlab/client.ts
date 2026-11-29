import type { Session, SessionStore } from "../auth/sessions.js";
import { GitLabError, type GitLabOAuth } from "./oauth.js";

/** Refresh a minute early so a request never starts with a token about to expire. */
const REFRESH_MARGIN_MS = 60_000;

export class SessionExpiredError extends Error {}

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

  async #refresh(session: Session, now: Date): Promise<string> {
    if (!session.refreshToken) throw new SessionExpiredError("No refresh token");
    let tokens: Awaited<ReturnType<GitLabOAuth["refresh"]>>;
    try {
      tokens = await this.oauth.refresh(session.refreshToken, now);
    } catch (err) {
      if (err instanceof GitLabError && err.status >= 400 && err.status < 500) {
        throw new SessionExpiredError("GitLab refused to refresh the token");
      }
      throw err;
    }
    const update = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? session.refreshToken,
      accessExpiresAt: tokens.accessExpiresAt,
    };
    await this.sessions.updateTokens(session.idHash, update);
    Object.assign(session, update);
    return update.accessToken;
  }
}
