import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ActionChangeSchema,
  ApproveActionSchema,
  actionFrom,
  CardChangeSchema,
  CommitRetroSchema,
  DraftSchema,
  ErrorSchema,
  NewActionSchema,
  NewCardSchema,
  NO_TIMER,
  RETRO_PHASES,
  type RetroAction,
  type RetroCard,
  RetroChangeSchema,
  type RetroFact,
  RetroListSchema,
  type RetroPhase,
  type RetroState,
  RetroStateSchema,
  type RetroTimer,
  ReviewActionSchema,
  readTeamSettings,
  retroPhases,
  retroSprintData,
  type SprintItem,
  STATUS_NAMES,
  sprintFactDetails,
  sprintHealth,
  ticketStatus,
  timerAfter,
  VOTES_EACH,
} from "@openrituals/shared";
import { streamSSE } from "hono/streaming";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { loadSprintInput } from "./capacity.js";
import type { Member, Team } from "./directory.js";
import { agentRefusal } from "./drafts.js";
import { cardOf } from "./last-actions.js";
import { firstLine } from "./prep-checks.js";
import type { RetroBus } from "./retro-bus.js";
import type { ActionRow, RetroRow, RetroStore } from "./retro-store.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";

/** A retro's errors, and a change two leads made at once that couldn't be applied (#281). */
const retroErrors = {
  ...errors,
  409: json(ErrorSchema, "Someone changed the retro at the same moment; try again"),
};

export interface RetroDeps {
  availability: AvailabilityDeps | null;
  sprints: SprintService | null;
  gitlab: GitLabClient | null;
  retros: RetroStore | null;
  bus: RetroBus | null;
}

const groupQuery = z.object({ group: groupParam });
const idParam = z.object({ id: z.string().min(1) });

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/retros",
  tags: ["rituals"],
  summary: "The team's recent retros",
  request: { query: groupQuery },
  responses: { 200: json(RetroListSchema, "Retros"), ...retroErrors },
});

const openRoute = createRoute({
  method: "post",
  path: "/api/v1/retros",
  tags: ["rituals"],
  summary: "Open the retro for a milestone (Maintainers and Owners); the same one if it exists",
  request: {
    query: groupQuery,
    body: {
      required: true,
      content: { "application/json": { schema: z.object({ milestone: z.string().min(1) }) } },
    },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const stateRoute = createRoute({
  method: "get",
  path: "/api/v1/retros/{id}",
  tags: ["rituals"],
  summary: "A retro as you see it: cards (anonymous), your votes, actions, last retro's actions",
  request: { params: idParam, query: groupQuery },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const changeRoute = createRoute({
  method: "patch",
  path: "/api/v1/retros/{id}",
  tags: ["rituals"],
  summary:
    "Move to another phase, run the timer (start, pause, resume, stop, nudge) or show or hide authors (Maintainers and Owners)",
  request: {
    params: idParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: RetroChangeSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const addCardRoute = createRoute({
  method: "post",
  path: "/api/v1/retros/{id}/cards",
  tags: ["rituals"],
  summary: "Add a card (while writing)",
  request: {
    params: idParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: NewCardSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const cardParam = z.object({ id: z.string().min(1), cardId: z.string().min(1) });

const changeCardRoute = createRoute({
  method: "patch",
  path: "/api/v1/retros/{id}/cards/{cardId}",
  tags: ["rituals"],
  summary:
    "Edit your own card while writing, or (leads) group cards together or record the team's decision",
  description:
    "When the team decides each card, recording Agree also adds a proposed action from the card's Now what (once per card). The action is owned by the card's writer when the card shows its writer, else by the team. Disagreeing, clearing the decision or grouping the card removes that action while it is still as agreed: no due date and the same words. Refining an agreed card's words updates its action unless the action was reworded.",
  request: {
    params: cardParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: CardChangeSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const deleteCardRoute = createRoute({
  method: "delete",
  path: "/api/v1/retros/{id}/cards/{cardId}",
  tags: ["rituals"],
  summary: "Remove your own card while writing",
  request: { params: cardParam, query: groupQuery },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const voteRoute = createRoute({
  method: "put",
  path: "/api/v1/retros/{id}/cards/{cardId}/votes",
  tags: ["rituals"],
  summary: `Set your votes on a card while voting (${VOTES_EACH} in all)`,
  request: {
    params: cardParam,
    query: groupQuery,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ votes: z.number().int().min(0).max(VOTES_EACH) }),
        },
      },
    },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const addActionRoute = createRoute({
  method: "post",
  path: "/api/v1/retros/{id}/actions",
  tags: ["rituals"],
  summary: "Propose an action (while agreeing actions)",
  request: {
    params: idParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: NewActionSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const actionParam = z.object({ id: z.string().min(1), actionId: z.string().min(1) });

const commitRoute = createRoute({
  method: "post",
  path: "/api/v1/retros/{id}/commit",
  tags: ["rituals"],
  summary:
    "Commit to the retro's actions and finish it (#398): each proposed action is kept (as a GitLab issue when the team files them), then the retro is done (Maintainers and Owners)",
  request: {
    params: idParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: CommitRetroSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro, done"), ...retroErrors },
});

const approveRoute = createRoute({
  method: "post",
  path: "/api/v1/retros/{id}/actions/{actionId}/approve",
  tags: ["rituals"],
  summary: "Approve an action: it becomes a GitLab issue (Maintainers and Owners, api scope)",
  request: {
    params: actionParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: ApproveActionSchema } } },
  },
  responses: {
    202: json(
      DraftSchema,
      "From an API token whose GitLab writes are drafted: the draft, waiting for its person (#31)",
    ),
    200: json(RetroStateSchema, "The retro"),
    ...retroErrors,
  },
});

const changeActionRoute = createRoute({
  method: "patch",
  path: "/api/v1/retros/{id}/actions/{actionId}",
  tags: ["rituals"],
  summary: "Change a proposed action's text, owner or due date (Maintainers and Owners)",
  request: {
    params: actionParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: ActionChangeSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const deleteActionRoute = createRoute({
  method: "delete",
  path: "/api/v1/retros/{id}/actions/{actionId}",
  tags: ["rituals"],
  summary: "Drop a proposed action (Maintainers and Owners)",
  request: { params: actionParam, query: groupQuery },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const reviewActionRoute = createRoute({
  method: "put",
  path: "/api/v1/retros/{id}/last-actions/{actionId}",
  tags: ["rituals"],
  summary:
    "Say what became of one of last retro's actions (#368): done, brought forward or dropped (Maintainers and Owners)",
  description:
    "At the Last actions step. Bringing an action forward adds it, with its text and owner, " +
    "to this retro's proposed actions, once; clearing that takes the copy back while it's still proposed. " +
    "At Decide too, when the team decides together (#458): only for an action brought forward, with " +
    "`decision` (agree keeps it brought forward, disagree drops it, null leaves it undecided).",
  request: {
    params: actionParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: ReviewActionSchema } } },
  },
  responses: { 200: json(RetroStateSchema, "The retro"), ...retroErrors },
});

const eventsRoute = createRoute({
  method: "get",
  path: "/api/v1/retros/{id}/events",
  tags: ["rituals"],
  summary: "Server-sent events: `changed` (with the version) whenever the retro changes",
  description:
    "Read the retro again on each `changed` event. A `ping` comes every 25 seconds so proxies " +
    "keep the connection open.",
  request: { params: idParam, query: groupQuery },
  responses: {
    200: {
      description: "An event stream",
      content: { "text/event-stream": { schema: z.string() } },
    },
    ...retroErrors,
  },
});

class Refusal extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    readonly error: string,
    message: string,
  ) {
    super(message);
  }
}

const phaseAt = (p: RetroPhase) => RETRO_PHASES.indexOf(p);

/** A free retro not yet committed (#413): each step's actions work whichever step is open. */
/** An earlier sprint that ended longer ago than this doesn't hold a later retro up (#465 review). */
const STALE_RETRO_DAYS = 14;
const freeOpen = (r: RetroRow) => r.steps === "free" && r.phase !== "done";
/** At Decide, deciding each card together (#398): last retro's actions are decided there too. */
const decidingNow = (r: RetroRow) => r.voting === "decide" && r.phase === "vote";

/** Others' cards still hidden (#394): while writing, until shown (a lead reveals them). */
const hiding = (r: RetroRow) =>
  phaseAt(r.phase) <= phaseAt("write") && r.cardsWhileWriting !== "shown";

export function registerRetroRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: RetroDeps,
  clock: () => Date = () => new Date(),
) {
  type Ready = {
    availability: AvailabilityDeps;
    sprints: SprintService;
    retros: RetroStore;
    bus: RetroBus;
  };
  const ready = (): Ready | null =>
    deps.availability && deps.sprints && deps.retros && deps.bus
      ? {
          availability: deps.availability,
          sprints: deps.sprints,
          retros: deps.retros,
          bus: deps.bus,
        }
      : null;

  /** The retro, if it belongs to this team; the same 404 otherwise. */
  async function find(d: Ready, team: Team, id: string) {
    const r = await stored(d.retros.get(id));
    if (!r || r.groupId !== team.group.id) throw new Refusal(404, "not_found", "No such retro");
    return r;
  }

  /** Approved actions' issues, with their state read from GitLab now (in parallel). */
  async function withIssueState(session: Session, actions: ActionRow[]): Promise<RetroAction[]> {
    return Promise.all(
      actions.slice(0, 30).map(async (a) => {
        let state: "open" | "closed" | null = null;
        let dueDate = a.dueDate;
        if (a.issue && deps.gitlab) {
          try {
            const res = await deps.gitlab.fetch(
              session,
              `/api/v4/projects/${a.issue.projectId}/issues/${a.issue.iid}`,
            );
            if (res.ok) {
              const json = (await res.json()) as { state: string; due_date?: string | null };
              state = json.state === "closed" ? "closed" : "open";
              // Once the issue exists its due date lives in GitLab.
              if (json.due_date !== undefined) dueDate = json.due_date;
            }
          } catch {
            // State unknown; the action still shows.
          }
        }
        return present({ ...a, dueDate }, state);
      }),
    );
  }

  /** A short-lived memo per retro, shared by everyone viewing it. */
  const memo = new Map<string, { at: number; value: Promise<unknown> }>();
  function remember<T>(key: string, make: () => Promise<T>): Promise<T> {
    const now = clock().getTime();
    const hit = memo.get(key);
    if (hit && now - hit.at < 60_000) return hit.value as Promise<T>;
    if (memo.size > 500) memo.clear();
    const value = make();
    memo.set(key, { at: now, value });
    return value;
  }

  const present = (a: ActionRow, state: "open" | "closed" | null = null): RetroAction => ({
    id: a.id,
    text: a.text,
    owner: a.owner,
    cardId: a.cardId,
    dueDate: a.dueDate,
    status: a.status,
    issue: a.issue ? { ref: a.issue.ref, url: a.issue.url, state } : null,
    review: a.review ?? null,
    decided: a.decided ?? null,
    carriedFrom: a.carriedFrom ?? null,
    carriedOverFrom: null,
    answers: [],
    from: null,
  });

  /**
   * The earlier sprint's retro, while it's still to be run (#457): not committed, and its
   * milestone still open in GitLab; the oldest such, as the Retro page opens it. A later retro
   * takes no cards until then, so nobody writes in the wrong one on the day the next sprint
   * starts. Null when nothing is in the way, and also:
   * - once this retro is past writing: one under way goes on (#465 review);
   * - for a sprint that ended over two weeks ago: a skipped retro doesn't hold the team up for
   *   good (#465 review);
   * - when the milestones can't be read: that's no reason to stop anyone writing.
   */
  async function waitingFor(
    d: Ready,
    session: Session,
    team: Team,
    r: RetroRow,
  ): Promise<RetroState["waitsFor"]> {
    if (phaseAt(r.phase) > phaseAt("write")) return null;
    const today = clock().toISOString().slice(0, 10);
    const stale = new Date(Date.parse(`${today}T00:00:00Z`) - STALE_RETRO_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    // Earlier as previous() has it: by sprint where both have due dates, else by creation.
    const before = (x: RetroRow) =>
      x.milestoneDue && r.milestoneDue
        ? x.milestoneDue < r.milestoneDue
        : x.createdAt < r.createdAt;
    const earlier = (await stored(d.retros.list(team.group.id))).filter(
      (x) => x.id !== r.id && x.phase !== "done" && before(x),
    );
    // Read GitLab only when there's an earlier retro to ask about.
    if (!earlier.length) return null;
    let open: Set<string>;
    try {
      const all = (await d.sprints.milestones(session, team.group.path)).data;
      // Open, and not ended over two weeks ago, by GitLab's due date as the page has it.
      open = new Set(
        all
          .filter((m) => m.state === "active" && !(m.dueDate && m.dueDate < stale))
          .map((m) => m.id),
      );
    } catch {
      return null;
    }
    const first = earlier
      .filter((x) => open.has(x.milestoneId))
      .sort(
        (x, y) =>
          (x.milestoneDue ?? "9999").localeCompare(y.milestoneDue ?? "9999") ||
          x.createdAt.localeCompare(y.createdAt),
      )[0];
    return first
      ? { id: first.id, milestone: { id: first.milestoneId, title: first.milestoneTitle } }
      : null;
  }

  /** The retro as this person sees it. */
  async function state(d: Ready, session: Session, team: Team, me: Member, r: RetroRow) {
    const [cards, votes, actions, previous] = await stored(
      Promise.all([
        d.retros.cards(r.id),
        d.retros.votes(r.id),
        d.retros.actions(r.id),
        d.retros.previous(team.group.id, r),
      ]),
    );
    // A retro that shows everyone's cards while writing (#394): nothing is hidden then.
    const writing = phaseAt(r.phase) <= phaseAt("write") && r.cardsWhileWriting !== "shown";
    const counted = phaseAt(r.phase) >= phaseAt("actions");
    const shown: RetroCard[] = cards.map((c) => {
      const mine = c.authorId === me.gitlabUserId;
      const hidden = writing && !mine;
      const named = !r.hideAuthors && c.named && !hidden;
      const who = named ? team.everyone.find((m) => m.gitlabUserId === c.authorId) : undefined;
      const author = named ? (who?.name ?? "Someone who left") : null;
      return {
        id: c.id,
        column: c.column,
        text: hidden ? "" : c.text,
        hidden,
        mine,
        fact: c.fact,
        author,
        // With the name, never without it (#382).
        authorAvatarUrl: who?.avatarUrl ?? null,
        groupedUnder: c.groupedUnder,
        votes: counted
          ? votes.filter((v) => v.cardId === c.id).reduce((t, v) => t + v.votes, 0)
          : null,
        // Decided in the open, so shown as soon as it's recorded (#345).
        decision: c.decision ?? null,
        myVotes: votes.find((v) => v.cardId === c.id && v.userId === me.gitlabUserId)?.votes ?? 0,
      };
    });
    const used = votes.filter((v) => v.userId === me.gitlabUserId).reduce((t, v) => t + v.votes, 0);
    // Read only in the phase that shows them, and kept a minute: every change makes every
    // viewer read the state again, and these cost GitLab calls.
    // The issues' states are kept a minute; what a lead said of each (#368) is read fresh.
    // Also at Decide (#458): what was brought forward is committed or dropped on the board.
    const lastActions =
      previous && (r.phase === "last_actions" || freeOpen(r) || decidingNow(r))
        ? await (async () => {
            // One read of them each time; their issues' states and the (finished) retro's cards
            // are kept the minute.
            const [now, answers, cards] = await stored(
              Promise.all([
                d.retros.actions(previous.id),
                d.retros.answers(previous.id),
                // Read each time (#598 review): authors hidden just now are hidden at once.
                d.retros.actionCards(previous.id),
              ]),
            );
            const { withState, before } = await remember(`last:${r.id}`, async () => ({
              withState: await withIssueState(
                session,
                now.filter((a) => a.status === "approved"),
              ),
              // The retro before it, for what had been carried over already (#594).
              before: await (async () => {
                const b = await stored(d.retros.previous(team.group.id, previous));
                if (!b) return null;
                const ids = (await stored(d.retros.actions(b.id))).map((a) => a.id);
                return { title: b.milestoneTitle, ids: new Set(ids) };
              })(),
            }));
            return withState.map((a) => {
              const card = cardOf(team, cards.get(a.id));
              return {
                ...a,
                review: now.find((x) => x.id === a.id)?.review ?? null,
                decided: now.find((x) => x.id === a.id)?.decided ?? null,
                from: card ? { ...card, title: firstLine(card.text) } : null,
                carriedOverFrom:
                  before && a.carriedFrom && before.ids.has(a.carriedFrom) ? before.title : null,
                // By name in every retro (#594): what someone says of an action isn't a card.
                answers: answers
                  .filter((x) => x.actionId === a.id)
                  .map(({ userId, answer, note }) => {
                    const m = team.everyone.find((x) => x.gitlabUserId === userId);
                    return {
                      person: m
                        ? { username: m.username, name: m.name, avatarUrl: m.avatarUrl }
                        : null,
                      answer,
                      note,
                    };
                  })
                  // Its owner's first.
                  .sort(
                    (x, y) =>
                      Number(y.person?.username === a.owner && a.owner !== null) -
                      Number(x.person?.username === a.owner && a.owner !== null),
                  ),
              };
            });
          })()
        : [];
    // In a free retro (#413), while cards are still being written: until voting ends.
    const factsShown = r.phase === "write" || (freeOpen(r) && phaseAt(r.phase) <= phaseAt("vote"));
    // What the facts are read from, the team's, kept the minute; each person's own from it.
    const read = factsShown
      ? // Per viewer (#467 review): read as them, so nobody sees tickets they can't in GitLab.
        await remember(`facts:${r.id}:${me.gitlabUserId}`, async () => {
          try {
            const today = clock().toISOString().slice(0, 10);
            const { input } = await loadSprintInput(d.availability, d.sprints, session, {
              group: team.group.path,
              milestone: r.milestoneId,
              today,
            });
            const { settings } = readTeamSettings(
              await stored(d.availability.store.getSettings(team.group.id)),
            );
            const status = (i: Pick<SprintItem, "state" | "labels">) =>
              STATUS_NAMES[ticketStatus(i, settings.statusLabels).status];
            // Each fact with the tickets behind it (#284), for clients from before #459.
            const health = sprintHealth({ ...input, now: clock().toISOString() }, settings);
            const factDetails = sprintFactDetails(
              { ...health, hoursPerDay: 8 },
              input.sprint.items,
              status,
            );
            // Planned: a committed plan's tickets (#459); without one, "added" isn't known.
            const plan = await stored(d.availability.store.getPlan(team.group.id, r.milestoneId));
            const planned = plan?.status === "committed" ? plan.items.map((i) => i.ref) : null;
            const m = input.sprint.milestone;
            const until = m.dueDate && m.dueDate < today ? m.dueDate : today;
            const updates = m.startDate
              ? await stored(d.availability.store.standups(team.group.id, m.startDate, until))
              : [];
            const standups = updates.flatMap((u) => {
              const who = team.everyone.find((x) => x.gitlabUserId === u.gitlabUserId);
              return who
                ? [
                    {
                      date: u.date,
                      rag: u.rag,
                      blockers: u.blockers,
                      notWorking: u.notWorking,
                      person: { username: who.username, name: who.name, avatarUrl: who.avatarUrl },
                    },
                  ]
                : [];
            });
            const statuses = new Map(input.sprint.items.map((i) => [i.ref, status(i)]));
            return {
              factDetails,
              items: input.sprint.items,
              planned,
              standups,
              statuses,
              health: health.team.reasons.map((x) => ({ message: x.message, refs: x.refs ?? [] })),
            };
          } catch {
            return null; // Facts are a help, not a must.
          }
        })
      : null;
    const factDetails: RetroFact[] = read?.factDetails ?? [];
    const sprintData = read
      ? (() => {
          const data = (items: typeof read.items, standups: typeof read.standups, own: boolean) =>
            retroSprintData({
              items,
              planned: read.planned ? new Set(read.planned) : null,
              standups,
              hoursPerDay: 8,
              status: (i) => read.statuses.get(i.ref) ?? "",
              health: read.health,
              own,
              // An anonymous retro names nobody beside a rough day (#467 review); your own are yours.
              anonymous: r.hideAuthors && !own,
            });
          return {
            everyone: data(read.items, read.standups, false),
            // Yours (#459): tickets you're assigned, and your own standups.
            mine: data(
              read.items.filter((i) => i.assignees.some((a) => a.username === me.username)),
              read.standups.filter((u) => u.person.username === me.username),
              true,
            ),
          };
        })()
      : null;
    return {
      retro: {
        id: r.id,
        group: team.group.path,
        milestone: { id: r.milestoneId, title: r.milestoneTitle },
        phase: r.phase,
        timerEndsAt: r.timerEndsAt,
        timerPausedLeft: r.timerPausedLeft,
        timerTotal: r.timerTotal,
        hideAuthors: r.hideAuthors,
        voting: r.voting,
        order: r.order,
        cardsWhileWriting: r.cardsWhileWriting,
        steps: r.steps,
        createdAt: r.createdAt,
        version: r.version,
      },
      lead: me.lead,
      canWrite: canWrite(session),
      cards: shown,
      votesLeft: VOTES_EACH - used,
      actions: actions.map((a) => present(a)),
      lastActions,
      facts: factDetails.map((f) => f.text),
      factDetails,
      sprintData,
      writers: new Set(cards.map((c) => c.authorId)).size,
      waitsFor: await waitingFor(d, session, team, r),
      // Only where owners are picked: anyone's name on screen while writing invites guessing.
      // Also at the Last actions step, for whose last retro's actions were (#368).
      people:
        counted ||
        r.phase === "last_actions" ||
        (r.phase === "vote" && r.voting === "decide") ||
        (freeOpen(r) && !hiding(r))
          ? team.members.map((m) => ({
              username: m.username,
              name: m.name,
              avatarUrl: m.avatarUrl,
            }))
          : [],
    };
  }

  /** Runs a change to a retro: membership, the retro, the change, a version bump, an event. */
  async function change(
    session: Session,
    group: string,
    id: string,
    fn: (ctx: { d: Ready; team: Team; me: Member; r: RetroRow }) => Promise<void>,
  ) {
    const d = ready();
    if (!d) return null;
    const { team, me } = await d.availability.directory.team(session, group, { fresh: true });
    const r = await find(d, team, id);
    await fn({ d, team, me, r });
    const after = await stored(d.retros.touch(r.id));
    await d.bus.publish(r.id, after.version).catch(() => undefined);
    return state(d, session, team, me, after);
  }

  const fail = (err: unknown) => {
    if (err instanceof Refusal)
      return { status: err.status, body: { error: err.error, message: err.message } };
    return plainFail(err);
  };
  const leadOnly = (me: Member, team: Team) => {
    if (!me.lead) {
      throw new Refusal(
        403,
        "forbidden",
        `Only Maintainers and Owners of ${team.group.path} can do that`,
      );
    }
  };
  const inPhase = (r: RetroRow, phase: RetroPhase, what: string) => {
    if (r.phase === phase) return;
    // A free retro (#413): each step's actions work whichever step is open, until committed;
    // votes wait until the cards are shown, and stop once voting has ended.
    if (freeOpen(r)) {
      if (phase !== "vote") return;
      if (hiding(r)) throw new Refusal(400, "wrong_phase", "Reveal the cards first");
      if (phaseAt(r.phase) <= phaseAt("vote")) return;
      throw new Refusal(400, "wrong_phase", "Voting has ended");
    }
    throw new Refusal(400, "wrong_phase", `${what} happens in the ${phase} phase`);
  };
  /** Decided together, until committed (#398); in a free retro, once the cards show (#413). */
  const deciding = (r: RetroRow) =>
    r.voting === "decide" &&
    (r.phase === "vote" || r.phase === "actions" || (freeOpen(r) && !hiding(r)));

  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      const { team } = await d.availability.directory.team(session, group);
      const rows = await stored(d.retros.list(team.group.id));
      return c.json(
        {
          retros: rows.map((r) => ({
            id: r.id,
            group: team.group.path,
            milestone: { id: r.milestoneId, title: r.milestoneTitle },
            phase: r.phase,
            timerEndsAt: r.timerEndsAt,
            timerPausedLeft: r.timerPausedLeft,
            timerTotal: r.timerTotal,
            hideAuthors: r.hideAuthors,
            voting: r.voting,
            order: r.order,
            cardsWhileWriting: r.cardsWhileWriting,
            steps: r.steps,
            createdAt: r.createdAt,
            version: r.version,
          })),
        },
        200,
      );
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(openRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { milestone } = c.req.valid("json");
    try {
      const { team, me } = await d.availability.directory.team(session, group, { fresh: true });
      leadOnly(me, team);
      // The cached list may predate a new milestone: look again before refusing.
      const lookup = async (refresh: boolean) =>
        (await d.sprints.milestones(session, group, refresh)).data.find((x) => x.id === milestone);
      const m = (await lookup(false)) ?? (await lookup(true));
      if (!m)
        throw new Refusal(404, "not_found", `No milestone ${milestone} in ${team.group.path}`);
      // Authors shown unless the team makes new retros anonymous (#279).
      const { settings } = readTeamSettings(
        await stored(d.availability.store.getSettings(team.group.id)),
      );
      const r = await stored(
        d.retros.open(
          team.group.id,
          { id: m.id, title: m.title, dueDate: m.dueDate },
          me.gitlabUserId,
          settings.cadence.retroAnonymous,
          settings.cadence.retroVoting,
          settings.cadence.retroOrder,
          settings.cadence.retroCardsWhileWriting,
          settings.cadence.retroSteps,
        ),
      );
      return c.json(await state(d, session, team, me, r), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(stateRoute, async (c) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await d.availability.directory.team(session, group);
      const r = await find(d, team, id);
      return c.json(await state(d, session, team, me, r), 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(changeRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        leadOnly(me, team);
        // Only this retro's own steps (#398): deciding together has no Actions step.
        if (body.phase && !retroPhases(r.order, r.voting).includes(body.phase)) {
          throw new Refusal(400, "wrong_phase", `This retro has no ${body.phase} step`);
        }
        // Only on purpose (#607): a press on a step, or a page that hasn't heard it's finished,
        // would otherwise reopen it with nobody told.
        if (r.phase === "done" && body.phase && body.phase !== "done" && !body.reopen) {
          throw new Refusal(409, "finished", "This retro is finished; say so to reopen it");
        }
        // Done only once its actions are committed (#398), or dropped: otherwise they'd never
        // come back at the next retro.
        if (body.phase === "done" && body.phase !== r.phase) {
          const open = (await stored(d.retros.actions(r.id))).filter(
            (a) => a.status !== "approved",
          );
          if (open.length) {
            throw new Refusal(
              400,
              "wrong_phase",
              `Commit to the ${open.length === 1 ? "action" : `${open.length} actions`} first, or drop ${open.length === 1 ? "it" : "them"}`,
            );
          }
        }
        // The timer after this change (#281). A new phase stops it, unless the same change
        // starts a fresh one; a pause or nudge with it doesn't keep the old one going.
        // A free retro's phase only reveals cards or ends voting (#413): its timer runs on.
        const phaseMoves = Boolean(body.phase && body.phase !== r.phase) && r.steps !== "free";
        const touched =
          body.timerMinutes !== undefined ||
          body.timer !== undefined ||
          body.timerTotalMinutes !== undefined ||
          body.timerAdjustSeconds !== undefined;
        const timerOf = (x: RetroRow): RetroTimer | null => {
          if (phaseMoves && body.timerMinutes === undefined) return NO_TIMER;
          if (!touched) return null;
          return timerAfter(
            { endsAt: x.timerEndsAt, pausedLeft: x.timerPausedLeft, total: x.timerTotal },
            {
              ...(body.timerMinutes !== undefined && { minutes: body.timerMinutes }),
              ...(body.timer && { action: body.timer }),
              ...(body.timerAdjustSeconds !== undefined && {
                adjustSeconds: body.timerAdjustSeconds,
              }),
              ...(body.timerTotalMinutes !== undefined && {
                totalMinutes: body.timerTotalMinutes,
              }),
            },
            clock().getTime(),
          );
        };
        const update = (x: RetroRow) => {
          const timer = timerOf(x);
          return {
            ...(body.phase && { phase: body.phase }),
            ...(body.hideAuthors !== undefined && { hideAuthors: body.hideAuthors }),
            ...(body.cardsWhileWriting !== undefined && {
              cardsWhileWriting: body.cardsWhileWriting,
            }),
            ...(timer && {
              timerEndsAt: timer.endsAt,
              timerPausedLeft: timer.pausedLeft,
              timerTotal: timer.total,
            }),
          };
        };
        if (!touched) {
          await stored(d.retros.update(r.id, update(r)));
        } else {
          // Worked out from the timer as read, and written only if nobody changed it meanwhile
          // (two leads pressing at once): otherwise read it again and redo it.
          let current: RetroRow | null = r;
          for (let tries = 0; ; tries++) {
            if (!current) throw new Refusal(404, "not_found", "No such retro");
            const done = await stored(
              d.retros.updateIf(current.id, current.version, update(current)),
            );
            if (done) break;
            if (tries === 4) {
              throw new Refusal(409, "conflict", "The timer kept changing; try again");
            }
            current = await stored(d.retros.get(r.id));
          }
        }
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(addCardRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const card = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        inPhase(r, "write", "Adding cards");
        // Not while the earlier sprint's retro is still to be run (#457).
        const waits = await waitingFor(d, session, team, r);
        if (waits) {
          throw new Refusal(
            409,
            "earlier_retro",
            `${waits.milestone.title}'s retro isn't finished yet: write in that one. This one opens once it's committed or ${waits.milestone.title} is closed.`,
          );
        }
        // Named only if the writer saw names shown and they still are: a lead turning names on
        // mid-sentence never puts a name on a card written as anonymous. Hiding them later
        // hides it again.
        await stored(
          d.retros.addCard(r.id, {
            ...card,
            authorId: me.gitlabUserId,
            named: card.named && !r.hideAuthors,
          }),
        );
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(changeCardRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, cardId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        const cards = await stored(d.retros.cards(r.id));
        const card = cards.find((x) => x.id === cardId);
        if (!card) throw new Refusal(404, "not_found", "No such card");
        if (body.text !== undefined) {
          // Your own while writing; at Decide (#398) a lead refines any with the team, and
          // you still your own.
          const refining = deciding(r) && r.phase !== "actions";
          if (r.phase !== "write" && !freeOpen(r) && !refining) {
            throw new Refusal(400, "wrong_phase", "Cards are edited while writing, or at Decide");
          }
          if (card.authorId !== me.gitlabUserId && !(refining && me.lead)) {
            throw new Refusal(403, "forbidden", "You can only edit your own cards");
          }
        }
        if (body.decision !== undefined) {
          // The facilitator records what the team decided, face to face (#345).
          leadOnly(me, team);
          if (r.voting !== "decide") {
            throw new Refusal(400, "invalid_request", "This retro uses dot votes");
          }
          if (!deciding(r)) {
            throw new Refusal(
              400,
              "wrong_phase",
              "The team decides cards once everyone can see them",
            );
          }
          if (card.groupedUnder) {
            throw new Refusal(
              400,
              "invalid_request",
              "Decide on the card this one is grouped with",
            );
          }
        }
        if (body.groupedUnder !== undefined) {
          leadOnly(me, team);
          if (phaseAt(r.phase) < phaseAt("vote") && !(freeOpen(r) && !hiding(r))) {
            throw new Refusal(400, "wrong_phase", "Cards are grouped once everyone can see them");
          }
          if (body.groupedUnder !== null) {
            const head = cards.find((x) => x.id === body.groupedUnder);
            // One level only: under a card that isn't itself grouped, and never a card that
            // has others under it (they'd drop out of sight).
            if (!head || head.id === card.id || head.groupedUnder) {
              throw new Refusal(
                400,
                "invalid_request",
                "Group cards under a card that isn't grouped",
              );
            }
            if (cards.some((x) => x.groupedUnder === card.id)) {
              throw new Refusal(400, "invalid_request", "Ungroup the cards under this one first");
            }
          }
        }
        await stored(
          d.retros.updateCard(r.id, cardId, {
            ...(body.text !== undefined && { text: body.text }),
            ...(body.groupedUnder !== undefined && { groupedUnder: body.groupedUnder }),
            ...(body.decision !== undefined && { decision: body.decision }),
            // A grouped card's own decision would come back on ungrouping, never made.
            ...(body.groupedUnder && { decision: null }),
          }),
        );
        // Votes go with the card to the group's head, so nobody's votes are stuck.
        if (body.groupedUnder) {
          await stored(d.retros.moveVotes(r.id, cardId, body.groupedUnder, VOTES_EACH));
        }
        // Agreeing is the decision (#409): the card's Now what becomes its action, proposed
        // until the team commits, owned by whoever wrote the card (#411) when its writer is
        // shown; an anonymous card's is the team's. Taking it back takes back that action while
        // it is as agreed: one given a due date or its own words (through the API) stays.
        if (r.voting === "decide") {
          const text = actionFrom(body.text ?? card.text);
          const was = actionFrom(card.text);
          // Shown only while the board shows it: never a name the lead has hidden.
          const writer =
            card.named && !r.hideAuthors
              ? (team.members.find((m) => m.gitlabUserId === card.authorId)?.username ?? null)
              : null;
          const untouched = (a: {
            status: string;
            text: string;
            owner: string | null;
            dueDate: string | null;
          }) => a.status === "proposed" && a.text === was && !a.dueDate;
          const ofCard = () =>
            stored(d.retros.actions(r.id)).then((all) => all.filter((a) => a.cardId === cardId));
          const decision = body.groupedUnder
            ? null
            : body.decision !== undefined
              ? body.decision
              : card.decision;
          if (body.decision === "agree" && !body.groupedUnder && text) {
            await stored(
              d.retros.addCardAction(
                r.id,
                { text, owner: writer, cardId, dueDate: null },
                me.gitlabUserId,
              ),
            );
          } else if (decision === "agree" && body.text !== undefined && text) {
            // Refined after agreeing: its action follows, unless it was reworded itself.
            for (const a of await ofCard()) {
              if (a.status === "proposed" && a.text === was) {
                await stored(d.retros.updateAction(r.id, a.id, { text }));
              }
            }
          } else if (decision !== "agree" && (body.decision !== undefined || body.groupedUnder)) {
            for (const a of await ofCard()) {
              if (untouched(a)) await stored(d.retros.deleteAction(r.id, a.id));
            }
          }
        }
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteCardRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, cardId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const s = await change(session, group, id, async ({ d, me, r }) => {
        inPhase(r, "write", "Removing cards");
        const cards = await stored(d.retros.cards(r.id));
        const card = cards.find((x) => x.id === cardId);
        if (!card) throw new Refusal(404, "not_found", "No such card");
        if (card.authorId !== me.gitlabUserId) {
          throw new Refusal(403, "forbidden", "You can only remove your own cards");
        }
        // A free retro (#413) writes on any step, but a card the team has worked on stays:
        // decided, grouped, or voted on, removing it would take that work with it.
        if (r.steps === "free") {
          const votes = await stored(d.retros.votes(r.id));
          if (
            card.decision ||
            card.groupedUnder ||
            cards.some((x) => x.groupedUnder === card.id) ||
            votes.some((v) => v.cardId === card.id && v.votes > 0)
          ) {
            throw new Refusal(
              400,
              "invalid_request",
              "The team has decided, grouped or voted on this card, so it stays",
            );
          }
        }
        await stored(d.retros.deleteCard(r.id, cardId));
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(voteRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, cardId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { votes } = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, me, r }) => {
        inPhase(r, "vote", "Voting");
        if (r.voting === "decide") {
          throw new Refusal(400, "invalid_request", "This retro decides each card instead");
        }
        const card = (await stored(d.retros.cards(r.id))).find((x) => x.id === cardId);
        if (!card) throw new Refusal(404, "not_found", "No such card");
        if (card.groupedUnder) {
          throw new Refusal(400, "invalid_request", "Vote on the card this one is grouped with");
        }
        if (!(await stored(d.retros.vote(r.id, cardId, me.gitlabUserId, votes, VOTES_EACH)))) {
          throw new Refusal(400, "no_votes_left", `You have ${VOTES_EACH} votes in all`);
        }
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(addActionRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const action = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        // At Decide too when the team decides each card (#398): its actions are agreed there;
        // in a free retro (#413) on any step until it's committed.
        if (!(r.phase === "actions" || deciding(r) || freeOpen(r))) {
          throw new Refusal(400, "wrong_phase", "Actions are proposed at Decide or Actions");
        }
        if (action.owner && !team.members.some((m) => m.username === action.owner)) {
          throw new Refusal(400, "invalid_request", `${action.owner} isn't in ${team.group.path}`);
        }
        if (
          action.cardId &&
          !(await stored(d.retros.cards(r.id))).some((x) => x.id === action.cardId)
        ) {
          throw new Refusal(400, "invalid_request", "No such card");
        }
        await stored(d.retros.addAction(r.id, action, me.gitlabUserId));
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  /** Files an action as a GitLab issue in `project`, as its owner's, with its due date. */
  async function fileIssue(
    session: Session,
    team: Team,
    r: RetroRow,
    a: ActionRow,
    project: string,
  ): Promise<NonNullable<ActionRow["issue"]>> {
    const gitlab = deps.gitlab as GitLabClient;
    const owner = a.owner ? team.members.find((m) => m.username === a.owner) : undefined;
    const res = await gitlab.fetch(
      session,
      `/api/v4/projects/${encodeURIComponent(project)}/issues`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: a.text,
          description: `Action from the ${r.milestoneTitle} retro, created by OpenRituals.`,
          // Labelled, so the retro's actions can be found on the board (#398).
          labels: "retro",
          ...(owner && { assignee_ids: [owner.gitlabUserId] }),
          ...(a.dueDate && { due_date: a.dueDate }),
        }),
      },
    );
    if (!res.ok) throw new Refusal(400, "gitlab_refused", `GitLab answered ${res.status}`);
    const issue = (await res.json()) as {
      iid: number;
      project_id: number;
      web_url: string;
      references?: { full?: string };
    };
    return {
      ref: issue.references?.full ?? `${project}#${issue.iid}`,
      url: issue.web_url,
      projectId: issue.project_id,
      iid: issue.iid,
    };
  }

  /** May this session file issues for the team (a lead's sign-in that writes, not drafted)? */
  async function mayFile(session: Session, team: Team, project: string | undefined) {
    const refused = deps.availability
      ? await agentRefusal(deps.availability, session, team, "gitlab_issue")
      : null;
    if (refused) throw new Refusal(403, refused.error, refused.message);
    if (!canWrite(session) || !deps.gitlab) {
      throw new Refusal(
        403,
        "forbidden",
        deps.gitlab ? `Creating issues: ${whyCantWrite(session)}` : "GitLab isn't connected here",
      );
    }
    // Only projects inside the team's group, so actions can't be filed elsewhere.
    if (!project || !project.toLowerCase().startsWith(`${team.group.path.toLowerCase()}/`)) {
      throw new Refusal(400, "invalid_request", `Pick a project in ${team.group.path}`);
    }
    return project;
  }

  app.openapi(commitRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { project } = c.req.valid("json");
    // What couldn't be kept: said after the change is saved and published, so every board
    // shows the ones that were (#398).
    let failed: string[] = [];
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        leadOnly(me, team);
        // At Decide when deciding together, or at Actions with dot votes: not mid-writing. A
        // free retro (#413) commits from any step once its cards show and voting has ended.
        if (
          !(
            r.phase === "actions" ||
            deciding(r) ||
            (freeOpen(r) &&
              !hiding(r) &&
              (r.voting === "decide" || phaseAt(r.phase) > phaseAt("vote")))
          )
        ) {
          throw new Refusal(400, "wrong_phase", "Actions are committed at Decide or Actions");
        }
        const { settings } = readTeamSettings(
          await stored(d.availability.store.getSettings(team.group.id)),
        );
        const proposed = (await stored(d.retros.actions(r.id))).filter(
          (a) => a.status === "proposed",
        );
        // Only when there's something to file: finishing with none needs no GitLab.
        const where =
          settings.cadence.retroActionIssues && proposed.length
            ? await mayFile(session, team, project)
            : null;
        for (const p of proposed) {
          // Claimed first, so a double press or a second lead never keeps one twice.
          if (!(await stored(d.retros.claimAction(r.id, p.id)))) continue;
          // Everything after the claim in the try, so a failure always hands it back.
          try {
            const a = (await stored(d.retros.actions(r.id))).find((x) => x.id === p.id) ?? p;
            const issue = where ? await fileIssue(session, team, r, a, where) : null;
            await stored(d.retros.approveAction(r.id, a.id, issue));
          } catch (err) {
            await d.retros.releaseAction(r.id, p.id).catch(() => undefined);
            failed.push(`"${p.text}" (${(err as Error).message})`);
          }
        }
        // Done only when every action is kept: one another lead is still approving (or that
        // failed) stays to try again.
        const left = (await stored(d.retros.actions(r.id))).filter((a) => a.status !== "approved");
        if (failed.length || left.length) {
          if (!failed.length) failed = ["one being approved meanwhile"];
          return;
        }
        // Only if nothing else changed meanwhile (an action proposed, the step moved): those
        // would otherwise end up in a done retro, or a step be overwritten.
        const finished = await stored(
          d.retros.updateIf(r.id, r.version, {
            phase: "done",
            timerEndsAt: null,
            timerPausedLeft: null,
            timerTotal: null,
          }),
        );
        if (!finished) failed = ["the retro, which changed meanwhile"];
      });
      if (!s) return c.json(unauthenticated, 401);
      if (failed.length) {
        return c.json(
          {
            error: "gitlab_refused",
            message: `Couldn't keep ${failed.join(", ")}; the others are kept. Try again.`,
          },
          400,
        );
      }
      return c.json(s, 200);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(approveRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, actionId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { project } = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        leadOnly(me, team);
        // A token the team wants drafted never writes here, however the request arrived (#31).
        const where = await mayFile(session, team, project);
        // Claimed before GitLab is asked, so a double click or a second lead can't make two;
        // read after the claim, so an edit just before it isn't lost (edits stop at the claim).
        if (!(await stored(d.retros.claimAction(r.id, actionId)))) {
          throw new Refusal(404, "not_found", "No such proposed action");
        }
        const a = (await stored(d.retros.actions(r.id))).find((x) => x.id === actionId);
        if (!a) throw new Refusal(404, "not_found", "No such proposed action");
        try {
          await stored(
            d.retros.approveAction(r.id, actionId, await fileIssue(session, team, r, a, where)),
          );
        } catch (err) {
          // No issue recorded: hand the action back so it can be tried again.
          await d.retros.releaseAction(r.id, actionId).catch(() => undefined);
          throw err;
        }
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(changeActionRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, actionId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        leadOnly(me, team);
        if (body.owner && !team.members.some((m) => m.username === body.owner)) {
          throw new Refusal(400, "invalid_request", `${body.owner} isn't in ${team.group.path}`);
        }
        // Only while proposed: once its issue exists, GitLab is where it changes.
        const edit = {
          ...(body.text !== undefined && { text: body.text }),
          ...(body.owner !== undefined && { owner: body.owner }),
          ...(body.dueDate !== undefined && { dueDate: body.dueDate }),
        };
        if (!(await stored(d.retros.updateAction(r.id, actionId, edit)))) {
          throw new Refusal(404, "not_found", "No such proposed action");
        }
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteActionRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, actionId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        leadOnly(me, team);
        const gone = (await stored(d.retros.actions(r.id))).find((a) => a.id === actionId);
        if (!(await stored(d.retros.deleteAction(r.id, actionId)))) {
          throw new Refusal(404, "not_found", "No such proposed action");
        }
        // A brought-forward one dropped here: last retro's action isn't "brought forward" now.
        if (gone?.carriedFrom) {
          const previous = await stored(d.retros.previous(team.group.id, r));
          if (previous) await stored(d.retros.reviewAction(previous.id, gone.carriedFrom, null));
        }
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(reviewActionRoute, async (c) => {
    const session = c.get("session");
    if (!session || !ready()) return c.json(unauthenticated, 401);
    const { id, actionId } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { review: asked, decision } = c.req.valid("json");
    try {
      const s = await change(session, group, id, async ({ d, team, me, r }) => {
        leadOnly(me, team);
        // At Decide too (#458): a brought-forward action is committed or dropped on the board.
        const atDecide = decidingNow(r);
        if (!atDecide) inPhase(r, "last_actions", "Reviewing last retro's actions");
        if (atDecide && decision === undefined) {
          throw new Refusal(400, "wrong_phase", "At Decide, commit or drop it (decision)");
        }
        if (!atDecide && decision !== undefined) {
          throw new Refusal(400, "wrong_phase", "Committing or dropping happens at Decide");
        }
        const previous = await stored(d.retros.previous(team.group.id, r));
        const last = previous
          ? (await stored(d.retros.actions(previous.id))).find(
              (a) => a.id === actionId && a.status === "approved",
            )
          : undefined;
        if (!previous || !last) {
          throw new Refusal(404, "not_found", "No such action from the last retro");
        }
        // At Decide, only what's on the board: brought forward, or decided there already.
        if (atDecide && last.review !== "forward" && !last.decided) {
          throw new Refusal(409, "conflict", "It wasn't brought forward at Last actions");
        }
        const review = atDecide ? (decision === "disagree" ? "dropped" : "forward") : asked;
        const copy = (await stored(d.retros.actions(r.id))).find((a) => a.carriedFrom === actionId);
        if (review === "forward" && !copy) {
          // Its issue comes with it (one issue for the work, not a second); an owner who has
          // left the team doesn't, as when proposing.
          const owner =
            last.owner && team.members.some((m) => m.username === last.owner) ? last.owner : null;
          await stored(
            d.retros.carryAction(
              r.id,
              {
                text: last.text,
                owner,
                dueDate: last.issue ? last.dueDate : null,
                issue: last.issue,
                carriedFrom: last.id,
              },
              me.gitlabUserId,
            ),
          );
        }
        if (review !== "forward" && copy) {
          // The copy goes back while it's proposed, or still the same issue; once approved as
          // an issue of its own, that issue is the record, so it's refused.
          const sameIssue = Boolean(copy.issue && last.issue && copy.issue.ref === last.issue.ref);
          if (copy.status !== "proposed" && !sameIssue) {
            throw new Refusal(
              409,
              "conflict",
              `It's already an action of this retro${copy.issue ? ` (${copy.issue.ref})` : ""}; close that in GitLab instead`,
            );
          }
          await stored(d.retros.removeCarried(r.id, actionId));
        }
        await stored(
          d.retros.reviewAction(
            previous.id,
            actionId,
            review,
            atDecide ? (decision ?? null) : null,
          ),
        );
      });
      return s ? c.json(s, 200) : c.json(unauthenticated, 401);
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(eventsRoute, (async (c: Parameters<Parameters<typeof app.openapi>[1]>[0]) => {
    const session = c.get("session");
    const d = ready();
    if (!session || !d) return c.json(unauthenticated, 401);
    const { id } = c.req.param() as { id: string };
    const group = c.req.query("group") ?? "";
    try {
      const { team } = await d.availability.directory.team(session, group);
      const r = await find(d, team, id);
      // Proxies such as nginx must pass events through as they come, not buffer them.
      c.header("X-Accel-Buffering", "no");
      c.header("Cache-Control", "no-cache");
      return streamSSE(c, async (stream) => {
        let last = r.version;
        const unsubscribe = await d.bus.subscribe(r.id, (version) => {
          if (version <= last) return;
          last = version;
          void stream.writeSSE({ event: "changed", data: String(version) });
        });
        await stream.writeSSE({ event: "changed", data: String(r.version) });
        stream.onAbort(unsubscribe);
        while (!stream.aborted) {
          await stream.sleep(25_000);
          if (!stream.aborted) await stream.writeSSE({ event: "ping", data: "" });
        }
        unsubscribe();
      });
    } catch (err) {
      const f = fail(err);
      return c.json(f.body, f.status);
    }
  }) as never);
}
