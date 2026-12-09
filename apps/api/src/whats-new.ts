import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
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
  request: {
    query: z.object({
      today: z.iso.date().optional().meta({
        description: "Your local date, for someone who has never marked any: the last 14 days",
      }),
    }),
  },
  responses: { 200: json(WhatsNewSchema, "The entries, each marked seen or not"), ...errors },
});

const seenRoute = createRoute({
  method: "post",
  path: "/api/v1/whats-new/seen",
  tags: ["rituals"],
  summary: "Mark What's new seen up to an entry, on every device (#511)",
  request: {
    body: { required: true, content: { "application/json": { schema: WhatsNewSeenSchema } } },
  },
  responses: { 200: json(WhatsNewSchema, "The entries, now marked"), ...errors },
});

export function registerWhatsNewRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null },
  entries: readonly WhatsNewEntry[] = WHATS_NEW,
  now: () => Date = () => new Date(),
) {
  const answer = (seen: { id: string; date: string } | null, today: string) => {
    const unseen = unseenEntries(entries, seen, today);
    return {
      entries: entries.map((e) => ({ ...e, seen: !unseen.has(e.id) })),
      unseen: unseen.size,
    };
  };
  const todayOf = (t?: string) => t ?? now().toISOString().slice(0, 10);

  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps.availability) return c.json(unauthenticated, 401);
    try {
      const seen = await stored(deps.availability.store.whatsNewSeen(session.gitlabUserId));
      return c.json(answer(seen, todayOf(c.req.valid("query").today)), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(seenRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps.availability) return c.json(unauthenticated, 401);
    const entry = entries.find((e) => e.id === c.req.valid("json").upTo);
    if (!entry) {
      return c.json({ error: "invalid_request", message: "No such What's new entry" }, 400);
    }
    try {
      const store = deps.availability.store;
      // Never back: marking an older one seen keeps a newer mark.
      const was = await stored(store.whatsNewSeen(session.gitlabUserId));
      const wasAt = was ? entries.findIndex((e) => e.id === was.id) : -1;
      const at = entries.indexOf(entry);
      const keep = wasAt >= 0 && wasAt < at && was ? was : { id: entry.id, date: entry.date };
      await stored(store.setWhatsNewSeen(session.gitlabUserId, keep));
      return c.json(answer(keep, todayOf()), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
