import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ActionAnswerChangeSchema,
  addDays,
  DEFAULT_PREP_ITEMS,
  holidayDates,
  ownWorkingDaysBefore,
  PREP_LOOKBACK_DAYS,
  type Prep,
  type PrepCheck,
  PrepReadySchema,
  PrepSchema,
  PrepTickSchema,
  prepItemFor,
  TeamReadinessSchema,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { nextRituals } from "./cadence.js";
import type { Member, Team } from "./directory.js";
import { settingsOf } from "./health.js";
import { answeredAll, asksAbout, lastActionsCheck, lastRetro } from "./last-actions.js";
import { prepChecks } from "./prep-checks.js";
import type { RetroBus } from "./retro-bus.js";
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

const today = z.iso.date().optional().meta({ description: "Today in your time zone" });
const timeZone = z.string().max(64).optional().meta({
  description: "Your time zone, for a team that hasn't set one (a scheduled session's day)",
});

const prepRoute = createRoute({
  method: "get",
  path: "/api/v1/prep",
  tags: ["rituals"],
  summary:
    "Your checklist for getting ready for the next retro or sprint session (#204), with what you've ticked",
  request: {
    query: z.object({
      group: groupParam,
      today,
      timeZone,
      refresh: z.enum(["true", "false"]).optional().meta({
        description: "Check against the sprint's tickets as GitLab has them now (#577)",
      }),
    }),
  },
  responses: { 200: json(PrepSchema, "The checklist"), ...errors },
});

const teamRoute = createRoute({
  method: "get",
  path: "/api/v1/prep/team",
  tags: ["rituals"],
  summary:
    "Who's ready for the next retro or sprint session (#406): whether each person said they're ready and when (#434), their Get ready items ticked and retro cards written, from stored data alone",
  request: { query: z.object({ group: groupParam, today, timeZone }) },
  responses: { 200: json(TeamReadinessSchema, "The team's readiness"), ...errors },
});

const readyRoute = createRoute({
  method: "put",
  path: "/api/v1/prep/ready",
  tags: ["rituals"],
  summary:
    "Say you're ready for the next retro or sprint session (#434), or take it back: for the ritual in hand, kept with when you said it",
  request: {
    query: z.object({ group: groupParam, today, timeZone }),
    body: { required: true, content: { "application/json": { schema: PrepReadySchema } } },
  },
  responses: { 200: json(PrepSchema, "Your checklist as it is now"), ...errors },
});

const tickRoute = createRoute({
  method: "put",
  path: "/api/v1/prep/ticks",
  tags: ["rituals"],
  summary: "Tick or untick one item of your prep checklist for the next ritual's sprint (#204)",
  request: {
    query: z.object({ group: groupParam, today, timeZone }),
    body: { required: true, content: { "application/json": { schema: PrepTickSchema } } },
  },
  responses: { 200: json(PrepSchema, "The checklist as it is now"), ...errors },
});

const answerRoute = createRoute({
  method: "put",
  path: "/api/v1/prep/last-actions/{actionId}",
  tags: ["rituals"],
  summary:
    "Say how one of the last retro's actions went, before the next retro (#594): done, partly, not done or not sure",
  description:
    "The actions are on your checklist's `retro-actions` item, under `check.actions`, once it " +
    "shows. The retro shows who answered what. The item is done once you've answered them all.",
  request: {
    params: z.object({ actionId: z.string().min(1) }),
    query: z.object({ group: groupParam, today, timeZone }),
    body: {
      required: true,
      content: { "application/json": { schema: ActionAnswerChangeSchema } },
    },
  },
  responses: { 200: json(PrepSchema, "Your checklist as it is now"), ...errors },
});

const LAST_ACTIONS = "retro-actions";

export function registerPrepRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: {
    availability: AvailabilityDeps | null;
    sprints: SprintService | null;
    retros: RetroStore | null;
    /** Tells an open retro that an answer changed (#594). */
    bus?: RetroBus | null;
    /** For reading tickets' acceptance criteria and retro actions' issues (#254). */
    gitlab?: GitLabClient | null;
  },
  clock: () => Date = () => new Date(),
) {
  /** The retro before this sprint's, with its actions and answers (#594). */
  const lastOf = (
    retros: RetroStore,
    sprints: SprintService,
    session: Session,
    team: Team,
    milestone: string,
    day: string,
  ) =>
    lastRetro(retros, team.group.id, milestone, async () => {
      const { data } = await sprints.milestones(session, team.group.path);
      return data.find((m) => m.id === milestone)?.dueDate ?? day;
    });

  /** The next ritual's checklist for someone: their items, ticked or not, and whether it shows. */
  async function prepFor(
    availability: AvailabilityDeps,
    sprints: SprintService,
    session: Session,
    team: Team,
    me: Member,
    day: string,
    zone?: string,
    /** Check the items (#254); a tick only needs to know the checklist in hand. */
    withChecks = true,
    refresh = false,
  ): Promise<Prep> {
    const [settings, next] = await Promise.all([
      settingsOf(availability, team),
      // A session started on its day is over for getting ready (#488): the next one's shows.
      nextRituals({ availability, sprints, retros: deps.retros }, session, team, day, zone, true),
    ]);
    // The first of the two still to come; on the same day, the sprint session (#235), which the
    // retro is part of.
    const coming = [
      next.session && { kind: "session" as const, name: "Sprint session", ...next.session },
      next.retro && { kind: "retro" as const, name: "Retro", ...next.retro },
    ]
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .filter((r) => r.date >= day)
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    const { prep } = settings;
    // Each item for whoever it's for (#298): everyone, the leads, or a role.
    const items = prep.items.filter((i) => prepItemFor(i.who, me));
    if (!coming)
      return { ritual: null, from: null, shown: false, lastDay: null, readyAt: null, items: [] };
    const [tickedList, ready] = await Promise.all([
      stored(availability.store.prepTicks(team.group.id, coming.milestone.id, me.gitlabUserId)),
      stored(availability.store.readyAt(team.group.id, coming.milestone.id, coming.kind)),
    ]);
    const ticked = new Set(tickedList);
    // By this person's own working days (#579), not Monday to Friday for everyone.
    const scope = await scopeOf(availability, team);
    const back = addDays(coming.date, -PREP_LOOKBACK_DAYS);
    const { paths, own } = await teamHolidays(availability, team);
    const [patterns, timeOff, holidays] = await stored(
      Promise.all([
        // Each with the date it starts: one may change before the session.
        availability.store.patternChanges(scope, [me.gitlabUserId]),
        availability.store.timeOff(scope, [me.gitlabUserId], back, coming.date),
        availability.store.holidays(paths, own, back, coming.date),
      ]),
    );
    const daysBefore = (n: number, withDaysOff: boolean) =>
      ownWorkingDaysBefore(
        coming.date,
        n,
        patterns.get(me.gitlabUserId) ?? [],
        timeOff,
        holidayDates(holidays),
        withDaysOff,
      );
    const from = daysBefore(prep.daysBefore, true);
    const shown = items.length > 0 && day >= from && day <= coming.date;
    // Each built-in item checked from the sprint's data (#254), only while it shows: a check
    // that fails is left to the person's tick.
    const check = (now: boolean) =>
      prepChecks(
        { availability, sprints, retros: deps.retros, gitlab: deps.gitlab ?? null },
        session,
        team,
        me,
        coming.milestone.id,
        day,
        settings,
        now,
      );
    const checks =
      shown && withChecks
        ? await check(refresh)
            // GitLab refused just now: the kept copy still says more than nothing.
            .catch((err: unknown) => (refresh ? check(false) : Promise.reject(err)))
            .catch((err: unknown) => {
              console.warn("Prep checks failed:", String(err));
              return {} as Record<string, PrepCheck>;
            })
        : {};
    // Apart from the rest (#594): it reads our own data, so it holds when GitLab doesn't answer.
    if (shown && withChecks && deps.retros && items.some((i) => i.id === LAST_ACTIONS)) {
      try {
        checks[LAST_ACTIONS] = await lastActionsCheck(
          { retros: deps.retros, gitlab: deps.gitlab ?? null },
          session,
          team,
          me,
          await lastOf(deps.retros, sprints, session, team, coming.milestone.id, day),
        );
      } catch (err) {
        console.warn("Reading the last retro's actions failed:", String(err));
      }
    }
    return {
      readyAt: ready.get(me.gitlabUserId) ?? null,
      lastDay: daysBefore(1, false),
      ritual: {
        kind: coming.kind,
        name: coming.name,
        date: coming.date,
        milestone: coming.milestone,
      },
      from,
      shown,
      items: items.map((i) => {
        // Only a built-in item as it ships is checked: a team's own item, or one reworded,
        // may ask for something else (#254).
        const builtIn = DEFAULT_PREP_ITEMS.find((d) => d.id === i.id);
        const check = builtIn && builtIn.text === i.text ? (checks[i.id] ?? null) : null;
        // With actions to answer for, the answers say whether it's done, not a tick (#594).
        if (check?.actions?.length) {
          return { ...i, ticked: false, done: check.state === "done", check };
        }
        return {
          ...i,
          ticked: ticked.has(i.id),
          done: ticked.has(i.id) || check?.state === "done",
          check,
        };
      }),
    };
  }

  app.openapi(prepRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const day = q.today ?? clock().toISOString().slice(0, 10);
      const prep = await prepFor(
        availability,
        sprints,
        session,
        team,
        me,
        day,
        q.timeZone,
        true,
        q.refresh === "true",
      );
      return c.json(prep, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(teamRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const day = q.today ?? clock().toISOString().slice(0, 10);
      // The ritual in hand, as each person's checklist has it (without its checks).
      const mine = await prepFor(availability, sprints, session, team, me, day, q.timeZone, false);
      if (!mine.ritual) return c.json({ ritual: null, people: [] }, 200);
      const ritual = mine.ritual;
      const { prep } = await settingsOf(availability, team);
      // Today's standup isn't getting ready (#444): not read here.
      const retros = deps.retros ? await stored(deps.retros.list(team.group.id)) : [];
      const retro = retros.find((r) => r.milestoneId === ritual.milestone.id);
      // Not when the retro hides authors: who wrote how many would unmask them.
      const cards =
        retro && deps.retros && !retro.hideAuthors
          ? await stored(deps.retros.cards(retro.id))
          : null;
      const ready = await stored(
        availability.store.readyAt(team.group.id, ritual.milestone.id, mine.ritual.kind),
      );
      // The last retro's actions count by what each has answered (#594), as on their checklist.
      const asked = prep.items.find((i) => i.id === LAST_ACTIONS);
      const last =
        deps.retros && asked?.text === DEFAULT_PREP_ITEMS.find((i) => i.id === LAST_ACTIONS)?.text
          ? await lastOf(deps.retros, sprints, session, team, ritual.milestone.id, day).catch(
              () => null,
            )
          : null;
      const answers = last && asksAbout(last) ? last : null;
      const people = await Promise.all(
        team.members.map(async (m) => {
          const items = prep.items.filter((i) => prepItemFor(i.who, m));
          const ticks = new Set(
            await stored(
              availability.store.prepTicks(team.group.id, ritual.milestone.id, m.gitlabUserId),
            ),
          );
          return {
            username: m.username,
            name: m.name,
            avatarUrl: m.avatarUrl,
            items: items.length,
            ticked: items.filter((i) =>
              answers && i.id === LAST_ACTIONS
                ? answeredAll(answers, m.gitlabUserId)
                : ticks.has(i.id),
            ).length,
            cards: cards ? cards.filter((x) => x.authorId === m.gitlabUserId).length : null,
            readyAt: ready.get(m.gitlabUserId) ?? null,
          };
        }),
      );
      return c.json(
        {
          ritual: { name: ritual.name, date: ritual.date, milestone: ritual.milestone },
          people,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(readyRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      // Your day, within a day of ours (time zones); never another week's ritual (#434 review).
      const ours = clock().toISOString().slice(0, 10);
      const day =
        q.today && Math.abs(Date.parse(q.today) - Date.parse(ours)) <= 86_400_000 ? q.today : ours;
      const now = await prepFor(availability, sprints, session, team, me, day, q.timeZone, false);
      // Only the ritual in hand, as for ticks: a past one is never the next one.
      if (!now.ritual || now.ritual.milestone.id !== body.milestone) {
        return c.json(
          { error: "not_found", message: "That sprint has no session to get ready for just now" },
          404,
        );
      }
      await stored(
        availability.store.setReady(
          team.group.id,
          body.milestone,
          now.ritual.kind,
          me.gitlabUserId,
          body.ready ? clock().toISOString() : null,
        ),
      );
      const after = await prepFor(availability, sprints, session, team, me, day, q.timeZone);
      return c.json(after, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(tickRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const day = q.today ?? clock().toISOString().slice(0, 10);
      // Which checklist is in hand, without checking it: that's for the answer.
      const now = await prepFor(availability, sprints, session, team, me, day, q.timeZone, false);
      // Only the checklist in hand: the next ritual's sprint (any time before it, also before it
      // shows on Today, from the Get ready page, #293; a past ritual is never the next one), and
      // an item that's yours.
      if (!now.ritual || now.ritual.milestone.id !== body.milestone) {
        return c.json(
          { error: "not_found", message: "That sprint has no checklist to tick just now" },
          404,
        );
      }
      if (!now.items.some((i) => i.id === body.item)) {
        return c.json({ error: "not_found", message: "No such item on your checklist" }, 404);
      }
      await stored(
        availability.store.setPrepTick(
          team.group.id,
          body.milestone,
          me.gitlabUserId,
          body.item,
          body.done,
        ),
      );
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `prep ${body.item} ${body.done ? "ticked" : "unticked"}`);
      // The checklist as the next read gives it: ticks and checks together.
      return c.json(await prepFor(availability, sprints, session, team, me, day, q.timeZone), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(answerRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints, retros } = deps;
    if (!session || !availability || !sprints || !retros) return c.json(unauthenticated, 401);
    const { actionId } = c.req.valid("param");
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const day = q.today ?? clock().toISOString().slice(0, 10);
      // Only the checklist in hand, and an action on it; from our own data, so saving an answer
      // never waits on GitLab.
      const now = await prepFor(availability, sprints, session, team, me, day, q.timeZone, false);
      const open =
        now.shown &&
        now.ritual?.milestone.id === body.milestone &&
        now.items.some((i) => i.id === LAST_ACTIONS);
      const last = open ? await lastOf(retros, sprints, session, team, body.milestone, day) : null;
      if (!last || !asksAbout(last) || !last.actions.some((a) => a.id === actionId)) {
        return c.json(
          { error: "not_found", message: "That action isn't on your checklist just now" },
          404,
        );
      }
      const { answer, note } = body;
      await stored(
        retros.answerAction(actionId, me.gitlabUserId, answer ? { answer, note } : null),
      );
      // A retro already on screen shows it at once; not once its lead has been through them all,
      // when a change could get in the way of finishing it.
      if (last.retro && last.actions.some((a) => !a.review)) {
        const after = await stored(retros.touch(last.retro.id));
        await deps.bus?.publish(last.retro.id, after.version).catch(() => undefined);
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `last retro's action: ${answer ?? "answer taken back"}`);
      return c.json(await prepFor(availability, sprints, session, team, me, day, q.timeZone), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
