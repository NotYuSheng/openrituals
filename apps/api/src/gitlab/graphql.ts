import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "./client.js";
import { GitLabError } from "./oauth.js";

/** GitLab asked us to slow down (HTTP 429). */
export class RateLimitedError extends GitLabError {
  constructor(readonly retryAfterSeconds: number | null) {
    super("GitLab rate limit reached", 429);
  }
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: { message: string }[];
}

/** Runs a GraphQL query as the person. GraphQL errors and HTTP failures become GitLabError. */
export async function graphql<T>(
  client: GitLabClient,
  session: Session,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const res = await client.fetch(session, "/api/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status === 429) {
    const retry = Number(res.headers.get("retry-after"));
    throw new RateLimitedError(Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  if (!res.ok) throw new GitLabError(`GitLab GraphQL returned ${res.status}`, res.status);
  const body = (await res.json()) as GraphQLResponse<T>;
  if (body.errors?.length) {
    throw new GitLabError(
      `GitLab GraphQL error: ${body.errors.map((e) => e.message).join("; ")}`,
      502,
    );
  }
  if (!body.data) throw new GitLabError("GitLab GraphQL returned no data", 502);
  return body.data;
}
