import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { IssueTemplatesSchema } from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { GitLabClient } from "../gitlab/client.js";
import { json, unauthenticated } from "../http.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "./routes.js";

/** At most this many templates are read, each one request. */
const MAX_TEMPLATES = 20;

const templatesRoute = createRoute({
  method: "get",
  path: "/api/v1/issue-templates",
  tags: ["team"],
  summary:
    "A project's issue templates (#438), read from GitLab as you (Free: the project's .gitlab/issue_templates), for a new ticket to start from. One of the team's projects",
  request: {
    query: z.object({
      group: groupParam,
      project: z.string().min(1).max(300).meta({ description: "Project path, e.g. my-team/core" }),
    }),
  },
  responses: { 200: json(IssueTemplatesSchema, "Its templates, by name"), ...errors },
});

export function registerTemplateRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; gitlab: GitLabClient | null },
) {
  app.openapi(templatesRoute, async (c) => {
    const session = c.get("session");
    const { availability, gitlab } = deps;
    if (!session || !availability || !gitlab) return c.json(unauthenticated, 401);
    const { group, project } = c.req.valid("query");
    try {
      const { team } = await availability.directory.team(session, group);
      // Only the team's own projects: under its group's path.
      if (!project.startsWith(`${team.group.path}/`)) {
        return c.json(
          { error: "invalid_request", message: `${project} isn't in ${team.group.path}` },
          400,
        );
      }
      const base = `/api/v4/projects/${encodeURIComponent(project)}/templates/issues`;
      const list = await gitlab.fetch(session, base);
      // No templates, or none this person may read: none, not an error.
      if (!list.ok) return c.json({ project, templates: [] }, 200);
      const names = ((await list.json()) as { name?: string }[])
        .map((t) => t.name)
        .filter((n): n is string => typeof n === "string" && n !== "")
        .slice(0, MAX_TEMPLATES);
      const templates = await Promise.all(
        names.map(async (name) => {
          const res = await gitlab.fetch(session, `${base}/${encodeURIComponent(name)}`);
          const body = res.ok ? ((await res.json()) as { content?: string }) : null;
          return { name, content: typeof body?.content === "string" ? body.content : "" };
        }),
      );
      return c.json({ project, templates }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
