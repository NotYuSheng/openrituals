import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  addDays,
  buildCalendar,
  CalendarFeedKindSchema,
  CalendarFeedSchema,
  CalendarResponseSchema,
  CreatedCalendarFeedSchema,
  daysBetween,
  ErrorSchema,
  MAX_CALENDAR_DAYS,
  type Sprint,
} from "@openrituals/shared";
import { randomToken, sha256 } from "../auth/crypto.js";
import type { AuthVariables } from "../auth/routes.js";
import type { Session, SessionStore } from "../auth/sessions.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import type { Team } from "./directory.js";
import { toIcs } from "./ics-writer.js";
import {
  type AvailabilityDeps,
  errors,
  groupParam,
  plainFail,
  scopeOf,
  stored,
  teamHolidays,
} from "./routes.js";
import type { StoredFeed } from "./store.js";

export interface CalendarDeps {
  availability: AvailabilityDeps | null;
  sprints: SprintService | null;
  sessions: SessionStore | null;
  /** Origin people open, for feed addresses. */
  publicUrl: string | null;
}

/** Milestones read per request at most: the ones nearest the range. */
const MAX_SPRINTS = 8;
/** What a feed covers: a month back, half a year ahead. */
const FEED_BACK_DAYS = 31;
const FEED_AHEAD_DAYS = 183;

const groupQuery = z.object({ group: groupParam });

const calendarRoute = createRoute({
  method: "get",
  path: "/api/v1/calendar",
  tags: ["team"],
  summary: "Sprint dates, ticket starts and due dates, time off and holidays in a date range",
  request: {
    query: z.object({
      group: groupParam,
      from: z.iso.date().meta({ example: "2026-11-30" }),
      to: z.iso.date().meta({ example: "2026-12-31", description: "Inclusive" }),
      person: z.string().min(1).optional().meta({
        description: "A username: only their tickets and time off (sprints and holidays stay)",
      }),
    }),
  },
  responses: { 200: json(CalendarResponseSchema, "Events"), ...errors },
});

const listFeedsRoute = createRoute({
  method: "get",
  path: "/api/v1/calendar/feeds",
  tags: ["team"],
  summary: "Your calendar feeds for the group (addresses aren't shown again)",
  request: { query: groupQuery },
  responses: {
    200: json(
      z.object({ feeds: z.array(CalendarFeedSchema) }).meta({ id: "CalendarFeeds" }),
      "Feeds",
    ),
    ...errors,
  },
});

const createFeedRoute = createRoute({
  method: "post",
  path: "/api/v1/calendar/feeds",
  tags: ["team"],
  summary: "Make a private .ics feed of your events or the team's",
  request: {
    query: groupQuery,
    body: {
      required: true,
      content: { "application/json": { schema: z.object({ kind: CalendarFeedKindSchema }) } },
    },
  },
  responses: { 201: json(CreatedCalendarFeedSchema, "Created"), ...errors },
});

const deleteFeedRoute = createRoute({
  method: "delete",
  path: "/api/v1/calendar/feeds/{id}",
  tags: ["team"],
  summary: "Revoke one of your calendar feeds; its address stops working",
  request: { params: z.object({ id: z.string().min(1) }), query: groupQuery },
  responses: { 204: { description: "Revoked" }, ...errors },
});

const feedRoute = createRoute({
  method: "get",
  path: "/api/v1/calendar/feed/{file}",
  tags: ["team"],
  summary: "A calendar feed, for calendar apps (the private token is the address)",
  description:
    "No sign-in cookie: the token in the address identifies the feed. It reads GitLab as the " +
    "feed's owner, through their most recent sign-in, and stops working when they leave the " +
    "group or revoke the feed. Time-off notes are left out.",
  request: {
    params: z.object({
      file: z
        .string()
        .regex(/^[A-Za-z0-9_-]{20,100}\.ics$/)
        .meta({ example: "abc…xyz.ics" }),
    }),
  },
  responses: {
    200: { description: "The feed", content: { "text/calendar": { schema: z.string() } } },
    404: json(ErrorSchema, "No such feed (or revoked)"),
    410: json(ErrorSchema, "The owner has no sign-in left, or is no longer in the group"),
    502: json(ErrorSchema, "GitLab could not be reached"),
    503: json(ErrorSchema, "The database is unavailable"),
  },
});

/** Events for the team in from–to, read as `session`. */
async function loadEvents(
  deps: { availability: AvailabilityDeps; sprints: SprintService },
  session: Session,
  team: Team,
  q: { from: string; to: string; username: string | null },
) {
  const { availability, sprints } = deps;
  const group = team.group.path;
  const { data: milestones } = await sprints.milestones(session, group);
  // Milestones whose dates touch the range, nearest first; undated ones have no place here.
  const near = milestones
    .filter((m) => m.startDate && m.dueDate && m.startDate <= q.to && m.dueDate >= q.from)
    .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""))
    .slice(0, MAX_SPRINTS);
  const sprintList: Sprint[] = [];
  for (const m of near) sprintList.push((await sprints.sprint(session, group, m.id)).data);
  const scope = await scopeOf(availability, team);
  const ids = team.members.map((m) => m.gitlabUserId);
  const { paths, own } = await teamHolidays(availability, team);
  const [timeOff, holidays] = await stored(
    Promise.all([
      availability.store.timeOff(scope, ids, q.from, q.to),
      availability.store.holidays(paths, own, q.from, q.to),
    ]),
  );
  return buildCalendar({
    sprints: sprintList,
    people: team.members,
    timeOff,
    holidays,
    from: q.from,
    to: q.to,
    username: q.username,
  });
}

const presentFeed = (f: StoredFeed) => ({
  id: f.id,
  kind: f.kind,
  group: f.groupPath,
  createdAt: f.createdAt,
  lastUsedAt: f.lastUsedAt,
});

export function registerCalendarRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: CalendarDeps,
  clock: () => Date = () => new Date(),
) {
  app.openapi(calendarRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const { group, from, to, person } = c.req.valid("query");
    if (to < from || daysBetween(from, to) >= MAX_CALENDAR_DAYS) {
      return c.json(
        {
          error: "invalid_request",
          message: `Ask for up to ${MAX_CALENDAR_DAYS} days, with \`to\` on or after \`from\``,
        },
        400,
      );
    }
    try {
      const { team } = await availability.directory.team(session, group);
      const events = await loadEvents({ availability, sprints }, session, team, {
        from,
        to,
        username: person ?? null,
      });
      return c.json({ group, from, to, events }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(listFeedsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group);
      const feeds = await stored(availability.store.feeds(me.gitlabUserId, team.group.id));
      return c.json({ feeds: feeds.map(presentFeed) }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(createFeedRoute, async (c) => {
    const session = c.get("session");
    const { availability, publicUrl } = deps;
    if (!session || !availability || !publicUrl) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { kind } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const token = randomToken(32);
      const feed = await stored(
        availability.store.createFeed(
          {
            gitlabUserId: me.gitlabUserId,
            groupId: team.group.id,
            groupPath: team.group.path,
            kind,
          },
          sha256(token),
        ),
      );
      return c.json(
        { ...presentFeed(feed), url: `${publicUrl}/api/v1/calendar/feed/${token}.ics` },
        201,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteFeedRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { me } = await availability.directory.team(session, group);
      if (!(await stored(availability.store.deleteFeed(me.gitlabUserId, id)))) {
        return c.json({ error: "not_found", message: "That feed doesn't exist" }, 404);
      }
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(feedRoute, async (c) => {
    const { availability, sprints, sessions } = deps;
    const gone = (message: string) => c.json({ error: "feed_unavailable", message }, 410);
    if (!availability || !sprints || !sessions) return gone("Calendar feeds aren't set up here");
    const token = c.req.valid("param").file.replace(/\.ics$/, "");
    try {
      const feed = await stored(availability.store.useFeed(sha256(token)));
      if (!feed) return c.json({ error: "not_found", message: "No such feed" }, 404);
      const now = clock();
      const session = await sessions.latestForUser(feed.gitlabUserId, now);
      if (!session) return gone("The feed's owner needs to sign in to OpenRituals again");
      // By group ID, so a renamed group keeps working; membership is checked afresh.
      const { team, me } = await availability.directory.team(session, String(feed.groupId), {
        fresh: true,
      });
      const today = now.toISOString().slice(0, 10);
      const events = await loadEvents({ availability, sprints }, session, team, {
        from: addDays(today, -FEED_BACK_DAYS),
        to: addDays(today, FEED_AHEAD_DAYS),
        username: feed.kind === "me" ? me.username : null,
      });
      const name =
        feed.kind === "me" ? `${me.name} · ${team.group.name}` : `${team.group.name} (team)`;
      return c.body(toIcs(events, `OpenRituals: ${name}`, now), 200, {
        "content-type": "text/calendar; charset=utf-8",
        "cache-control": "private, max-age=900",
        "content-disposition": 'inline; filename="openrituals.ics"',
      });
    } catch (err) {
      const f = plainFail(err);
      if (f.body.error === "not_a_member")
        return gone("The feed's owner is no longer in the group");
      if (f.status === 401) return gone("The feed's owner needs to sign in to OpenRituals again");
      return c.json(f.body, f.status === 503 ? 503 : 502);
    }
  });
}
