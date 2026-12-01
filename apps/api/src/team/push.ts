import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  DEFAULT_PATTERN,
  dayAvailability,
  PushStatusSchema,
  PushSubscribeSchema,
  PushUnsubscribeSchema,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, scopeOf, stored } from "./routes.js";
import type { AvailabilityStore, StoredPush } from "./store.js";

/** Sends one push message; "gone" when the push service says the subscription is dead. */
export interface PushSender {
  publicKey: string;
  send(
    sub: Pick<StoredPush, "endpoint" | "p256dh" | "auth">,
    payload: { title: string; body: string; url: string; tag: string },
  ): Promise<"sent" | "gone">;
}

const groupQuery = z.object({ group: groupParam });

const statusRoute = createRoute({
  method: "get",
  path: "/api/v1/push",
  tags: ["team"],
  summary: "Whether push reminders work here, and this browser's reminder for the team",
  request: {
    query: z.object({
      group: groupParam,
      endpoint: z
        .string()
        .max(2000)
        .optional()
        .meta({ description: "This browser's push endpoint" }),
    }),
  },
  responses: { 200: json(PushStatusSchema, "Status"), ...errors },
});

const subscribeRoute = createRoute({
  method: "post",
  path: "/api/v1/push/subscriptions",
  tags: ["team"],
  summary: "Remind me to post my standup, in this browser, at a time of my choosing",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: PushSubscribeSchema } } },
  },
  responses: { 200: json(PushStatusSchema, "Subscribed"), ...errors },
});

const unsubscribeRoute = createRoute({
  method: "delete",
  path: "/api/v1/push/subscriptions",
  tags: ["team"],
  summary: "Stop this browser's reminders for the team",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: PushUnsubscribeSchema } } },
  },
  responses: { 200: json(PushStatusSchema, "Unsubscribed"), ...errors },
});

const knownZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

export function registerPushRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; push: PushSender | null },
) {
  const off = { available: false, publicKey: null, subscribed: null };

  app.openapi(statusRoute, async (c) => {
    const session = c.get("session");
    const { availability, push } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, endpoint } = c.req.valid("query");
    if (!push) return c.json(off, 200);
    try {
      const { team, me } = await availability.directory.team(session, group);
      const sub = endpoint
        ? await stored(availability.store.getPush(me.gitlabUserId, team.group.id, endpoint))
        : null;
      return c.json(
        {
          available: true,
          publicKey: push.publicKey,
          subscribed: sub ? { standupTime: sub.standupTime, timeZone: sub.timeZone } : null,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(subscribeRoute, async (c) => {
    const session = c.get("session");
    const { availability, push } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    if (!push) {
      return c.json(
        { error: "invalid_request", message: "Push reminders aren't set up on this server" },
        400,
      );
    }
    if (!knownZone(body.timeZone)) {
      return c.json(
        { error: "invalid_request", message: `Unknown time zone ${body.timeZone}` },
        400,
      );
    }
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const scope = await scopeOf(availability, team);
      const sub = await stored(
        availability.store.savePush({
          gitlabUserId: me.gitlabUserId,
          groupId: team.group.id,
          groupPath: team.group.path,
          scope,
          endpoint: body.subscription.endpoint,
          p256dh: body.subscription.keys.p256dh,
          auth: body.subscription.keys.auth,
          standupTime: body.standupTime,
          timeZone: body.timeZone,
        }),
      );
      return c.json(
        {
          available: true,
          publicKey: push.publicKey,
          subscribed: { standupTime: sub.standupTime, timeZone: sub.timeZone },
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(unsubscribeRoute, async (c) => {
    const session = c.get("session");
    const { availability, push } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { endpoint } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group);
      await stored(availability.store.deletePush(me.gitlabUserId, team.group.id, endpoint));
      return c.json(
        { available: Boolean(push), publicKey: push?.publicKey ?? null, subscribed: null },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/** The local date (YYYY-MM-DD) and time (HH:MM) in a time zone. */
export function localNow(zone: string, now: Date): { date: string; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** The group's path and its parents', lowercase, for holidays. */
const paths = (groupPath: string) => {
  const parts = groupPath.toLowerCase().split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/**
 * Sends today's standup reminders that are due: once a day per subscription, at or after
 * the person's chosen time in their time zone, unless they've posted already or aren't
 * working today (time off, a holiday, their pattern). Returns how many were sent.
 */
export async function remindStandups(
  store: AvailabilityStore,
  push: PushSender,
  now: Date,
): Promise<number> {
  let sent = 0;
  for (const sub of await store.allPush()) {
    const local = localNow(sub.timeZone, now);
    if (local.time < sub.standupTime || sub.lastRemindedOn === local.date) continue;
    // Checked once a day whatever the outcome, so a day off isn't re-checked every minute.
    await store.markReminded(sub.id, local.date);
    const uid = sub.gitlabUserId;
    const [patterns, timeOff, holidays, standups] = await Promise.all([
      store.patterns(sub.scope, [uid]),
      store.timeOff(sub.scope, [uid], local.date, local.date),
      store.holidays(
        paths(sub.groupPath),
        { id: sub.groupId, path: sub.groupPath.toLowerCase() },
        local.date,
        local.date,
      ),
      store.standups(sub.groupId, local.date, local.date),
    ]);
    if (standups.some((s) => s.gitlabUserId === uid)) continue;
    const day = dayAvailability(
      local.date,
      patterns.get(uid) ?? DEFAULT_PATTERN,
      timeOff,
      new Set(holidays.map((h) => h.date)),
    );
    if (day.available === 0) continue;
    const result = await push
      .send(sub, {
        title: "Standup due",
        body: `Post your standup for ${sub.groupPath}`,
        url: `/today?group=${encodeURIComponent(sub.groupPath)}`,
        tag: `standup-${sub.groupId}`,
      })
      .catch((err: unknown) => {
        console.warn("Push failed:", String(err));
        return "failed" as const;
      });
    if (result === "gone") await store.dropEndpoint(sub.endpoint);
    if (result === "sent") sent++;
  }
  return sent;
}
