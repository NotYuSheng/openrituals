import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ApplyResultSchema,
  DEFAULT_AGENDA,
  type Decision,
  DraftSchema,
  delivery,
  HOURS_PER_DAY,
  type Milestone,
  readTeamSettings,
  SessionChangeSchema,
  SessionSettingsSchema,
  type SessionState,
  SessionStateSchema,
  type SessionTicket,
  type SprintItem,
  type StatusLabels,
  sessionSummary,
  ticketOutcome,
  wentPastDue,
  withSummary,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import type { Member, Team } from "./directory.js";
import { agentRefusal } from "./drafts.js";
import { settingsOf } from "./health.js";
import { localNow } from "./push.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";

const knownZone = (zone: string) => {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

const query = z.object({
  group: groupParam,
  milestone: z.string().min(1).meta({
    description: "The milestone the session is for (global ID)",
    example: "gid://gitlab/Milestone/1",
  }),
  timeZone: z.string().max(64).refine(knownZone, "Unknown time zone").optional().meta({
    description: "For dates such as 'went past due' (default UTC)",
    example: "Asia/Singapore",
  }),
});

const getRoute = createRoute({
  method: "get",
  path: "/api/v1/sessions",
  tags: ["rituals"],
  summary: "A sprint session: agenda, planned vs delivered from GitLab, decisions, notes",
  request: { query },
  responses: { 200: json(SessionStateSchema, "The session"), ...errors },
});

const changeRoute = createRoute({
  method: "patch",
  path: "/api/v1/sessions",
  tags: ["rituals"],
  summary:
    "Change the agenda, run an item, take notes or decide on tickets (Maintainers and Owners)",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: SessionChangeSchema } } },
  },
  responses: { 200: json(SessionStateSchema, "The session"), ...errors },
});

const applyRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/apply",
  tags: ["rituals"],
  summary: "Carry out the decisions in GitLab: close, move to the next milestone, or backlog",
  description: "Maintainers and Owners, with the api scope. Each ticket reports its own result.",
  request: { query },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(ApplyResultSchema, "Results"),
    ...errors,
  },
});

const exportRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/export",
  tags: ["rituals"],
  summary: "Write the session's summary into the milestone's description",
  description:
    "Between OpenRituals' markers: an earlier export is replaced, the rest of the description " +
    "is kept. Maintainers and Owners, with the api scope.",
  request: { query },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(SessionStateSchema, "The session"),
    ...errors,
  },
});

class Refusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404,
    readonly error: string,
    message: string,
  ) {
    super(message);
  }
}

const toTicket = (
  i: SprintItem,
  planned: boolean,
  inMilestone: boolean,
  labels: StatusLabels,
  today: string,
  dayOf: (iso: string) => string,
): SessionTicket => ({
  ref: i.ref,
  title: i.title,
  webUrl: i.webUrl,
  assignees: i.assignees,
  state: i.state,
  planned,
  inMilestone,
  estimate: i.timeEstimate,
  spent: i.timeSpent,
  outcome: ticketOutcome(i, labels),
  pastDue: wentPastDue(i, today, dayOf),
});

export function registerSessionRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
  clock: () => Date = () => new Date(),
) {
  type Ready = { availability: AvailabilityDeps; sprints: SprintService };
  const ready = (): Ready | null =>
    deps.availability && deps.sprints
      ? { availability: deps.availability, sprints: deps.sprints }
      : null;

  /** The milestones the team can see, looking again before saying one doesn't exist. */
  async function findMilestone(d: Ready, session: Session, group: string, id: string) {
    const lookup = async (refresh: boolean) =>
      (await d.sprints.milestones(session, group, refresh)).data.find((m) => m.id === id);
    const m = (await lookup(false)) ?? (await lookup(true));
    if (!m) throw new Refusal(404, "not_found", `No milestone ${id} in ${group}`);
    return m;
  }

  /**
   * Everything the session shows. Views use the cached sprint (screens refresh it often);
   * carrying out decisions and exporting read GitLab fresh.
   */
  async function load(
    d: Ready,
    session: Session,
    team: Team,
    me: Member,
    m: Milestone,
    fresh = false,
    timeZone = "UTC",
  ) {
    const { data: sprint } = fresh
      ? await d.sprints.sprintFresh(session, team.group.path, m.id)
      : await d.sprints.sprint(session, team.group.path, m.id);
    const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
    const plan = await stored(d.availability.store.getPlan(team.group.id, m.id));
    const basis = plan?.status === "committed" ? ("plan" as const) : ("milestone" as const);
    // Planned: the written plan; else the milestone's tickets as they were when decisions
    // were first carried out (so moving tickets out doesn't shrink it); else as they are now.
    const plannedRefs =
      basis === "plan"
        ? new Set(plan?.items.map((i) => i.ref))
        : saved?.plannedRefs
          ? new Set(saved.plannedRefs)
          : null;
    const { settings } = readTeamSettings(
      await stored(d.availability.store.getSettings(team.group.id)),
    );
    // Dates in the team's time zone, so "past due" doesn't flip around UTC midnight.
    const dayOf = (iso: string) => localNow(timeZone, new Date(iso)).date;
    const today = localNow(timeZone, clock()).date;
    const ticket = (i: SprintItem, planned: boolean, inMilestone: boolean) =>
      toTicket(i, planned, inMilestone, settings.statusLabels, today, dayOf);
    const tickets: SessionTicket[] = sprint.items.map((i) =>
      ticket(i, plannedRefs ? plannedRefs.has(i.ref) : true, true),
    );
    // Planned tickets taken out of the milestone are looked up, so "dropped" is honest.
    const missing = [...(plannedRefs ?? [])].filter((ref) => !tickets.some((t) => t.ref === ref));
    if (missing.length) {
      for (const i of await d.sprints.workItemsByRef(session, missing)) {
        tickets.push(ticket(i, true, false));
      }
    }
    const unfinished = tickets.filter((t) => t.inMilestone && t.state === "open").map((t) => t.ref);
    // Every decision is kept, including ones already carried out, for the summary.
    const decisions: Record<string, Decision> = { ...(saved?.decisions ?? {}) };
    const state: SessionState = {
      group: team.group.path,
      milestone: { id: m.id, title: m.title, webUrl: m.webUrl },
      // A first look shows the team's agenda (#235) without saving anything.
      agenda: saved?.agenda ?? settings.session.agenda,
      current: saved?.current ?? -1,
      itemStartedAt: saved?.itemStartedAt ?? null,
      notes: saved?.notes ?? "",
      nextMilestone: saved?.nextMilestone ?? null,
      decisions,
      delivery: delivery(tickets, basis),
      tickets,
      unfinished,
      sendBack: saved?.sendBack ?? [],
      stepsDone: saved?.stepsDone ?? [],
      exportedAt: saved?.exportedAt ?? null,
      scheduledAt: saved?.scheduledAt ?? null,
      // Only a committed plan's goal is the sprint goal; a draft's isn't.
      goal: basis === "plan" && plan?.goal?.trim() ? plan.goal : null,
      goalOutcome: saved?.goalOutcome ?? null,
      goalNote: saved?.goalNote ?? "",
      lead: me.lead,
      canWrite: canWrite(session),
    };
    return state;
  }

  const fail = (err: unknown) =>
    err instanceof Refusal
      ? { status: err.status, body: { error: err.error, message: err.message } }
      : plainFail(err);

  /** A lead's change: fresh membership, the milestone, then the change. */
  async function asLead(session: Session, group: string, milestone: string, write = false) {
    const d = ready();
    if (!d) return null;
    const { team, me } = await d.availability.directory.team(session, group, { fresh: true });
    if (!me.lead) {
      throw new Refusal(
        403,
        "forbidden",
        `Only Maintainers and Owners of ${team.group.path} can run its sessions`,
      );
    }
    // A token the team wants drafted (or kept out) never writes here, however it arrived.
    const refused = write
      ? await agentRefusal(d.availability, session, team, "gitlab_change")
      : null;
    if (refused) throw new Refusal(403, refused.error, refused.message);
    if (write && !canWrite(session)) {
      throw new Refusal(403, "forbidden", whyCantWrite(session));
    }
    const m = await findMilestone(d, session, group, milestone);
    return { d, team, me, m };
  }

  app.openapi(getRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    try {
      const { team, me } = await d.availability.directory.team(session, group);
      const m = await findMilestone(d, session, group, milestone);
      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(changeRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const ctx = await asLead(session, group, milestone);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      const agenda = body.agenda ?? now.agenda;
      // A new agenda without a running item stops the timer: the old index may be gone.
      const current = body.current ?? (body.agenda ? -1 : undefined);
      if (new Set(agenda.map((a) => a.id)).size !== agenda.length) {
        throw new Refusal(400, "invalid_request", "Agenda items need different IDs");
      }
      if (current !== undefined && current >= agenda.length) {
        throw new Refusal(400, "invalid_request", "There's no such agenda item");
      }
      // A step ticked (#235): one of this agenda's.
      if (body.step && !agenda.some((a) => (a.steps ?? []).some((s) => s.id === body.step?.id))) {
        throw new Refusal(400, "invalid_request", "There's no such step in this session's agenda");
      }
      // Making an agenda the team's default is a team setting: from a browser only.
      if (body.saveAsTeamDefault && session.via) {
        throw new Refusal(
          403,
          "browser_only",
          "Change the team's default agenda from a signed-in browser",
        );
      }
      // The team's default agenda (#235): only a whole, valid agenda; saved first, so a refusal
      // leaves the session as it was.
      if (body.saveAsTeamDefault) {
        if (!body.agenda) {
          throw new Refusal(400, "invalid_request", "Send the agenda to make it the team's");
        }
        const valid = SessionSettingsSchema.safeParse({ agenda: body.agenda });
        if (!valid.success) {
          throw new Refusal(
            400,
            "invalid_request",
            `That agenda can't be the team's: ${valid.error.issues[0]?.message ?? "it isn't valid"}`,
          );
        }
        const before = await settingsOf(d.availability, team);
        await stored(
          d.availability.store.setSettings(
            team.group.id,
            { ...before, session: { ...before.session, agenda: valid.data.agenda } },
            me.gitlabUserId,
          ),
        );
      }
      // The first change to a session keeps the agenda it started from (the team's, then).
      const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
      if (body.nextMilestone) {
        if (body.nextMilestone === m.id) {
          throw new Refusal(
            400,
            "invalid_request",
            "Pick a different milestone to move tickets to",
          );
        }
        await findMilestone(d, session, group, body.nextMilestone);
      }
      // Any ticket still in the milestone: unfinished ones, and done ones the review sends
      // back (moving or backlogging a closed ticket reopens it).
      // Whether each decided ticket is sent back (decided while done), or simply decided.
      const sendBackChanges: Record<string, boolean> = {};
      for (const [ref, decision] of Object.entries(body.decisions ?? {})) {
        const t = now.tickets.find((x) => x.ref === ref && x.inMilestone);
        if (!t) throw new Refusal(400, "invalid_request", `${ref} isn't a ticket in ${m.title}`);
        if (t.state === "closed" && decision === "close") {
          throw new Refusal(400, "invalid_request", `${ref} is already closed`);
        }
        sendBackChanges[ref] = t.state === "closed" && decision !== null;
      }
      await stored(
        d.availability.store.saveSession(
          team.group.id,
          m.id,
          {
            // Only what changed: decisions as changes, merged with the saved ones under a lock.
            ...(body.agenda ? { agenda: body.agenda } : !saved && { agenda: now.agenda }),
            ...(body.step && { stepChanges: { [body.step.id]: body.step.done } }),
            ...(body.decisions && { decisionChanges: body.decisions, sendBackChanges }),
            ...(body.notes !== undefined && { notes: body.notes }),
            ...(body.nextMilestone !== undefined && { nextMilestone: body.nextMilestone }),
            ...(body.scheduledAt !== undefined && { scheduledAt: body.scheduledAt }),
            ...(body.goalOutcome !== undefined && { goalOutcome: body.goalOutcome }),
            ...(body.goalNote !== undefined && { goalNote: body.goalNote }),
            ...(current !== undefined && {
              current,
              itemStartedAt: current >= 0 ? clock().toISOString() : null,
            }),
          },
          me.gitlabUserId,
        ),
      );

      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(applyRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    try {
      const ctx = await asLead(session, group, milestone, true);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, true, timeZone);
      const { data: sprint } = await d.sprints.sprint(session, team.group.path, m.id);
      const ids = new Map(sprint.items.map((i) => [i.ref, i.workItemId]));
      // Freeze "planned" before tickets move out, when there's no written plan to go by.
      if (now.delivery.basis === "milestone") {
        const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
        if (!saved?.plannedRefs) {
          await stored(
            d.availability.store.saveSession(
              team.group.id,
              m.id,
              { plannedRefs: now.tickets.filter((t) => t.planned).map((t) => t.ref) },
              me.gitlabUserId,
            ),
          );
        }
      }
      const results: { ref: string; ok: boolean; error: string | null }[] = [];
      const open = new Set(now.unfinished);
      const closedHere = new Set(
        now.tickets.filter((t) => t.inMilestone && t.state === "closed").map((t) => t.ref),
      );
      for (const [ref, decision] of Object.entries(now.decisions)) {
        // Open tickets get any decision; closed ones only "move" or "backlog" (reopened).
        // Anything else was already carried out, or is done anyway.
        // Reopened only if the review sent it back while it was done: one closed after the
        // decision was made is finished work, and stays as it is.
        const reopen = closedHere.has(ref) && decision !== "close" && now.sendBack.includes(ref);
        if (!open.has(ref) && !reopen) continue;
        const id = ids.get(ref);
        if (!id) {
          results.push({ ref, ok: false, error: "No GitLab work item ID; refresh and retry" });
          continue;
        }
        if (decision === "move" && !now.nextMilestone) {
          results.push({ ref, ok: false, error: "Pick the milestone to move tickets to" });
          continue;
        }
        try {
          await d.sprints.updateWorkItem(
            session,
            id,
            decision === "close"
              ? { close: true }
              : {
                  milestoneId: decision === "move" ? now.nextMilestone : null,
                  ...(reopen && { reopen: true }),
                },
          );
          results.push({ ref, ok: true, error: null });
        } catch (err) {
          results.push({ ref, ok: false, error: (err as Error).message });
        }
      }
      await d.sprints.sprintFresh(session, team.group.path, m.id).catch(() => undefined);
      return c.json({ results }, 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(exportRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    try {
      const ctx = await asLead(session, group, milestone, true);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, true, timeZone);
      const summary = sessionSummary({ ...now, hoursPerDay: HOURS_PER_DAY });
      await d.sprints.setMilestoneDescription(session, m, (current) =>
        withSummary(current, summary),
      );
      await stored(
        d.availability.store.saveSession(
          team.group.id,
          m.id,
          { exportedAt: clock().toISOString() },
          me.gitlabUserId,
        ),
      );
      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });
}
