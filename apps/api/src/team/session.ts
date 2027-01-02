import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ApplyResultSchema,
  addDays,
  backToBacklog,
  ConfirmEstimateSchema,
  CriteriaSchema,
  DEFAULT_AGENDA,
  type Decision,
  DraftSchema,
  type DueDateMeans,
  delivery,
  EMPTY_REVIEW,
  EstimatesInputSchema,
  EstimatesResultSchema,
  FeedbackInputSchema,
  HOURS_PER_DAY,
  isSpike,
  isStarted,
  isWaiting,
  type Milestone,
  moveTargets,
  PresentNotesInputSchema,
  ProposeInputSchema,
  parseFullRef,
  placeOf,
  ReadyInputSchema,
  type ReadySettings,
  RecommendInputSchema,
  RefineEditInputSchema,
  type Refinement,
  RefinementSchema,
  RefineNewInputSchema,
  RefineNoteInputSchema,
  type RefineTicket,
  RefineTicketSchema,
  type ReviewChange,
  type ReviewProposal,
  readiness,
  readTeamSettings,
  refineHints,
  SessionChangeSchema,
  SessionSettingsSchema,
  type SessionState,
  SessionStateSchema,
  type SessionTicket,
  type SortLabels,
  type SprintItem,
  type StatusLabels,
  sessionSummary,
  sprintGoal,
  suggestReviewMinutes,
  taskList,
  ticketOutcome,
  wentPastDue,
  withoutRetiredSteps,
  withSummary,
} from "@openrituals/shared";
import { tooManyFiles } from "../attachments.js";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { GitLabError } from "../gitlab/oauth.js";
import { canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import type { Member, Team } from "./directory.js";
import { agentRefusal } from "./drafts.js";
import { estimateSetter, estimateToConfirm } from "./estimates.js";
import { settingsOf } from "./health.js";
import { goalPartsOf, ownMilestone, sortLabelsIn, sortLabelsOf } from "./planning.js";
import { localNow } from "./push.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";
import { groupProjects } from "./standup.js";
import { SessionStartedError } from "./store.js";
import { projectLabels, labelScope as scopeOf } from "./templates.js";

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

const criteriaRoute = createRoute({
  method: "get",
  path: "/api/v1/sessions/criteria",
  tags: ["rituals"],
  summary:
    "A ticket's acceptance criteria for the review's demo (#236): its description's task list, read as you",
  request: { query: query.extend({ ref: z.string().min(1).max(300) }) },
  responses: { 200: json(CriteriaSchema, "The criteria"), ...errors },
});

const recommendRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/review/recommend",
  tags: ["rituals"],
  summary:
    "Recommend what happens to an open ticket at the Review (#417): move it on, back to the backlog, or close it, and why; null takes it back. Its assignee, or a Maintainer or Owner; kept with the session, nothing written to GitLab",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: RecommendInputSchema } } },
  },
  responses: { 200: json(SessionStateSchema, "The session, with the recommendation"), ...errors },
});

const presentRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/review/notes",
  tags: ["rituals"],
  summary:
    "Your own notes to present on your turn at the Review, replacing what was there; empty removes them. Kept with the session for the team to read, nothing written to GitLab",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: PresentNotesInputSchema } } },
  },
  responses: {
    200: json(SessionStateSchema, "The session, with your notes"),
    409: json(
      z.object({ error: z.string(), message: z.string() }),
      "Your notes changed since `replaces`; nothing was saved",
    ),
    ...errors,
  },
});

const closeMilestoneRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/close-milestone",
  tags: ["rituals"],
  summary:
    "Close the sprint's milestone in GitLab (#448), once no tickets are left open in it, so every page moves on to the next sprint: Maintainers and Owners, with the api scope. From an API token it's drafted for approval unless the team lets agents write at once",
  request: { query },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(z.object({ closed: z.literal(true) }), "Closed"),
    ...errors,
  },
});

const proposalParam = z.object({ id: z.string().min(1).max(64) });

const proposeRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/review/proposals",
  tags: ["rituals"],
  summary:
    "Propose a new ticket for the Review (#424): kept with the session for the team to create or skip at New tickets; nothing is written to GitLab. Any member, in one of the sprint's projects",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: ProposeInputSchema } } },
  },
  responses: { 200: json(SessionStateSchema, "The session, with the proposal"), ...errors },
});

const unproposeRoute = createRoute({
  method: "delete",
  path: "/api/v1/sessions/review/proposals/{id}",
  tags: ["rituals"],
  summary: "Take back a proposed ticket (#424): your own, or any as a Maintainer or Owner",
  request: { query, params: proposalParam },
  responses: { 200: json(SessionStateSchema, "The session"), ...errors },
});

const skipProposalRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/review/proposals/{id}/skip",
  tags: ["rituals"],
  summary: "Skip a proposed ticket at the Review (#424): Maintainers and Owners",
  request: { query, params: proposalParam },
  responses: { 200: json(SessionStateSchema, "The session"), ...errors },
});

const createProposalRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/review/proposals/{id}/create",
  tags: ["rituals"],
  summary:
    "Create a proposed ticket in GitLab, as you (#424): Maintainers and Owners, with the api scope. From an API token it's drafted for approval unless the team lets agents write at once",
  request: { query, params: proposalParam },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(
      SessionStateSchema.extend({
        notice: z
          .string()
          .nullable()
          .meta({ description: "Set when GitLab took it but the session couldn't record it" }),
      }),
      "The session, with the ticket created",
    ),
    ...errors,
  },
});

const feedbackRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/feedback",
  tags: ["rituals"],
  summary:
    "Take the review's feedback (#236): a comment on a ticket, or a new ticket, written to GitLab as you; Maintainers and Owners, with the api scope. From an API token it's drafted for approval unless the team lets agents write at once",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: FeedbackInputSchema } } },
  },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(
      SessionStateSchema.extend({
        notice: z
          .string()
          .nullable()
          .meta({ description: "Set when GitLab took it but the session couldn't record it" }),
      }),
      "The session, with the feedback recorded",
    ),
    ...errors,
  },
});

/**
 * Per ticket, what the latest standup that picked it said would help (#236), oldest first by
 * day and then by when it was written; a later one saying nothing clears it.
 */
export function latestBlockers(
  updates: { date: string; updatedAt: string; blockers: string; tickets: string[] }[],
): Map<string, string> {
  const out = new Map<string, string>();
  const order = [...updates].sort(
    (a, b) => a.date.localeCompare(b.date) || a.updatedAt.localeCompare(b.updatedAt),
  );
  for (const u of order) {
    const said = u.blockers.trim();
    for (const ref of u.tickets) {
      if (said) out.set(ref, said.slice(0, 500));
      else out.delete(ref);
    }
  }
  return out;
}

const refinementRoute = createRoute({
  method: "get",
  path: "/api/v1/sessions/refinement",
  tags: ["rituals"],
  summary:
    "Backlog refinement (#238): the tickets proposed for the next sprint and those flagged in the review, each checked against what the team counts as ready; read as you",
  request: { query },
  responses: { 200: json(RefinementSchema, "The tickets and what each lacks"), ...errors },
});

const drafted = json(
  DraftSchema,
  "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
);

const estimatesRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/refinement/estimates",
  tags: ["rituals"],
  summary:
    "Set estimates on tickets in refinement (#341), as you: each in days of 8 hours; Maintainers and Owners, or (#392) a ticket's own assignee, with the api scope",
  description:
    "POST /api/v1/assist/estimates suggests them. Each ticket is checked to be in refinement and set on its own; each has its own result. A lead sets only tickets without an estimate; an assignee may also replace one on their own ticket, since the estimate is theirs to give.",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: EstimatesInputSchema } } },
  },
  responses: {
    202: drafted,
    200: json(EstimatesResultSchema, "Each ticket's result"),
    ...errors,
  },
});

const confirmEstimateRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/refinement/confirm-estimate",
  tags: ["rituals"],
  summary:
    "Confirm the estimate someone else set on your ticket (#408): you can meet it, so it's yours; kept in OpenRituals, nothing written to GitLab (its assignee only)",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: ConfirmEstimateSchema } } },
  },
  responses: {
    200: json(
      z.object({ ref: z.string(), seconds: z.number().int() }).meta({ id: "EstimateConfirmed" }),
      "Confirmed, for this estimate",
    ),
    ...errors,
  },
});

const readyRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/refinement/ready",
  tags: ["rituals"],
  summary:
    "Mark a ticket in refinement ready, or not (#238): adds the team's Ready label, or takes its Ready labels off, as you; Maintainers and Owners, with the api scope",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: ReadyInputSchema } } },
  },
  responses: {
    202: drafted,
    200: json(RefineTicketSchema, "The ticket, as it is now"),
    ...errors,
  },
});

const refineNoteRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/refinement/note",
  tags: ["rituals"],
  summary:
    "A refinement note or action as a comment on the ticket (#238), as you; Maintainers and Owners, with the api scope",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: RefineNoteInputSchema } } },
  },
  responses: {
    202: drafted,
    200: json(z.object({ ok: z.literal(true) }), "Commented"),
    ...errors,
  },
});

const refineEditRoute = createRoute({
  method: "patch",
  path: "/api/v1/sessions/refinement/issue",
  tags: ["rituals"],
  summary:
    "Change an issue in refinement (#349): its title, description, estimate, priority, assignee or due date, as you; anyone in the team, with the api scope",
  description:
    "Only the fields given change. The priority replaces the issue's other priority labels. GitLab's own permissions apply.",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: RefineEditInputSchema } } },
  },
  responses: {
    202: drafted,
    200: json(RefineTicketSchema, "The issue, as it is now"),
    ...errors,
  },
});

const refineNewRoute = createRoute({
  method: "post",
  path: "/api/v1/sessions/refinement/issues",
  tags: ["rituals"],
  summary:
    "Create an issue to refine (#349), in one of the group's projects, as you; anyone in the team, with the api scope",
  description:
    "It goes in the backlog (the team's backlog label) or in the next sprint's milestone, so refinement lists it.",
  request: {
    query,
    body: { required: true, content: { "application/json": { schema: RefineNewInputSchema } } },
  },
  responses: {
    202: drafted,
    200: json(
      RefineTicketSchema.extend({
        warning: z.string().nullable().meta({
          description: "Created, but something after it didn't take (the estimate)",
        }),
      }),
      "The new issue",
    ),
    ...errors,
  },
});

class Refusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 502,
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
  blocker: string | null = null,
  dueDateMeans: DueDateMeans = "plan",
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
  // Still waiting on someone else (#273): not past due, as on Health and the Roadmap. Nor where
  // the due date is the day it was finished (#533).
  pastDue: dueDateMeans === "plan" && !isWaiting(i, labels) && wentPastDue(i, today, dayOf),
  blocked: i.labels.some((l) => labels.blocked.some((b) => b.toLowerCase() === l.toLowerCase())),
  blocker,
});

export function registerSessionRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: {
    availability: AvailabilityDeps | null;
    sprints: SprintService | null;
    /** For a ticket's acceptance criteria and feedback written to GitLab (#236). */
    gitlab?: GitLabClient | null;
  },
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
    // What would help, per ticket (#236): what the latest standup in the sprint that picked it
    // said; a later one saying nothing clears it.
    const since = m.startDate ?? addDays(today, -31);
    const updates = await stored(d.availability.store.standups(team.group.id, since, today));
    const blockers = latestBlockers(updates);
    const ticket = (i: SprintItem, planned: boolean, inMilestone: boolean) =>
      toTicket(
        i,
        planned,
        inMilestone,
        settings.statusLabels,
        today,
        dayOf,
        blockers.get(i.ref) ?? null,
        settings.planning.dueDateMeans,
      );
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
    // Who has finished work to show in the review (#240): the team's people on its closed
    // tickets (someone outside the team doesn't demo).
    const team_ = new Set(team.members.map((p) => p.username));
    const presenters = new Set(
      tickets
        .filter((t) => t.inMilestone && t.state === "closed")
        .flatMap((t) => t.assignees.map((a) => a.username))
        .filter((u) => team_.has(u)),
    ).size;
    const state: SessionState = {
      group: team.group.path,
      milestone: { id: m.id, title: m.title, webUrl: m.webUrl },
      // A first look shows the team's agenda (#235) without saving anything.
      // Steps no longer offered (#417, #450), whichever agenda they're in.
      agenda: withoutRetiredSteps(saved?.agenda ?? settings.session.agenda),
      current: saved?.current ?? -1,
      itemStartedAt: saved?.itemStartedAt ?? null,
      notes: saved?.notes ?? "",
      nextMilestone: saved?.nextMilestone ?? null,
      // The next sprint, as Refinement finds it (#305); unknown if the milestones can't be read.
      upcoming: await nextSprint(d, session, team, m)
        .then((n) => (n ? { id: n.id, title: n.title } : null))
        .catch(() => null),
      decisions,
      delivery: delivery(tickets, basis),
      tickets,
      dueDateMeans: settings.planning.dueDateMeans,
      unfinished,
      sendBack: saved?.sendBack ?? [],
      stepsDone: saved?.stepsDone ?? [],
      review: {
        ...EMPTY_REVIEW,
        ...saved?.review,
        // Kept by user ID; the name and username are today's, in case they changed.
        presenting: Object.fromEntries(
          Object.entries(saved?.review?.presenting ?? {}).map(([userId, n]) => {
            const who = team.members.find((p) => p.gitlabUserId === Number(userId));
            return [
              userId,
              who ? { ...n, username: who.username, name: who.name, avatarUrl: who.avatarUrl } : n,
            ];
          }),
        ),
      },
      me: me.username,
      people: team.members.map((p) => ({ username: p.username, name: p.name })),
      exportedAt: saved?.exportedAt ?? null,
      scheduledAt: saved?.scheduledAt ?? null,
      stakeholders: saved?.stakeholders ?? false,
      slotMinutes: saved?.slotMinutes ?? null,
      presenters,
      suggestedReview: suggestReviewMinutes(presenters, saved?.stakeholders ?? false),
      // The sprint's goal (#309): its plan's, committed or not, else its milestone's description.
      // From the sprint as just read, so a fresh read (an export) has GitLab's latest goal.
      goal: sprintGoal(plan?.goal, sprint.milestone.goal !== undefined ? sprint.milestone : m),
      goalOutcome: saved?.goalOutcome ?? null,
      goalNote: saved?.goalNote ?? "",
      // The plan's parts, each with what the Review recorded (#480).
      goalParts: goalPartsOf(plan?.goalParts, saved?.review?.goalParts),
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
  async function asLead(
    session: Session,
    group: string,
    milestone: string,
    write = false,
    kind: "gitlab_issue" | "gitlab_change" | "ticket_comment" = "gitlab_change",
    /** Refinement is the whole team's work before the session (#349): any member then. */
    leadOnly = true,
  ) {
    const d = ready();
    if (!d) return null;
    const { team, me } = await d.availability.directory.team(session, group, { fresh: true });
    if (leadOnly && !me.lead) {
      throw new Refusal(
        403,
        "forbidden",
        `Only Maintainers and Owners of ${team.group.path} can run its sessions`,
      );
    }
    // A token the team wants drafted (or kept out) never writes here, however it arrived.
    const refused = write ? await agentRefusal(d.availability, session, team, kind) : null;
    if (refused) throw new Refusal(403, refused.error, refused.message);
    if (write && !canWrite(session)) {
      throw new Refusal(403, "forbidden", whyCantWrite(session));
    }
    const m = await findMilestone(d, session, group, milestone);
    return { d, team, me, m };
  }

  /**
   * A new ticket's labels as the project has them (#470): each must exist there, as GitLab
   * would otherwise make it up; matched whatever the case, and said back as GitLab spells it.
   */
  async function knownLabels(
    session: Session,
    project: string,
    labels: readonly string[] | undefined,
  ): Promise<string[]> {
    if (!labels?.length || !deps.gitlab) return [];
    const have = await projectLabels(deps.gitlab, session, project);
    if (!have) {
      throw new Refusal(502, "unavailable", `GitLab couldn't list ${project}'s labels; try again`);
    }
    const byName = new Map(have.map((l) => [l.name.toLowerCase(), l.name]));
    const out: string[] = [];
    for (const l of labels) {
      const name = byName.get(l.trim().toLowerCase());
      if (!name) throw new Refusal(400, "invalid_request", `${l} isn't a label in ${project}`);
      if (out.includes(name)) continue;
      // One from each scoped set (#470 review): GitLab would keep only one of them.
      const scope = scopeOf(name);
      const clash = scope && out.find((x) => scopeOf(x) === scope);
      if (clash) {
        throw new Refusal(
          400,
          "invalid_request",
          `${clash} and ${name} are both ${scope}:: labels: pick one`,
        );
      }
      out.push(name);
    }
    return out;
  }

  /** A ticket's GitLab address in the API: its project and kind (#236). */
  const ticketPath = (ref: string) => {
    const p = parseFullRef(ref);
    if (!p) throw new Refusal(400, "invalid_request", `${ref} isn't a ticket reference`);
    return {
      project: encodeURIComponent(p.projectPath),
      projectPath: p.projectPath,
      kind: p.kind === "mr" ? "merge_requests" : "issues",
      iid: p.iid,
    };
  };

  app.openapi(criteriaRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d || !deps.gitlab) return c.json(unauthenticated, 401);
    const { group, milestone, ref } = c.req.valid("query");
    try {
      await d.availability.directory.team(session, group);
      await findMilestone(d, session, group, milestone);
      const t = ticketPath(ref);
      const res = await deps.gitlab.fetch(
        session,
        `/api/v4/projects/${t.project}/${t.kind}/${t.iid}`,
      );
      if (res.status === 404 || res.status === 403) {
        return c.json({ error: "not_found", message: `${ref} can't be read` }, 404);
      }
      if (!res.ok) throw new Error(`GitLab answered ${res.status}`);
      const body = (await res.json()) as { description?: string | null };
      const description = body.description ?? "";
      return c.json(
        { ref, criteria: taskList(description), description: Boolean(description.trim()) },
        200,
      );
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  /** The sprint's projects (#424): where a proposed ticket may go. */
  const projectsOf = (s: SessionState) =>
    new Set(
      s.tickets.filter((t) => t.inMilestone).map((t) => parseFullRef(t.ref)?.projectPath ?? ""),
    );

  /** Saves one change to a proposal, keeping the agenda the session started from. */
  const saveProposal = async (
    d: NonNullable<ReturnType<typeof ready>>,
    team: Team,
    m: { id: string },
    now: SessionState,
    me: Member,
    change: ReviewChange,
  ) => {
    const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
    return stored(
      d.availability.store.saveSession(
        team.group.id,
        m.id,
        { ...(!saved && { agenda: now.agenda }), reviewChange: change },
        me.gitlabUserId,
      ),
    );
  };
  /** A proposal as saved, after a change. */
  const proposalIn = (saved: { review?: { proposals?: ReviewProposal[] } }, id: string) =>
    saved.review?.proposals?.find((x) => x.id === id);

  app.openapi(proposeRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      // Before the session, anyone (#424).
      const ctx = await asLead(session, group, milestone, false, "gitlab_change", false);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      if (!projectsOf(now).has(body.project)) {
        throw new Refusal(
          400,
          "invalid_request",
          `${body.project} isn't one of ${m.title}'s projects`,
        );
      }
      if (now.review.proposals.filter((p) => p.status === "proposed").length >= 50) {
        throw new Refusal(400, "invalid_request", "There are 50 proposals already");
      }
      await saveProposal(d, team, m, now, me, {
        proposal: {
          id: crypto.randomUUID(),
          title: body.title,
          text: body.text,
          project: body.project,
          // Checked now, so the lead creating it isn't refused later (#470).
          estimateDays: body.estimateDays || null,
          labels: await knownLabels(session, body.project, body.labels),
          by: me.username,
          at: clock().toISOString(),
          status: "proposed",
          claim: null,
          ref: null,
          url: null,
        },
      });
      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(unproposeRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const { id } = c.req.valid("param");
    try {
      const ctx = await asLead(session, group, milestone, false, "gitlab_change", false);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      const p = now.review.proposals.find((x) => x.id === id);
      if (!p) throw new Refusal(404, "not_found", "No such proposal");
      if (p.by.toLowerCase() !== me.username.toLowerCase() && !me.lead) {
        throw new Refusal(403, "forbidden", "You can only take back your own proposals");
      }
      // Yours while it's proposed; once the team has decided, a lead's (#425 review).
      if (p.status === "created" || p.status === "creating") {
        throw new Refusal(400, "invalid_request", "It's a ticket in GitLab now");
      }
      if (p.status !== "proposed" && !me.lead) {
        throw new Refusal(400, "invalid_request", `The team has ${p.status} it`);
      }
      await saveProposal(d, team, m, now, me, { proposal: { id, remove: true } });
      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(skipProposalRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const { id } = c.req.valid("param");
    try {
      const ctx = await asLead(session, group, milestone);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      const p = now.review.proposals.find((x) => x.id === id);
      if (!p) throw new Refusal(404, "not_found", "No such proposal");
      // Only from proposed, under the lock: never over one created meanwhile.
      const after = await saveProposal(d, team, m, now, me, {
        proposalMove: { id, from: ["proposed"], to: "skipped" },
      });
      if (proposalIn(after, id)?.status !== "skipped") {
        throw new Refusal(
          400,
          "invalid_request",
          `It's ${proposalIn(after, id)?.status ?? "gone"} now`,
        );
      }
      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(createProposalRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready() || !deps.gitlab) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const { id } = c.req.valid("param");
    try {
      // Written to GitLab as the lead; an agent's is drafted first (the drafting middleware).
      const ctx = await asLead(session, group, milestone, true, "gitlab_issue");
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      const p = now.review.proposals.find((x) => x.id === id);
      if (!p) throw new Refusal(404, "not_found", "No such proposal");
      // Claimed first, under the lock: two requests never both make its issue (#425 review).
      const claim = crypto.randomUUID();
      const claimed = await saveProposal(d, team, m, now, me, {
        proposalMove: { id, from: ["proposed"], to: "creating", claim },
      });
      if (proposalIn(claimed, id)?.claim !== claim) {
        const st = proposalIn(claimed, id)?.status ?? "gone";
        throw new Refusal(
          400,
          "invalid_request",
          `It's ${st === "creating" ? "being created" : st} already`,
        );
      }
      const release = () =>
        saveProposal(d, team, m, now, me, {
          proposalMove: { id, from: ["creating"], to: "proposed", claim: null },
        }).catch(() => undefined);
      const who = now.people.find((x) => x.username === p.by)?.name ?? p.by;
      const footer = `\n\n_Proposed by ${who} for the sprint review of ${m.title}, via OpenRituals._`;
      let res: Response;
      try {
        res = await deps.gitlab.fetch(
          session,
          `/api/v4/projects/${encodeURIComponent(p.project)}/issues`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              title: p.title,
              description: `${p.text}${footer}`,
              // Saved before #470, a proposal has neither (#470 review).
              ...(p.labels?.length && { labels: p.labels.join(",") }),
            }),
          },
        );
      } catch (err) {
        await release();
        throw err;
      }
      if (!res.ok) {
        await release();
        throw new Refusal(
          400,
          "invalid_request",
          `GitLab didn't create the ticket (${res.status})`,
        );
      }
      // GitLab has it now: it stays claimed whatever happens next, so it's never made twice.
      c.set("auditGroup", team.group.path);
      const made = (await res.json().catch(() => null)) as {
        iid?: number;
        web_url?: string;
      } | null;
      const ref = made?.iid ? `${p.project}#${made.iid}` : null;
      c.set("auditDetail", `review proposal: new ticket ${ref ?? `in ${p.project}`}`);
      // Its estimate (#470), if GitLab takes it; the ticket is there either way.
      const days = p.estimateDays ?? null;
      const estimated =
        !days ||
        (typeof made?.iid === "number" &&
          (await setEstimate(
            session,
            deps.gitlab,
            { project: encodeURIComponent(p.project), kind: "issues", iid: made.iid },
            days,
          ).catch(() => false)));
      try {
        await saveProposal(d, team, m, now, me, {
          proposalMove: {
            id,
            from: ["creating"],
            to: "created",
            claim: null,
            ref,
            url: made?.web_url ?? null,
          },
        });
        return c.json(
          {
            ...(await load(d, session, team, me, m, false, timeZone)),
            notice: estimated ? null : "Created, but GitLab didn't take the estimate; set it there",
          },
          200,
        );
      } catch {
        // Shown created in the answer; saved, it stays "being created", never offered again.
        return c.json(
          {
            ...now,
            review: {
              ...now.review,
              proposals: now.review.proposals.map((x) =>
                x.id === id
                  ? { ...x, status: "created" as const, ref, url: made?.web_url ?? null }
                  : x,
              ),
            },
            notice: "GitLab has it, but it couldn't be marked created here",
          },
          200,
        );
      }
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(closeMilestoneRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready() || !deps.gitlab) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    try {
      const ctx = await asLead(session, group, milestone, true, "gitlab_change");
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, true, timeZone);
      // Nothing left behind in a closed milestone: decided and carried out first.
      const open = now.tickets.filter((t) => t.inMilestone && t.state === "open");
      if (open.length) {
        throw new Refusal(
          400,
          "invalid_request",
          `${open.length === 1 ? "1 ticket is" : `${open.length} tickets are`} still open in ${m.title}: decide ${open.length === 1 ? "it" : "them"} and carry the decisions out first`,
        );
      }
      // Closed already (here or in GitLab): nothing to do.
      if (m.state === "closed") return c.json({ closed: true as const }, 200);
      // Where it lives, from its address (#449 review): this team's group, or one of its
      // projects. A parent group's is shared with other teams, so it's closed there, not here.
      const id = /(\d+)$/.exec(m.id)?.[1];
      const path = m.webUrl ? new URL(m.webUrl).pathname : "";
      const inGroup = /^\/groups\/(.+)\/-\/milestones\/\d+$/.exec(path)?.[1];
      const inProject = /^\/(.+)\/-\/milestones\/\d+$/.exec(path)?.[1];
      if (!id || (!inGroup && !inProject)) {
        throw new Refusal(400, "invalid_request", `Can't tell where ${m.title} lives in GitLab`);
      }
      const ours = team.group.path.toLowerCase();
      if (inGroup && inGroup.toLowerCase() !== ours) {
        throw new Refusal(
          400,
          "invalid_request",
          `${m.title} belongs to ${inGroup}, shared with other teams: close it there`,
        );
      }
      const owner = inGroup
        ? `groups/${encodeURIComponent(inGroup)}`
        : `projects/${encodeURIComponent(inProject as string)}`;
      const res = await deps.gitlab.fetch(session, `/api/v4/${owner}/milestones/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ state_event: "close" }),
      });
      // GitLab's own answer (expired sign-in, no rights, rate limit), as the other writes say it.
      if (!res.ok)
        throw new GitLabError(`GitLab didn't close ${m.title} (${res.status})`, res.status);
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `milestone ${m.title} closed`);
      // Read afresh: your pages move on at once; teammates' when their list next refreshes.
      await d.sprints.milestonesFresh(session, team.group.path).catch(() => undefined);
      return c.json({ closed: true as const }, 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(presentRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const { text, replaces } = c.req.valid("json");
    try {
      const ctx = await asLead(session, group, milestone, false, "gitlab_change", false);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const { attachments } = await settingsOf(d.availability, team);
      if (tooManyFiles([text], attachments.maxPerItem)) {
        throw new Refusal(
          400,
          "invalid_request",
          `At most ${attachments.maxPerItem} files in your notes`,
        );
      }
      const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
      const now = saved ? null : await load(d, session, team, me, m, false, timeZone);
      const after = await stored(
        d.availability.store.saveSession(
          team.group.id,
          m.id,
          {
            ...(now && { agendaIfNew: now.agenda }),
            reviewChange: {
              present: {
                userId: me.gitlabUserId,
                replaces,
                value: text
                  ? {
                      username: me.username,
                      name: me.name,
                      avatarUrl: me.avatarUrl,
                      text,
                      at: clock().toISOString(),
                    }
                  : null,
              },
            },
          },
          me.gitlabUserId,
        ),
      );
      if ((after.review.presenting[me.gitlabUserId]?.text ?? "") !== text) {
        return c.json(
          {
            error: "conflict",
            message:
              "Your notes were changed somewhere else since you opened them, so these weren't saved",
          },
          409,
        );
      }
      return c.json(await load(d, session, team, me, m, false, timeZone), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(recommendRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      // Before the session, each developer on their own tickets (#417): any member here.
      const ctx = await asLead(session, group, milestone, false, "gitlab_change", false);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      const t = now.tickets.find((x) => x.ref === body.ref && x.inMilestone);
      if (!t || t.state !== "open") {
        throw new Refusal(400, "invalid_request", `${body.ref} isn't an open ticket in ${m.title}`);
      }
      const mine = t.assignees.some((a) => a.username.toLowerCase() === me.username.toLowerCase());
      if (!mine && !me.lead) {
        throw new Refusal(
          403,
          "forbidden",
          `Only ${body.ref}'s assignees, or Maintainers and Owners, recommend for it`,
        );
      }
      const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
      await stored(
        d.availability.store.saveSession(
          team.group.id,
          m.id,
          {
            ...(!saved && { agenda: now.agenda }),
            reviewChange: {
              recommend: {
                ref: body.ref,
                value: body.decision
                  ? {
                      decision: body.decision,
                      reason: body.reason,
                      by: me.username,
                      at: clock().toISOString(),
                    }
                  : null,
              },
            },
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

  app.openapi(feedbackRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready() || !deps.gitlab) return c.json(unauthenticated, 401);
    const { group, milestone, timeZone } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      // Writes to GitLab as the person; an agent's is drafted for them first, unless the team
      // lets it write at once (the drafting middleware, #31).
      const ctx = await asLead(
        session,
        group,
        milestone,
        true,
        body.kind === "ticket" ? "gitlab_issue" : "ticket_comment",
      );
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, me, m } = ctx;
      const now = await load(d, session, team, me, m, false, timeZone);
      const from = body.ref;
      // About this session's work: a comment on one of its tickets, a new ticket in one of
      // its tickets' projects.
      if (!now.tickets.some((t) => t.ref === from)) {
        throw new Refusal(400, "invalid_request", `${from} isn't in ${m.title}`);
      }
      const t = ticketPath(from);
      const footer = `\n\n_From the sprint review of ${m.title}, via OpenRituals._`;
      if (body.kind === "ticket" && !body.title) {
        throw new Refusal(400, "invalid_request", "A new ticket needs a title");
      }
      const newLabels =
        body.kind === "ticket" ? await knownLabels(session, t.projectPath, body.labels) : [];
      const res =
        body.kind === "comment"
          ? await deps.gitlab.fetch(
              session,
              `/api/v4/projects/${t.project}/${t.kind}/${t.iid}/notes`,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ body: `${body.text}${footer}` }),
              },
            )
          : await deps.gitlab.fetch(session, `/api/v4/projects/${t.project}/issues`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                title: body.title,
                description: `${body.text}${footer}`,
                ...(newLabels.length && { labels: newLabels.join(",") }),
              }),
            });
      if (!res.ok) {
        throw new Refusal(
          400,
          "invalid_request",
          body.kind === "comment"
            ? `GitLab didn't take the comment (${res.status})`
            : `GitLab didn't create the ticket (${res.status})`,
        );
      }
      // GitLab has it now: nothing after this may read as "not taken", or a retry would write
      // it twice. A failure from here on is said in the answer, with the session as it was.
      let ref = from;
      let url = now.tickets.find((x) => x.ref === from)?.webUrl ?? null;
      let estimateMissed = false;
      c.set("auditGroup", team.group.path);
      try {
        if (body.kind === "ticket") {
          const made = (await res.json()) as { iid: number; web_url?: string };
          ref = `${t.projectPath}#${made.iid}`;
          url = made.web_url ?? null;
          // Its estimate (#470), if GitLab takes it.
          if (body.estimateDays) {
            estimateMissed = !(await setEstimate(
              session,
              deps.gitlab,
              { project: t.project, kind: "issues", iid: made.iid },
              body.estimateDays,
            ).catch(() => false));
          }
        }
        c.set(
          "auditDetail",
          body.kind === "comment"
            ? `review feedback on ${ref}`
            : `review feedback: new ticket ${ref}`,
        );
        // The first change to a session keeps the agenda it started from (the team's), as PATCH.
        const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
        await stored(
          d.availability.store.saveSession(
            team.group.id,
            m.id,
            {
              ...(!saved && { agenda: now.agenda }),
              reviewChange: {
                feedback: {
                  id: crypto.randomUUID(),
                  kind: body.kind,
                  ref,
                  text: body.kind === "ticket" ? `${body.title}: ${body.text}` : body.text,
                  url,
                  at: clock().toISOString(),
                },
              },
            },
            me.gitlabUserId,
          ),
        );
        return c.json(
          {
            ...(await load(d, session, team, me, m, false, timeZone)),
            notice: estimateMissed
              ? "Created, but GitLab didn't take the estimate; set it there"
              : null,
          },
          200,
        );
      } catch {
        c.set("auditDetail", `review feedback (${body.kind}) on ${from}, not recorded`);
        return c.json(
          {
            ...now,
            notice: `GitLab has it${ref === from && body.kind === "ticket" ? "" : ` (${ref})`}, but it couldn't be added to the session's record`,
          },
          200,
        );
      }
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  // Backlog refinement (#238) ----------------------------------------------------------------

  /** At most this many proposed tickets are read and checked. */
  const REFINE_CAP = 50;

  /**
   * The next sprint: where the session moves tickets, else the team's own milestone starting
   * first after this one ends.
   */
  async function nextSprint(d: Ready, session: Session, team: Team, m: Milestone) {
    const all = (await d.sprints.milestones(session, team.group.path)).data;
    const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
    // Only an open, later sprint (#471): one chosen that has closed since isn't used.
    const targets = moveTargets(all, m);
    const chosen = saved?.nextMilestone && targets.find((x) => x.id === saved.nextMilestone);
    if (chosen) return chosen;
    // Starting after this one starts: a next sprint may start the day this one ends.
    const from = m.startDate ?? m.dueDate;
    if (!from) return null;
    return (
      targets
        .filter((x) => x.startDate && x.startDate > from && ownMilestone(x, team.group.path))
        .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""))[0] ?? null
    );
  }

  /**
   * What refinement looks at, in order: proposed (the next sprint's plan or milestone), then
   * flagged, then (when the team sorts, #339) the backlog's issues. A write checks its one ticket
   * instead of reading the whole backlog (`withBacklog` false).
   */
  async function refineRefs(
    d: Ready,
    session: Session,
    team: Team,
    m: Milestone,
    { withBacklog = true } = {},
  ) {
    const saved = await stored(d.availability.store.getSession(team.group.id, m.id));
    const flagged = new Set(saved?.review?.flags ?? []);
    const next = await nextSprint(d, session, team, m);
    let proposed: string[] = [];
    let order: Refinement["order"] = "none";
    if (next) {
      const plan = await stored(d.availability.store.getPlan(team.group.id, next.id));
      if (plan?.items.length) {
        proposed = plan.items.map((i) => i.ref);
        order = "plan";
        // Then the milestone's open issues the plan doesn't hold yet, such as one created in
        // refinement (#349), so they're refined too.
        const { data } = await d.sprints.sprint(session, team.group.path, next.id);
        for (const i of data.items) {
          if (i.state === "open" && !proposed.includes(i.ref)) proposed.push(i.ref);
        }
      } else {
        const { data } = await d.sprints.sprint(session, team.group.path, next.id);
        proposed = data.items.filter((i) => i.state === "open").map((i) => i.ref);
        order = "milestone";
      }
    }
    // The cap is on the proposed ones: what the review flagged is always looked at.
    const shownProposed = proposed.slice(0, REFINE_CAP);
    // When the team sorts (#335), the issues it put in the backlog are there to refine (#339):
    // placed in the backlog as Planning places them (not blocked), in a steady order.
    const settings = await settingsOf(d.availability, team);
    const sortLabels = sortLabelsOf(settings);
    const readyLabels = settings.session.ready.labels;
    let inBacklog: string[] = [];
    let backlogNote: string | null = null;
    if (sortLabels && withBacklog) {
      try {
        const read = await d.sprints.backlog(session, team.group.path);
        const all = read.items
          .filter((i) => i.state === "open" && toRefine(i.labels, sortLabels, readyLabels))
          .map((i) => i.ref)
          .filter((ref) => !shownProposed.includes(ref) && !flagged.has(ref))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
        inBacklog = all.slice(0, REFINE_CAP);
        if (all.length > REFINE_CAP || read.truncated) {
          backlogNote = `Only the first ${REFINE_CAP} of the backlog's issues are checked; refine the rest in GitLab.`;
        }
      } catch (err) {
        // Proposed and flagged tickets are still refined; the backlog's are said to be missing.
        console.warn("Refinement couldn't read the backlog:", String(err));
        backlogNote =
          "The backlog couldn't be read from GitLab just now, so its issues aren't here.";
      }
    }
    const refs = [...new Set([...shownProposed, ...flagged, ...inBacklog])];
    return {
      next,
      order,
      proposed: new Set(shownProposed),
      flagged,
      backlog: new Set(inBacklog),
      backlogNote,
      sortLabels,
      readyLabels,
      refs,
      truncated: proposed.length > REFINE_CAP,
    };
  }

  type GitLabIssue = {
    id?: number;
    title?: string;
    web_url?: string;
    state?: string;
    description?: string | null;
    labels?: string[];
    assignees?: { id?: number; username: string; name: string; avatar_url?: string | null }[];
    time_stats?: { time_estimate?: number; total_time_spent?: number };
    issue_type?: string;
    milestone?: { id: number } | null;
    due_date?: string | null;
  };

  /** A ticket as GitLab has it now, or null when it can't be read. */
  async function readIssue(session: Session, ref: string): Promise<GitLabIssue | null> {
    if (!deps.gitlab) return null;
    const t = ticketPath(ref);
    const res = await deps.gitlab.fetch(
      session,
      `/api/v4/projects/${t.project}/${t.kind}/${t.iid}`,
    );
    // Gone or hidden: unread. Anything else (an outage, a rate limit) is said as such.
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw new GitLabError(`GitLab answered ${res.status} for ${ref}`, res.status);
    return (await res.json()) as GitLabIssue;
  }

  /**
   * An issue's start date (#355): null when unset or a merge request, undefined when it
   * couldn't be read.
   */
  const startOf = async (
    d: Ready,
    session: Session,
    ref: string,
  ): Promise<string | null | undefined> =>
    ref.includes("!")
      ? null
      : (await d.sprints.startDates(session, [ref]).catch(() => undefined))?.get(ref);

  /** A ticket as refinement shows it, checked against what the team counts as ready. */
  const refineTicket = (
    ref: string,
    g: GitLabIssue,
    proposed: boolean,
    flagged: boolean,
    ready: ReadySettings,
    inBacklog: boolean,
  ): RefineTicket => {
    const labels = g.labels ?? [];
    const estimate = g.time_stats?.time_estimate ?? 0;
    return {
      ref,
      title: g.title ?? ref,
      webUrl: g.web_url ?? "",
      state: g.state === "closed" || g.state === "merged" ? "closed" : "open",
      assignees: (g.assignees ?? []).map((a) => ({
        username: a.username,
        name: a.name,
        avatarUrl: a.avatar_url ?? null,
      })),
      labels,
      description: (g.description ?? "").slice(0, 4000),
      descriptionCut: (g.description ?? "").length > 4000,
      estimate,
      // Who set it, and whether it waits on its assignee (#408): filled in by the caller.
      estimateBy: null,
      estimateToConfirm: false,
      priority: labels.find((l) => isPriorityLabel(ready, l)) ?? null,
      // Not in REST: filled in from the work item by the caller (#355).
      startDate: null,
      dueDate: g.due_date ?? null,
      proposed,
      flagged,
      inBacklog,
      ...readiness({ description: g.description ?? null, labels, estimate }, ready),
      // Filled in across the tickets together (#295).
      hints: [],
    };
  };

  async function refinement(
    d: Ready,
    session: Session,
    team: Team,
    me: Member,
    m: Milestone,
  ): Promise<Refinement> {
    const { next, order, proposed, flagged, backlog, backlogNote, refs, truncated } =
      await refineRefs(d, session, team, m);
    const settings = await settingsOf(d.availability, team);
    const ready = settings.session.ready;
    const checked = refs;
    const read: (GitLabIssue | null)[] = [];
    // A few at a time: GitLab is read as the person, so their rate limit applies.
    for (let i = 0; i < checked.length; i += 8) {
      read.push(
        ...(await Promise.all(checked.slice(i, i + 8).map((ref) => readIssue(session, ref)))),
      );
    }
    const tickets: Refinement["tickets"] = [];
    const unread: string[] = [];
    const readable: { ref: string; g: GitLabIssue }[] = [];
    checked.forEach((ref, i) => {
      const g = read[i];
      if (!g) {
        unread.push(ref);
        return;
      }
      readable.push({ ref, g });
      tickets.push(
        refineTicket(ref, g, proposed.has(ref), flagged.has(ref), ready, backlog.has(ref)),
      );
    });
    // Hints across the tickets together (#295): near-identical ones are found by comparing them.
    const hints = refineHints(
      readable.map(({ ref, g }) => ({
        ref,
        title: g.title ?? ref,
        labels: g.labels ?? [],
        type: g.issue_type ?? "issue",
        estimate: g.time_stats?.time_estimate ?? 0,
        spent: g.time_stats?.total_time_spent ?? 0,
        description: g.description ?? null,
      })),
      {
        splitDays: ready.splitDays,
        spikeCapDays: settings.planning.spikeCapDays,
        hoursPerDay: HOURS_PER_DAY,
      },
      (t) => isSpike(t),
    );
    for (const t of tickets) t.hints = hints.get(t.ref) ?? [];
    // Start dates (#355) aren't in REST: one GraphQL read per project; the list never waits on
    // it failing.
    const starts = await d.sprints
      .startDates(
        session,
        tickets.filter((t) => !t.ref.includes("!")).map((t) => t.ref),
      )
      .catch(() => new Map<string, string | null>());
    for (const t of tickets) t.startDate = starts.get(t.ref) ?? null;
    // Who set each estimate (#408), for an estimated ticket with an assignee: from its history
    // in GitLab, a few at a time; with the assignees' confirmations kept here.
    if (deps.gitlab) {
      const gitlab = deps.gitlab;
      const estimated = tickets.filter((t) => t.estimate > 0 && t.assignees.length);
      const setters: Awaited<ReturnType<typeof estimateSetter>>[] = [];
      for (let i = 0; i < estimated.length; i += 8) {
        setters.push(
          ...(await Promise.all(
            estimated.slice(i, i + 8).map((t) => estimateSetter(gitlab, session, t.ref)),
          )),
        );
      }
      const confirmed = await stored(
        d.availability.store.estimateConfirmations(
          team.group.id,
          estimated.map((t) => t.ref),
        ),
      );
      const idOf = (u: string) =>
        team.everyone.find((m) => m.username.toLowerCase() === u.toLowerCase())?.gitlabUserId;
      estimated.forEach((t, i) => {
        const setter = setters[i] ?? "unknown";
        // History that couldn't be read flags nothing: the estimate is shown as it is.
        t.estimateBy =
          setter && setter !== "unknown" ? { username: setter.username, name: setter.name } : null;
        t.estimateToConfirm = estimateToConfirm(t, setter, confirmed.get(t.ref), idOf);
      });
    }
    return {
      next: next ? { id: next.id, title: next.title } : null,
      order,
      tickets,
      unread,
      truncated,
      backlogNote,
      readyLabel: ready.labels[0] ?? "ready",
      dueDateMeans: settings.planning.dueDateMeans,
      // What editing and creating offer (#349); each read on its own, none blocks the list.
      ...(await refineChoices(session, team, ready)),
      people: team.members.map((p) => ({ username: p.username, name: p.name })),
      backlogLabel: sortLabelsOf(settings)?.backlog ?? null,
      lead: me.lead,
      canWrite: canWrite(session),
      me: me.username,
    };
  }

  /** The group's priority labels and projects, for editing and creating in refinement (#349). */
  async function refineChoices(session: Session, team: Team, ready: ReadySettings) {
    const gitlab = deps.gitlab;
    if (!gitlab) return { priorities: [], projects: [] };
    const [priorities, projects] = await Promise.all([
      (async () => {
        // Page by page, as many groups have more than 100 labels (review); a few pages at most.
        const names: string[] = [];
        for (let page = 1; page <= 5; page++) {
          const list = z
            .array(z.object({ name: z.string() }))
            .parse(
              await gitlab.json(
                session,
                `/api/v4/groups/${team.group.id}/labels?include_ancestor_groups=true&per_page=100&page=${page}`,
              ),
            );
          names.push(...list.map((l) => l.name));
          if (list.length < 100) break;
        }
        return [...new Set(names)]
          .filter((l) => isPriorityLabel(ready, l))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      })().catch(() => [] as string[]),
      groupProjects(gitlab, session, team.group.id).catch(() => [] as string[]),
    ]);
    return { priorities, projects };
  }

  app.openapi(refinementRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d || !deps.gitlab) return c.json(unauthenticated, 401);
    const { group, milestone } = c.req.valid("query");
    try {
      const { team, me } = await d.availability.directory.team(session, group);
      const m = await findMilestone(d, session, group, milestone);
      return c.json(await refinement(d, session, team, me, m), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  /** A lead's GitLab write about a ticket refinement looks at; anything else is refused. */
  async function refineWrite(
    session: Session,
    q: { group: string; milestone: string },
    ref: string,
    kind: "gitlab_change" | "ticket_comment",
  ) {
    const ctx = await asLead(session, q.group, q.milestone, true, kind, false);
    if (!ctx || !deps.gitlab) return null;
    // Only what refinement shows: the capped proposed ones, the flagged, and the backlog's.
    const { refs, proposed, flagged, sortLabels, readyLabels } = await refineRefs(
      ctx.d,
      session,
      ctx.team,
      ctx.m,
      { withBacklog: false },
    );
    // Not proposed or flagged: one of the backlog's (#339), checked by reading just that ticket.
    let inBacklog = false;
    if (!refs.includes(ref) && sortLabels) {
      const g = await readIssue(session, ref);
      inBacklog = Boolean(
        g &&
          g.state === "opened" &&
          !g.milestone &&
          toRefine(g.labels ?? [], sortLabels, readyLabels),
      );
    }
    if (!refs.includes(ref) && !inBacklog) {
      throw new Refusal(
        400,
        "invalid_request",
        `${ref} isn't proposed, flagged or in the backlog for refinement`,
      );
    }
    return {
      ...ctx,
      gitlab: deps.gitlab,
      t: ticketPath(ref),
      proposed: proposed.has(ref),
      flagged: flagged.has(ref),
      inBacklog,
      sortLabels,
      readyLabels,
    };
  }

  app.openapi(confirmEstimateRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    const { ref } = body;
    try {
      // Anyone in the team reaches it; the ticket says whose it is.
      const ctx = await asLead(session, q.group, q.milestone, false, "gitlab_change", false);
      if (!ctx) return c.json(unauthenticated, 401);
      // The assignee's own word: an API token doesn't give it for them (#408 review).
      if (session.via) {
        throw new Refusal(403, "forbidden", "An estimate is confirmed by its assignee, signed in");
      }
      // A ticket up for refinement, as the estimates route takes (#408 review).
      const { refs, sortLabels, readyLabels } = await refineRefs(ctx.d, session, ctx.team, ctx.m, {
        withBacklog: false,
      });
      const g = await readIssue(session, ref);
      if (!g) throw new Refusal(404, "not_found", "No such ticket");
      const inRefinement =
        refs.includes(ref) ||
        Boolean(
          sortLabels &&
            g.state === "opened" &&
            !g.milestone &&
            toRefine(g.labels ?? [], sortLabels, readyLabels),
        );
      if (!inRefinement) {
        throw new Refusal(400, "invalid_request", `${ref} isn't up for refinement`);
      }
      const mine = (g.assignees ?? []).some(
        (a) => a.username.toLowerCase() === ctx.me.username.toLowerCase(),
      );
      if (!mine) throw new Refusal(403, "forbidden", "Only its assignee confirms its estimate");
      const seconds = g.time_stats?.time_estimate ?? 0;
      if (seconds <= 0) throw new Refusal(400, "invalid_request", "It has no estimate to confirm");
      // The estimate they saw, never one set meanwhile (#408 review).
      if (seconds !== body.seconds) {
        throw new Refusal(400, "conflict", "Its estimate has changed since; look again");
      }
      await stored(
        ctx.d.availability.store.confirmEstimate(ctx.team.group.id, {
          ref,
          seconds,
          gitlabUserId: ctx.me.gitlabUserId,
          confirmedAt: clock().toISOString(),
        }),
      );
      c.set("auditGroup", ctx.team.group.path);
      c.set("auditDetail", `estimate confirmed: ${ref}`);
      return c.json({ ref, seconds }, 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(estimatesRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const { estimates } = c.req.valid("json");
    try {
      // Leads, or (#392) each ticket's own assignee: checked per ticket below.
      const ctx = await asLead(session, q.group, q.milestone, true, "gitlab_change", false);
      if (!ctx || !deps.gitlab) return c.json(unauthenticated, 401);
      const gitlab = deps.gitlab;
      const myName = ctx.me.username.toLowerCase();
      // What refinement shows, once; backlog issues checked one by one (#339).
      const { refs, sortLabels, readyLabels } = await refineRefs(ctx.d, session, ctx.team, ctx.m, {
        withBacklog: false,
      });
      const results: { ref: string; ok: boolean; error: string | null }[] = [];
      for (const e of estimates) {
        try {
          // As GitLab has it now: in refinement, and (#341) still without an estimate, so one
          // someone set meanwhile is never replaced.
          const g = await readIssue(session, e.ref);
          const allowed =
            refs.includes(e.ref) ||
            Boolean(
              sortLabels &&
                g &&
                g.state === "opened" &&
                !g.milestone &&
                toRefine(g.labels ?? [], sortLabels, readyLabels),
            );
          if (!allowed || !g) {
            results.push({ ref: e.ref, ok: false, error: "Not in refinement" });
            continue;
          }
          const assignee = (g.assignees ?? []).some((a) => a.username.toLowerCase() === myName);
          if (!ctx.me.lead && !assignee) {
            results.push({ ref: e.ref, ok: false, error: "Only its assignee or a lead sets it" });
            continue;
          }
          // Only the assignee replaces one (it's theirs to give), and only the one they saw:
          // an estimate set meanwhile is never replaced unseen.
          const now = g.time_stats?.time_estimate ?? 0;
          if (now > 0 && !(assignee && e.replaces === now)) {
            results.push({ ref: e.ref, ok: false, error: "Already estimated" });
            continue;
          }
          const t = ticketPath(e.ref);
          // GitLab takes a duration; in hours, so half days are exact.
          const hours = Math.round(e.days * 8 * 4) / 4;
          const res = await gitlab.fetch(
            session,
            `/api/v4/projects/${t.project}/${t.kind}/${t.iid}/time_estimate?duration=${encodeURIComponent(`${hours}h`)}`,
            { method: "POST" },
          );
          results.push(
            res.ok
              ? { ref: e.ref, ok: true, error: null }
              : { ref: e.ref, ok: false, error: `GitLab answered ${res.status}` },
          );
        } catch (err) {
          results.push({ ref: e.ref, ok: false, error: (err as Error).message });
        }
      }
      c.set("auditGroup", ctx.team.group.path);
      c.set(
        "auditDetail",
        `estimates set: ${results.filter((r) => r.ok).length} of ${results.length}`,
      );
      return c.json({ results }, 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(readyRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const ctx = await refineWrite(session, q, body.ref, "gitlab_change");
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, gitlab, t } = ctx;
      const readySettings = (await settingsOf(d.availability, team)).session.ready;
      const labels = readySettings.labels;
      const now = await readIssue(session, body.ref);
      if (!now) throw new Refusal(404, "not_found", `${body.ref} can't be read`);
      // GitLab's label names are as written: take off the ticket's own spelling of each.
      const wanted = new Set(labels.map((l) => l.toLowerCase()));
      const on = (now.labels ?? []).filter((l) => wanted.has(l.toLowerCase()));
      const change = body.ready
        ? on.length
          ? null
          : { add_labels: labels[0] }
        : on.length
          ? { remove_labels: on.join(",") }
          : null;
      if (change) {
        const res = await gitlab.fetch(
          session,
          `/api/v4/projects/${t.project}/${t.kind}/${t.iid}`,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(change),
          },
        );
        if (!res.ok) {
          throw new Refusal(400, "invalid_request", `GitLab didn't take the label (${res.status})`);
        }
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `${body.ref} marked ${body.ready ? "ready" : "not ready"}`);
      // Only this ticket is read again: the rest of the list hasn't changed.
      const after = (change && (await readIssue(session, body.ref))) || now;
      return c.json(
        {
          ...refineTicket(
            body.ref,
            after,
            ctx.proposed,
            ctx.flagged,
            readySettings,
            // As it is now: marking it ready keeps it in the backlog to refine (#339).
            Boolean(
              ctx.sortLabels &&
                !ctx.proposed &&
                !ctx.flagged &&
                toRefine(after.labels ?? [], ctx.sortLabels, ctx.readyLabels),
            ),
          ),
          startDate: (await startOf(ctx.d, session, body.ref)) ?? null,
        },
        200,
      );
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  /** Sets an issue's estimate in days (#349): 0 takes it off. */
  async function setEstimate(
    session: Session,
    gitlab: GitLabClient,
    t: { project: string; kind: string; iid: number },
    days: number,
  ) {
    const base = `/api/v4/projects/${t.project}/${t.kind}/${t.iid}`;
    // GitLab takes a duration; in hours, so half days are exact.
    const hours = Math.round(days * HOURS_PER_DAY * 4) / 4;
    const res = await gitlab.fetch(
      session,
      hours > 0
        ? `${base}/time_estimate?duration=${encodeURIComponent(`${hours}h`)}`
        : `${base}/reset_time_estimate`,
      { method: "POST" },
    );
    return res.ok;
  }

  app.openapi(refineEditRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const ctx = await refineWrite(session, q, body.ref, "gitlab_change");
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, gitlab, t } = ctx;
      const readySettings = (await settingsOf(d.availability, team)).session.ready;
      const now = await readIssue(session, body.ref);
      if (!now) throw new Refusal(404, "not_found", `${body.ref} can't be read`);
      const put: Record<string, unknown> = {};
      if (body.title !== undefined) put.title = body.title;
      if (body.description !== undefined) put.description = body.description;
      if ((body.dueDate !== undefined || body.startDate !== undefined) && t.kind !== "issues") {
        throw new Refusal(
          400,
          "invalid_request",
          `A merge request has no ${body.startDate !== undefined ? "start" : "due"} date`,
        );
      }
      // The dates as they'll be, checked in order before anything is written (#355).
      let dates: { startDate: string | null; dueDate: string | null } | null = null;
      if (body.dueDate !== undefined || body.startDate !== undefined) {
        const startDate =
          body.startDate !== undefined ? body.startDate : await startOf(d, session, body.ref);
        // Unknown, the order can't be checked: nothing is written rather than risk it.
        if (startDate === undefined) {
          throw new Refusal(
            502,
            "gitlab_unavailable",
            `${body.ref}'s start date couldn't be read from GitLab; try again`,
          );
        }
        const dueDate = body.dueDate !== undefined ? body.dueDate : (now.due_date ?? null);
        if (startDate && dueDate && startDate > dueDate) {
          throw new Refusal(400, "invalid_request", "The start date is after the due date");
        }
        dates = { startDate, dueDate };
      }
      // A start date is only the work item's (GraphQL), so both dates go that way together;
      // a due date alone stays a REST field.
      if (body.dueDate !== undefined && body.startDate === undefined) {
        put.due_date = body.dueDate ?? "";
      }
      if (body.startDate !== undefined && typeof now.id !== "number") {
        throw new Refusal(400, "invalid_request", `${body.ref} can't be read`);
      }
      if (body.assignee !== undefined) {
        // The form shows the first assignee: that one is replaced, any others stay.
        const others = (now.assignees ?? [])
          .slice(1)
          .map((a) => a.id)
          .filter((id): id is number => typeof id === "number");
        if (body.assignee === null) put.assignee_ids = others;
        else {
          const who = team.members.find((p) => p.username === body.assignee);
          if (!who) {
            throw new Refusal(400, "invalid_request", `${body.assignee} isn't in the team`);
          }
          put.assignee_ids = [who.gitlabUserId, ...others.filter((id) => id !== who.gitlabUserId)];
        }
      }
      if (body.priority !== undefined) {
        if (body.priority !== null && !isPriorityLabel(readySettings, body.priority)) {
          throw new Refusal(
            400,
            "invalid_request",
            `${body.priority} isn't one of the team's priority labels`,
          );
        }
        // One priority: the issue's others come off.
        const on = now.labels ?? [];
        const off = on.filter((l) => isPriorityLabel(readySettings, l) && l !== body.priority);
        if (off.length) put.remove_labels = off.join(",");
        if (body.priority && !on.includes(body.priority)) put.add_labels = body.priority;
      }
      if (Object.keys(put).length) {
        const res = await gitlab.fetch(
          session,
          `/api/v4/projects/${t.project}/${t.kind}/${t.iid}`,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(put),
          },
        );
        if (!res.ok) {
          throw new Refusal(
            400,
            "invalid_request",
            `GitLab didn't take the change (${res.status})`,
          );
        }
      }
      const written = Object.keys(put).length > 0;
      if (body.startDate !== undefined && dates) {
        // The widget writes both dates: a due date not being changed is read again just
        // before, so a teammate's change meanwhile is kept (GitLab has no conditional write;
        // this narrows the window to the moment between the read and the write).
        if (body.dueDate === undefined) {
          const fresh = await readIssue(session, body.ref);
          if (fresh) dates = { ...dates, dueDate: fresh.due_date ?? null };
          if (dates.startDate && dates.dueDate && dates.startDate > dates.dueDate) {
            throw new Refusal(
              400,
              "invalid_request",
              written
                ? "Saved the rest, but the start date is after the due date, which just changed"
                : "The start date is after the due date",
            );
          }
        }
        try {
          await d.sprints.updateWorkItem(session, `gid://gitlab/WorkItem/${now.id}`, { dates });
        } catch (err) {
          // GitLab down or busy: said as such, so an approved draft is tried again (review).
          const busy = err instanceof GitLabError && (err.status >= 500 || err.status === 429);
          const why = busy
            ? ` (GitLab answered ${(err as GitLabError).status})`
            : err instanceof GitLabError
              ? `: ${err.message}`
              : "";
          throw new Refusal(
            busy ? 502 : 400,
            busy ? "gitlab_unavailable" : "invalid_request",
            written
              ? `Saved the rest, but GitLab didn't take the dates${why}`
              : `GitLab didn't take the dates${why}`,
          );
        }
      }
      if (
        body.estimateDays !== undefined &&
        !(await setEstimate(session, gitlab, t, body.estimateDays))
      ) {
        throw new Refusal(
          400,
          "invalid_request",
          written || body.startDate !== undefined
            ? "Saved the rest, but GitLab didn't take the estimate"
            : "GitLab didn't take the estimate",
        );
      }
      c.set("auditGroup", team.group.path);
      c.set(
        "auditDetail",
        `refinement edit of ${body.ref}: ${[...Object.keys(put), ...(body.startDate !== undefined ? ["start and due dates"] : []), ...(body.estimateDays !== undefined ? ["estimate"] : [])].join(", ")}`,
      );
      const after = (await readIssue(session, body.ref)) ?? now;
      return c.json(
        {
          ...refineTicket(
            body.ref,
            after,
            ctx.proposed,
            ctx.flagged,
            readySettings,
            Boolean(
              ctx.sortLabels &&
                !ctx.proposed &&
                !ctx.flagged &&
                toRefine(after.labels ?? [], ctx.sortLabels, ctx.readyLabels),
            ),
          ),
          startDate: await (async () => {
            // Unreadable after the write: the date as written. A read that says unset stands.
            const read = await startOf(d, session, body.ref);
            return read === undefined ? (dates?.startDate ?? null) : read;
          })(),
        },
        200,
      );
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(refineNewRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready() || !deps.gitlab) return c.json(unauthenticated, 401);
    const gitlab = deps.gitlab;
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const ctx = await asLead(session, q.group, q.milestone, true, "gitlab_issue", false);
      if (!ctx) return c.json(unauthenticated, 401);
      const { d, team, m } = ctx;
      const settings = await settingsOf(d.availability, team);
      const readySettings = settings.session.ready;
      // Only in the group's own projects (or its subgroups'), as the person sees them; read
      // directly, so a group with many projects isn't cut short (review).
      const found = await gitlab
        .json<{ path_with_namespace?: string }>(
          session,
          `/api/v4/projects/${encodeURIComponent(body.project)}`,
        )
        .catch(() => null);
      const project = found?.path_with_namespace;
      if (!project || !project.toLowerCase().startsWith(`${team.group.path.toLowerCase()}/`)) {
        throw new Refusal(
          400,
          "invalid_request",
          `${body.project} isn't a project in ${team.group.path}`,
        );
      }
      const labels: string[] = [];
      if (body.priority) {
        if (!isPriorityLabel(readySettings, body.priority)) {
          throw new Refusal(
            400,
            "invalid_request",
            `${body.priority} isn't one of the team's priority labels`,
          );
        }
        labels.push(body.priority);
      }
      // More labels (#470), each one the project has.
      for (const l of await knownLabels(session, project, body.labels)) {
        // Not a second of a scoped set already set here, its priority say (#470 review).
        const scope = scopeOf(l);
        const clash = scope && labels.find((x) => x !== l && scopeOf(x) === scope);
        if (clash) {
          throw new Refusal(
            400,
            "invalid_request",
            `${clash} is set already; ${l} would replace it`,
          );
        }
        if (!labels.includes(l)) labels.push(l);
      }
      let milestoneId: number | null = null;
      const sort = sortLabelsOf(settings);
      if (body.place === "backlog") {
        if (!sort?.backlog) {
          throw new Refusal(
            400,
            "invalid_request",
            "The team has no backlog label yet (Settings → Planning); put it in the next sprint",
          );
        }
        labels.push(sort.backlog);
      } else {
        const next = await nextSprint(d, session, team, m);
        if (!next) {
          throw new Refusal(400, "invalid_request", "There's no next sprint yet to put it in");
        }
        milestoneId = Number(next.id.slice(next.id.lastIndexOf("/") + 1));
      }
      const res = await gitlab.fetch(
        session,
        `/api/v4/projects/${encodeURIComponent(project)}/issues`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: body.title,
            description: body.description,
            ...(labels.length && { labels: labels.join(",") }),
            ...(milestoneId !== null && { milestone_id: milestoneId }),
          }),
        },
      );
      if (!res.ok) {
        throw new Refusal(400, "invalid_request", `GitLab didn't create the issue (${res.status})`);
      }
      // GitLab has it now: nothing after this may read as "not created", or a retry would make
      // it twice. The estimate is set if it can be; the issue is answered either way.
      c.set("auditGroup", team.group.path);
      const made = (await res.json().catch(() => null)) as { iid?: number } | null;
      if (typeof made?.iid !== "number") {
        c.set("auditDetail", `refinement: new issue in ${project} (answer unreadable)`);
        throw new Refusal(
          400,
          "created_unread",
          "GitLab created the issue but its answer couldn't be read: look in GitLab before trying again",
        );
      }
      const ref = `${project}#${made.iid}`;
      c.set("auditDetail", `refinement: new issue ${ref}`);
      const t = { project: encodeURIComponent(project), kind: "issues", iid: made.iid };
      const estimated =
        !body.estimateDays ||
        (await setEstimate(session, gitlab, t, body.estimateDays).catch(() => false));
      const g = (await readIssue(session, ref).catch(() => null)) ?? {
        title: body.title,
        description: body.description,
        labels,
      };
      return c.json(
        {
          ...refineTicket(
            ref,
            g,
            body.place === "next",
            false,
            readySettings,
            body.place === "backlog",
          ),
          warning: estimated ? null : "GitLab didn't take the estimate; set it again",
        },
        200,
      );
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(refineNoteRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const ctx = await refineWrite(session, q, body.ref, "ticket_comment");
      if (!ctx) return c.json(unauthenticated, 401);
      const { team, m, gitlab, t } = ctx;
      const res = await gitlab.fetch(
        session,
        `/api/v4/projects/${t.project}/${t.kind}/${t.iid}/notes`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            body: `${body.text}\n\n_From backlog refinement in the sprint session of ${m.title}, via OpenRituals._`,
          }),
        },
      );
      if (!res.ok) {
        throw new Refusal(400, "invalid_request", `GitLab didn't take the comment (${res.status})`);
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `refinement note on ${body.ref}`);
      return c.json({ ok: true as const }, 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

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
      // Checked again under the session's lock when saving (another lead may start it
      // meanwhile); this says why early.
      if (body.ifNotStarted && now.current >= 0) {
        throw new Refusal(
          400,
          "invalid_request",
          "The session has started since; change the agenda with Edit agenda",
        );
      }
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
        const valid = SessionSettingsSchema.safeParse({ agenda: withoutRetiredSteps(body.agenda) });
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
      // The review's record (#236): what's added is about tickets in this session; taking a
      // flag or note off is always allowed, even for a ticket that has left it since.
      const inSession = (ref: string) => now.tickets.some((t) => t.ref === ref);
      const adding = [
        body.deviation?.note.trim() ? body.deviation.ref : null,
        body.flag?.on ? body.flag.ref : null,
      ];
      for (const ref of adding.filter(Boolean) as string[]) {
        if (!inSession(ref))
          throw new Refusal(400, "invalid_request", `${ref} isn't in ${m.title}`);
      }
      // A new or changed owner must be one of the team's; an unchanged one may have left since.
      const f = body.followup;
      const was = f && now.review.followups.find((x) => x.id === f.id);
      if (
        f &&
        !("remove" in f) &&
        f.owner &&
        f.owner !== was?.owner &&
        !now.people.some((p) => p.username === f.owner)
      ) {
        throw new Refusal(400, "invalid_request", `${f.owner} isn't one of the team's people`);
      }
      // A goal part's outcome (#480): one of the plan's parts, a lead's to record, as the
      // goal's outcome is.
      if (body.goalPart && !now.goalParts.some((p) => p.text === body.goalPart?.text)) {
        throw new Refusal(
          400,
          "invalid_request",
          `"${body.goalPart.text}" isn't a part of the sprint goal`,
        );
      }
      const reviewChange = {
        ...(body.goalPart && { goalPart: body.goalPart }),
        ...(body.deviation && { deviation: body.deviation }),
        ...(body.flag && { flag: body.flag }),
        ...(f && { followup: f }),
      };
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
        // Read fresh (#472 review): one closed or reopened a minute ago is seen as it is.
        const target = (await d.sprints.milestones(session, group, true)).data.find(
          (x) => x.id === body.nextMilestone,
        );
        if (!target) {
          throw new Refusal(404, "not_found", `No milestone ${body.nextMilestone} in ${group}`);
        }
        // Open, and not an earlier sprint (#471).
        if (!moveTargets([target], m).length) {
          throw new Refusal(
            400,
            "invalid_request",
            target.state === "active"
              ? `${target.title} ends before ${m.title}: pick a later sprint to move tickets to`
              : `${target.title} is closed: pick an open sprint to move tickets to`,
          );
        }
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
            ...(body.ifNotStarted && { ifNotStarted: true }),
            // Only what changed: decisions as changes, merged with the saved ones under a lock.
            ...(body.agenda
              ? { agenda: withoutRetiredSteps(body.agenda) }
              : !saved && { agenda: now.agenda }),
            ...(body.step && { stepChanges: { [body.step.id]: body.step.done } }),
            ...(Object.keys(reviewChange).length && { reviewChange }),
            ...(body.decisions && { decisionChanges: body.decisions, sendBackChanges }),
            ...(body.notes !== undefined && { notes: body.notes }),
            ...(body.nextMilestone !== undefined && { nextMilestone: body.nextMilestone }),
            ...(body.scheduledAt !== undefined && { scheduledAt: body.scheduledAt }),
            ...(body.stakeholders !== undefined && { stakeholders: body.stakeholders }),
            ...(body.slotMinutes !== undefined && { slotMinutes: body.slotMinutes }),
            ...(body.goalOutcome !== undefined && { goalOutcome: body.goalOutcome }),
            ...(body.goalNote !== undefined && { goalNote: body.goalNote }),
            ...(current !== undefined && {
              current,
              itemStartedAt: current >= 0 ? clock().toISOString() : null,
            }),
          },
          me.gitlabUserId,
        ),
      ).catch((err: unknown) => {
        if (err instanceof SessionStartedError) {
          throw new Refusal(
            400,
            "invalid_request",
            "The session has started since; change the agenda with Edit agenda",
          );
        }
        throw err;
      });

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
      // Back in the backlog, a ticket planned as To Do says so again (#631).
      const { settings } = readTeamSettings(
        await stored(d.availability.store.getSettings(team.group.id)),
      );
      const sortLabels = Object.values(now.decisions).includes("backlog")
        ? await sortLabelsIn(d.sprints, session, team, settings)
        : null;
      const items = new Map(sprint.items.map((i) => [i.ref, i]));
      // Moves go only to an open, later sprint (#471): one closed since it was chosen is refused
      // before anything is written; read fresh, and only when a move is still to be made (one
      // carried out already doesn't block what's left, #472 review).
      const unfinishedNow = new Set(now.unfinished);
      const doneNow = new Set(
        now.tickets.filter((t) => t.inMilestone && t.state === "closed").map((t) => t.ref),
      );
      const movesLeft = Object.entries(now.decisions).some(
        ([ref, decision]) =>
          decision === "move" &&
          (unfinishedNow.has(ref) || (doneNow.has(ref) && now.sendBack.includes(ref))),
      );
      if (now.nextMilestone && movesLeft) {
        const all = (await d.sprints.milestones(session, team.group.path, true)).data;
        if (!moveTargets(all, m).some((x) => x.id === now.nextMilestone)) {
          const was =
            all.find((x) => x.id === now.nextMilestone)?.title ?? "The next sprint chosen";
          throw new Refusal(
            400,
            "invalid_request",
            `${was} is closed or ends before ${m.title}: pick another next sprint, then carry the decisions out`,
          );
        }
      }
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
          const item = items.get(ref);
          const label =
            decision === "backlog" && item && !reopen
              ? backToBacklog(
                  { ...item, started: isStarted(item, settings.statusLabels) },
                  sortLabels,
                )
              : null;
          // First, so a ticket whose label failed is still here for the next try.
          if (label) {
            await d.sprints.changeLabels(session, ref, { add: label.add, remove: label.remove });
          }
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

/**
 * Whether one of the backlog's issues is there to refine (#339): placed in the backlog as
 * Planning places it (not blocked or unsorted), and carrying the backlog label or a Ready one, so
 * marking it ready keeps it here.
 */
function toRefine(labels: readonly string[], sort: SortLabels, ready: readonly string[]): boolean {
  if (placeOf(labels, sort) !== "backlog") return false;
  const mine = new Set(labels.map((l) => l.toLowerCase()));
  return [sort.backlog, ...ready].some((l) => l && mine.has(l.toLowerCase()));
}

/**
 * A label that is a priority, for changing one (#349): one of the team's priority labels, or it
 * followed by a scope or a space ("priority::1", "Priority 2"). Stricter than readiness's prefix
 * match, so changing a priority never takes off a label such as "Platform".
 */
function isPriorityLabel(ready: ReadySettings, label: string): boolean {
  const l = label.toLowerCase();
  return ready.priorityLabels.some((p) => {
    const q = p.toLowerCase();
    return l === q || l.startsWith(`${q}::`) || l.startsWith(`${q}:`) || l.startsWith(`${q} `);
  });
}
