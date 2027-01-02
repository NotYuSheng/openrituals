import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiError,
  AvailabilityResponseSchema,
  DatedPatternSchema,
  DEFAULT_PATTERN,
  daysBetween,
  ErrorSchema,
  type HolidayCalendar,
  HolidayCalendarsResponseSchema,
  HolidayImportResultSchema,
  HolidayImportSchema,
  HolidayInputSchema,
  MAX_RANGE_DAYS,
  patternOn,
  TimeOffInputSchema,
  TimeOffSchema,
  TimeOffTypesChangeSchema,
  TimeOffTypesResponseSchema,
  WorkingPatternSchema,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { browserOnly, gitlabFailure, json, unauthenticated } from "../http.js";
import type { Secrets, SlackApi } from "./chat.js";
import { type Member, NotAMemberError, type Team, type TeamDirectory } from "./directory.js";
import { FetchIcsError, fetchIcs } from "./fetch-ics.js";
import { IcsError, parseIcs } from "./ics.js";
import type { MemberCheck, PushSender } from "./push.js";
import {
  type AvailabilityStore,
  groupScope,
  MissingReplyError,
  SessionStartedError,
  type StoredCalendar,
  TypesInUseError,
  UnknownTypeError,
} from "./store.js";

export interface AvailabilityDeps {
  directory: TeamDirectory;
  store: AvailabilityStore;
  /** Fetches a holiday feed; defaults to fetchIcs, which refuses private addresses. */
  fetchIcs?: (url: string) => Promise<string>;
  /** Posts to a chat webhook; defaults to postWebhook, which refuses private addresses. */
  postWebhook?: (url: string, body: unknown) => Promise<void>;
  /** Calls Slack's Web API for a team's Slack app (#543); defaults to slack.com. */
  slack?: SlackApi;
  /** Encrypts a Slack bot token at rest; without it a Slack app can't be set. */
  secrets?: Secrets;
  /** Pushes notifications to browsers that take them (#173); none when push isn't set up. */
  push?: PushSender | null;
  /** Whether a browser's owner is still signed in and in the team; else it's unsubscribed. */
  pushMember?: MemberCheck | undefined;
}

export const groupParam = z
  .string()
  .min(1)
  .meta({ description: "Group full path", example: "my-team" });
const groupQuery = z.object({ group: groupParam });

export const errors = {
  400: json(ErrorSchema, "The request is invalid"),
  401: json(ErrorSchema, "Not signed in, or the GitLab session has expired"),
  403: json(ErrorSchema, "Not a member of the group, or only a lead may do this"),
  404: json(ErrorSchema, "Group, person or entry not found"),
  429: json(ErrorSchema, "GitLab rate limit reached"),
  502: json(ErrorSchema, "GitLab could not be reached or returned an error"),
  503: json(ErrorSchema, "The database is unavailable"),
};

const getRoute = createRoute({
  method: "get",
  path: "/api/v1/availability",
  tags: ["team"],
  summary: "The group's people, their working days, and time off overlapping a date range",
  request: {
    query: z.object({
      group: groupParam,
      from: z.iso.date().meta({ example: "2026-11-11" }),
      to: z.iso.date().meta({ example: "2026-12-07", description: "Inclusive" }),
    }),
  },
  responses: { 200: json(AvailabilityResponseSchema, "Availability"), ...errors },
});

const patternRoute = createRoute({
  method: "put",
  path: "/api/v1/availability/patterns/{gitlabUserId}",
  tags: ["team"],
  summary: "Set a person's usual working days (yourself, or anyone if you're a lead)",
  description:
    "From a date (#315), it applies from then on, replacing any set for later; earlier days keep theirs. Without one (or someone's first), it applies from the start, the only one.",
  request: {
    params: z.object({ gitlabUserId: z.coerce.number().int().positive() }),
    query: groupQuery,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            days: WorkingPatternSchema,
            from: z.iso.date().nullable().optional().meta({
              description: "First day it applies (#315); omitted or null: from the start",
              example: "2026-12-08",
            }),
          }),
        },
      },
    },
  },
  responses: {
    200: json(
      z.object({
        gitlabUserId: z.number().int(),
        days: WorkingPatternSchema,
        changes: z.array(DatedPatternSchema).meta({
          description: "Their patterns now, oldest first (#315)",
        }),
      }),
      "Saved",
    ),
    ...errors,
  },
});

const timeOffBody = {
  required: true,
  content: { "application/json": { schema: TimeOffInputSchema } },
};
const idParam = z.object({ id: z.string().min(1).meta({ description: "Time-off entry ID" }) });

const createRouteDef = createRoute({
  method: "post",
  path: "/api/v1/availability/time-off",
  tags: ["team"],
  summary: "Add time off (your own, or anyone's if you're a lead)",
  request: { query: groupQuery, body: timeOffBody },
  responses: { 201: json(TimeOffSchema, "Added"), ...errors },
});

const updateRouteDef = createRoute({
  method: "put",
  path: "/api/v1/availability/time-off/{id}",
  tags: ["team"],
  summary: "Change time off (your own, or anyone's if you're a lead)",
  request: { params: idParam, query: groupQuery, body: timeOffBody },
  responses: { 200: json(TimeOffSchema, "Changed"), ...errors },
});

const deleteRouteDef = createRoute({
  method: "delete",
  path: "/api/v1/availability/time-off/{id}",
  tags: ["team"],
  summary: "Remove time off (your own, or anyone's if you're a lead)",
  request: { params: idParam, query: groupQuery },
  responses: { 204: { description: "Removed" }, ...errors },
});

const typesRoute = createRoute({
  method: "get",
  path: "/api/v1/availability/time-off-types",
  tags: ["team"],
  summary: "The team's time-off types (shared by its organisation's teams)",
  request: { query: groupQuery },
  responses: { 200: json(TimeOffTypesResponseSchema, "The types, in order"), ...errors },
});

const setTypesRoute = createRoute({
  method: "put",
  path: "/api/v1/availability/time-off-types",
  tags: ["team"],
  summary:
    "Replace the time-off types: add, change, reorder or remove (Maintainers and Owners of the top-level group)",
  description:
    "Send the whole list. A type without an id is new. Time off of a removed type must be moved: name its new type in `reassign`, or the request is refused with 409.",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: TimeOffTypesChangeSchema } } },
  },
  responses: {
    200: json(TimeOffTypesResponseSchema, "Saved"),
    ...errors,
    409: json(ErrorSchema, "A removed type is still used by time off and has no type to move to"),
  },
});

/** An id for a new type, from its name, not clashing with any in `taken`. */
export function newTypeId(name: string, taken: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 34) || "type";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/**
 * Whether you can change the scope's types: a lead of the group that owns it. That's the
 * top-level group; while you can't see it, only a scope still the team's own (`group:<id>`),
 * never the organisation's, which someone else may already have linked it to.
 */
async function canEditTypes(
  deps: AvailabilityDeps,
  session: Session,
  team: Team,
  me: Member,
  scope: string,
) {
  if (team.topGroupId === null) return me.lead && scope === groupScope(team.group.id);
  if (team.topGroupId === team.group.id) return me.lead;
  try {
    return (await deps.directory.team(session, team.scope, { fresh: true })).me.lead;
  } catch {
    return false; // not a member of the top-level group
  }
}

const calendarErrors = {
  ...errors,
  422: json(ErrorSchema, "The calendar couldn't be fetched or read"),
};

const calendarsRoute = createRoute({
  method: "get",
  path: "/api/v1/availability/holiday-calendars",
  tags: ["team"],
  summary: "Holiday calendars that apply to the group: its own and its parent groups'",
  request: { query: groupQuery },
  responses: {
    200: json(HolidayCalendarsResponseSchema, "Calendars"),
    ...errors,
  },
});

const importRoute = createRoute({
  method: "post",
  path: "/api/v1/availability/holiday-calendars",
  tags: ["team"],
  summary: "Import public holidays from an .ics address or file into the group (leads only)",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: HolidayImportSchema } } },
  },
  responses: { 201: json(HolidayImportResultSchema, "Imported"), ...calendarErrors },
});

const calendarId = z.object({ id: z.string().min(1).meta({ description: "Calendar ID" }) });

const refreshRoute = createRoute({
  method: "post",
  path: "/api/v1/availability/holiday-calendars/{id}/refresh",
  tags: ["team"],
  summary: "Fetch a calendar's address again and replace its holidays (leads only)",
  request: { params: calendarId, query: groupQuery },
  responses: { 200: json(HolidayImportResultSchema, "Refreshed"), ...calendarErrors },
});

const setHolidayRoute = createRoute({
  method: "put",
  path: "/api/v1/availability/holidays/{date}",
  tags: ["team"],
  summary:
    "Add a holiday for the whole group by hand: a whole day, or half of one (leads, from a browser)",
  description: "One a date: adding again on the same date changes it. Imported ones are apart.",
  request: {
    params: z.object({ date: z.iso.date().meta({ example: "2026-12-24" }) }),
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: HolidayInputSchema } } },
  },
  responses: { 204: { description: "Saved" }, ...errors },
});

const removeHolidayRoute = createRoute({
  method: "delete",
  path: "/api/v1/availability/holidays/{date}",
  tags: ["team"],
  summary: "Remove the holiday added by hand on a date (leads, from a browser)",
  request: {
    params: z.object({ date: z.iso.date().meta({ example: "2026-12-24" }) }),
    query: groupQuery,
  },
  responses: { 204: { description: "Removed" }, ...errors },
});

const deleteCalendarRoute = createRoute({
  method: "delete",
  path: "/api/v1/availability/holiday-calendars/{id}",
  tags: ["team"],
  summary: "Remove a holiday calendar and its holidays (leads only)",
  request: { params: calendarId, query: groupQuery },
  responses: { 204: { description: "Removed" }, ...errors },
});

type Fail = { status: 400 | 401 | 403 | 404 | 422 | 429 | 502 | 503; body: ApiError };
/** What routes without a calendar to read can fail with (they never produce a 422). */
type PlainFail = { status: Exclude<Fail["status"], 422>; body: ApiError };

class HttpError extends Error {
  constructor(readonly fail: Fail) {
    super(fail.body.message);
  }
}

const deny = (status: Fail["status"], error: string, message: string) =>
  new HttpError({ status, body: { error, message } });

// The same answer for "no such entry" and "an entry you can't see", so IDs can't be probed.
const noEntry = () => deny(404, "not_found", "That time-off entry doesn't exist");

/** Self, or a lead editing a member of their group. */
function assertCanEdit(me: Member, team: Team, targetUserId: number) {
  if (!team.members.some((m) => m.gitlabUserId === targetUserId)) {
    throw deny(404, "not_found", `That person isn't a member of ${team.group.path}`);
  }
  if (targetUserId !== me.gitlabUserId && !me.lead) {
    throw deny(
      403,
      "forbidden",
      "Only group Maintainers and Owners can change other people's availability",
    );
  }
}

/** An entry in the team's scope belonging to one of its members; 404 otherwise. */
async function findEntry(deps: AvailabilityDeps, scope: string, team: Team, id: string) {
  const entry = await stored(deps.store.getTimeOff(scope, id));
  if (!entry || !team.members.some((m) => m.gitlabUserId === entry.gitlabUserId)) {
    throw noEntry();
  }
  return entry;
}

/** The group's path and its parents', lowercase: holidays in any of them apply. */
function groupPaths(team: Team): string[] {
  const parts = team.group.path.toLowerCase().split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

const ownGroup = (team: Team) => ({ id: team.group.id, path: team.group.path.toLowerCase() });

/** By GitLab ID, so a new group at a renamed group's old path doesn't get its calendars. */
const isOwnGroup = (team: Team, c: StoredCalendar) => c.groupId === team.group.id;

/** What a person sees of a calendar: the address only if they may change it. */
function present(
  { byHand, ...c }: StoredCalendar,
  editable: boolean,
  days: HolidayCalendar["days"] = [],
): HolidayCalendar {
  const source = byHand ? "hand" : c.url ? "url" : "file";
  return { ...c, source, days, url: editable ? c.url : null, editable };
}

/** Calendars and holidays that apply to the team, after catching up with any rename. */
export async function teamHolidays(deps: AvailabilityDeps, team: Team) {
  await stored(deps.store.relinkCalendars(ownGroup(team)));
  return { paths: groupPaths(team), own: ownGroup(team) };
}

function assertLead(me: Member, team: Team) {
  if (!me.lead) {
    throw deny(
      403,
      "forbidden",
      `Only Maintainers and Owners of ${team.group.path} can change its holiday calendars`,
    );
  }
}

/** A calendar belonging to this very group; 404 otherwise (parents' are changed from there). */
async function findCalendar(deps: AvailabilityDeps, team: Team, id: string) {
  const c = await stored(deps.store.getCalendar(id));
  if (!c || !isOwnGroup(team, c)) {
    throw deny(404, "not_found", `That calendar doesn't belong to ${team.group.path}`);
  }
  return c;
}

/** Fetches (when given a URL) and parses a calendar, mapping failures to 422. */
async function readCalendar(
  deps: AvailabilityDeps,
  source: { url?: string | undefined; ics?: string | undefined },
) {
  try {
    const text = source.url ? await (deps.fetchIcs ?? fetchIcs)(source.url) : (source.ics ?? "");
    const parsed = parseIcs(text);
    if (!parsed.holidays.length) {
      throw new IcsError("No dated events found in that calendar");
    }
    return parsed;
  } catch (err) {
    if (err instanceof IcsError || err instanceof FetchIcsError) {
      throw deny(422, "invalid_calendar", err.message);
    }
    throw err;
  }
}

/** Where the team's availability is stored, following any rename of its top-level group. */
export const scopeOf = (deps: AvailabilityDeps, team: Team) =>
  stored(
    deps.store.resolveScope({
      groupId: team.group.id,
      topGroupId: team.topGroupId,
      topPath: team.scope,
    }),
  );

/** A storage (database) failure, kept apart from GitLab failures so it maps to 503. */
class StorageError extends Error {}

/** Runs a store call, marking any failure as a storage failure. */
export async function stored<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    // The store's own refusals are answers, not storage failures.
    if (
      err instanceof TypesInUseError ||
      err instanceof UnknownTypeError ||
      err instanceof MissingReplyError ||
      err instanceof SessionStartedError
    ) {
      throw err;
    }
    console.error("Availability storage failed", err);
    throw new StorageError(String(err));
  }
}

export function plainFail(err: unknown): PlainFail {
  const f = toFail(err);
  return f.status === 422 ? { status: 400, body: f.body } : { status: f.status, body: f.body };
}

function toFail(err: unknown): Fail {
  if (err instanceof HttpError) return err.fail;
  if (err instanceof UnknownTypeError) {
    return { status: 400, body: { error: "invalid_request", message: err.message } };
  }
  if (err instanceof MissingReplyError) {
    return { status: 404, body: { error: "not_found", message: err.message } };
  }
  if (err instanceof NotAMemberError)
    return { status: 403, body: { error: "not_a_member", message: err.message } };
  if (err instanceof StorageError) {
    return {
      status: 503,
      body: { error: "database_unavailable", message: "The database is unavailable; try again" },
    };
  }
  return gitlabFailure(err);
}

export function registerAvailabilityRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: AvailabilityDeps | null,
) {
  app.openapi(getRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { group, from, to } = c.req.valid("query");
    if (to < from) {
      return c.json({ error: "invalid_request", message: "`to` is before `from`" }, 400);
    }
    if (daysBetween(from, to) >= MAX_RANGE_DAYS) {
      return c.json(
        { error: "invalid_request", message: `Ask for at most ${MAX_RANGE_DAYS} days at a time` },
        400,
      );
    }
    try {
      const { team, me } = await deps.directory.team(session, group);
      const scope = await scopeOf(deps, team);
      const ids = team.members.map((m) => m.gitlabUserId);
      const { paths, own } = await teamHolidays(deps, team);
      const [patterns, timeOff, holidays, types] = await stored(
        Promise.all([
          deps.store.patternChanges(scope, ids),
          deps.store.timeOff(scope, ids, from, to),
          deps.store.holidays(paths, own, from, to),
          deps.store.timeOffTypes(scope),
        ]),
      );
      return c.json(
        {
          group: team.group,
          from,
          to,
          me: { gitlabUserId: me.gitlabUserId, lead: me.lead },
          people: team.members.map((m) => ({
            gitlabUserId: m.gitlabUserId,
            username: m.username,
            name: m.name,
            avatarUrl: m.avatarUrl,
            lead: m.lead,
            pattern: patternOn(patterns.get(m.gitlabUserId) ?? [], from),
            patternSet: patterns.has(m.gitlabUserId),
            changes: patterns.get(m.gitlabUserId) ?? [],
          })),
          timeOff,
          holidays,
          types,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(patternRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { gitlabUserId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { days, from } = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertCanEdit(me, team, gitlabUserId);
      const scope = await scopeOf(deps, team);
      await stored(deps.store.setPattern(scope, gitlabUserId, days, me.gitlabUserId, from ?? null));
      const changes = (await stored(deps.store.patternChanges(scope, [gitlabUserId]))).get(
        gitlabUserId,
      );
      return c.json({ gitlabUserId, days, changes: changes ?? [] }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(createRouteDef, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertCanEdit(me, team, input.gitlabUserId);
      const scope = await scopeOf(deps, team);
      const created = await stored(
        deps.store.createTimeOff(scope, { ...input, createdBy: me.gitlabUserId }),
      );
      return c.json(created, 201);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(updateRouteDef, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      const scope = await scopeOf(deps, team);
      const existing = await findEntry(deps, scope, team, id);
      // Moving an entry to someone else needs rights over both people.
      assertCanEdit(me, team, existing.gitlabUserId);
      assertCanEdit(me, team, input.gitlabUserId);
      const updated = await stored(deps.store.updateTimeOff(scope, id, input));
      if (!updated) throw noEntry();
      return c.json(updated, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteRouteDef, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      const scope = await scopeOf(deps, team);
      const existing = await findEntry(deps, scope, team, id);
      assertCanEdit(me, team, existing.gitlabUserId);
      await stored(deps.store.deleteTimeOff(scope, id));
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(typesRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await deps.directory.team(session, group);
      const scope = await scopeOf(deps, team);
      const [types, editable] = await Promise.all([
        stored(deps.store.timeOffTypes(scope)),
        canEditTypes(deps, session, team, me, scope),
      ]);
      return c.json({ types, editable }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(setTypesRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const change = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      const scope = await scopeOf(deps, team);
      if (!(await canEditTypes(deps, session, team, me, scope))) {
        throw deny(
          403,
          "forbidden",
          `Only Maintainers and Owners of ${team.scope} can change its time-off types`,
        );
      }
      // New ids never reuse a current type's id, even one being removed: its time off would
      // silently become the new type instead of going where `reassign` says.
      const current = await stored(deps.store.timeOffTypes(scope));
      const taken = new Set([
        ...current.map((x) => x.id),
        ...change.types.flatMap((x) => (x.id ? [x.id] : [])),
      ]);
      const types = change.types.map((x) => ({ ...x, id: x.id ?? newTypeId(x.name, taken) }));
      const saved = await stored(deps.store.replaceTimeOffTypes(scope, types, change.reassign));
      return c.json({ types: saved, editable: true }, 200);
    } catch (err) {
      if (err instanceof TypesInUseError) {
        return c.json({ error: "type_in_use", message: err.message }, 409);
      }
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(calendarsRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      let { team, me } = await deps.directory.team(session, group);
      // Leads see feed addresses, which can hold secrets: confirm the role with GitLab first.
      if (me.lead) ({ team, me } = await deps.directory.team(session, group, { fresh: true }));
      const { paths, own } = await teamHolidays(deps, team);
      const calendars = await stored(deps.store.calendars(paths, own));
      return c.json(
        {
          calendars: await Promise.all(
            calendars.map(async (cal) =>
              present(
                cal,
                me.lead && isOwnGroup(team, cal),
                cal.byHand ? await stored(deps.store.calendarDays(cal.id)) : [],
              ),
            ),
          ),
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(importRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertLead(me, team);
      const parsed = await readCalendar(deps, body);
      const calendar = await stored(
        deps.store.createCalendar(
          {
            groupId: team.group.id,
            groupPath: team.group.path.toLowerCase(),
            name: body.name,
            url: body.url ?? null,
            importedBy: me.gitlabUserId,
          },
          parsed.holidays,
        ),
      );
      return c.json({ calendar: present(calendar, true), skipped: parsed.skipped }, 201);
    } catch (err) {
      const f = toFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(refreshRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertLead(me, team);
      const existing = await findCalendar(deps, team, id);
      if (!existing.url) {
        throw deny(
          400,
          "invalid_request",
          existing.byHand
            ? "Those holidays were added by hand; change them one by one"
            : "That calendar was uploaded as a file; upload it again",
        );
      }
      const parsed = await readCalendar(deps, { url: existing.url });
      const calendar = await stored(
        deps.store.replaceHolidays(id, parsed.holidays, me.gitlabUserId),
      );
      if (!calendar)
        throw deny(404, "not_found", `That calendar doesn't belong to ${team.group.path}`);
      return c.json({ calendar: present(calendar, true), skipped: parsed.skipped }, 200);
    } catch (err) {
      const f = toFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(setHolidayRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    // It changes everyone's days: a person's to do, as other team settings (#600 review).
    const refused = browserOnly(session);
    if (refused) return c.json(refused, 403);
    const { date } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertLead(me, team);
      await stored(
        deps.store.setHoliday(
          { groupId: team.group.id, groupPath: team.group.path.toLowerCase() },
          date,
          body,
          me.gitlabUserId,
        ),
      );
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(removeHolidayRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    // It changes everyone's days: a person's to do, as other team settings (#600 review).
    const refused = browserOnly(session);
    if (refused) return c.json(refused, 403);
    const { date } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertLead(me, team);
      await stored(
        deps.store.setHoliday(
          { groupId: team.group.id, groupPath: team.group.path.toLowerCase() },
          date,
          null,
          me.gitlabUserId,
        ),
      );
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteCalendarRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertLead(me, team);
      await findCalendar(deps, team, id);
      await stored(deps.store.deleteCalendar(id));
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
