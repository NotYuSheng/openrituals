import type { OpenAPIHono } from "@hono/zod-openapi";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/**
 * MCP server (#33) at /mcp: OpenRituals as typed tools for Claude Code and other agents.
 * Each tool is one public API route, its input schema generated from the OpenAPI spec, and a
 * call is a request to that route with the caller's own token (Streamable HTTP, stateless). So
 * an agent can do exactly what its token can do through the API, no more: writes that reach
 * people or GitLab become drafts by the team's rules, and every write is in the audit log.
 */

interface ToolDef {
  name: string;
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  /** Said before the route's own summary. */
  hint?: string;
}

/**
 * The tools, by route. A test checks each still exists in the spec, and that every other route
 * is in `NOT_TOOLS` with why (#604).
 */
export const MCP_TOOLS: ToolDef[] = [
  { name: "list_groups", method: "get", path: "/api/v1/groups", hint: "Start here: your teams." },
  { name: "list_sprints", method: "get", path: "/api/v1/milestones" },
  {
    name: "get_sprint",
    method: "get",
    path: "/api/v1/sprint",
    hint: "Tickets with dates, assignees and labels; in-review and overdue tickets are here.",
  },
  {
    name: "sprint_health",
    method: "get",
    path: "/api/v1/health",
    hint: "RAG with reasons: overdue, overloaded, can't fit, blocked, waiting with no change (follow up), no estimate.",
  },
  { name: "team_availability", method: "get", path: "/api/v1/availability" },
  { name: "sprint_capacity", method: "get", path: "/api/v1/capacity" },
  { name: "team_standups", method: "get", path: "/api/v1/standups" },
  {
    name: "standup_history",
    method: "get",
    path: "/api/v1/standups/history",
    hint: "A sprint's standups per person: expected, posted, late, missed (which days); with entries=true, what they wrote and the replies, to read back and advise on.",
  },
  {
    name: "team_conversation",
    method: "get",
    path: "/api/v1/team-conversation",
    hint: "Messages to the whole team, outside anyone's standup (a lead's notes, mid-sprint checks), with replies and reactions. Ask for a limit, with `by=message` so the newest answers come whatever they answer (`quotes` says which); `start` as `before` gives the ones before.",
  },
  { name: "my_merge_requests", method: "get", path: "/api/v1/standups/references" },
  {
    name: "my_review_requests",
    method: "get",
    path: "/api/v1/reviews/mine",
    hint: "Merge requests waiting for your person's review, longest asked first, with where they are with each; then ones they've reviewed that are still open.",
  },
  { name: "team_calendar", method: "get", path: "/api/v1/calendar" },
  {
    name: "add_team_event",
    method: "post",
    path: "/api/v1/calendar/events",
    hint: "On the whole team's Calendar at once: check the title and dates with your person first. `nobodyWorks` true is refused: a lead sets it in the app.",
  },
  {
    name: "change_team_event",
    method: "put",
    path: "/api/v1/calendar/events/{id}",
    hint: "Your person's own, or any if they're a lead. Send the title, dates and note in full, from team_calendar's `teamEvents` (`id` there): a note left out is removed. One with `nobodyWorks` true is refused, even for a lead: they change it in the app.",
  },
  {
    name: "remove_team_event",
    method: "delete",
    path: "/api/v1/calendar/events/{id}",
    hint: "Your person's own, or any if they're a lead. For everyone, and it can't be undone: ask them first. One with `nobodyWorks` true is refused, even for a lead: they remove it in the app.",
  },
  { name: "next_rituals", method: "get", path: "/api/v1/rituals/next" },
  {
    name: "my_prep_checklist",
    method: "get",
    path: "/api/v1/prep",
    hint: "What your person should do before the next retro or sprint session, and what they've ticked.",
  },
  {
    name: "answer_last_action",
    method: "put",
    path: "/api/v1/prep/last-actions/{actionId}",
    hint: "The actions are in my_prep_checklist, on the `retro-actions` item under `check.actions`, once it shows; `milestone` is that checklist's `ritual.milestone.id`, with the same `today` and `timeZone` as you read it with. Send the action's `note` again to keep it: one left out is removed. The team sees who answered what at the retro, so the answer and the note are your person's own: ask them, never guess.",
  },
  {
    name: "waiting_tickets",
    method: "get",
    path: "/api/v1/waiting",
    hint: "Your person's open tickets waiting on others, with how long each has been quiet and whether to follow up.",
  },
  {
    name: "ticket_checks",
    method: "get",
    path: "/api/v1/ticket-checks",
    hint: "Tickets whose status label doesn't fit where they are, each with what's wrong and what to do; `unexplained` says who closed one with no comment saying why. Advice: tell your person, and change GitLab only if they ask.",
  },
  { name: "sprint_plan", method: "get", path: "/api/v1/plans" },
  { name: "my_drafts", method: "get", path: "/api/v1/drafts" },
  {
    name: "my_notifications",
    method: "get",
    path: "/api/v1/notifications",
    hint: "Replies, help, reactions and mentions about your person's standups.",
  },
  {
    name: "post_standup",
    method: "put",
    path: "/api/v1/standups/mine",
    hint: "Sharing to chat or tickets becomes a draft for your person's approval unless the team allows this token to post at once.",
  },
  {
    name: "reply_to_standup",
    method: "post",
    path: "/api/v1/standups/responses",
    hint: "Also help, seen and emoji reactions (on the update or, with `on`, a reply).",
  },
  {
    name: "post_team_message",
    method: "post",
    path: "/api/v1/team-conversation/messages",
    hint: "To the whole team (or, with replyTo, answering a message); @mentions are told.",
  },
  {
    name: "pin_team_message",
    method: "put",
    path: "/api/v1/team-conversation/messages/{id}/pin",
    hint: "Pins it for the whole team; ask your person first.",
  },
  {
    name: "unpin_team_message",
    method: "delete",
    path: "/api/v1/team-conversation/messages/{id}/pin",
  },
  {
    name: "list_retros",
    method: "get",
    path: "/api/v1/retros",
    hint: "Each with its step. Cards are added until a retro is finished or, where a lead runs its steps, only while it's at `write`; not while get_retro's `waitsFor` names an earlier retro to finish first.",
  },
  {
    name: "get_retro",
    method: "get",
    path: "/api/v1/retros/{id}",
    hint: "What your person sees: others' cards may still be hidden, or carry no name.",
  },
  {
    name: "add_retro_card",
    method: "post",
    path: "/api/v1/retros/{id}/cards",
    hint: "As your person, straight onto the board: show them the words first. One point per card, at most 500 characters, as three lines starting 'What:' (what happened), 'So what:' (what it meant) and 'Now what:' (what to do next; where the retro's `voting` is `decide`, it becomes the action if the team agrees). `named` true puts their name on it, only where get_retro has hideAuthors false; ask them if unsure.",
  },
  {
    name: "remove_retro_card",
    method: "delete",
    path: "/api/v1/retros/{id}/cards/{cardId}",
    hint: "Your person's own only. To change a card, remove it first and add the new one only if that worked, with the same `named`: a card the team has decided, grouped or voted on stays, and is edited in the app.",
  },
  { name: "edit_my_standup", method: "patch", path: "/api/v1/standups/mine/text" },
  { name: "edit_standup_reply", method: "patch", path: "/api/v1/standups/responses/{id}" },
  { name: "save_sprint_plan", method: "put", path: "/api/v1/plans" },
  {
    name: "commit_sprint_plan",
    method: "post",
    path: "/api/v1/plans/commit",
    hint: "Writes the plan to GitLab: usually a draft (answer 202) for your person to approve.",
  },
  { name: "add_time_off", method: "post", path: "/api/v1/availability/time-off" },
  { name: "my_reminders", method: "get", path: "/api/v1/reminders" },
  {
    name: "set_reminder",
    method: "post",
    path: "/api/v1/reminders",
    hint: "Only your person sees it: it comes back to them as a notification at the time.",
  },
  { name: "cancel_reminder", method: "delete", path: "/api/v1/reminders/{id}" },
];

type Json = Record<string, unknown>;

/** A schema with every #/components/schemas/… reference written out (cycles stop at depth). */
function inline(schema: unknown, components: Json, depth = 0): unknown {
  if (Array.isArray(schema)) return schema.map((s) => inline(s, components, depth));
  if (!schema || typeof schema !== "object") return schema;
  const s = schema as Json;
  if (typeof s.$ref === "string") {
    const name = s.$ref.replace("#/components/schemas/", "");
    if (depth > 8) return { type: "object" };
    return inline(components[name] ?? { type: "object" }, components, depth + 1);
  }
  return Object.fromEntries(Object.entries(s).map(([k, v]) => [k, inline(v, components, depth)]));
}

interface Tool {
  def: ToolDef;
  description: string;
  inputSchema: Json & { type: "object" };
  params: { name: string; in: "query" | "path" }[];
  hasBody: boolean;
}

/** The tools as MCP lists them, read from the OpenAPI document. */
export function buildTools(doc: Json): Tool[] {
  const paths = (doc.paths ?? {}) as Record<string, Record<string, Json>>;
  const components = ((doc.components as Json | undefined)?.schemas ?? {}) as Json;
  return MCP_TOOLS.flatMap((def) => {
    // The spec writes path parameters as {id}; the routes too.
    const op = paths[def.path]?.[def.method];
    if (!op) return [];
    const properties: Json = {};
    const required: string[] = [];
    const params: Tool["params"] = [];
    // Only query and path parameters are passed on: a route that needs others isn't a tool.
    if (((op.parameters ?? []) as Json[]).some((p) => p.in === "header" && p.required)) return [];
    for (const p of (op.parameters ?? []) as Json[]) {
      if (p.in !== "query" && p.in !== "path") continue;
      const name = String(p.name);
      properties[name] = {
        ...(inline(p.schema, components) as Json),
        ...(p.description ? { description: p.description } : {}),
      };
      if (p.required) required.push(name);
      params.push({ name, in: p.in });
    }
    const body = (op.requestBody as Json | undefined)?.content as Json | undefined;
    const bodySchema = (body?.["application/json"] as Json | undefined)?.schema;
    if (bodySchema) {
      properties.body = inline(bodySchema, components);
      if ((op.requestBody as Json).required) required.push("body");
    }
    const summary = String(op.summary ?? `${def.method.toUpperCase()} ${def.path}`);
    return [
      {
        def,
        description: def.hint ? `${summary}. ${def.hint}` : summary,
        inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
        params,
        hasBody: Boolean(bodySchema),
      },
    ];
  });
}

export function registerMcpRoute(app: OpenAPIHono<never>) {
  let tools: Tool[] | null = null;
  const toolsOf = async () => {
    tools ??= buildTools((await (await app.request("/openapi.json")).json()) as Json);
    return tools;
  };

  app.all("/mcp", async (c) => {
    // Browser-based clients: the token travels in a header (no cookies), so any origin may ask.
    c.header("access-control-allow-origin", "*");
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, {
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers":
          "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
        "access-control-max-age": "600",
      });
    }
    // Stateless: no server-sent stream to open (GET) or session to end (DELETE).
    if (c.req.method !== "POST") {
      return c.json({ error: "method_not_allowed", message: "POST MCP messages to /mcp" }, 405, {
        allow: "POST, OPTIONS",
      });
    }
    const authorization = c.req.header("authorization");
    const refuse = (message: string) =>
      c.json({ error: "unauthenticated", message }, 401, {
        "www-authenticate": 'Bearer realm="openrituals"',
      });
    if (!authorization || !/^Bearer\s+\S+/i.test(authorization)) {
      return refuse("Send an OpenRituals API token: Authorization: Bearer <token>");
    }
    // The token checked up front, so a bad one fails at connect, not at every tool call.
    const check = await app.request("/api/v1/drafts?status=pending", {
      headers: { authorization },
    });
    if (check.status === 401)
      return refuse("That token isn't valid, or its owner has no sign-in left");
    if (check.status >= 500) {
      return c.json({ error: "unavailable", message: "Couldn't check the token; try again" }, 503);
    }
    const list = await toolsOf();
    const server = new Server(
      { name: "openrituals", version: "1.0.0" },
      {
        capabilities: { tools: {} },
        instructions:
          "OpenRituals: sprint rituals on GitLab. Start with list_groups; most tools take group (a GitLab group path). Writes that reach people or GitLab usually become drafts the person approves. See /llms.txt.",
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: list.map((t) => ({
        name: t.def.name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    }));
    server.setRequestHandler(CallToolRequestSchema, async (req) => {
      const tool = list.find((t) => t.def.name === req.params.name);
      if (!tool) {
        return { isError: true, content: [{ type: "text", text: `No tool ${req.params.name}` }] };
      }
      const args = (req.params.arguments ?? {}) as Json;
      let path = tool.def.path;
      const query = new URLSearchParams();
      const missing = tool.params
        .filter((p) => p.in === "path" && (args[p.name] === undefined || args[p.name] === null))
        .map((p) => p.name);
      if (missing.length) {
        return {
          isError: true,
          content: [{ type: "text", text: `Missing ${missing.join(", ")}` }],
        };
      }
      for (const p of tool.params) {
        const v = args[p.name];
        if (v === undefined || v === null) continue;
        if (p.in === "path") path = path.replace(`{${p.name}}`, encodeURIComponent(String(v)));
        else query.set(p.name, String(v));
      }
      const res = await app.request(`${path}${query.size ? `?${query}` : ""}`, {
        method: tool.def.method.toUpperCase(),
        headers: { authorization, "content-type": "application/json" },
        ...(tool.hasBody && args.body !== undefined ? { body: JSON.stringify(args.body) } : {}),
      });
      const text = await res.text();
      // A draft is waiting, not sent: a 202, or a standup's share with a draftId.
      const drafted = res.status === 202 || /"draftId":"[^"]+"/.test(text);
      const note = drafted
        ? "Drafted, not sent: it waits in your person's Inbox for approval.\n"
        : res.status >= 400
          ? `The API answered ${res.status}.\n`
          : "";
      return {
        isError: res.status >= 400,
        content: [{ type: "text", text: `${note}${text}` }],
      };
    });
    const transport = new WebStandardStreamableHTTPServerTransport({
      // No session id: stateless, a fresh server per request.
      enableJsonResponse: true,
    });
    await server.connect(transport);
    const res = await transport.handleRequest(c.req.raw);
    // JSON responses are complete: nothing is kept per request.
    void server.close().catch(() => undefined);
    res.headers.set("access-control-allow-origin", "*");
    return res;
  });
}
