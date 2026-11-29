import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { ErrorSchema, MilestonesResponseSchema, SprintResponseSchema } from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { gitlabFailure, json, unauthenticated } from "../http.js";
import type { SprintService } from "./service.js";

const errors = {
  401: json(ErrorSchema, "Not signed in, or the GitLab session has expired"),
  403: json(ErrorSchema, "GitLab refused access with your token"),
  404: json(ErrorSchema, "Group or milestone not found, or not visible to you"),
  429: json(ErrorSchema, "GitLab rate limit reached and nothing cached yet"),
  502: json(
    ErrorSchema,
    "GitLab could not be reached or returned an error, and nothing cached yet",
  ),
};

const refresh = z
  .enum(["true", "false"])
  .optional()
  .meta({ description: "Fetch from GitLab now instead of using fresh cached data" });

const groupParam = z.string().min(1).meta({ description: "Group full path", example: "my-team" });

const milestonesRoute = createRoute({
  method: "get",
  path: "/api/v1/milestones",
  tags: ["sprints"],
  summary: "Milestones in a group (and its parent groups), newest due date first",
  request: { query: z.object({ group: groupParam, refresh }) },
  responses: { 200: json(MilestonesResponseSchema, "Milestones"), ...errors },
});

const sprintRoute = createRoute({
  method: "get",
  path: "/api/v1/sprint",
  tags: ["sprints"],
  summary: "Every ticket in a milestone across the group, with dates, people, labels and time",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).meta({
        description: "Milestone global ID (preferred) or title",
        example: "gid://gitlab/Milestone/1",
      }),
      refresh,
    }),
  },
  responses: { 200: json(SprintResponseSchema, "The sprint"), ...errors },
});

const dropCacheRoute = createRoute({
  method: "delete",
  path: "/api/v1/cache",
  tags: ["sprints"],
  summary: "Drop your cached GitLab data; it is re-fetched on the next view",
  responses: {
    200: json(z.object({ dropped: z.number().int() }).meta({ id: "CacheDropped" }), "Dropped"),
    401: errors[401],
    503: json(ErrorSchema, "The database is unavailable"),
  },
});

export function registerSprintRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  sprints: SprintService | null,
) {
  app.openapi(milestonesRoute, async (c) => {
    const session = c.get("session");
    if (!session || !sprints) return c.json(unauthenticated, 401);
    const { group, refresh: r } = c.req.valid("query");
    try {
      const { data, sync } = await sprints.milestones(session, group, r === "true");
      return c.json({ group, milestones: data, sync }, 200);
    } catch (err) {
      const f = gitlabFailure(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(sprintRoute, async (c) => {
    const session = c.get("session");
    if (!session || !sprints) return c.json(unauthenticated, 401);
    const { group, milestone, refresh: r } = c.req.valid("query");
    try {
      const { data, sync } = await sprints.sprint(session, group, milestone, r === "true");
      return c.json({ sprint: data, sync }, 200);
    } catch (err) {
      const f = gitlabFailure(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(dropCacheRoute, async (c) => {
    const session = c.get("session");
    if (!session || !sprints) return c.json(unauthenticated, 401);
    try {
      return c.json({ dropped: await sprints.dropCache(session) }, 200);
    } catch (err) {
      console.error("Dropping the cache failed", err);
      return c.json(
        {
          error: "database_unavailable",
          message: "The database is unavailable; try again shortly",
        },
        503,
      );
    }
  });
}
