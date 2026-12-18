import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  NotificationsReadSchema,
  NotificationsSchema,
  NotificationsUnreadSchema,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import { badCursor, cursorParam, decodeCursor, limitParam, pageOf, UUID_ID } from "../paging.js";
import { type AvailabilityDeps, errors, plainFail, stored } from "./routes.js";

/** How many notifications a list shows at most. */
const MAX = 100;

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/notifications",
  tags: ["rituals"],
  summary: "Your notifications about standup conversations, in every team, newest first (#173)",
  request: {
    query: z.object({
      limit: limitParam(50, MAX),
      cursor: cursorParam,
    }),
  },
  responses: { 200: json(NotificationsSchema, "Notifications and how many are unread"), ...errors },
});

const readRoute = createRoute({
  method: "post",
  path: "/api/v1/notifications/read",
  tags: ["rituals"],
  summary: "Mark your notifications read: some, all, all up to a time, or all about one update",
  request: {
    body: { required: true, content: { "application/json": { schema: NotificationsReadSchema } } },
  },
  responses: {
    200: json(z.object({ unread: z.number().int() }), "How many are still unread"),
    ...errors,
  },
});

const unreadRoute = createRoute({
  method: "post",
  path: "/api/v1/notifications/unread",
  tags: ["rituals"],
  summary: "Mark some of your notifications unread again, to come back to them (#549)",
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: NotificationsUnreadSchema } },
    },
  },
  responses: {
    200: json(z.object({ unread: z.number().int() }), "How many are unread now"),
    ...errors,
  },
});

export function registerNotificationRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null },
) {
  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { limit, cursor } = c.req.valid("query");
    const before = cursor ? decodeCursor(cursor, UUID_ID) : null;
    if (cursor && !before) return c.json(badCursor, 400);
    try {
      const [list, unread] = await Promise.all([
        stored(
          availability.store.notifications(session.gitlabUserId, limit + 1, before ?? undefined),
        ),
        stored(availability.store.unreadNotifications(session.gitlabUserId)),
      ]);
      // Older ones on request (#207).
      const { items, next } = pageOf(list, limit, (n) => ({ at: n.createdAt, id: n.id }));
      return c.json({ notifications: items, unread, next }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(readRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const body = c.req.valid("json");
    try {
      const me = session.gitlabUserId;
      // By the group's id, so it still matches after the group is renamed.
      const groupId = body.update
        ? (await availability.directory.team(session, body.update.group)).team.group.id
        : null;
      await stored(
        availability.store.readNotifications(
          me,
          body.ids
            ? { ids: body.ids }
            : body.upTo
              ? { upTo: body.upTo }
              : body.update && groupId !== null
                ? {
                    update: { groupId, owner: body.update.gitlabUserId, date: body.update.date },
                  }
                : { all: true },
        ),
      );
      return c.json({ unread: await stored(availability.store.unreadNotifications(me)) }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(unreadRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { ids } = c.req.valid("json");
    try {
      const me = session.gitlabUserId;
      await stored(availability.store.unreadNotificationsAgain(me, ids));
      return c.json({ unread: await stored(availability.store.unreadNotifications(me)) }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
