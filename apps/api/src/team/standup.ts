import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  addDays,
  DEFAULT_PATTERN,
  RECORD_DAYS,
  StandupFeedSchema,
  StandupInputSchema,
  StandupSchema,
  standupMarks,
  weekdayIndex,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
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

const today = z.iso.date().optional().meta({
  description: "Today in your time zone. Defaults to the server's UTC date",
});

const feedRoute = createRoute({
  method: "get",
  path: "/api/v1/standups",
  tags: ["rituals"],
  summary: "The team's standups and a five-day posted / missed / off record",
  request: { query: z.object({ group: groupParam, today }) },
  responses: { 200: json(StandupFeedSchema, "Standups"), ...errors },
});

const postRoute = createRoute({
  method: "put",
  path: "/api/v1/standups/mine",
  tags: ["rituals"],
  summary: "Post (or change) your standup for a day; also sets your reported RAG for the sprint",
  request: {
    query: z.object({
      group: groupParam,
      date: z.iso.date().meta({ description: "The day it's for: today in your time zone" }),
      tz: z.string().min(1).max(64).optional().meta({
        description: "Your IANA time zone, e.g. Europe/London, so `date` is checked as your today",
        example: "Europe/London",
      }),
    }),
    body: { required: true, content: { "application/json": { schema: StandupInputSchema } } },
  },
  responses: { 200: json(StandupSchema, "Saved"), ...errors },
});

/**
 * The last RECORD_DAYS days up to today that someone in the team works (by their patterns),
 * always including today, so weekend teams and weekend posts show.
 */
export function recordDays(todayIso: string, patterns: readonly (readonly number[])[]): string[] {
  const out: string[] = [];
  const anyoneWorks = (d: string) => patterns.some((p) => (p[weekdayIndex(d)] ?? 0) > 0);
  for (let i = 0, d = todayIso; out.length < RECORD_DAYS && i < 21; i++, d = addDays(d, -1)) {
    if (d === todayIso || anyoneWorks(d)) out.unshift(d);
  }
  return out;
}

/** Today's date in a time zone, or null if the zone is unknown. */
export function todayIn(zone: string, now: Date): string | null {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);
  } catch {
    return null;
  }
}

/** The dates it is somewhere on Earth right now (UTC−12 to UTC+14). */
const datesOnEarth = (now: Date) => [
  new Date(now.getTime() - 12 * 3_600_000).toISOString().slice(0, 10),
  new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10),
];

export function registerStandupRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
  clock: () => Date = () => new Date(),
) {
  app.openapi(feedRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const day = q.today ?? clock().toISOString().slice(0, 10);
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const scope = await scopeOf(availability, team);
      const ids = team.members.map((m) => m.gitlabUserId);
      const patterns = await stored(availability.store.patterns(scope, ids));
      const days = recordDays(
        day,
        ids.map((id) => patterns.get(id) ?? DEFAULT_PATTERN),
      );
      const from = days[0] ?? day;
      const { paths, own } = await teamHolidays(availability, team);
      const [timeOff, holidays, entries] = await stored(
        Promise.all([
          availability.store.timeOff(scope, ids, from, day),
          availability.store.holidays(paths, own, from, day),
          availability.store.standups(team.group.id, from, day),
        ]),
      );
      const members = new Set(ids);
      const mine = entries.filter((e) => members.has(e.gitlabUserId));
      const marks = standupMarks({
        people: team.members.map((m) => ({
          gitlabUserId: m.gitlabUserId,
          pattern: patterns.get(m.gitlabUserId) ?? DEFAULT_PATTERN,
        })),
        timeOff,
        holidays: new Set(holidays.map((h) => h.date)),
        entries: mine,
        days,
        today: day,
      });
      return c.json(
        {
          group: team.group,
          today: day,
          me: { gitlabUserId: me.gitlabUserId },
          days,
          people: team.members.map((m) => ({
            gitlabUserId: m.gitlabUserId,
            username: m.username,
            name: m.name,
            avatarUrl: m.avatarUrl,
            marks: marks.get(m.gitlabUserId) ?? [],
          })),
          entries: mine,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(postRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, date, tz } = c.req.valid("query");
    const input = c.req.valid("json");
    // Only today: yours, when you say where you are; otherwise a date it is somewhere now.
    const now = clock();
    const yours = tz ? todayIn(tz, now) : null;
    if (tz && !yours) {
      return c.json({ error: "invalid_request", message: `Unknown time zone ${tz}` }, 400);
    }
    if (yours ? date !== yours : !datesOnEarth(now).includes(date)) {
      return c.json(
        { error: "invalid_request", message: "Standups can be posted for today only" },
        400,
      );
    }
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      // Only a milestone the team has, so reports can't pile up under made-up IDs.
      let milestone = input.notWorking || !sprints ? null : input.milestone;
      if (milestone && sprints) {
        const known = async (refresh: boolean) =>
          (await sprints.milestones(session, group, refresh)).data.some((m) => m.id === milestone);
        if (!(await known(false)) && !(await known(true))) milestone = null;
      }
      const saved = await stored(
        availability.store.saveStandup(team.group.id, {
          gitlabUserId: me.gitlabUserId,
          date,
          milestone,
          tickets: input.notWorking ? [] : input.tickets,
          done: input.notWorking ? "" : input.done,
          next: input.notWorking ? "" : input.next,
          blockers: input.notWorking ? "" : input.blockers,
          rag: input.notWorking ? null : input.rag,
          notWorking: input.notWorking,
        }),
      );
      // The standup's answer is what Health shows as reported for the sprint.
      // Blockers become its note; with none, a note written in Health stays.
      if (milestone && saved.rag) {
        const previous = (await stored(availability.store.reports(team.group.id, milestone))).get(
          me.gitlabUserId,
        );
        await stored(
          availability.store.setReport(team.group.id, milestone, me.gitlabUserId, {
            level: saved.rag,
            note: saved.blockers ? saved.blockers.slice(0, 280) : (previous?.note ?? ""),
          }),
        );
      }
      return c.json(saved, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
