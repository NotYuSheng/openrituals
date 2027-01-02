import {
  COLUMN_NAMES,
  followUpDue,
  followUpText,
  type LastAction,
  type PrepCheck,
  plannedDue,
  quietDays,
  READY_CHECK_NAMES,
  type ReadyCheck,
  readiness,
  type SprintItem,
  sprintGoal,
  type TeamSettings,
  taskList,
  ticketStatus,
} from "@openrituals/shared";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import type { SprintService } from "../sprints/service.js";
import type { Member, Team } from "./directory.js";
import { estimateDays, estimateSetter, estimateToConfirm } from "./estimates.js";
import { ownMilestone } from "./planning.js";
import type { RetroRow, RetroStore } from "./retro-store.js";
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

/** "a", "a and b", "a, b and c". */
const names = (xs: readonly string[]) =>
  xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

const line = (i: Pick<SprintItem, "ref" | "title" | "webUrl">, why: string) => ({
  ref: i.ref,
  title: i.title,
  url: i.webUrl,
  why,
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A check that couldn't look at everything (unreadable, or past the cap) never says done: it
 * lists what it found, and says how many it couldn't check.
 */
const unsure = (check: PrepCheck, unchecked: number, thing: string): PrepCheck =>
  unchecked > 0 && check.state === "done"
    ? {
        state: "info",
        summary: `${plural(unchecked, thing)} couldn't be checked: look at them yourself`,
        items: check.items,
      }
    : unchecked > 0
      ? { ...check, summary: `${check.summary} (${unchecked} more not checked)` }
      : check;

/** Done when nothing's left; else what's left, said in `what`. */
const left = (items: PrepCheck["items"], what: (n: number) => string, none: string): PrepCheck =>
  items.length
    ? { state: "todo", summary: what(items.length), items }
    : { state: "done", summary: none, items: [] };

/**
 * Why a ticket of yours isn't up to date, or null: open past its due date; open with no status;
 * started, estimated and no time logged. A waiting ticket (#273) is up to date whatever its dates,
 * until it has gone quiet for the team's days: then it needs a follow-up.
 */
export function notUpToDate(
  i: SprintItem,
  day: string,
  settings: Pick<TeamSettings, "statusLabels" | "rag" | "standup"> &
    Partial<Pick<TeamSettings, "planning">>,
): string | null {
  const status = ticketStatus(i, settings.statusLabels).status;
  if (i.state === "open" && status === "waiting") {
    const quiet = quietDays(i, day, settings.standup.timeZone);
    return followUpDue(quiet, settings.rag.amberWaitingDays)
      ? `waiting, ${followUpText(quiet ?? 0).replace(/^No/, "no")}`
      : null;
  }
  const due = plannedDue(i, settings.planning?.dueDateMeans);
  if (i.state === "open" && due && due < day) {
    return "open past its due date: done, moved or dropped?";
  }
  if (i.state === "open" && status === "not_started")
    return "no status label: where does it stand?";
  // Only work that has started can have time to log.
  const started = i.state === "closed" || status !== "not_started";
  return started && i.timeEstimate > 0 && i.timeSpent === 0 ? "no time logged" : null;
}

/**
 * The actions agreed at the last retro (#594), with what this person said of each: the item is
 * done once they've answered them all. Whether an action's issue is closed is shown, not decided
 * from: an issue can be closed with the habit it was about never kept.
 */
async function lastRetroActions(
  deps: Deps,
  retros: RetroStore,
  session: Session,
  team: Team,
  me: Member,
  previous: RetroRow,
): Promise<PrepCheck> {
  const [all, said, before] = await stored(
    Promise.all([
      retros.actions(previous.id),
      retros.answers(previous.id),
      retros.previous(team.group.id, previous),
    ]),
  );
  const approved = all.filter((a) => a.status === "approved");
  if (!approved.length) {
    return {
      state: "done",
      summary: `No actions were agreed at ${previous.milestoneTitle}'s retro`,
      items: [],
      actions: [],
    };
  }
  const carried = new Set(
    before && approved.some((a) => a.carriedFrom)
      ? (await stored(retros.actions(before.id))).map((a) => a.id)
      : [],
  );
  const { gitlab } = deps;
  const read = new Set(approved.filter((a) => a.issue).slice(0, READ_CAP));
  const myName = me.username.toLowerCase();
  const actions: LastAction[] = await Promise.all(
    approved.map(async (a) => {
      const mine = said.find((x) => x.actionId === a.id && x.userId === me.gitlabUserId);
      const state =
        gitlab && a.issue && read.has(a)
          ? await issueState(gitlab, session, a.issue).catch(() => null)
          : null;
      const owner = a.owner?.toLowerCase();
      return {
        id: a.id,
        text: a.text,
        owner: a.owner
          ? {
              username: a.owner,
              name: team.everyone.find((m) => m.username.toLowerCase() === owner)?.name ?? a.owner,
            }
          : null,
        mine: owner === myName,
        issue: a.issue
          ? {
              ref: a.issue.ref,
              url: a.issue.url,
              state: state === "opened" ? "open" : state === "closed" ? "closed" : null,
            }
          : null,
        carriedOverFrom:
          before && a.carriedFrom && carried.has(a.carriedFrom) ? before.milestoneTitle : null,
        answer: mine?.answer ?? null,
        note: mine?.note ?? "",
      };
    }),
  );
  return lastActionsCheck(actions, previous.milestoneTitle);
}

/** The item's check, from what this person has answered so far. */
export function lastActionsCheck(actions: LastAction[], sprint: string): PrepCheck {
  const toSay = actions.filter((a) => !a.answer).length;
  return {
    state: toSay ? "todo" : "done",
    summary: toSay
      ? `${toSay === actions.length ? "" : `${toSay} of `}${plural(actions.length, "action")} from ${sprint}'s retro to answer`
      : `You've answered for ${actions.length === 1 ? "the action" : `all ${actions.length} actions`} from ${sprint}'s retro`,
    items: [],
    actions,
  };
}

export async function prepChecks(
  deps: Deps,
  session: Session,
  team: Team,
  me: Member,
  milestoneId: string,
  day: string,
  settings: TeamSettings,
  /** Read the sprint from GitLab now, not a copy a few minutes old (#577). */
  refresh = false,
): Promise<Record<string, PrepCheck>> {
  const out: Record<string, PrepCheck> = {};
  const { availability, sprints } = deps;
  const group = team.group.path;
  const myName = me.username.toLowerCase();
  // Your tickets: issues assigned to you (a merge request has no status or criteria of its own).
  const mineOf = (items: readonly SprintItem[]) =>
    items.filter(
      (i) =>
        i.type !== "MergeRequest" && i.assignees.some((a) => a.username.toLowerCase() === myName),
    );

  // The sprint the ritual closes, and the one after it.
  const sprint = (await sprints.sprint(session, group, milestoneId, refresh)).data;
  const mine = mineOf(sprint.items);
  const next = await nextSprint(deps, session, team, sprint.milestone, refresh).catch(() => null);
  const nextItems = next
    ? ((await sprints.sprint(session, group, next.id, refresh).catch(() => null))?.data.items ??
      null)
    : null;

  // Tickets up to date (see `notUpToDate`).
  out["ticket-status"] = left(
    mine.flatMap((i) => {
      const why = notUpToDate(i, day, settings);
      return why ? [line(i, why)] : [];
    }),
    (n) => `${plural(n, "ticket")} to bring up to date`,
    mine.length
      ? "Your tickets are up to date"
      : `You have no tickets in ${sprint.milestone.title}`,
  );

  // Your unfinished tickets (#417): what you recommend for each at the Review, said before it.
  const open = mine.filter((i) => i.state === "open");
  {
    const saved = await stored(availability.store.getSession(team.group.id, milestoneId));
    const said = saved?.review?.recommendations ?? {};
    out.incomplete = left(
      open.filter((i) => !said[i.ref]).map((i) => line(i, "recommend what happens to it")),
      (n) => `${plural(n, "unfinished ticket")} of yours to recommend for, at the Review`,
      open.length
        ? "You've recommended what happens to each of your unfinished tickets"
        : "No unfinished tickets of yours",
    );
  }

  // Demo ready: done tickets whose acceptance criteria aren't all ticked.
  if (deps.gitlab) {
    const gitlab = deps.gitlab;
    const allDone = mine.filter((i) => i.state === "closed");
    const done = allDone.slice(0, READ_CAP);
    // Read together, not one after another.
    const read = await Promise.all(
      done.map((i) => readDescription(gitlab, session, i).catch(() => undefined)),
    );
    const found: PrepCheck["items"] = [];
    done.forEach((i, n) => {
      const description = read[n];
      if (description === undefined) return;
      const criteria = taskList(description ?? "");
      const open = criteria.filter((c) => !c.done).length;
      if (!criteria.length) found.push(line(i, "no acceptance criteria to show it against"));
      else if (open) found.push(line(i, `${open} of ${criteria.length} criteria not ticked`));
    });
    out["demo-ready"] = unsure(
      left(
        found,
        (n) => `${plural(n, "done ticket")} to get ready to demo`,
        allDone.length
          ? "Your done tickets' criteria are ticked"
          : "No done tickets of yours to demo",
      ),
      read.filter((d) => d === undefined).length + (allDone.length - done.length),
      "done ticket",
    );
  }

  // Retro notes: a card of yours in this sprint's retro.
  if (deps.retros) {
    const retros = await stored(deps.retros.list(team.group.id));
    const retro = retros.find((r) => r.milestoneId === milestoneId);
    if (retro) {
      const cards = (await stored(deps.retros.cards(retro.id))).filter(
        (c) => c.authorId === me.gitlabUserId && !c.fact,
      );
      // Your cards, listed; only you can say there's nothing more to add (#351), so never
      // done by itself.
      out["retro-notes"] = cards.length
        ? {
            state: "info",
            summary: `You've written ${plural(cards.length, "card")}: tick this when you've nothing more to add`,
            items: cards.map((c) => ({
              ref: COLUMN_NAMES[c.column],
              title: firstLine(c.text),
              url: "",
              why: "",
            })),
          }
        : { state: "todo", summary: "No cards of yours in the retro yet", items: [] };
    } else {
      // A team that writes first (#374) needs it open before the session: leads are told.
      out["retro-notes"] = {
        state: "info",
        summary:
          settings.cadence.retroOrder === "write_first" && me.lead
            ? "The retro isn't open yet: open it (Rituals → Retro) so everyone can write before the session"
            : "The retro isn't open yet: jot your notes down to add when it is",
        items: [],
      };
    }
    // Last retro's actions: everyone says how each went (#594).
    // The retro before this sprint's: by its sprint's due date, as `previous` orders them.
    const due = sprint.milestone.dueDate ?? day;
    const previous = retro
      ? await stored(deps.retros.previous(team.group.id, retro))
      : (retros
          .filter((r) => r.milestoneId !== milestoneId && r.milestoneDue && r.milestoneDue < due)
          .sort((a, b) => (b.milestoneDue ?? "").localeCompare(a.milestoneDue ?? ""))[0] ?? null);
    out["retro-actions"] = previous
      ? await lastRetroActions(deps, deps.retros, session, team, me, previous)
      : { state: "done", summary: "No retro before this one", items: [], actions: [] };
  }

  // The next sprint's tickets not started yet (#390): what refinement is about. Ones already in
  // progress, in review or done are past it, so nobody is asked about them.
  const ownsBacklog = me.lead || me.roles.includes("product_owner");
  const readySettings = settings.session.ready;
  const notStarted = (nextItems ?? []).filter(
    (i) =>
      i.state === "open" &&
      i.type !== "MergeRequest" &&
      // Waiting on someone (#273) means work began; blocked ones may not have.
      !["in_progress", "review", "waiting", "done"].includes(
        ticketStatus(i, settings.statusLabels).status,
      ),
  );
  const labelledReady = (i: SprintItem) =>
    readiness({ description: "", labels: i.labels, estimate: i.timeEstimate }, readySettings).ready;
  // What each still misses, by the team's checks; the description is read only when a check
  // needs it, at most READ_CAP of each person's and of the backlog's. Absent: couldn't check.
  const readyOf = new Map<string, ReadyCheck[]>();
  if (nextItems && next) {
    const needsText = readySettings.needs.some((n) => n === "why" || n === "criteria");
    // Capped only when descriptions are read: labels and estimates are here already.
    const cap = <T>(xs: T[], n: number) => (needsText ? xs.slice(0, n) : xs);
    const wanted = [
      ...cap(mineOf(notStarted), READ_CAP),
      ...(ownsBacklog
        ? cap(
            notStarted.filter((i) => !labelledReady(i)),
            READ_CAP * 2,
          )
        : []),
    ].filter((i, n, all) => all.findIndex((x) => x.ref === i.ref) === n);
    const gitlab = deps.gitlab;
    const read = await Promise.all(
      wanted.map((i) =>
        !needsText
          ? Promise.resolve("")
          : gitlab
            ? readDescription(gitlab, session, i).catch(() => undefined)
            : Promise.resolve(undefined),
      ),
    );
    wanted.forEach((i, n) => {
      const description = read[n];
      if (description === undefined) return;
      readyOf.set(
        i.ref,
        readiness(
          { description: description ?? "", labels: i.labels, estimate: i.timeEstimate },
          readySettings,
        ).missing,
      );
    });
  }
  const needs = (missing: readonly ReadyCheck[]) =>
    `needs ${names(missing.map((m) => READY_CHECK_NAMES[m]))}`;

  // Next sprint: your own tickets not started yet that miss any of the team's checks; the
  // estimate is yours to give (#390).
  if (nextItems && next) {
    const mineNext = mineOf(notStarted);
    // An estimate someone else set waits on you to confirm it (#408): read from each ticket's
    // history, at most READ_CAP of them.
    const toConfirm = new Map<string, string>();
    let unreadEstimates = 0;
    const estimated = mineNext.filter((i) => i.timeEstimate > 0);
    if (deps.gitlab && estimated.length) {
      const gitlab = deps.gitlab;
      const read = estimated.slice(0, READ_CAP);
      const setters = await Promise.all(read.map((i) => estimateSetter(gitlab, session, i.ref)));
      // Past the cap, or history that couldn't be read: said, never taken as confirmed.
      unreadEstimates =
        estimated.length - read.length + setters.filter((x) => x === "unknown").length;
      const confirmed = await stored(
        availability.store.estimateConfirmations(
          team.group.id,
          read.map((i) => i.ref),
        ),
      );
      const idOf = (u: string) =>
        team.everyone.find((m) => m.username.toLowerCase() === u.toLowerCase())?.gitlabUserId;
      read.forEach((i, n) => {
        const setter = setters[n] ?? "unknown";
        if (
          setter &&
          setter !== "unknown" &&
          estimateToConfirm(
            { estimate: i.timeEstimate, assignees: i.assignees },
            setter,
            confirmed.get(i.ref),
            idOf,
          )
        ) {
          toConfirm.set(
            i.ref,
            `estimate ${estimateDays(i.timeEstimate)} set by ${setter.name}: confirm it`,
          );
        }
      });
    }
    const found: PrepCheck["items"] = [];
    let unchecked = 0;
    for (const i of mineNext) {
      const missing = readyOf.get(i.ref);
      const confirm = toConfirm.get(i.ref);
      const why = [missing?.length ? needs(missing) : null, confirm ?? null].filter(
        (w): w is string => w !== null,
      );
      if (why.length) found.push(line(i, why.join("; ")));
      else if (missing === undefined) unchecked++;
    }
    out["next-estimates"] = unsure(
      left(
        found,
        (n) => `${plural(n, "ticket")} of yours in ${next.title} to get ready`,
        mineNext.length
          ? `Your tickets in ${next.title} have what they need`
          : `No tickets of yours in ${next.title} to get ready`,
      ),
      unchecked + unreadEstimates,
      "ticket",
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

  // The backlog owner (#298): the next sprint's tickets not started and not marked Ready.
  // Those that pass every check wait for their OK; the rest wait on their assignee (#390),
  // who fills in what's missing, so they're said but not counted as the owner's to do.
  if (ownsBacklog && next && nextItems) {
    const toMark: PrepCheck["items"] = [];
    const waiting: PrepCheck["items"] = [];
    let unchecked = 0;
    for (const i of notStarted.filter((x) => !labelledReady(x))) {
      const missing = readyOf.get(i.ref);
      if (missing === undefined) unchecked++;
      else if (!missing.length) toMark.push(line(i, "passes every check: yours to mark Ready"));
      else if (!i.assignees.length) {
        // Nobody's list has it: the owner finds someone, or fills it in.
        toMark.push(line(i, `no one on it: find someone, or ${needs(missing)}`));
      } else {
        const who = names(
          i.assignees.map((a) => (a.username.toLowerCase() === myName ? "you" : a.name)),
        );
        waiting.push(line(i, `waiting on ${who}: ${needs(missing)}`));
      }
    }
    const check: PrepCheck = toMark.length
      ? {
          state: "todo",
          summary: `${plural(toMark.length, "ticket")} in ${next.title} for you to see to${waiting.length ? `; ${waiting.length} waiting on their assignees` : ""}`,
          items: [...toMark, ...waiting],
        }
      : waiting.length
        ? {
            state: "info",
            summary: `${plural(waiting.length, "ticket")} in ${next.title} waiting on their assignees`,
            items: waiting,
          }
        : {
            state: "done",
            summary: `Every ticket in ${next.title} not started yet is marked Ready`,
            items: [],
          };
    out["backlog-ready"] = unsure(check, unchecked, "ticket");
  }
  // The goal needs only the plan, not the sprint's tickets.
  if (ownsBacklog && next) {
    const plan = await stored(availability.store.getPlan(team.group.id, next.id));
    // The plan's goal, else a Goal: line in the milestone (#309), as Planning shows it.
    const goal = sprintGoal(plan?.goal, next);
    out["goal-draft"] = goal
      ? { state: "done", summary: `Draft goal for ${next.title}: ${goal}`, items: [] }
      : {
          // A draft in the plan counts (#297); Planning sets the final goal.
          state: "todo",
          summary: `No draft goal in ${next.title}'s plan yet (Planning sets the final one)`,
          items: [],
        };
  }
  return out;
}

/** The sprint after this one: where its session moves tickets, else the team's next by start. */
async function nextSprint(
  deps: Deps,
  session: Session,
  team: Team,
  m: { id: string; startDate: string | null; dueDate: string | null },
  refresh = false,
) {
  const all = (await deps.sprints.milestones(session, team.group.path, refresh)).data;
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

/** A card's first line as plain words (#351): Markdown marks and links' addresses left out. */
export function firstLine(text: string, max = 80): string {
  let fenced = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    // Code blocks and rules say nothing as a title.
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^([-*_])(\s*\1){2,}$/.test(line)) continue;
    const plain = line
      .replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1") // images: their alt text
      .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1") // links: their words
      .replace(/^(#{1,6}\s+|>\s*)+/, "") // a heading's or quote's marker
      .replace(/^([-+*]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "") // a list item's
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2") // bold
      .replace(/(^|[^\w*])\*(?=\S)(.+?)(?<=\S)\*(?!\w)/g, "$1$2") // italics
      .replace(/`([^`]+)`/g, "$1") // code
      .replace(/\s+/g, " ")
      .trim();
    if (!plain) continue;
    // By character, never splitting an emoji.
    const chars = Array.from(plain);
    return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : plain;
  }
  return "";
}
