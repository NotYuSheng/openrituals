import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { IssueTemplatesSchema, type ProjectLabels, ProjectLabelsSchema } from "@openrituals/shared";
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
      name: z.string().min(1).max(200).optional().meta({
        description: "Only this template: one read, not the whole list (#438 review)",
      }),
    }),
  },
  responses: { 200: json(IssueTemplatesSchema, "Its templates, by name"), ...errors },
});

const labelsRoute = createRoute({
  method: "get",
  path: "/api/v1/project-labels",
  tags: ["team"],
  summary:
    "A project's labels (#470), its own and its groups', read from GitLab as you, for a new ticket. One of the team's projects",
  request: {
    query: z.object({
      group: groupParam,
      project: z.string().min(1).max(300).meta({ description: "Project path, e.g. my-team/core" }),
    }),
  },
  responses: { 200: json(ProjectLabelsSchema, "Its labels, by name"), ...errors },
});

/** A scoped label's scope ("type" for type::bug; "a::b" for a::b::c), else null. */
export const labelScope = (name: string) =>
  name.includes("::") ? name.slice(0, name.lastIndexOf("::")) : null;

/**
 * A project's labels as GitLab has them (#470), its own and its groups', a few pages at most.
 * Null when GitLab won't say (no access, or trouble), so a caller can tell none from unknown.
 */
export async function projectLabels(
  gitlab: GitLabClient,
  session: Parameters<GitLabClient["fetch"]>[0],
  project: string,
): Promise<ProjectLabels["labels"] | null> {
  const out = new Map<string, string | null>();
  for (let page = 1; page <= 5; page++) {
    const res = await gitlab.fetch(
      session,
      `/api/v4/projects/${encodeURIComponent(project)}/labels?include_ancestor_groups=true&per_page=100&page=${page}`,
    );
    if (!res.ok) return null;
    const list = z
      .array(z.object({ name: z.string(), description: z.string().nullable().optional() }))
      .parse(await res.json());
    for (const l of list) if (!out.has(l.name)) out.set(l.name, l.description ?? null);
    if (list.length < 100) break;
  }
  return [...out].map(([name, description]) => ({ name, description }));
}

export function registerTemplateRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; gitlab: GitLabClient | null },
) {
  app.openapi(labelsRoute, async (c) => {
    const session = c.get("session");
    const { availability, gitlab } = deps;
    if (!session || !availability || !gitlab) return c.json(unauthenticated, 401);
    const { group, project } = c.req.valid("query");
    try {
      const { team } = await availability.directory.team(session, group);
      if (!project.toLowerCase().startsWith(`${team.group.path.toLowerCase()}/`)) {
        return c.json(
          { error: "invalid_request", message: `${project} isn't in ${team.group.path}` },
          400,
        );
      }
      const labels = await projectLabels(gitlab, session, project);
      if (!labels) {
        return c.json(
          { error: "unavailable", message: `GitLab couldn't list ${project}'s labels` },
          502,
        );
      }
      return c.json({ project, labels }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(templatesRoute, async (c) => {
    const session = c.get("session");
    const { availability, gitlab } = deps;
    if (!session || !availability || !gitlab) return c.json(unauthenticated, 401);
    const { group, project, name } = c.req.valid("query");
    try {
      const { team } = await availability.directory.team(session, group);
      // Only the team's own projects: under its group's path (GitLab paths ignore case).
      if (!project.toLowerCase().startsWith(`${team.group.path.toLowerCase()}/`)) {
        return c.json(
          { error: "invalid_request", message: `${project} isn't in ${team.group.path}` },
          400,
        );
      }
      const base = `/api/v4/projects/${encodeURIComponent(project)}/templates/issues`;
      // None, or none this person may read: none. Anything else is GitLab's trouble, said.
      const trouble = (status: number) =>
        status === 429
          ? c.json(
              {
                error: "rate_limited",
                message: "GitLab's rate limit was reached; try again shortly",
              },
              429,
            )
          : c.json(
              { error: "unavailable", message: `GitLab couldn't list the templates (${status})` },
              502,
            );
      const one = async (n: string) => {
        const res = await gitlab.fetch(session, `${base}/${encodeURIComponent(n)}`);
        if (!res.ok) return { name: n, content: null, status: res.status };
        const body = (await res.json()) as { content?: string };
        return {
          name: n,
          content: typeof body.content === "string" ? body.content : null,
          status: 200,
        };
      };
      let names: string[];
      if (name) {
        names = [name];
      } else {
        const list = await gitlab.fetch(session, base);
        if (list.status === 403 || list.status === 404)
          return c.json({ project, templates: [] }, 200);
        if (!list.ok) return trouble(list.status);
        names = ((await list.json()) as { name?: string }[])
          .map((t) => t.name)
          .filter((n): n is string => typeof n === "string" && n !== "")
          .slice(0, MAX_TEMPLATES);
      }
      const read = await Promise.all(names.map(one));
      const failed = read.find((t) => t.status !== 200 && t.status !== 403 && t.status !== 404);
      if (failed && name) return trouble(failed.status);
      // One that couldn't be read is left out, never offered empty.
      const templates = read
        .filter((t): t is { name: string; content: string; status: number } => t.content !== null)
        .map(({ name: n, content }) => ({ name: n, content }));
      return c.json({ project, templates }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
