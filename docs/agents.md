# Agents and OpenRituals

OpenRituals is API first: the web app uses only the public API, and agents (Claude Code,
scripts, bots) use the same one. Start at **`/llms.txt`** on your instance: the API in plain
words, the rules an agent must know, example workflows and every endpoint (generated from the
OpenAPI spec, so it's always current). The full spec is at `/openapi.json`, browsable at `/docs`.

## Connecting

1. In OpenRituals, open **Settings → Agents → API tokens** and make a token with the least scope that works:
   - `read`: read anything you can see.
   - `write:drafts`: change things inside OpenRituals (standups, time off, plans). Writes that
     reach people or GitLab become drafts for you to approve in the Inbox.
   - `write:direct`: those outward writes at once, where your team allows it.
2. Call the API with `Authorization: Bearer <token>`:

   ```sh
   curl -H "Authorization: Bearer $TOKEN" https://rituals.example.com/api/v1/me
   ```

A token acts as you and never sees more than you can in GitLab. It stops working when it
expires, when you revoke it, or when you have no sign-in left. Tokens expire within 365 days,
unless your instance sets `TOKENS_NEVER_EXPIRE=true`, which offers Never.

## MCP

Every instance serves an MCP server at **`/mcp`** (Streamable HTTP). Its tools are the API's
routes, with input schemas generated from the OpenAPI spec, and each call is made with your
token, so a tool can do exactly what the token can do: reads (your groups, sprints, sprint
health with overdue tickets, tickets in review, availability, capacity, standups, calendar,
next rituals, retros, plans, drafts, notifications) and writes (post a standup, reply to or react
to one, add a retro card, say how the last retro's actions went, add, change or remove a team event, save or
commit a plan, add time off), where writes that reach chat or
GitLab become drafts by the team's rules. A retro card goes straight onto the board as yours, by
the same rules as in the app: only while the retro takes cards, and with your name only if you ask for
it and the retro shows authors.

**Claude Code:**

```sh
claude mcp add --transport http openrituals https://rituals.example.com/mcp \
  --header "Authorization: Bearer $OPENRITUALS_TOKEN"
```

**Cursor** (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "openrituals": {
      "url": "https://rituals.example.com/mcp",
      "headers": { "Authorization": "Bearer ${env:OPENRITUALS_TOKEN}" }
    }
  }
}
```

Any other MCP client that speaks Streamable HTTP with a custom header works the same way.

## What agents may do

Each team decides, per kind of outward write (chat posts, ticket comments, GitLab issues,
other GitLab changes), whether agents act at once, wait for approval, or can't (Settings →
Agents). Drafts wait in the person's Inbox; approving sends exactly what was shown. Every write
is in the team's audit log (Team → Audit log), which doesn't tell others who wrote a retro card. Anything that hands out access or changes how the
team works is browser-only (a token gets 403 `browser_only`): making tokens, approving drafts,
calendar feed links, push reminders, and team settings for agents, members, standups and cadence.

## Example workflows

The workflows in `/llms.txt` cover a mid-sprint check, a standup digest for a lead, and posting
a person's standup. They use only read endpoints, except the last, whose sharing becomes drafts
unless the team allows the token to post at once.
