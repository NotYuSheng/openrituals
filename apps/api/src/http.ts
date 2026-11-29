import type { ApiError } from "@openrituals/shared";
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
