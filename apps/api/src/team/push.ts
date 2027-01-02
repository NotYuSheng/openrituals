import { isIP } from "node:net";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  DEFAULT_PATTERN,
  dayAvailability,
  holidayDates,
  PushStatusSchema,
  PushSubscribeSchema,
  PushUnsubscribeSchema,
  readTeamSettings,
  standupDaysFor,
  weekdayIndex,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { browserOnly, json, unauthenticated } from "../http.js";
import { ROSTER_MAX_AGE_MS, worksIn } from "./deadline.js";
import { isPrivateAddress } from "./fetch-ics.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, scopeOf, stored } from "./routes.js";
import type { AvailabilityStore, Roster, StoredPush } from "./store.js";

/** Sends one push message; "gone" when the push service says the subscription is dead. */
export interface PushSender {
  publicKey: string;
  send(
    sub: Pick<StoredPush, "endpoint" | "p256dh" | "auth">,
    payload: { title: string; body: string; url: string; tag: string },
  ): Promise<"sent" | "gone">;
}

const groupQuery = z.object({ group: groupParam });

/**
 * Why a push endpoint can't be used, or null. Endpoints come from browsers, so the API only
 * posts to public https hosts; names are checked again as the connection is made.
 */
export function pushEndpointProblem(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return "The push endpoint isn't a URL";
  }
  if (url.protocol !== "https:") return "The push endpoint must use https";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return "The push endpoint is local";
  if (isIP(host) && isPrivateAddress(host)) return "The push endpoint is a private address";
  return null;
}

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
  summary:
    "Push to this browser for the team: a reminder to post at a time of my choosing, and/or my notifications (#173)",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: PushSubscribeSchema } } },
  },
  responses: { 200: json(PushStatusSchema, "Subscribed"), ...errors },
});

const forgetRoute = createRoute({
  method: "post",
  path: "/api/v1/push/forget",
  tags: ["team"],
  summary: "Stop this browser's reminders in every team (on sign-out)",
  request: {
    body: { required: true, content: { "application/json": { schema: PushUnsubscribeSchema } } },
  },
  responses: { 204: { description: "Forgotten" }, ...errors },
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
          subscribed: sub
            ? { standupTime: sub.standupTime, timeZone: sub.timeZone, activity: sub.activity }
            : null,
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
    const tokenDenied = browserOnly(session);
    if (tokenDenied) return c.json(tokenDenied, 403);
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    if (!push) {
      return c.json(
        { error: "invalid_request", message: "Push reminders aren't set up on this server" },
        400,
      );
    }
    const problem = pushEndpointProblem(body.subscription.endpoint);
    if (problem) return c.json({ error: "invalid_request", message: problem }, 400);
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
          activity: body.activity,
        }),
      );
      return c.json(
        {
          available: true,
          publicKey: push.publicKey,
          subscribed: {
            standupTime: sub.standupTime,
            timeZone: sub.timeZone,
            activity: sub.activity,
          },
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(forgetRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const tokenDenied = browserOnly(session);
    if (tokenDenied) return c.json(tokenDenied, 403);
    const { endpoint } = c.req.valid("json");
    try {
      await stored(availability.store.forgetEndpoint(session.gitlabUserId, endpoint));
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(unsubscribeRoute, async (c) => {
    const session = c.get("session");
    const { availability, push } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const tokenDenied = browserOnly(session);
    if (tokenDenied) return c.json(tokenDenied, 403);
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

/** Whether the person behind a subscription may still get reminders for its team. */
/**
 * Whether a subscription's person is still one of the team's people: "member"; "idle", one of
 * them but not asked for standups unless they chose days (#313: not a developer, when the team
 * keeps standups to developers); "skip", still in the team but not one of its people (a
 * stakeholder, #298), so no standup reminder but the subscription stays; or "gone", which drops it.
 */
export type MemberCheck = (sub: StoredPush) => Promise<"member" | "idle" | "skip" | "gone">;

/**
 * Sends today's standup reminders that are due: once a day per subscription, at or after
 * the person's chosen time in their time zone, unless they've posted already or aren't
 * working today (time off, a holiday, their pattern). Each reminder is claimed first, so two
 * runs or replicas can't both send it; a claim whose checks fail is given back for the next
 * run. Subscriptions of people who are signed out everywhere or have left the team are
 * dropped. Returns how many were sent.
 */
export async function remindStandups(
  store: AvailabilityStore,
  push: PushSender,
  now: Date,
  checkMember?: MemberCheck,
): Promise<number> {
  let sent = 0;
  // Read once a run, only if a check needs it (#313).
  let rosters: Promise<Map<number, Roster>> | null = null;
  const rosterOf = (groupId: number) => {
    rosters ??= store.rosters().then((list) => new Map(list.map((r) => [r.groupId, r])));
    return rosters.then((m) => m.get(groupId));
  };
  for (const sub of await store.allPush()) {
    // Notifications only (#173): no reminder here.
    if (!sub.standupTime) continue;
    const local = localNow(sub.timeZone, now);
    if (local.time < sub.standupTime || sub.lastRemindedOn === local.date) continue;
    if (!(await store.claimReminder(sub.id, local.date).catch(() => false))) continue;
    try {
      const member = checkMember ? await checkMember(sub) : "member";
      if (member === "gone") {
        await store.deletePush(sub.gitlabUserId, sub.groupId, sub.endpoint);
        continue;
      }
      // A stakeholder posts no standup: no reminder, and the subscription stays.
      if (member === "skip") continue;
      // Whether they're asked by default (#313): as just checked, else as the team was last seen.
      const works = checkMember
        ? member !== "idle"
        : await rosterWorks(store, await rosterOf(sub.groupId), sub.gitlabUserId, now);
      if (!(await due(store, sub, local.date, works))) continue;
      const result = await push.send(sub, {
        title: "Standup due",
        body: `Post your standup for ${sub.groupPath}`,
        url: `/today?group=${encodeURIComponent(sub.groupPath)}`,
        tag: `standup-${sub.groupId}`,
      });
      if (result === "gone") await store.dropEndpoint(sub.endpoint);
      else sent++;
    } catch (err) {
      console.warn("Standup reminder failed:", String(err));
      await store.releaseReminder(sub.id, sub.lastRemindedOn).catch(() => undefined);
    }
  }
  return sent;
}

/**
 * Whether someone on a team's kept roster does the sprint's work (#313), without a live check:
 * true when there's no roster, it's too old to trust (as for late notices), or they're not on it.
 */
async function rosterWorks(
  store: AvailabilityStore,
  roster: Roster | undefined,
  uid: number,
  now: Date,
) {
  if (!roster) return true;
  if (roster.updatedAt && now.getTime() - Date.parse(roster.updatedAt) > ROSTER_MAX_AGE_MS) {
    return true;
  }
  const kept = roster.members.find((m) => m.gitlabUserId === uid);
  if (!kept) return true;
  return worksIn(kept, readTeamSettings(await store.getSettings(roster.groupId)).settings.members);
}

/**
 * Whether today's reminder should go: not posted yet, working today, and one of their standup
 * days (#133: their own, else the team's).
 */
async function due(store: AvailabilityStore, sub: StoredPush, date: string, works: boolean) {
  const uid = sub.gitlabUserId;
  const [settings, own] = await Promise.all([
    store.getSettings(sub.groupId),
    store.standupDays(sub.groupId, [uid]),
  ]);
  const days = standupDaysFor(
    readTeamSettings(settings).settings.standup.days,
    own.get(uid),
    works,
  );
  if (!days[weekdayIndex(date)]) return false;
  const [patterns, timeOff, holidays, standups] = await Promise.all([
    store.patterns(sub.scope, [uid], date),
    store.timeOff(sub.scope, [uid], date, date),
    store.holidays(
      paths(sub.groupPath),
      { id: sub.groupId, path: sub.groupPath.toLowerCase() },
      date,
      date,
    ),
    store.standups(sub.groupId, date, date),
  ]);
  if (standups.some((s) => s.gitlabUserId === uid)) return false;
  const day = dayAvailability(
    date,
    patterns.get(uid) ?? DEFAULT_PATTERN,
    timeOff,
    holidayDates(holidays),
  );
  return day.available > 0;
}
