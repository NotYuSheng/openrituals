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

/** At most this many merge requests read. */
const MAX = 50;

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

const GitLabReviewer = z.object({
  user: z.object({ id: z.number().int() }),
  // A state this version doesn't know is read as not reviewed yet.
  state: ReviewStateSchema.catch("unreviewed"),
  created_at: z.string().nullable().optional(),
});

/** An ISO time with its offset, or null. */
const isoOrNull = (s: string | null | undefined) =>
  s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;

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
      // GitLab Free: the group's open merge requests with you as a reviewer, as you see them.
      const list = z
        .array(GitLabMr)
        .parse(
          await gitlab.json(
            session,
            `/api/v4/groups/${team.group.id}/merge_requests?state=opened&scope=all&reviewer_id=${me.gitlabUserId}&order_by=updated_at&per_page=${MAX}`,
          ),
        );
      const items = await Promise.all(
        list.map(async (m): Promise<ReviewRequest> => {
          // When you were asked, and where you are: from its reviewers (Free). A failure
          // leaves it as not reviewed yet, with no time.
          const mine = await gitlab
            .json(session, `/api/v4/projects/${m.project_id}/merge_requests/${m.iid}/reviewers`)
            .then((v) => z.array(GitLabReviewer).parse(v))
            .then((rs) => rs.find((r) => r.user.id === me.gitlabUserId) ?? null)
            .catch(() => null);
          const state = mine?.state ?? "unreviewed";
          const ref = m.references.full;
          return {
            ref,
            projectPath: ref.slice(0, ref.lastIndexOf("!")),
            iid: m.iid,
            title: m.title,
            webUrl: m.web_url,
            draft: Boolean(m.draft ?? m.work_in_progress),
            author: { gitlabUserId: m.author.id, username: m.author.username, name: m.author.name },
            requestedAt: isoOrNull(mine?.created_at),
            state,
            waitingOnYou: waitsOnReviewer(state),
            unresolvedThreads: m.blocking_discussions_resolved === false,
            conflicts: Boolean(m.has_conflicts),
            updatedAt: isoOrNull(m.updated_at) ?? new Date(0).toISOString(),
          };
        }),
      );
      return c.json({ items: items.sort(reviewOrder), truncated: list.length >= MAX }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
