import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ReviewRequest,
  ReviewRequestsSchema,
  ReviewStateSchema,
  reviewOrder,
  waitsOnReviewer,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { GitLabClient } from "../gitlab/client.js";
import { json, unauthenticated } from "../http.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "./routes.js";

const mineRoute = createRoute({
  method: "get",
  path: "/api/v1/reviews/mine",
  tags: ["team"],
  summary:
    "Merge requests waiting for your review (#516): the open ones in the team's group where you're a reviewer, with when you were asked and where you are with each",
  request: { query: z.object({ group: groupParam }) },
  responses: { 200: json(ReviewRequestsSchema, "Your review requests"), ...errors },
});

/** At most this many merge requests read: the oldest first, so the longest asked aren't cut. */
const MAX = 50;

/** GitLab calls at once for one list (#517 review), as for references. */
const IN_FLIGHT = 4;

/** Notes read back for the last time a review was asked for. */
const NOTES = 100;

const GitLabMr = z.object({
  project_id: z.number().int(),
  iid: z.number().int(),
  title: z.string(),
  web_url: z.string(),
  references: z.object({ full: z.string() }),
  draft: z.boolean().optional(),
  work_in_progress: z.boolean().optional(),
  author: z.object({ id: z.number().int(), username: z.string(), name: z.string() }),
  has_conflicts: z.boolean().optional(),
  blocking_discussions_resolved: z.boolean().optional(),
  updated_at: z.string(),
});

const GitLabNote = z.object({
  system: z.boolean(),
  body: z.string(),
  created_at: z.string(),
});

const GitLabReviewer = z.object({
  user: z.object({ id: z.number().int() }),
  // A state this version doesn't know is read as not reviewed yet.
  state: ReviewStateSchema.catch("unreviewed"),
  created_at: z.string().nullable().optional(),
});

/** An ISO time with its offset, or null. */
const isoOrNull = (s: string | null | undefined) =>
  s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;

/** Runs f over items, at most `limit` at once, keeping their order. */
async function inTurn<T, R>(items: readonly T[], limit: number, f: (t: T) => Promise<R>) {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await f(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * When someone's review was last asked for, from the merge request's system notes ("requested
 * review from @sam", #517 review): asking again keeps the reviewer's created_at, so that alone
 * would say the first time. Null when no such note is among the latest read.
 */
export function lastAsked(
  notes: readonly { system: boolean; body: string; created_at: string }[],
  username: string,
): string | null {
  const who = new RegExp(`@${username.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.-])`, "i");
  const asked = notes
    .filter((n) => n.system && n.body.startsWith("requested review from") && who.test(n.body))
    .map((n) => n.created_at)
    .sort();
  return asked.at(-1) ?? null;
}

/** The routes for review requests (#516). */
export function registerReviewRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; gitlab: GitLabClient | null },
) {
  app.openapi(mineRoute, async (c) => {
    const session = c.get("session");
    const { availability, gitlab } = deps;
    if (!session || !availability || !gitlab) return c.json(unauthenticated, 401);
    try {
      const { team, me } = await availability.directory.team(session, c.req.valid("query").group);
      // GitLab Free: the group's open merge requests with you as a reviewer, as you see them;
      // oldest first, and one more than kept, to know there were more.
      const read = z
        .array(GitLabMr)
        .parse(
          await gitlab.json(
            session,
            `/api/v4/groups/${team.group.id}/merge_requests?state=opened&scope=all&reviewer_id=${me.gitlabUserId}&order_by=created_at&sort=asc&per_page=${MAX + 1}`,
          ),
        );
      const list = read.slice(0, MAX);
      // A failed call fails the list (#517 review): Today leaves the card out rather than show
      // states it made up.
      const items = await inTurn(list, IN_FLIGHT, async (m): Promise<ReviewRequest> => {
        const mr = `/api/v4/projects/${m.project_id}/merge_requests/${m.iid}`;
        // Where you are with it, and when you were first asked: its reviewers (Free).
        const reviewers = z
          .array(GitLabReviewer)
          .parse(await gitlab.json(session, `${mr}/reviewers`));
        const mine = reviewers.find((r) => r.user.id === me.gitlabUserId) ?? null;
        const state = mine?.state ?? "unreviewed";
        // Waiting on you: asked again since? Its notes say when (one call more, only then).
        const again = waitsOnReviewer(state)
          ? lastAsked(
              z
                .array(GitLabNote)
                .parse(
                  await gitlab.json(
                    session,
                    `${mr}/notes?sort=desc&order_by=created_at&per_page=${NOTES}`,
                  ),
                ),
              me.username,
            )
          : null;
        const ref = m.references.full;
        const bang = ref.lastIndexOf("!");
        return {
          ref,
          projectPath: bang > 0 ? ref.slice(0, bang) : ref,
          iid: m.iid,
          title: m.title,
          webUrl: m.web_url,
          draft: Boolean(m.draft ?? m.work_in_progress),
          author: { gitlabUserId: m.author.id, username: m.author.username, name: m.author.name },
          requestedAt: isoOrNull(again) ?? isoOrNull(mine?.created_at),
          state,
          waitingOnYou: waitsOnReviewer(state),
          unresolvedThreads: m.blocking_discussions_resolved === false,
          conflicts: Boolean(m.has_conflicts),
          updatedAt: isoOrNull(m.updated_at) ?? new Date(0).toISOString(),
        };
      });
      return c.json({ items: items.sort(reviewOrder), truncated: read.length > MAX }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
