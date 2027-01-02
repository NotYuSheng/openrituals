import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type CapacityInput,
  CapacityResponseSchema,
  DEFAULT_PATTERN,
  daysBetween,
  HOURS_PER_DAY,
  holidayDates,
  MAX_RANGE_DAYS,
  patternOn,
  sprintCapacity,
  type TeamMember,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import {
  type AvailabilityDeps,
  errors,
  groupParam,
  plainFail,
  scopeOf,
  stored,
  teamHolidays,
} from "./routes.js";

const capacityRoute = createRoute({
  method: "get",
  path: "/api/v1/capacity",
  tags: ["team"],
  summary: "Each person's available days in a sprint against their estimated and spent work",
  description:
    "Available days are the working pattern less time off and public holidays between the " +
    "milestone's start and due dates. Estimates and time spent come from GitLab time tracking " +
    "on the sprint's tickets; a ticket with several assignees counts an equal share for each.",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).meta({
        description: "Milestone global ID (preferred) or title",
        example: "gid://gitlab/Milestone/1",
      }),
      today: z.iso.date().optional().meta({
        description: "For days left: today in your time zone. Defaults to the server's UTC date",
      }),
    }),
  },
  responses: { 200: json(CapacityResponseSchema, "Capacity"), ...errors },
});

/**
 * What capacity and health are computed from: the sprint (through the person's cache), the
 * team, their working patterns, time off and holidays in the sprint.
 */
export async function loadSprintInput(
  availability: AvailabilityDeps,
  sprints: SprintService,
  session: Session,
  q: { group: string; milestone: string; today: string; fresh?: boolean; refresh?: boolean },
) {
  // Membership first: a refused request mustn't fetch (and keep refreshing) the sprint.
  const { team, me } = await availability.directory.team(session, q.group);
  const { data: sprint, sync } = q.fresh
    ? await sprints.sprintFresh(session, q.group, q.milestone)
    : await sprints.sprint(session, q.group, q.milestone, q.refresh);
  const { startDate: from, dueDate: to } = sprint.milestone;
  // Milestones longer than a sprint (a release, a year) still get their work totals; only
  // the day counts are left out, as for a milestone without dates.
  const dated = Boolean(from && to && to >= from && daysBetween(from, to) < MAX_RANGE_DAYS);
  const scope = await scopeOf(availability, team);
  const ids = team.members.map((m) => m.gitlabUserId);
  const { paths, own } = await teamHolidays(availability, team);
  const [patterns, timeOff, holidays] =
    dated && from && to
      ? await stored(
          Promise.all([
            availability.store.patternChanges(scope, ids),
            availability.store.timeOff(scope, ids, from, to),
            availability.store.holidays(paths, own, from, to),
          ]),
        )
      : [new Map(), [], []];
  const people: TeamMember[] = team.members.map((m) => ({
    gitlabUserId: m.gitlabUserId,
    username: m.username,
    name: m.name,
    avatarUrl: m.avatarUrl,
    lead: m.lead,
    // Each day counts with the pattern in effect that day (#315).
    pattern: patternOn(patterns.get(m.gitlabUserId) ?? [], from ?? q.today),
    patternSet: patterns.has(m.gitlabUserId),
    changes: patterns.get(m.gitlabUserId) ?? [],
  }));
  const input: CapacityInput = {
    sprint: dated
      ? sprint
      : { ...sprint, milestone: { ...sprint.milestone, startDate: null, dueDate: null } },
    people,
    timeOff,
    holidays: holidayDates(holidays),
    today: q.today,
    // Listed with their work, without days (#313).
    notCounted: team.members.filter((m) => !m.works).map((m) => m.username),
    excluded: team.everyone
      .filter((m) => !team.members.some((x) => x.gitlabUserId === m.gitlabUserId))
      .map((m) => m.username),
  };
  return { team, me, sprint, sync, input };
}

export function registerCapacityRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
  clock: () => Date = () => new Date(),
) {
  app.openapi(capacityRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const { group, milestone, today = clock().toISOString().slice(0, 10) } = c.req.valid("query");
    try {
      const { sprint, sync, input } = await loadSprintInput(availability, sprints, session, {
        group,
        milestone,
        today,
      });
      const result = sprintCapacity(input);
      return c.json(
        {
          group,
          milestone: sprint.milestone,
          today,
          hoursPerDay: HOURS_PER_DAY,
          ...result,
          truncated: sprint.truncated,
          sync,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
