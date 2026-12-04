import { type ApiError, scopesCanWrite } from "@openrituals/shared";
import type { Session } from "./auth/sessions.js";
import { SessionExpiredError } from "./gitlab/client.js";
import { RateLimitedError } from "./gitlab/graphql.js";
import { GitLabError } from "./gitlab/oauth.js";
import { describe } from "./sprints/service.js";

/** OpenAPI response entry with a JSON body. */
export const json = <T>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

export const unauthenticated: ApiError = {
  error: "unauthenticated",
  message: "Sign in with GitLab first",
};

/** Maps a failed GitLab call to the documented error responses. */
export function gitlabFailure(err: unknown): {
  status: 401 | 403 | 404 | 429 | 502;
  body: ApiError;
} {
  if (err instanceof SessionExpiredError) {
    return {
      status: 401,
      body: { error: "unauthenticated", message: "Your GitLab session expired; sign in again" },
    };
  }
  if (err instanceof RateLimitedError)
    return { status: 429, body: { error: "rate_limited", message: describe(err) } };
  if (err instanceof GitLabError && err.status === 404) {
    return { status: 404, body: { error: "not_found", message: err.message } };
  }
  if (err instanceof GitLabError && err.status === 403) {
    return {
      status: 403,
      body: { error: "forbidden", message: "GitLab refused access with your token (403)" },
    };
  }
  if (err instanceof GitLabError && err.status >= 400 && err.status < 500) {
    // GitLab is up but rejected the request: not an outage.
    return { status: 502, body: { error: "gitlab_error", message: err.message } };
  }
  console.error("GitLab request failed", err);
  return { status: 502, body: { error: "gitlab_unavailable", message: describe(err) } };
}

/**
 * Whether a request may write to GitLab or chat as the person: their GitLab sign-in has the
 * `api` scope, and an API token (#30) has write:direct (until drafts arrive, #31).
 */
export function canWrite(session: Session): boolean {
  return (
    scopesCanWrite(session.scopes) && (!session.via || session.via.scopes.includes("write:direct"))
  );
}

/** Why canWrite is false, in words for the person or agent. */
export function whyCantWrite(session: Session): string {
  if (session.via && !session.via.scopes.includes("write:direct")) {
    return session.via.kind === "gitlab_pat"
      ? "A GitLab token can't write to GitLab or chat through OpenRituals; use an OpenRituals token with write:direct"
      : "This token can't write to GitLab or chat directly: it needs the write:direct scope";
  }
  return "Your GitLab sign-in can only read; OpenRituals needs the api scope";
}

/**
 * Refuses API tokens (#30) on what only a browser sign-in may do: managing tokens, signing out,
 * making calendar feeds or push subscriptions. Each is a credential or acts on the browser's
 * own session, so a token could otherwise outlive its revocation or sign its owner out.
 */
export function browserOnly(session: Session): ApiError | null {
  return session.via
    ? { error: "browser_only", message: "Do this from a signed-in browser, not with a token" }
    : null;
}
