import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  addDays,
  type DatedSprint,
  holidayDates,
  type NextRituals,
  NextRitualsSchema,
  nextRefinement,
  nextRitual,
  type RitualKind,
  type RitualOccurrence,
  refinementSchedule,
  ritualSchedule,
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
  deps: RitualDeps,
  session: Session,
  team: Team,
  today: string,
  /** The asker's time zone, for a team that hasn't set one (#242). */
  askerZone?: string,
  /**
   * For getting ready (#488): a session started on its day is over, and so is the retro held
   * in it the same day; what's next is the one after. Otherwise it's next until its day passes.
   */
  begunIsHeld = false,
): Promise<NextRituals> {
  const p = await ritualPlan(deps, session, team, today, { askerZone });
  const { cadence } = p;
  const begunOn = begunIsHeld ? p.session.heldOn : undefined;
  // The retro is in the session when it falls on that sprint's session day (#235): by its own
  // date, whatever the settings say (#489 review). Its session started on or after the retro's
  // day, with that day not passed, is that same day: a retro before it has passed already.
  // One finished on its own day is over too (#581).
  const retroBegun =
    begunOn && new Map([...begunOn, ...p.doneRetros.map((id) => [id, today] as const)]);
  return {
    retro: nextRitual({
      ...p.retro,
      sprints: p.sprints,
      today,
      workday: p.workday,
      ...(retroBegun && { begunOn: retroBegun }),
    }),
    session: nextRitual({
      ...p.session,
      sprints: p.sprints,
      today,
      workday: p.workday,
      ...(begunOn && { begunOn }),
    }),
    refinement: nextRefinement({
      sprints: p.sprints,
      day: cadence.refinementDay,
      today,
      workday: p.workday,
    }),
    refinementDay: cadence.refinementDay,
  };
}

/** A ritual on the Calendar (#361), with what its page opens on. */
export interface DatedRitual {
  ritual: RitualKind;
  milestone: { id: string; title: string };
  date: string;
  /** The retro opened for that sprint, for a retro; null otherwise. */
  retroId: string | null;
}

/**
 * The team's retros, sprint sessions and refinement meetings in from–to (#361), for the
 * Calendar and its feeds: held ones, and planned ones from today. Today is the asker's when
 * given, otherwise the team's (feeds).
 */
export async function ritualsBetween(
  deps: RitualDeps,
  session: Session,
  team: Team,
  q: { today?: string | undefined; askerZone?: string | undefined; from: string; to: string },
  now: Date = new Date(),
): Promise<DatedRitual[]> {
  const p = await ritualPlan(deps, session, team, q.today ?? null, { ...q, now });
  const common = { sprints: p.sprints, today: p.today, from: q.from, to: q.to, workday: p.workday };
  const as = (ritual: RitualKind) => (r: RitualOccurrence) => ({
    ...r,
    ritual,
    retroId: ritual === "retro" ? (p.retroIds.get(r.milestone.id) ?? null) : null,
  });
  return [
    ...ritualSchedule({ ...p.retro, ...common }).map(as("retro")),
    ...ritualSchedule({ ...p.session, ...common }).map(as("session")),
    ...refinementSchedule({ ...common, day: p.cadence.refinementDay }).map(as("refinement")),
  ];
}

type RitualDeps = {
  availability: AvailabilityDeps;
  sprints: SprintService;
  retros: RetroStore | null;
};

/** Days after a sprint ends that its ritual can still fall on ("first": the next one's start). */
const RITUAL_SPILL_DAYS = 31;

/** What the cadence works from: the team's sprints, which had a retro or session, and days off. */
async function ritualPlan(
  deps: RitualDeps,
  session: Session,
  team: Team,
  /** Null: today in the team's time zone (or the asker's, or UTC). */
  asked: string | null,
  opts: { askerZone?: string | undefined; from?: string; to?: string; now?: Date },
) {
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
  const zone = settings.standup.timeZone ?? (known(opts.askerZone) ? opts.askerZone : "UTC");
  const today = asked ?? zonedNow(zone, opts.now ?? new Date()).date;
  // A session counts as held once it was run: an item started, notes or decisions.
  // For the Next line, the same sprints for both: recent ones and those ahead (planned early
  // counts only once its date has passed, see nextRitual).
  const { from, to } = opts;
  const checked = new Map(
    [
      ...dated.filter((s) => s.dueDate < today).slice(-LOOK_BACK),
      ...dated.filter((s) => s.dueDate >= today).slice(0, LOOK_AHEAD),
    ].map((s) => [s.id, s]),
  );
  // The team's holidays, so a session on "the next working day" doesn't land on one.
  const { paths, own } = await teamHolidays(availability, team);
  // From well before: a held ritual or a meeting can be moved back past a day off into from–to.
  const holidayFrom = addDays(from && from < today ? from : today, -RITUAL_SPILL_DAYS);
  const ahead = addDays(today, 120);
  const holidayTo =
    to && addDays(to, RITUAL_SPILL_DAYS) > ahead ? addDays(to, RITUAL_SPILL_DAYS) : ahead;
  // A half day still has time for a session (#599).
  const holidays = holidayDates(
    await stored(availability.store.holidays(paths, own, holidayFrom, holidayTo)),
  );
  const workday = (d: string) => weekdayIndex(d) < 5 && !holidays.has(d);
  // The Calendar (from–to given) goes by every session the team has: one scheduled far from
  // its sprint, or the last one held long ago, still counts. The Next line keeps to the
  // sprints around today, as before.
  const all = Boolean(from && to);
  const stores = await stored(availability.store.listSessions(team.group.id));
  const dates = new Map<string, string>();
  // The day each session was held (its first item started), for the Calendar (#361).
  const heldOn = new Map<string, string>();
  const ran = new Set<string>();
  const dayOf = (at: string) => zonedNow(zone, new Date(at)).date;
  for (const [id, st] of stores) {
    if (!all && !checked.has(id)) continue;
    if (st.scheduledAt) dates.set(id, dayOf(st.scheduledAt));
    if (st.firstStartedAt) heldOn.set(id, dayOf(st.firstStartedAt));
    // Held, as before: an item running, notes or decisions.
    if (st.itemStartedAt || st.notes || Object.keys(st.decisions).length) {
      ran.add(id);
    }
  }
  const { cadence } = settings;
  return {
    today,
    sprints: dated,
    cadence,
    workday,
    doneRetros: retros.filter((r) => r.phase === "done").map((r) => r.milestoneId),
    retroIds: new Map(retros.map((r) => [r.milestoneId, r.id])),
    retro: {
      held: new Set(retros.map((r) => r.milestoneId).filter((id) => all || checked.has(id))),
      every: cadence.retroEvery,
      day: cadence.retroDay,
      // A retro held in the session (the same day) moves with it.
      ...(cadence.retroDay === cadence.sessionDay && { dates }),
    },
    session: {
      held: ran,
      every: cadence.sessionEvery,
      day: cadence.sessionDay,
      dates,
      heldOn,
    },
  };
}
