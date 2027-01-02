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
  type Milestone,
  type RitualKind,
  readTeamSettings,
  type Sprint,
  type TeamEvent,
  TeamEventInputSchema,
  TeamEventSchema,
} from "@openrituals/shared";
import { randomToken, sha256 } from "../auth/crypto.js";
import type { AuthVariables } from "../auth/routes.js";
import type { Session, SessionStore } from "../auth/sessions.js";
import { browserOnly, json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { type DatedRitual, ritualsBetween } from "./cadence.js";
import type { Member, Team } from "./directory.js";
import { toIcs } from "./ics-writer.js";
import type { RetroStore } from "./retro-store.js";
import {
  type AvailabilityDeps,
  errors,
  groupParam,
  plainFail,
  scopeOf,
  stored,
  teamHolidays,
} from "./routes.js";
import type { StoredFeed, StoredTeamEvent } from "./store.js";

/** What a ritual's page opens on: the retro opened for it, or else its sprint. */
const ritualParams = (r: DatedRitual): Record<string, string> =>
  r.ritual === "retro" && r.retroId ? { retro: r.retroId } : { milestone: r.milestone.id };

/** Each ritual's page in the app, for links from feeds. */
const RITUAL_PATH: Record<RitualKind, string> = {
  retro: "/rituals/retro",
  session: "/rituals",
  refinement: "/rituals/refinement",
};

export interface CalendarDeps {
  availability: AvailabilityDeps | null;
  sprints: SprintService | null;
  /** For which sprints had a retro (#361); without it, only planned retros show. */
  retros: RetroStore | null;
  sessions: SessionStore | null;
  /** Origin people open, for feed addresses. */
  publicUrl: string | null;
}

/** Milestones read per request at most (a feed's half year holds more): the nearest ones. */
const MAX_SPRINTS = 8;
const MAX_FEED_SPRINTS = 24;
/** What a feed covers: a month back, half a year ahead. */
const FEED_BACK_DAYS = 31;
const FEED_AHEAD_DAYS = 183;

const groupQuery = z.object({ group: groupParam });

const calendarRoute = createRoute({
  method: "get",
  path: "/api/v1/calendar",
  tags: ["team"],
  summary:
    "Sprint dates, rituals, team events, ticket starts and due dates, time off and holidays in a date range",
  request: {
    query: z.object({
      group: groupParam,
      from: z.iso.date().meta({ example: "2026-11-30" }),
      to: z.iso.date().meta({ example: "2026-12-31", description: "Inclusive" }),
      person: z.string().min(1).optional().meta({
        description: "A username: only their tickets and time off (sprints and holidays stay)",
      }),
      today: z.iso.date().optional().meta({
        description: "Today in your time zone, for which rituals are past and which planned",
      }),
      timeZone: z.string().max(64).optional().meta({
        description: "Your time zone, for a team that hasn't set one (a scheduled session's day)",
      }),
      spans: z
        .enum(["true", "false"])
        .default("false")
        .transform((v) => v === "true")
        .meta({
          description:
            "A ticket with both dates as one `ticket` event from start to due (for bars); otherwise a `start` and a `due` event",
        }),
      refresh: z.enum(["true", "false"]).optional().meta({
        description:
          "Read sprints and tickets from GitLab now, not a copy a few minutes old (#577)",
      }),
    }),
  },
  responses: { 200: json(CalendarResponseSchema, "Events"), ...errors },
});

const eventIdParam = z.object({ id: z.string().min(1).meta({ description: "Team event ID" }) });

const createEventRoute = createRoute({
  method: "post",
  path: "/api/v1/calendar/events",
  tags: ["team"],
  summary: "Add a team event to the Calendar (any team member)",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: TeamEventInputSchema } } },
  },
  responses: { 201: json(TeamEventSchema, "Added"), ...errors },
});

const updateEventRoute = createRoute({
  method: "put",
  path: "/api/v1/calendar/events/{id}",
  tags: ["team"],
  summary: "Change a team event (its author, or a Maintainer or Owner)",
  request: {
    params: eventIdParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: TeamEventInputSchema } } },
  },
  responses: { 200: json(TeamEventSchema, "Changed"), ...errors },
});

const deleteEventRoute = createRoute({
  method: "delete",
  path: "/api/v1/calendar/events/{id}",
  tags: ["team"],
  summary: "Remove a team event (its author, or a Maintainer or Owner)",
  request: { params: eventIdParam, query: groupQuery },
  responses: { 204: { description: "Removed" }, ...errors },
});

/** Fails the request with a status; plainFail passes it on. */
class EventError extends Error {
  constructor(
    readonly status: 403 | 404,
    readonly error: string,
    message: string,
  ) {
    super(message);
  }
}

/** An event nobody works during changes everyone's days (#601): a lead's to do, in a browser. */
function assertDayOff(session: Session, me: Member) {
  if (!me.lead) {
    throw new EventError(
      403,
      "forbidden",
      "Only a Maintainer or Owner can say nobody works during an event, or change one that does",
    );
  }
  const token = browserOnly(session);
  if (token) throw new EventError(403, token.error, token.message);
}

/** Who's changing it, for the write's own check: what was read may have changed since. */
const actor = (session: Session, me: Member) => ({
  gitlabUserId: me.gitlabUserId,
  lead: me.lead,
  daysOff: me.lead && !browserOnly(session),
});

/** The team's event, which `me` may change; 404 when it isn't the team's (so IDs can't be probed). */
async function editableEvent(deps: AvailabilityDeps, team: Team, me: Member, id: string) {
  const e = await stored(deps.store.getTeamEvent(team.group.id, id));
  if (!e) throw new EventError(404, "not_found", "That event doesn't exist");
  if (!me.lead && e.createdBy !== me.gitlabUserId) {
    throw new EventError(
      403,
      "forbidden",
      "Only the person who added an event, or a Maintainer or Owner, can change it",
    );
  }
  return e;
}

const eventFail = (err: unknown) =>
  err instanceof EventError
    ? { status: err.status, body: { error: err.error, message: err.message } }
    : plainFail(err);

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
    410: json(
      ErrorSchema,
      "The owner has no sign-in left or left the group, or the group is gone: unsubscribe",
    ),
    429: json(ErrorSchema, "GitLab rate limit reached; try again later"),
    502: json(ErrorSchema, "GitLab could not be reached"),
    503: json(ErrorSchema, "The database is unavailable"),
  },
});

/**
 * Milestones whose dates touch from–to, the `max` nearest `focus` (a milestone running over it
 * counts as nearest). Undated milestones have no place on a calendar.
 */
export function nearestSprints<M extends Pick<Milestone, "startDate" | "dueDate">>(
  milestones: readonly M[],
  q: { from: string; to: string; focus: string; maxSprints: number },
): M[] {
  const distance = (start: string, end: string) =>
    q.focus < start ? daysBetween(q.focus, start) : q.focus > end ? daysBetween(end, q.focus) : 0;
  return milestones
    .flatMap((m) =>
      m.startDate && m.dueDate && m.startDate <= q.to && m.dueDate >= q.from
        ? [{ m, d: distance(m.startDate, m.dueDate) }]
        : [],
    )
    .sort((a, b) => a.d - b.d)
    .slice(0, q.maxSprints)
    .map((x) => x.m);
}

/** Events for the team in from–to, read as `session`. */
async function loadEvents(
  deps: {
    availability: AvailabilityDeps;
    sprints: SprintService;
    retros: RetroStore | null;
    publicUrl: string | null;
  },
  session: Session,
  team: Team,
  q: {
    from: string;
    to: string;
    username: string | null;
    /** Sprints nearest this date are kept when there are too many. */
    focus: string;
    maxSprints: number;
    ticketSpans?: boolean;
    refresh?: boolean;
    /** The asker's today and time zone, for rituals; a feed goes by the team's. */
    today?: string | undefined;
    askerZone?: string | undefined;
    now: Date;
  },
) {
  const { availability, sprints } = deps;
  const group = team.group.path;
  const { data: milestones } = await sprints.milestones(session, group, q.refresh);
  const near = nearestSprints(milestones, q);
  const sprintList: Sprint[] = [];
  for (const m of near)
    sprintList.push((await sprints.sprint(session, group, m.id, q.refresh)).data);
  const scope = await scopeOf(availability, team);
  const ids = team.members.map((m) => m.gitlabUserId);
  const { paths, own } = await teamHolidays(availability, team);
  const [[timeOff, holidays, types, teamEvents, saved], rituals] = await Promise.all([
    stored(
      Promise.all([
        availability.store.timeOff(scope, ids, q.from, q.to),
        availability.store.holidays(paths, own, q.from, q.to),
        availability.store.timeOffTypes(scope),
        availability.store.teamEvents(team.group.id, q.from, q.to),
        availability.store.getSettings(team.group.id),
      ]),
    ),
    // The rituals are a help: without them, the rest of the Calendar still shows.
    ritualsBetween(deps, session, team, q, q.now).catch((err: unknown) => {
      console.warn("calendar: rituals left out:", err instanceof Error ? err.message : err);
      return [];
    }),
  ]);
  const link = (r: DatedRitual) =>
    deps.publicUrl
      ? `${deps.publicUrl}${RITUAL_PATH[r.ritual]}?${new URLSearchParams({ group, ...ritualParams(r) })}`
      : null;
  const { dueDateMeans } = readTeamSettings(saved).settings.planning;
  const events = buildCalendar({
    sprints: sprintList,
    people: team.members,
    timeOff,
    holidays,
    types,
    teamEvents,
    from: q.from,
    to: q.to,
    username: q.username,
    ticketSpans: q.ticketSpans ?? false,
    dueDateMeans,
    rituals: rituals.map((r) => ({ ...r, url: link(r) })),
  });
  return { events, teamEvents, dueDateMeans };
}

/** A stored event as a person sees it: its author's name, and whether they may change it. */
export function presentTeamEvent(e: StoredTeamEvent, team: Team, me: Member): TeamEvent {
  const author = team.everyone.find((m) => m.gitlabUserId === e.createdBy);
  return {
    id: e.id,
    title: e.title,
    startDate: e.startDate,
    endDate: e.endDate,
    note: e.note,
    portion: e.portion,
    nobodyWorks: e.nobodyWorks,
    createdBy: { gitlabUserId: e.createdBy, name: author?.name ?? `User ${e.createdBy}` },
    editable: me.lead || (me.gitlabUserId === e.createdBy && !e.nobodyWorks),
  };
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
    const { availability, sprints, retros, publicUrl } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const { group, from, to, person, spans, today, timeZone, refresh } = c.req.valid("query");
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
      const { team, me } = await availability.directory.team(session, group);
      const { events, teamEvents, dueDateMeans } = await loadEvents(
        { availability, sprints, retros, publicUrl },
        session,
        team,
        {
          from,
          to,
          username: person ?? null,
          focus: from,
          maxSprints: MAX_SPRINTS,
          refresh: refresh === "true",
          ticketSpans: spans,
          today,
          askerZone: timeZone,
          now: clock(),
        },
      );
      return c.json(
        {
          group,
          from,
          to,
          events,
          teamEvents: teamEvents.map((e) => presentTeamEvent(e, team, me)),
          dueDateMeans,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(createEventRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      if (input.nobodyWorks) assertDayOff(session, me);
      const created = await stored(
        availability.store.createTeamEvent(team.group.id, input, me.gitlabUserId),
      );
      return c.json(presentTeamEvent(created, team, me), 201);
    } catch (err) {
      const f = eventFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(updateEventRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const was = await editableEvent(availability, team, me, id);
      if (was.nobodyWorks || input.nobodyWorks) assertDayOff(session, me);
      const updated = await stored(
        availability.store.updateTeamEvent(team.group.id, id, input, actor(session, me)),
      );
      if (!updated) throw new EventError(404, "not_found", "That event doesn't exist");
      return c.json(presentTeamEvent(updated, team, me), 200);
    } catch (err) {
      const f = eventFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteEventRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const was = await editableEvent(availability, team, me, id);
      if (was.nobodyWorks) assertDayOff(session, me);
      // Checked again in the delete itself, so a change in between can't slip past.
      if (
        !(await stored(availability.store.deleteTeamEvent(team.group.id, id, actor(session, me))))
      ) {
        throw new EventError(404, "not_found", "That event doesn't exist");
      }
      return c.body(null, 204);
    } catch (err) {
      const f = eventFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(listFeedsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const tokenDenied = browserOnly(session);
    if (tokenDenied) return c.json(tokenDenied, 403);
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
    if (!session || !availability) return c.json(unauthenticated, 401);
    const tokenDenied = browserOnly(session);
    if (tokenDenied) return c.json(tokenDenied, 403);
    if (!publicUrl) {
      return c.json(
        { error: "feeds_unavailable", message: "Calendar feeds need PUBLIC_URL to be set" },
        503,
      );
    }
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
    const tokenDenied = browserOnly(session);
    if (tokenDenied) return c.json(tokenDenied, 403);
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
    const { availability, sprints, sessions, retros, publicUrl } = deps;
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
      const { events } = await loadEvents(
        { availability, sprints, retros, publicUrl },
        session,
        team,
        {
          from: addDays(today, -FEED_BACK_DAYS),
          to: addDays(today, FEED_AHEAD_DAYS),
          username: feed.kind === "me" ? me.username : null,
          focus: today,
          maxSprints: MAX_FEED_SPRINTS,
          now,
        },
      );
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
      // Permanent: the group is gone or out of reach. Tell calendar apps to stop asking.
      if (f.status === 403 || f.status === 404) {
        return gone("The feed's group no longer exists, or its owner can't see it");
      }
      if (f.status === 429) return c.json(f.body, 429);
      return c.json(f.body, f.status === 503 ? 503 : 502);
    }
  });
}
