import { z } from "zod";

/**
 * GitLab as an OAuth 2.0 provider. The endpoints are the same on gitlab.com and self-managed
 * GitLab (Free and paid): /oauth/authorize, /oauth/token, /oauth/revoke.
 */
export interface GitLabOAuthConfig {
  /** Server-to-server base URL. */
  url: string;
  /** Browser-facing base URL (differs from `url` inside Docker). */
  publicUrl: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  redirectUri: string;
}

const TokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().int().positive().optional(),
  scope: z.string().optional(),
});

export const GitLabUser = z.object({
  id: z.number().int(),
  username: z.string(),
  name: z.string(),
  avatar_url: z.string().nullable().optional(),
  web_url: z.string().optional(),
});
export type GitLabUser = z.infer<typeof GitLabUser>;

export interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: Date | null;
  scopes: string | null;
}

export class GitLabError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class GitLabOAuth {
  constructor(
    readonly config: GitLabOAuthConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  authorizeUrl(state: string, codeChallenge: string): string {
    const u = new URL("/oauth/authorize", this.config.publicUrl);
    u.search = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      scope: this.config.scopes,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }).toString();
    return u.toString();
  }

  exchangeCode(code: string, codeVerifier: string, now = new Date()): Promise<Tokens> {
    return this.#token(
      {
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: this.config.redirectUri,
      },
      now,
    );
  }

  refresh(refreshToken: string, now = new Date()): Promise<Tokens> {
    return this.#token(
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        redirect_uri: this.config.redirectUri,
      },
      now,
    );
  }

  /** Best effort: revoking is a courtesy on sign-out, never a reason to fail it. */
  async revoke(token: string): Promise<void> {
    await this.fetchImpl(new URL("/oauth/revoke", this.config.url), {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }),
    }).catch(() => undefined);
  }

  async currentUser(accessToken: string): Promise<GitLabUser> {
    const res = await this.fetchImpl(new URL("/api/v4/user", this.config.url), {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new GitLabError(`GitLab /user returned ${res.status}`, res.status);
    return GitLabUser.parse(await res.json());
  }

  async #token(params: Record<string, string>, now: Date): Promise<Tokens> {
    const res = await this.fetchImpl(new URL("/oauth/token", this.config.url), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        ...params,
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
      }),
    });
    if (!res.ok) throw new GitLabError(`GitLab token endpoint returned ${res.status}`, res.status);
    const t = TokenResponse.parse(await res.json());
    return {
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? null,
      accessExpiresAt: t.expires_in ? new Date(now.getTime() + t.expires_in * 1000) : null,
      scopes: t.scope ?? null,
    };
  }
}
