import type { OpenAPIHono } from "@hono/zod-openapi";

/**
 * /llms.txt (#34): the API in plain words for agents, so they can find their way without
 * scraping. The endpoint list is read from the routes' OpenAPI definitions, so it never drifts
 * from the spec; the rest is the few rules an agent must know.
 */

const INTRO = `# OpenRituals

> Open-source sprint rituals on top of GitLab: timeline, team availability and capacity,
> sprint health, standups, planning, retros and sprint sessions. Everything the web app does
> goes through this HTTP API, and agents use the same API.

## Using the API

- Base: this server. Full spec: /openapi.json (OpenAPI 3.1); browsable at /docs. An MCP server
  (Streamable HTTP) at /mcp offers the main routes as tools, with the same token.
- Auth: \`Authorization: Bearer <token>\`. Make a token in OpenRituals (Settings -> Agents -> API tokens) with
  the least scope that works: \`read\`, \`write:drafts\` (changes inside OpenRituals) or
  \`write:direct\`. A token acts as its person and never sees more than they can in GitLab.
  A GitLab personal access token works too (\`read_api\` reads, \`api\` gives \`write:drafts\`).
- Teams: most calls take \`?group=<GitLab group path>\`, e.g. \`?group=my-team\`. List yours
  with GET /api/v1/groups. Sprints are GitLab milestones: GET /api/v1/milestones?group=...
- Dates are YYYY-MM-DD. Pass \`today=\` (your local date) where offered, so "today" is yours.
- Writes that reach people or GitLab (chat posts, ticket comments, issues, plan commits,
  session decisions) usually become **drafts** that your person approves in their Inbox.
  GitLab changes (plan commits, session apply/export, retro issues) answer 202 with the
  draft; a standup's sharing answers 200 with a \`draftId\` in each share result. A draft is
  waiting, not sent: don't retry it or report it as done. Whether a kind goes at once, waits
  for approval or isn't allowed is the team's choice (Team settings -> Agents).
- Anything that hands out access or changes how the team works is for a person in a browser:
  a token gets 403 \`browser_only\` (making tokens, approving drafts, calendar feed links,
  push reminders, sign-out, team settings for agents, members, standups and cadence, someone
  else's standup days).
- Errors are JSON: \`{"error": "...", "message": "..."}\`; the message is meant for people.
- Every write is in the team's audit log (who, which token, what, outcome).
`;

const WORKFLOWS = `## Example workflows

### Mid-sprint check
1. GET /api/v1/milestones?group=G -> pick the active sprint (start <= today <= due).
2. GET /api/v1/health?group=G&milestone=M&today=D -> the sprint's RAG and each person's,
   with reasons (overdue, overloaded, can't fit, blocked, waiting on others with no change for
   too long: follow up, no estimate, status conflicts) and ticket refs.
3. GET /api/v1/sprint?group=G&milestone=M -> tickets with dates, assignees and labels. A team
   may use the due date for the day a ticket was finished, not a plan (team-settings,
   planning.dueDateMeans = finished): then don't call a ticket late or ask for a due date.
4. GET /api/v1/availability?group=G&from=D&to=DUE -> who is away (time off, holidays).
5. Summarise: what's at risk, why, who could help, and what to decide. Read-only: no drafts.

### Standup digest for a lead
1. GET /api/v1/standups?group=G&today=D -> everyone's recent updates and a 5-day record
   (posted, missed, off).
2. Put red and amber first with their "what would help" (the \`blockers\` field), then
   blockers, then a line per person. Mention who hasn't posted only if it's one of their
   standup days (\`people[].standupDays\`, Monday first).

### Post your person's standup
1. GET /api/v1/standups/references?group=G -> their merge requests and the group's projects,
   to mention as #12 or !34.
2. PUT /api/v1/standups/mine?group=G&date=D&tz=ZONE with done and next (both required on a
   working day, unless the team turned that off), blockers (optional), rag (green|amber|red)
   and tickets. Unless the team turned it off (standup.requireTickets), each part names a
   ticket: tag one in doneTickets and one in nextTickets (both from tickets), or put the part
   in noTicket ("done", "next") for work not on a ticket, such as meetings or support. With
   share.chat or share.comment, those become drafts for
   their approval unless the team lets this token post at once.
`;

/** The endpoints, by tag, from the OpenAPI definitions. */
function endpoints(app: OpenAPIHono<never>): string {
  const byTag = new Map<string, string[]>();
  for (const d of app.openAPIRegistry.definitions) {
    if (d.type !== "route" || !d.route.path.startsWith("/api/")) continue;
    const tag = d.route.tags?.[0] ?? "other";
    const line = `- ${d.route.method.toUpperCase()} ${d.route.path}: ${d.route.summary ?? ""}`;
    byTag.set(tag, [...(byTag.get(tag) ?? []), line]);
  }
  return [...byTag.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, lines]) => `### ${tag}\n${lines.join("\n")}`)
    .join("\n\n");
}

export function llmsText(app: OpenAPIHono<never>): string {
  return `${INTRO}\n${WORKFLOWS}\n## Endpoints\n\n${endpoints(app)}\n`;
}

export function registerLlmsRoute(app: OpenAPIHono<never>) {
  let text: string | null = null;
  app.get("/llms.txt", (c) => {
    // Built once all routes are registered (the first request comes after that).
    text ??= llmsText(app);
    return c.text(text, 200, { "cache-control": "public, max-age=300" });
  });
}
