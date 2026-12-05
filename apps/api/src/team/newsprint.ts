import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { DraftSchema, type Milestone, MilestoneSchema, NewSprintSchema } from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { GitLabClient } from "../gitlab/client.js";
import { canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { agentRefusal } from "./drafts.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "./routes.js";

/**
 * Creating a sprint (#175): a milestone in the team's GitLab group, made as the person, so
 * GitLab's own permissions decide. An agent's request is drafted for its person first.
 */
const createRoute_ = createRoute({
  method: "post",
  path: "/api/v1/milestones",
  tags: ["sprints"],
  summary:
    "Create a sprint: a milestone in the team's GitLab group, as you (#175); from an API token it's drafted for approval unless the team lets agents create sprints at once",
  request: {
    query: z.object({ group: groupParam }),
    body: { required: true, content: { "application/json": { schema: NewSprintSchema } } },
  },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    201: json(z.object({ milestone: MilestoneSchema }), "Created in GitLab"),
    ...errors,
  },
});

/** GitLab's reason, in plain words: `{"message":{"title":["has already been taken"]}}` and kin. */
export function gitlabReason(body: unknown): string | null {
  const m =
    (body as { message?: unknown; error?: unknown } | null)?.message ??
    (body as { error?: unknown } | null)?.error;
  if (typeof m === "string") return m;
  if (m && typeof m === "object") {
    return Object.entries(m as Record<string, unknown>)
      .map(([k, v]) => `${k.replaceAll("_", " ")} ${Array.isArray(v) ? v.join(", ") : String(v)}`)
      .join("; ");
  }
  return null;
}

export function registerNewSprintRoute(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: {
    availability: AvailabilityDeps | null;
    sprints: SprintService | null;
    gitlab: GitLabClient | null;
  },
) {
  app.openapi(createRoute_, async (c) => {
    const session = c.get("session");
    const { availability, sprints, gitlab } = deps;
    if (!session || !availability || !sprints || !gitlab) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team } = await availability.directory.team(session, group, { fresh: true });
      // A token the team wants drafted (or kept out) never writes here, however it arrived.
      const refused = await agentRefusal(availability, session, team, "gitlab_milestone");
      if (refused) return c.json(refused, 403);
      if (!canWrite(session)) {
        return c.json({ error: "forbidden", message: whyCantWrite(session) }, 403);
      }
      const res = await gitlab.fetch(session, `/api/v4/groups/${team.group.id}/milestones`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: body.title,
          description: body.description,
          start_date: body.startDate,
          due_date: body.dueDate,
        }),
      });
      const answer = (await res.json().catch(() => null)) as {
        id?: number;
        web_url?: string;
      } | null;
      if (!res.ok) {
        const why = gitlabReason(answer);
        // An outage or a rate limit isn't the request's fault: said as such, so an approved
        // draft that meets one can be tried again.
        if (res.status === 429 || res.status >= 500) {
          return c.json(
            {
              error: res.status === 429 ? "rate_limited" : "gitlab_unavailable",
              message: `GitLab answered ${res.status}; try again shortly`,
            },
            res.status === 429 ? 429 : 502,
          );
        }
        if (res.status === 403) {
          return c.json(
            {
              error: "forbidden",
              message: `GitLab didn't let you create sprints in ${team.group.path}: it takes the Reporter role or higher there`,
            },
            403,
          );
        }
        return c.json(
          {
            error: "invalid_request",
            message: `GitLab didn't create the sprint${why ? `: ${why}` : ` (${res.status})`}`,
          },
          400,
        );
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `created sprint ${body.title} (${body.startDate} – ${body.dueDate})`);
      // GitLab has it: what follows only helps it show, and never reads as a failure.
      const id = `gid://gitlab/Milestone/${answer?.id ?? 0}`;
      const asMade = {
        id,
        title: body.title,
        state: "active" as const,
        startDate: body.startDate,
        dueDate: body.dueDate,
        webUrl: answer?.web_url ?? null,
      };
      let listed: Milestone | undefined;
      try {
        // Read again from GitLab now (no throttle), so it shows at once, here and on reload.
        listed = (await sprints.milestonesFresh(session, group)).data.find((m) => m.id === id);
      } catch {
        // The next view reads the list again.
      }
      return c.json({ milestone: listed ?? asMade }, 201);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
