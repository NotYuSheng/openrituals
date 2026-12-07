import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  addDays,
  type DatedSprint,
  type NextRituals,
  NextRitualsSchema,
  nextRefinement,
  nextRitual,
  weekdayIndex,
  zonedNow,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import type { Team } from "./directory.js";
import { settingsOf } from "./health.js";
import { ownMilestone } from "./planning.js";
import type { RetroStore } from "./retro-store.js";
import {
  type AvailabilityDeps,
  errors,
  groupParam,
  plainFail,
  stored,
  teamHolidays,
} from "./routes.js";

/** Sprints looked back over, and ahead, for the last one that had a retro or session. */
const LOOK_BACK = 12;
const LOOK_AHEAD = 6;

const nextRoute = createRoute({
  method: "get",
  path: "/api/v1/rituals/next",
  tags: ["rituals"],
  summary:
    "When the next retro, sprint session and refinement meeting are due, by the team's cadence (#133, #358)",
  request: {
    query: z.object({
      group: groupParam,
      today: z.iso.date().optional().meta({ description: "Today in your time zone" }),
      timeZone: z.string().max(64).optional().meta({
        description: "Your time zone, for a team that hasn't set one (a scheduled session's day)",
      }),
    }),
  },
  responses: { 200: json(NextRitualsSchema, "The next retro and session"), ...errors },
});

export function registerCadenceRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: {
    availability: AvailabilityDeps | null;
    sprints: SprintService | null;
    retros: RetroStore | null;
  },
  clock: () => Date = () => new Date(),
) {
  app.openapi(nextRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const { group, today: asked, timeZone } = c.req.valid("query");
    const today = asked ?? clock().toISOString().slice(0, 10);
    try {
      const { team } = await availability.directory.team(session, group);
      return c.json(
        await nextRituals({ ...deps, availability, sprints }, session, team, today, timeZone),
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/**
 * When the next retro and sprint session are due, by the team's cadence (#133); also what the
 * prep checklist (#204) is for.
 */
export async function nextRituals(
  deps: { availability: AvailabilityDeps; sprints: SprintService; retros: RetroStore | null },
  session: Session,
  team: Team,
  today: string,
  /** The asker's time zone, for a team that hasn't set one (#242). */
  askerZone?: string,
): Promise<NextRituals> {
  const { availability, sprints } = deps;
  const group = team.group.path;
  const [settings, milestones, retros] = await Promise.all([
    settingsOf(availability, team),
    sprints.milestones(session, group),
    deps.retros ? stored(deps.retros.list(team.group.id)) : Promise.resolve([]),
  ]);
  // The team's own sprints: a parent group's release milestone isn't one.
  const dated: DatedSprint[] = milestones.data
    .filter((m): m is typeof m & { dueDate: string } => Boolean(m.dueDate))
    .filter((m) => ownMilestone(m, team.group.path))
    .map((m) => ({ id: m.id, title: m.title, startDate: m.startDate, dueDate: m.dueDate }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  // A session counts as held once it was run: an item started, notes or decisions.
  // The same sprints for both: recent ones and those ahead (planned early counts only once
  // its date has passed, see nextRitual).
  const checked = [
    ...dated.filter((s) => s.dueDate < today).slice(-LOOK_BACK),
    ...dated.filter((s) => s.dueDate >= today).slice(0, LOOK_AHEAD),
  ];
  const inRange = new Set(checked.map((s) => s.id));
  // A session a lead scheduled for a particular day (#242) is held then, whatever the cadence
  // says: its date in the team's time zone.
  const known = (z: string | undefined): z is string => {
    if (!z) return false;
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: z });
      return true;
    } catch {
      return false;
    }
  };
  const zone = settings.standup.timeZone ?? (known(askerZone) ? askerZone : "UTC");
  // The team's holidays, so a session on "the next working day" doesn't land on one.
  const { paths, own } = await teamHolidays(availability, team);
  const holidays = new Set(
    (await stored(availability.store.holidays(paths, own, today, addDays(today, 120)))).map(
      (h) => h.date,
    ),
  );
  const workday = (d: string) => weekdayIndex(d) < 5 && !holidays.has(d);
  const dates = new Map<string, string>();
  const sessions = await Promise.all(
    checked.map(async (s) => {
      const st = await stored(availability.store.getSession(team.group.id, s.id));
      if (st?.scheduledAt) dates.set(s.id, zonedNow(zone, new Date(st.scheduledAt)).date);
      const ran = st && (st.itemStartedAt || st.notes || Object.keys(st.decisions).length);
      return ran ? s.id : null;
    }),
  );
  const { cadence } = settings;
  return {
    retro: nextRitual({
      sprints: dated,
      held: new Set(retros.map((r) => r.milestoneId).filter((id) => inRange.has(id))),
      every: cadence.retroEvery,
      day: cadence.retroDay,
      today,
      // A retro held in the session (the same day) moves with it.
      ...(cadence.retroDay === cadence.sessionDay && { dates }),
      workday,
    }),
    session: nextRitual({
      sprints: dated,
      held: new Set(sessions.filter((s): s is string => s !== null)),
      every: cadence.sessionEvery,
      day: cadence.sessionDay,
      today,
      dates,
      workday,
    }),
    refinement: nextRefinement({ sprints: dated, day: cadence.refinementDay, today, workday }),
    refinementDay: cadence.refinementDay,
  };
}
