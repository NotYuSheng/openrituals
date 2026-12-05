import {
  type PrepCheck,
  type SprintItem,
  type TeamSettings,
  taskList,
  ticketStatus,
} from "@openrituals/shared";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import type { SprintService } from "../sprints/service.js";
import type { Member, Team } from "./directory.js";
import { ownMilestone } from "./planning.js";
import type { RetroStore } from "./retro-store.js";
import { type AvailabilityDeps, scopeOf, stored } from "./routes.js";

/**
 * Checks for the built-in prep items (#254), from the sprint's data, read as the person. Each
 * says what's left, linked; one that finds nothing left counts the item as done. A team's own
 * items, and any check that can't be worked out, are left to the person's tick.
 */
type Deps = {
  availability: AvailabilityDeps;
  sprints: SprintService;
  retros: RetroStore | null;
  gitlab: GitLabClient | null;
};

/** At most this many tickets are read one by one (acceptance criteria). */
const READ_CAP = 12;

const line = (i: Pick<SprintItem, "ref" | "title" | "webUrl">, why: string) => ({
  ref: i.ref,
  title: i.title,
  url: i.webUrl,
  why,
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Done when nothing's left; else what's left, said in `what`. */
const left = (items: PrepCheck["items"], what: (n: number) => string, none: string): PrepCheck =>
  items.length
    ? { state: "todo", summary: what(items.length), items }
    : { state: "done", summary: none, items: [] };

export async function prepChecks(
  deps: Deps,
  session: Session,
  team: Team,
  me: Member,
  milestoneId: string,
  day: string,
  settings: TeamSettings,
): Promise<Record<string, PrepCheck>> {
  const out: Record<string, PrepCheck> = {};
  const { availability, sprints } = deps;
  const group = team.group.path;
  const mineOf = (items: readonly SprintItem[]) =>
    items.filter((i) => i.assignees.some((a) => a.username === me.username));

  // The sprint the ritual closes, and the one after it.
  const sprint = (await sprints.sprint(session, group, milestoneId)).data;
  const mine = mineOf(sprint.items);
  const next = await nextSprint(deps, session, team, sprint.milestone).catch(() => null);
  const nextItems = next
    ? ((await sprints.sprint(session, group, next.id).catch(() => null))?.data.items ?? null)
    : null;

  // Tickets up to date: past due and still open; open with no status; estimated, no time logged.
  out["ticket-status"] = left(
    mine.flatMap((i) => {
      const status = ticketStatus(i, settings.statusLabels).status;
      if (i.state === "open" && i.dueDate && i.dueDate < day) {
        return [line(i, "open past its due date: done, moved or dropped?")];
      }
      if (i.state === "open" && status === "not_started") {
        return [line(i, "no status label: where does it stand?")];
      }
      if (i.timeEstimate > 0 && i.timeSpent === 0) return [line(i, "no time logged")];
      return [];
    }),
    (n) => `${plural(n, "ticket")} to bring up to date`,
    mine.length
      ? "Your tickets are up to date"
      : `You have no tickets in ${sprint.milestone.title}`,
  );

  // Unfinished tickets: what's left to comment on (only you can say it's said).
  const open = mine.filter((i) => i.state === "open");
  out.incomplete = open.length
    ? {
        state: "info",
        summary: `${plural(open.length, "unfinished ticket")} to comment on`,
        items: open.map((i) => line(i, "say where it stands, what's blocking it, what's left")),
      }
    : { state: "done", summary: "None of your tickets are unfinished", items: [] };

  // Demo ready: done tickets whose acceptance criteria aren't all ticked.
  if (deps.gitlab) {
    const done = mine.filter((i) => i.state === "closed").slice(0, READ_CAP);
    const found: PrepCheck["items"] = [];
    for (const i of done) {
      const description = await readDescription(deps.gitlab, session, i).catch(() => undefined);
      if (description === undefined) continue; // unreadable: not claimed either way
      const criteria = taskList(description ?? "");
      const open = criteria.filter((c) => !c.done).length;
      if (!criteria.length) found.push(line(i, "no acceptance criteria to show it against"));
      else if (open) found.push(line(i, `${open} of ${criteria.length} criteria not ticked`));
    }
    out["demo-ready"] = left(
      found,
      (n) => `${plural(n, "done ticket")} to get ready to demo`,
      done.length ? "Your done tickets' criteria are ticked" : "No done tickets of yours to demo",
    );
  }

  // Retro notes: a card of yours in this sprint's retro.
  if (deps.retros) {
    const retros = await stored(deps.retros.list(team.group.id));
    const retro = retros.find((r) => r.milestoneId === milestoneId);
    if (retro) {
      const cards = (await stored(deps.retros.cards(retro.id))).filter(
        (c) => c.authorId === me.gitlabUserId && !c.fact,
      ).length;
      out["retro-notes"] = cards
        ? { state: "done", summary: `You've written ${plural(cards, "card")}`, items: [] }
        : { state: "todo", summary: "No cards of yours in the retro yet", items: [] };
    } else {
      out["retro-notes"] = {
        state: "info",
        summary: "The retro isn't open yet: jot your notes down to add when it is",
        items: [],
      };
    }
    // Last retro's actions: yours, approved, whose issue is still open.
    const previous = retro
      ? await stored(deps.retros.previous(team.group.id, retro))
      : (retros
          .filter((r) => r.milestoneId !== milestoneId && r.createdAt <= `${day}T23:59:59Z`)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null);
    if (previous && deps.gitlab) {
      const ownedActions = (await stored(deps.retros.actions(previous.id))).filter(
        (a) => a.status === "approved" && a.owner === me.username && a.issue,
      );
      const stillOpen: PrepCheck["items"] = [];
      for (const a of ownedActions.slice(0, READ_CAP)) {
        if (!a.issue) continue;
        const state = await issueState(deps.gitlab, session, a.issue).catch(() => null);
        if (state === "opened") {
          stillOpen.push({ ref: a.issue.ref, title: a.text, url: a.issue.url, why: "still open" });
        }
      }
      out["retro-actions"] = left(
        stillOpen,
        (n) => `${plural(n, "action")} from the last retro still open`,
        ownedActions.length
          ? "Your actions from the last retro are done"
          : "No actions of yours from the last retro",
      );
    }
  }

  // Next sprint estimates: your tickets in it with no estimate.
  if (nextItems && next) {
    out["next-estimates"] = left(
      mineOf(nextItems)
        .filter((i) => i.state === "open" && i.timeEstimate === 0)
        .map((i) => line(i, "no estimate")),
      (n) => `${plural(n, "ticket")} in ${next.title} to estimate`,
      `Your tickets in ${next.title} are estimated`,
    );
  }

  // Availability: your working pattern entered, and your time off in the next sprint.
  {
    const scope = await scopeOf(availability, team);
    const patterns = await stored(availability.store.patterns(scope, [me.gitlabUserId]));
    if (!patterns.has(me.gitlabUserId)) {
      out["time-off"] = {
        state: "todo",
        summary: "Your working pattern isn't entered yet",
        items: [],
      };
    } else if (next?.startDate && next.dueDate) {
      const off = await stored(
        availability.store.timeOff(scope, [me.gitlabUserId], next.startDate, next.dueDate),
      );
      out["time-off"] = {
        state: "info",
        summary: off.length
          ? `${plural(off.length, "entry", "entries")} of time off in ${next.title}: anything else?`
          : `No time off entered for ${next.title}: any leave, part-time days or events?`,
        items: [],
      };
    }
  }

  // Leads: the next sprint's tickets not marked Ready, and its plan's goal.
  if (me.lead && next && nextItems) {
    const ready = new Set(settings.session.ready.labels.map((l) => l.toLowerCase()));
    out["backlog-ready"] = left(
      nextItems
        .filter((i) => i.state === "open" && !i.labels.some((l) => ready.has(l.toLowerCase())))
        .map((i) => line(i, "not marked Ready")),
      (n) => `${plural(n, "ticket")} in ${next.title} not ready yet`,
      `Every ticket in ${next.title} is marked Ready`,
    );
    const plan = await stored(availability.store.getPlan(team.group.id, next.id));
    out["goal-draft"] = plan?.goal?.trim()
      ? { state: "done", summary: `${next.title}'s goal: ${plan.goal.trim()}`, items: [] }
      : { state: "todo", summary: `${next.title} has no goal yet`, items: [] };
  }
  return out;
}

/** The sprint after this one: where its session moves tickets, else the team's next by start. */
async function nextSprint(
  deps: Deps,
  session: Session,
  team: Team,
  m: { id: string; startDate: string | null; dueDate: string | null },
) {
  const all = (await deps.sprints.milestones(session, team.group.path)).data;
  const saved = await stored(deps.availability.store.getSession(team.group.id, m.id));
  const chosen = saved?.nextMilestone && all.find((x) => x.id === saved.nextMilestone);
  if (chosen) return chosen;
  const from = m.startDate ?? m.dueDate;
  if (!from) return null;
  return (
    all
      .filter(
        (x) =>
          x.id !== m.id && x.startDate && x.startDate > from && ownMilestone(x, team.group.path),
      )
      .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""))[0] ?? null
  );
}

/** A ticket's description, as the person; null when it has none. */
async function readDescription(gitlab: GitLabClient, session: Session, i: SprintItem) {
  const kind = i.type === "MergeRequest" ? "merge_requests" : "issues";
  const res = await gitlab.fetch(
    session,
    `/api/v4/projects/${encodeURIComponent(i.projectPath)}/${kind}/${i.iid}`,
  );
  if (!res.ok) throw new Error(`GitLab answered ${res.status}`);
  return ((await res.json()) as { description?: string | null }).description ?? null;
}

/** A retro action's issue state ("opened" or "closed"), as the person. */
async function issueState(
  gitlab: GitLabClient,
  session: Session,
  issue: { projectId: number; iid: number },
) {
  const res = await gitlab.fetch(
    session,
    `/api/v4/projects/${issue.projectId}/issues/${issue.iid}`,
  );
  if (!res.ok) throw new Error(`GitLab answered ${res.status}`);
  return ((await res.json()) as { state?: string }).state ?? null;
}
