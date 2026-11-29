import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiError,
  AvailabilityResponseSchema,
  DEFAULT_PATTERN,
  daysBetween,
  ErrorSchema,
  TimeOffInputSchema,
  TimeOffSchema,
  WorkingPatternSchema,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { gitlabFailure, json, unauthenticated } from "../http.js";
import { type Member, NotAMemberError, type Team, type TeamDirectory } from "./directory.js";
import type { AvailabilityStore } from "./store.js";

/** Longest range one availability request can cover, in days. */
export const MAX_RANGE_DAYS = 186;

export interface AvailabilityDeps {
  directory: TeamDirectory;
  store: AvailabilityStore;
}

const groupParam = z.string().min(1).meta({ description: "Group full path", example: "my-team" });
const groupQuery = z.object({ group: groupParam });

const errors = {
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
  request: {
    params: z.object({ gitlabUserId: z.coerce.number().int().positive() }),
    query: groupQuery,
    body: {
      required: true,
      content: { "application/json": { schema: z.object({ days: WorkingPatternSchema }) } },
    },
  },
  responses: {
    200: json(z.object({ gitlabUserId: z.number().int(), days: WorkingPatternSchema }), "Saved"),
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

type Fail = { status: 400 | 401 | 403 | 404 | 429 | 502 | 503; body: ApiError };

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
async function findEntry(deps: AvailabilityDeps, team: Team, id: string) {
  const entry = await stored(deps.store.getTimeOff(team.scope, id));
  if (!entry || !team.members.some((m) => m.gitlabUserId === entry.gitlabUserId)) {
    throw noEntry();
  }
  return entry;
}

/** A storage (database) failure, kept apart from GitLab failures so it maps to 503. */
class StorageError extends Error {}

/** Runs a store call, marking any failure as a storage failure. */
async function stored<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    console.error("Availability storage failed", err);
    throw new StorageError(String(err));
  }
}

function toFail(err: unknown): Fail {
  if (err instanceof HttpError) return err.fail;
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
      const ids = team.members.map((m) => m.gitlabUserId);
      const [patterns, timeOff] = await stored(
        Promise.all([
          deps.store.patterns(team.scope, ids),
          deps.store.timeOff(team.scope, ids, from, to),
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
            pattern: patterns.get(m.gitlabUserId) ?? DEFAULT_PATTERN,
            patternSet: patterns.has(m.gitlabUserId),
          })),
          timeOff,
        },
        200,
      );
    } catch (err) {
      const f = toFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(patternRoute, async (c) => {
    const session = c.get("session");
    if (!session || !deps) return c.json(unauthenticated, 401);
    const { gitlabUserId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { days } = c.req.valid("json");
    try {
      const { team, me } = await deps.directory.team(session, group, { fresh: true });
      assertCanEdit(me, team, gitlabUserId);
      await stored(deps.store.setPattern(team.scope, gitlabUserId, days, me.gitlabUserId));
      return c.json({ gitlabUserId, days }, 200);
    } catch (err) {
      const f = toFail(err);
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
      const created = await stored(
        deps.store.createTimeOff(team.scope, { ...input, createdBy: me.gitlabUserId }),
      );
      return c.json(created, 201);
    } catch (err) {
      const f = toFail(err);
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
      const existing = await findEntry(deps, team, id);
      // Moving an entry to someone else needs rights over both people.
      assertCanEdit(me, team, existing.gitlabUserId);
      assertCanEdit(me, team, input.gitlabUserId);
      const updated = await stored(deps.store.updateTimeOff(team.scope, id, input));
      if (!updated) throw noEntry();
      return c.json(updated, 200);
    } catch (err) {
      const f = toFail(err);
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
      const existing = await findEntry(deps, team, id);
      assertCanEdit(me, team, existing.gitlabUserId);
      await stored(deps.store.deleteTimeOff(team.scope, id));
      return c.body(null, 204);
    } catch (err) {
      const f = toFail(err);
      return c.json(f.body, f.status);
    }
  });
}
