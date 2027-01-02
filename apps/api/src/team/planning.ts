import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  availableDays,
  CommitPlanSchema,
  CommitResultSchema,
  DEFAULT_PATTERN,
  DraftSchema,
  dayAvailability,
  daysPerWeekIn,
  eachDay,
  freeTodoLabels,
  type GoalOutcome,
  type GoalPartOutcome,
  goalPartRecord,
  HOURS_PER_DAY,
  isStarted,
  type LastSprint,
  labelAsSpelled,
  PlanInputSchema,
  type PlanItemInput,
  PlanningResponseSchema,
  type PlanTicket,
  patternsOf,
  planChanges,
  planChecks,
  planLabelChanges,
  planTicket,
  readTeamSettings,
  type SortLabels,
  type SprintItem,
  sortLabelChange,
  sprintCapacity,
  sprintGoal,
  type TeamSettings,
  timeOffType,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import { canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { loadSprintInput } from "./capacity.js";
import type { Member, Team } from "./directory.js";
import { agentRefusal } from "./drafts.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, scopeOf, stored } from "./routes.js";

/** Whether a milestone is the group's own, not an ancestor's (a parent group's release). */
export function ownMilestone(m: { webUrl: string | null }, groupPath: string): boolean {
  if (!m.webUrl) return true;
  const path = /\/groups\/(.+)\/-\/milestones\/\d+$/.exec(new URL(m.webUrl).pathname)?.[1];
  return !path || path.toLowerCase() === groupPath.toLowerCase();
}

const query = z.object({
  group: groupParam,
  milestone: z.string().min(1).meta({
    description: "The milestone being planned (global ID)",
    example: "gid://gitlab/Milestone/2",
  }),
  today: z.iso.date().optional().meta({ description: "Today in your time zone" }),
});

const getRoute = createRoute({
  method: "get",
  path: "/api/v1/plans",
  tags: ["rituals"],
  summary: "The plan for a milestone: tickets to choose from, load checks, and the GitLab changes",
  request: { query },
  responses: { 200: json(PlanningResponseSchema, "Plan"), ...errors },
});

const saveRoute = createRoute({
  method: "put",
  path: "/api/v1/plans",
  tags: ["rituals"],
  summary: "Save the plan as a draft (Maintainers and Owners); nothing is written to GitLab",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: PlanInputSchema } } },
  },
  responses: { 200: json(PlanningResponseSchema, "Saved"), ...errors },
});

const commitRoute = createRoute({
  method: "post",
  path: "/api/v1/plans/commit",
  tags: ["rituals"],
  summary: "Write the saved plan to GitLab: the changes GET /api/v1/plans previews",
  description:
    "Refused (409) while a planned ticket has no dates or someone is over the load limit, unless " +
    "an overrideReason is given. Needs the api scope. Each ticket reports its own result.",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: CommitPlanSchema } } },
  },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(CommitResultSchema, "Written (see each result)"),
    409: json(z.object({ error: z.string(), message: z.string() }), "Checks failed; give a reason"),
    ...errors,
  },
});

/**
 * Tickets carried over from the previous sprint (the milestone that ended last before this
 * one starts): still open in it, or moved here by its session's decisions. GitLab keeps no
 * cheap record of a ticket's earlier milestones, so these are the signals at hand.
 */
async function carriedOver(
  deps: { availability: AvailabilityDeps; sprints: SprintService },
  session: Session,
  team: Team,
  milestone: { id: string; startDate: string | null },
): Promise<{ refs: Set<string>; open: SprintItem[]; last: LastSprint | null }> {
  const refs = new Set<string>();
  const open: SprintItem[] = [];
  let last: LastSprint | null = null;
  const start = milestone.startDate;
  if (!start) return { refs, open, last };
  // Only the team's own milestones: a parent group's release isn't the last sprint.
  const own = (m: { webUrl: string | null }) => ownMilestone(m, team.group.path);
  try {
    const all = (await deps.sprints.milestones(session, team.group.path)).data;
    const previous = all
      .filter((m) => m.id !== milestone.id && m.dueDate && m.dueDate < start && own(m))
      .sort((a, b) => (b.dueDate ?? "").localeCompare(a.dueDate ?? ""))[0];
    if (!previous) return { refs, open, last };
    const { data } = await deps.sprints.sprint(session, team.group.path, previous.id);
    for (const i of data.items) {
      if (i.state !== "open") continue;
      refs.add(i.ref);
      open.push(i);
    }
    const s = await stored(deps.availability.store.getSession(team.group.id, previous.id));
    if (s?.nextMilestone === milestone.id) {
      for (const [ref, d] of Object.entries(s.decisions)) if (d === "move") refs.add(ref);
    }
    // Closing it out (#239): what it delivered, and where its unfinished tickets went, by
    // where each ticket is now. A decision is only done once it's been carried out.
    const plan = await stored(deps.availability.store.getPlan(team.group.id, previous.id));
    const decisions = s?.decisions ?? {};
    const sendBack = new Set(s?.sendBack ?? []);
    const byRef = new Map(data.items.map((i) => [i.ref, i]));
    // Titles of tickets that left the milestone are filled in by the caller.
    const brief = (ref: string) => {
      const i = byRef.get(ref);
      return { ref, title: i?.title ?? ref, webUrl: i?.webUrl ?? "" };
    };
    const out: Omit<
      LastSprint,
      "milestone" | "goal" | "goalOutcome" | "goalNote" | "goalParts" | "sessionHeld"
    > = { delivered: [], moved: [], backlog: [], dropped: [], pending: [], undecided: [] };
    for (const i of data.items) {
      const d = decisions[i.ref];
      if (i.state === "open") {
        // Still open here: decided but not carried out yet, or not decided at all.
        (d ? out.pending : out.undecided).push(brief(i.ref));
      } else if (d === "close") {
        out.dropped.push(brief(i.ref)); // closed unfinished by the decision
      } else if (d && sendBack.has(i.ref)) {
        out.pending.push(brief(i.ref)); // sent back by the review, not reopened yet
      } else {
        // Closed: done, including one finished after a move or backlog decision (apply
        // leaves those where they are).
        out.delivered.push(brief(i.ref));
      }
    }
    // Decided and gone from the milestone: carried out.
    for (const [ref, d] of Object.entries(decisions)) {
      if (byRef.has(ref)) continue;
      // Moves to another sprint than this one aren't this sprint's rollovers.
      if (d === "move" && s?.nextMilestone === milestone.id) out.moved.push(brief(ref));
      if (d === "backlog") out.backlog.push(brief(ref));
    }
    last = {
      milestone: { id: previous.id, title: previous.title },
      // Its plan's goal, committed or not, else its milestone's description (#309).
      goal: sprintGoal(plan?.goal, previous) ?? "",
      goalOutcome: s?.goalOutcome ?? null,
      goalNote: s?.goalNote ?? "",
      // Each part with what the Review said of it (#480), to carry what's left into this goal.
      goalParts: goalPartsOf(plan?.goalParts, s?.review?.goalParts),
      ...out,
      sessionHeld: Object.keys(decisions).length > 0,
    };
  } catch {
    // A help, not a must: planning works without it.
  }
  return { refs, open, last };
}

/** Everything a plan is worked out from, read as the person. */
async function loadPlanning(
  deps: { availability: AvailabilityDeps; sprints: SprintService },
  session: Session,
  q: { group: string; milestone: string; today: string },
) {
  const { availability, sprints } = deps;
  // Fresh from GitLab: a plan must not be worked out from (or written over) an old copy.
  const { team, me, sprint, input } = await loadSprintInput(availability, sprints, session, {
    ...q,
    fresh: true,
  });
  const backlog = await sprints.backlog(session, q.group);
  const carried = await carriedOver(deps, session, team, sprint.milestone);
  const { settings } = readTeamSettings(
    await stored(availability.store.getSettings(team.group.id)),
  );
  // Ready for a sprint, by the team's labels (#238): those go first in the picker (#239).
  const readyLabels = settings.session.ready.labels;
  // Sorting into the backlog (#335), when the team has a backlog label.
  const sortLabels = await sortLabelsIn(sprints, session, team, settings);
  const tickets = new Map<string, PlanTicket>();
  const add = (i: (typeof sprint.items)[number], inSprint: boolean) =>
    tickets.set(
      i.ref,
      planTicket(
        i,
        inSprint,
        carried.refs.has(i.ref),
        readyLabels,
        sortLabels,
        isStarted(i, settings.statusLabels),
      ),
    );
  for (const i of sprint.items) if (i.state === "open") add(i, true);
  // Tickets left open in the previous sprint can be planned too (they're carry-overs).
  for (const i of carried.open) if (!tickets.has(i.ref)) add(i, false);
  for (const i of backlog.items) if (!tickets.has(i.ref)) add(i, false);
  const capacity = sprintCapacity(input);
  const types = await stored(availability.store.timeOffTypes(await scopeOf(availability, team)));
  const { startDate: from, dueDate: to } = input.sprint.milestone;
  const byUsername = new Map(input.people.map((p) => [p.username, p]));
  const people = capacity.people
    // Only people whose days count (#313).
    .filter((p) => p.counted)
    .map((p) => {
      const member = byUsername.get(p.username);
      return {
        username: p.username,
        name: p.name,
        avatarUrl: p.avatarUrl,
        availableDays: p.availableDays,
        // Half days count as half: Friday mornings make 4.5 days a week. Over the sprint, so a
        // change part-way through agrees with the available days (#315).
        daysPerWeek: daysPerWeekIn(member ? patternsOf(member) : DEFAULT_PATTERN, from, to),
        // Without sprint dates no patterns are read, so there's nothing to say about them.
        patternSet: from && to ? (member?.patternSet ?? false) : true,
        // Time off in the sprint, clipped to it, for "exams 16–18 Dec".
        timeOff: input.timeOff
          .filter((t) => t.gitlabUserId === member?.gitlabUserId)
          .map((t) => ({
            kind: t.kind,
            name: timeOffType(types, t.kind).name,
            startDate: from && t.startDate < from ? from : t.startDate,
            endDate: to && t.endDate > to ? to : t.endDate,
            portion: t.portion,
          })),
      };
    });
  // Team working days: Monday to Friday, less public holidays.
  const workingDays =
    from && to ? availableDays(DEFAULT_PATTERN, [], from, to, input.holidays) : null;
  const saved = await stored(availability.store.getPlan(team.group.id, sprint.milestone.id));
  // Planned tickets past the backlog's cap (or moved elsewhere) are looked up one by one, so
  // a long backlog never drops them from the plan.
  // Sorted ones too (#335), so a sort isn't lost to the cap either.
  const missing = [
    ...new Set([...(saved?.items ?? []), ...(saved?.sorting ?? [])].map((i) => i.ref)),
  ].filter((ref) => !tickets.has(ref));
  if (missing.length) {
    for (const i of await sprints.workItemsByRef(session, missing)) {
      if (i.state === "open") add(i, false);
    }
  }
  // No plan yet: start from the milestone as it is, so nothing would change.
  const items: PlanItemInput[] =
    // Plans saved before drop-first marks existed read as unmarked.
    saved?.items
      .filter((i) => tickets.has(i.ref))
      .map((i) => ({ ...i, dropFirst: i.dropFirst ?? false })) ??
    [...tickets.values()]
      .filter((t) => t.inSprint)
      .map((t) => ({
        ref: t.ref,
        assignees: t.assignees.map((a) => a.username),
        startDate: t.startDate,
        dueDate: t.dueDate,
        dropFirst: false,
      }));
  // The last sprint's tickets that left its milestone: titles from what's loaded, else GitLab.
  const last = carried.last;
  if (last) {
    const lists = [last.moved, last.backlog];
    const unknown = lists.flat().filter((t) => !t.webUrl && !tickets.has(t.ref));
    const found = new Map<string, { title: string; webUrl: string }>();
    if (unknown.length) {
      try {
        for (const i of await sprints.workItemsByRef(
          session,
          unknown.map((t) => t.ref),
        )) {
          found.set(i.ref, i);
        }
      } catch {
        // Refs alone, then.
      }
    }
    for (const list of lists) {
      for (const t of list) {
        const k = tickets.get(t.ref) ?? found.get(t.ref);
        if (!t.webUrl && k) Object.assign(t, { title: k.title, webUrl: k.webUrl });
      }
    }
  }
  // The saved sorting, for tickets still there that it would still change: where the labels
  // already say (someone changed them in GitLab since), or with nothing to change, it's dropped.
  const sorting = sortLabels
    ? (saved?.sorting ?? []).filter((s) => {
        const t = tickets.get(s.ref);
        if (!t || t.place === s.to) return false;
        const c = sortLabelChange(t.labels, s.to, sortLabels);
        return c.add.length + c.remove.length > 0;
      })
    : [];
  const checks = planChecks({
    items,
    tickets,
    people,
    limit: settings.planning.loadLimit,
    hoursPerDay: HOURS_PER_DAY,
    spikeCapDays: settings.planning.spikeCapDays,
    dueDateMeans: settings.planning.dueDateMeans,
  });
  return {
    team,
    me,
    sprint,
    tickets,
    items,
    saved,
    checks,
    changes: planChanges(items, tickets, sorting, sortLabels, settings.planning.dueDateMeans),
    sorting,
    sortLabels,
    backlogTruncated: backlog.truncated,
    workingDays,
    lastSprint: carried.last,
  };
}

/** A plan's goal parts with what the Review recorded of each (#480), by its text. */
export function goalPartsOf(
  parts: readonly string[] | undefined,
  recorded: Record<string, { outcome: GoalOutcome | null; left: string }> | undefined,
): GoalPartOutcome[] {
  return (parts ?? []).map((text) => ({
    text,
    outcome: goalPartRecord(recorded, text)?.outcome ?? null,
    left: goalPartRecord(recorded, text)?.left ?? "",
  }));
}

function respond(group: string, session: Session, p: Awaited<ReturnType<typeof loadPlanning>>) {
  return {
    group,
    milestone: p.sprint.milestone,
    // A plan not saved yet starts from the goal in the milestone's description (#309).
    goal: sprintGoal(p.saved?.goal, p.sprint.milestone) ?? "",
    goalParts: p.saved?.goalParts ?? [],
    items: p.items,
    candidates: [...p.tickets.values()],
    checks: p.checks,
    changes: p.changes,
    saved: Boolean(p.saved),
    status: p.saved?.status ?? ("draft" as const),
    committedAt: p.saved?.committedAt ?? null,
    overrideReason: p.saved?.overrideReason ?? null,
    canWrite: canWrite(session),
    hoursPerDay: HOURS_PER_DAY,
    backlogTruncated: p.backlogTruncated,
    lastSprint: p.lastSprint,
    workingDays: p.workingDays,
    sorting: p.sorting,
    sortLabels: p.sortLabels,
  };
}

/** What the team's labels say about sorting (#335); null when it doesn't sort. */
export function sortLabelsOf(settings: TeamSettings): SortLabels | null {
  const { planning, statusLabels: status, session } = settings;
  if (!planning.backlogLabel) return null;
  return {
    backlog: planning.backlogLabel,
    blocked: planning.blockedLabel ?? status.blocked[0] ?? null,
    blockedAll: status.blocked,
    unsorted: planning.unsortedLabels,
    todo: freeTodoLabels(settings),
    planned: null,
    epics: planning.uncheckedLabels,
    sorted: [
      ...session.ready.labels,
      ...status.in_progress,
      ...status.review,
      ...status.waiting,
      ...status.done,
    ],
  };
}

/**
 * The same with the labels as the GitLab group spells them, and the To Do label a planned ticket
 * gets (#631), null when the group has none: adding a label GitLab doesn't have would make one. If
 * they can't be read this fails, rather than write a plan with part of its changes left out.
 */
export async function sortLabelsIn(
  sprints: SprintService,
  session: Session,
  team: Team,
  settings: TeamSettings,
): Promise<SortLabels | null> {
  const s = sortLabelsOf(settings);
  if (!s) return null;
  const names = await sprints.groupLabels(session, team.group.path);
  const spelled = (l: string) => labelAsSpelled(names, l) ?? l;
  return {
    ...s,
    backlog: s.backlog && spelled(s.backlog),
    blocked: s.blocked && spelled(s.blocked),
    unsorted: s.unsorted.map(spelled),
    planned: s.todo.map((l) => labelAsSpelled(names, l)).find((l) => l !== null) ?? null,
  };
}

const notLead = (team: Team) => ({
  error: "forbidden",
  message: `Only Maintainers and Owners of ${team.group.path} can plan its sprints`,
});

export function registerPlanningRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
  clock: () => Date = () => new Date(),
) {
  const today = (t: string | undefined) => t ?? clock().toISOString().slice(0, 10);

  app.openapi(getRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      const p = await loadPlanning({ availability, sprints }, session, {
        ...q,
        today: today(q.today),
      });
      return c.json(respond(q.group, session, p), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(saveRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const plan = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, q.group, { fresh: true });
      if (!me.lead) return c.json(notLead(team), 403);
      const before = await loadPlanning({ availability, sprints }, session, {
        ...q,
        today: today(q.today),
      });
      // Only tickets that can be planned, each once, assigned to people in the team (or the
      // ticket's current assignees, who may be outside it).
      const members = new Set(team.members.map((m) => m.username));
      const seen = new Set<string>();
      for (const item of plan.items) {
        const current = new Set(before.tickets.get(item.ref)?.assignees.map((a) => a.username));
        const stranger = item.assignees.find((a) => !members.has(a) && !current.has(a));
        // GitLab Free keeps one assignee per ticket and quietly drops the rest, so more than
        // one is only accepted when it's what the ticket already has.
        const same =
          item.assignees.length === current.size && item.assignees.every((a) => current.has(a));
        const problem = !before.tickets.has(item.ref)
          ? `${item.ref} isn't open in this milestone or the backlog`
          : seen.has(item.ref)
            ? `${item.ref} is planned twice`
            : stranger
              ? `${stranger} isn't in ${team.group.path}`
              : item.assignees.length > 1 && !same
                ? `${item.ref}: GitLab Free allows one assignee per ticket`
                : null;
        if (problem) return c.json({ error: "invalid_request", message: problem }, 400);
        seen.add(item.ref);
      }
      // Sorting (#335): only when the team sorts, each open ticket once.
      const sorted = new Set<string>();
      for (const s of plan.sorting) {
        const problem = !before.sortLabels
          ? "Set a backlog label in Settings → Sprints to sort issues"
          : !before.tickets.has(s.ref)
            ? `${s.ref} isn't open in this milestone or the backlog`
            : sorted.has(s.ref)
              ? `${s.ref} is sorted twice`
              : null;
        if (problem) return c.json({ error: "invalid_request", message: problem }, 400);
        sorted.add(s.ref);
      }
      // Parts of a goal (#480 review): only with the goal they're parts of.
      if (plan.goalParts.length && !plan.goal.trim()) {
        return c.json(
          { error: "invalid_request", message: "Write the sprint goal before its parts" },
          400,
        );
      }
      await stored(
        availability.store.savePlan(
          team.group.id,
          before.sprint.milestone.id,
          plan,
          me.gitlabUserId,
        ),
      );
      // A part reworded in its place (#480 review): what the Review recorded of it goes with it.
      const was = before.saved?.goalParts ?? [];
      const sprintSession = await stored(
        availability.store.getSession(team.group.id, before.sprint.milestone.id),
      );
      const recorded = sprintSession?.review?.goalParts;
      for (const [i, text] of plan.goalParts.entries()) {
        const old = was[i];
        const kept = old !== undefined && goalPartRecord(recorded, old);
        if (!kept || old === text || was.includes(text) || goalPartRecord(recorded, text)) continue;
        await stored(
          availability.store.saveSession(
            team.group.id,
            before.sprint.milestone.id,
            { reviewChange: { goalPart: { text, outcome: kept.outcome, left: kept.left } } },
            me.gitlabUserId,
          ),
        );
      }
      const after = await loadPlanning({ availability, sprints }, session, {
        ...q,
        today: today(q.today),
      });
      return c.json(respond(q.group, session, after), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(commitRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const { overrideReason } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, q.group, { fresh: true });
      if (!me.lead) return c.json(notLead(team), 403);
      // A token the team wants drafted never writes here, however the request arrived (#31).
      const refused = await agentRefusal(availability, session, team, "gitlab_change");
      if (refused) return c.json(refused, 403);
      if (!canWrite(session)) {
        return c.json(
          {
            error: "forbidden",
            message: whyCantWrite(session),
          },
          403,
        );
      }
      const p = await loadPlanning({ availability, sprints }, session, {
        ...q,
        today: today(q.today),
      });
      if (!p.saved) {
        return c.json(
          { error: "invalid_request", message: "Save the plan before writing it" },
          400,
        );
      }
      if (!p.checks.ok && !overrideReason) {
        return c.json(
          {
            error: "checks_failed",
            message:
              "A planned ticket has no dates or someone is over the limit; give a reason to go ahead",
          },
          409,
        );
      }
      // Everyone: a hidden account (#132) still assigned to a ticket keeps its GitLab ID.
      const results = await writePlan(sprints, session, team.everyone, p);
      let committed = results.every((r) => r.ok);
      if (committed) {
        // Only the plan that was written: if someone saved a new draft meanwhile, it stays one.
        const marked = await stored(
          availability.store.markPlanCommitted(
            team.group.id,
            p.sprint.milestone.id,
            me.gitlabUserId,
            p.checks.ok ? null : (overrideReason ?? null),
            p.saved.version,
          ),
        );
        committed = marked !== null;
      }
      // The sprint changed in GitLab: store a fresh copy (not a throttled refresh) for views.
      await sprints.sprintFresh(session, q.group, q.milestone).catch(() => undefined);
      return c.json({ results, committed }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/** One GitLab update per ticket that changes; each reports its own result. */
async function writePlan(
  sprints: SprintService,
  session: Session,
  members: readonly Member[],
  p: Awaited<ReturnType<typeof loadPlanning>>,
) {
  const userId = new Map(members.map((m) => [m.username, `gid://gitlab/User/${m.gitlabUserId}`]));
  const byRef = new Map<string, Set<string>>();
  for (const ch of p.changes) {
    const kinds = byRef.get(ch.ref) ?? new Set<string>();
    kinds.add(ch.kind);
    byRef.set(ch.ref, kinds);
  }
  const planned = new Map(p.items.map((i) => [i.ref, i]));
  const labels = planLabelChanges(p.items, p.tickets, p.sorting, p.sortLabels);
  const results: { ref: string; ok: boolean; error: string | null }[] = [];
  for (const [ref, kinds] of byRef) {
    const t = p.tickets.get(ref);
    // Labels alone (#335) go by the ref; anything else needs the work item.
    const onlyLabels = [...kinds].every((k) => k === "label");
    if (!t || (!t.workItemId && !onlyLabels)) {
      results.push({
        ref,
        ok: false,
        error: "No GitLab work item ID; refresh the sprint and retry",
      });
      continue;
    }
    const item = planned.get(ref);
    const change: Parameters<SprintService["updateWorkItem"]>[2] = {};
    if (kinds.has("add")) change.milestoneId = p.sprint.milestone.id;
    if (kinds.has("remove")) change.milestoneId = null;
    if (item && kinds.has("assignee")) {
      // Only group members have IDs here. A change of assignees that keeps someone from
      // outside the group can't be written without dropping them, so it's refused instead.
      const ids = item.assignees.map((a) => userId.get(a));
      if (ids.some((id) => !id)) {
        results.push({ ref, ok: false, error: "Can't assign someone outside the group" });
        continue;
      }
      change.assigneeIds = ids as string[];
    }
    if (item && kinds.has("dates")) {
      // Where the due date is the day it was finished (#533), GitLab's own is kept: an old plan
      // must not clear or change it.
      const dueDate = p.checks.dueDateMeans === "finished" ? t.dueDate : item.dueDate;
      change.dates = { startDate: item.startDate, dueDate };
    }
    try {
      // Sorting (#335), and To Do or back to the backlog (#631): its labels, by name. First, so
      // that if either part fails, the ticket is still where the next try finds what's left.
      const label = labels.get(ref);
      if (kinds.has("label") && label) {
        await sprints.changeLabels(session, ref, { add: label.add, remove: label.remove });
      }
      if (Object.keys(change).length && t.workItemId) {
        await sprints.updateWorkItem(session, t.workItemId, change);
      }
      results.push({ ref, ok: true, error: null });
    } catch (err) {
      results.push({ ref, ok: false, error: (err as Error).message });
    }
  }
  return results;
}
