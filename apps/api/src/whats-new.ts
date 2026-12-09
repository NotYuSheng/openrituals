import { createRoute, type OpenAPIHono } from "@hono/zod-openapi";
import {
  unseenEntries,
  WHATS_NEW,
  type WhatsNewEntry,
  WhatsNewSchema,
  WhatsNewSeenSchema,
} from "@openrituals/shared";
import type { AuthVariables } from "./auth/routes.js";
import { json, unauthenticated } from "./http.js";
import { type AvailabilityDeps, errors, plainFail, stored } from "./team/routes.js";

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/whats-new",
  tags: ["rituals"],
  summary: "What's new in OpenRituals (#511), newest first, and which you haven't seen",
  responses: { 200: json(WhatsNewSchema, "The entries, each marked seen or not"), ...errors },
});

const seenRoute = createRoute({
  method: "post",
  path: "/api/v1/whats-new/seen",
  tags: ["rituals"],
  summary: "Mark What's new entries seen, on every device (#511)",
  request: {
    body: { required: true, content: { "application/json": { schema: WhatsNewSeenSchema } } },
  },
  responses: { 200: json(WhatsNewSchema, "The entries, now marked"), ...errors },
});

export function registerWhatsNewRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null },
  entries: readonly WhatsNewEntry[] = WHATS_NEW,
) {
  const answer = (seen: ReadonlySet<string>) => {
    const unseen = unseenEntries(entries, seen);
    return {
      entries: entries.map((e) => ({ ...e, seen: !unseen.has(e.id) })),
      unseen: unseen.size,
    };
  };

  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps.availability) return c.json(unauthenticated, 401);
    try {
      return c.json(
        answer(await stored(deps.availability.store.whatsNewSeen(session.gitlabUserId))),
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(seenRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps.availability) return c.json(unauthenticated, 401);
    const known = new Set(entries.map((e) => e.id));
    // Each entry on its own (#512 review): marking is idempotent, so it never moves back.
    const ids = [...new Set(c.req.valid("json").ids)].filter((id) => known.has(id));
    if (ids.length === 0) {
      return c.json({ error: "invalid_request", message: "No such What's new entry" }, 400);
    }
    try {
      const store = deps.availability.store;
      await stored(store.setWhatsNewSeen(session.gitlabUserId, ids));
      return c.json(answer(await stored(store.whatsNewSeen(session.gitlabUserId))), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
