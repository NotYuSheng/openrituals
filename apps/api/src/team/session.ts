import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ApplyResultSchema,
  DEFAULT_AGENDA,
  type Decision,
  delivery,
  HOURS_PER_DAY,
  type Milestone,
  SessionChangeSchema,
  type SessionState,
  SessionStateSchema,
  type SessionTicket,
  type SprintItem,
  sessionSummary,
  withSummary,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import type { Member, Team } from "./directory.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";

const query = z.object({
  group: groupParam,
  milestone: z.string().min(1).meta({
    description: "The milestone the session is for (global ID)",
    example: "gid://gitlab/Milestone/1",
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
  responses: { 200: json(ApplyResultSchema, "Results"), ...errors },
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
  responses: { 200: json(SessionStateSchema, "The session"), ...errors },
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

const canWrite = (session: Session) => session.scopes.split(/\s+/).includes("api");

const toTicket = (i: SprintItem, planned: boolean, inMilestone: boolean): SessionTicket => ({
  ref: i.ref,
  title: i.title,
  webUrl: i.webUrl,
  assignees: i.assignees,
  state: i.state,
  planned,
  inMilestone,
  estimate: i.timeEstimate,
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

  /** Everything the session shows, read fresh from GitLab: it's a review of what happened. */
  async function load(d: Ready, session: Session, team: Team, me: Member, m: Milestone) {
    const { data: sprint } = await d.sprints.sprintFresh(session, team.group.path, m.id);
    const plan = await stored(d.availability.store.getPlan(team.group.id, m.id));
    const basis = plan?.status === "committed" ? ("plan" as const) : ("milestone" as const);
    const plannedRefs = new Set(plan?.status === "committed" ? plan.items.map((i) => i.ref) : []);
    const tickets: SessionTicket[] = sprint.items.map((i) =>
      toTicket(i, basis === "milestone" || plannedRefs.has(i.ref), true),
    );
    // Planned tickets taken out of the milestone are looked up, so "dropped" is honest.
    const missing = [...plannedRefs].filter((ref) => !tickets.some((t) => t.ref === ref));
    if (missing.length) {
      for (const i of await d.sprints.workItemsByRef(session, missing)) {
        tickets.push(toTicket(i, true, false));
      }
    }
    const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
    const unfinished = tickets.filter((t) => t.inMilestone && t.state === "open").map((t) => t.ref);
    const open = new Set(unfinished);
    const decisions: Record<string, Decision> = {};
    for (const [ref, decision] of Object.entries(saved?.decisions ?? {})) {
      if (open.has(ref)) decisions[ref] = decision;
    }
    const state: SessionState = {
      group: team.group.path,
      milestone: { id: m.id, title: m.title, webUrl: m.webUrl },
      // A first look shows the default agenda without saving anything.
      agenda: saved?.agenda ?? DEFAULT_AGENDA,
      current: saved?.current ?? -1,
      itemStartedAt: saved?.itemStartedAt ?? null,
      notes: saved?.notes ?? "",
      nextMilestone: saved?.nextMilestone ?? null,
      decisions,
      delivery: delivery(tickets, basis),
      tickets,
      unfinished,
      exportedAt: saved?.exportedAt ?? null,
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
    if (write && !canWrite(session)) {
      throw new Refusal(403, "forbidden", "This needs OpenRituals to have write access to GitLab");
    }
    const m = await findMilestone(d, session, group, milestone);
    return { d, team, me, m };
  }

  app.openapi(getRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d) return c.json(unauthenticated, 401);
    const { group, milestone } = c.req.valid("query");
    try {
      const { team, me } = await d.availability.directory.team(session, group);
      const m = await findMilestone(d, session, group, milestone);
      return c.json(await load(d, session, team, me, m), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(changeRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const ctx = await asLead(session, group, milestone);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m);
      const agenda = body.agenda ?? now.agenda;
      if (new Set(agenda.map((a) => a.id)).size !== agenda.length) {
        throw new Refusal(400, "invalid_request", "Agenda items need different IDs");
      }
      if (body.current !== undefined && body.current >= agenda.length) {
        throw new Refusal(400, "invalid_request", "There's no such agenda item");
      }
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
      const decisions = { ...now.decisions };
      for (const [ref, decision] of Object.entries(body.decisions ?? {})) {
        if (!now.unfinished.includes(ref)) {
          throw new Refusal(
            400,
            "invalid_request",
            `${ref} isn't an unfinished ticket in ${m.title}`,
          );
        }
        if (decision === null) delete decisions[ref];
        else decisions[ref] = decision;
      }
      await stored(
        d.availability.store.saveSession(
          team.group.id,
          m.id,
          {
            agenda,
            decisions,
            ...(body.notes !== undefined && { notes: body.notes }),
            ...(body.nextMilestone !== undefined && { nextMilestone: body.nextMilestone }),
            ...(body.current !== undefined && {
              current: body.current,
              itemStartedAt: body.current >= 0 ? clock().toISOString() : null,
            }),
          },
          me.gitlabUserId,
        ),
      );
      return c.json(await load(d, session, team, me, m), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(applyRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone } = c.req.valid("query");
    try {
      const ctx = await asLead(session, group, milestone, true);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m);
      const { data: sprint } = await d.sprints.sprintFresh(session, team.group.path, m.id);
      const ids = new Map(sprint.items.map((i) => [i.ref, i.workItemId]));
      const results: { ref: string; ok: boolean; error: string | null }[] = [];
      for (const [ref, decision] of Object.entries(now.decisions)) {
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
              : { milestoneId: decision === "move" ? now.nextMilestone : null },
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
    const { group, milestone } = c.req.valid("query");
    try {
      const ctx = await asLead(session, group, milestone, true);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m);
      const summary = sessionSummary({ ...now, hoursPerDay: HOURS_PER_DAY });
      await d.sprints.setMilestoneDescription(session, m, (current) =>
        withSummary(current, summary),
      );
      await stored(
        d.availability.store.saveSession(
          team.group.id,
          m.id,
          { agenda: now.agenda, exportedAt: clock().toISOString() },
          me.gitlabUserId,
        ),
      );
      return c.json(await load(d, session, team, me, m), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });
}
