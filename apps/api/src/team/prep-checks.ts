import {
  COLUMN_NAMES,
  followUpDue,
  followUpText,
  type PrepCheck,
  quietDays,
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
  settings: Pick<TeamSettings, "statusLabels" | "rag" | "standup">,
): string | null {
  const status = ticketStatus(i, settings.statusLabels).status;
  if (i.state === "open" && status === "waiting") {
    const quiet = quietDays(i, day, settings.standup.timeZone);
    return followUpDue(quiet, settings.rag.amberWaitingDays)
      ? `waiting, ${followUpText(quiet ?? 0).replace(/^No/, "no")}`
      : null;
  }
  if (i.state === "open" && i.dueDate && i.dueDate < day) {
    return "open past its due date: done, moved or dropped?";
  }
  if (i.state === "open" && status === "not_started")
    return "no status label: where does it stand?";
  // Only work that has started can have time to log.
  const started = i.state === "closed" || status !== "not_started";
  return started && i.timeEstimate > 0 && i.timeSpent === 0 ? "no time logged" : null;
}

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
  const myName = me.username.toLowerCase();
  // Your tickets: issues assigned to you (a merge request has no status or criteria of its own).
  const mineOf = (items: readonly SprintItem[]) =>
    items.filter(
      (i) =>
        i.type !== "MergeRequest" && i.assignees.some((a) => a.username.toLowerCase() === myName),
    );

  // The sprint the ritual closes, and the one after it.
  const sprint = (await sprints.sprint(session, group, milestoneId)).data;
  const mine = mineOf(sprint.items);
  const next = await nextSprint(deps, session, team, sprint.milestone).catch(() => null);
  const nextItems = next
    ? ((await sprints.sprint(session, group, next.id).catch(() => null))?.data.items ?? null)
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
    // Last retro's actions: yours, approved, whose issue is still open.
    // The retro before this sprint's: by its sprint's due date, as `previous` orders them.
    const due = sprint.milestone.dueDate ?? day;
    const previous = retro
      ? await stored(deps.retros.previous(team.group.id, retro))
      : (retros
          .filter((r) => r.milestoneId !== milestoneId && r.milestoneDue && r.milestoneDue < due)
          .sort((a, b) => (b.milestoneDue ?? "").localeCompare(a.milestoneDue ?? ""))[0] ?? null);
    if (previous && deps.gitlab) {
      const gitlab = deps.gitlab;
      const approved = (await stored(deps.retros.actions(previous.id))).filter(
        (a) => a.status === "approved",
      );
      // Yours, and the team's (no owner): each person checks those too (#366).
      const mine = (a: (typeof approved)[number]) => !a.owner || a.owner.toLowerCase() === myName;
      const ownedActions = approved.filter((a) => a.issue && mine(a));
      // Yours, or the team's (no owner), with no issue to read (#366): brought in from before,
      // say. Nothing says whether they're done, so they're listed for you to look at.
      const toLookAt: PrepCheck["items"] = approved
        .filter((a) => !a.issue && mine(a))
        .map((a) => ({
          ref: "Retro",
          title: a.text,
          url: "",
          why: a.owner ? "no issue: check it's done" : "the team's, no issue: check it's done",
        }));
      const checked = ownedActions.slice(0, READ_CAP);
      const states = await Promise.all(
        checked.map((a) =>
          a.issue ? issueState(gitlab, session, a.issue).catch(() => null) : null,
        ),
      );
      const stillOpen: PrepCheck["items"] = [];
      checked.forEach((a, n) => {
        if (a.issue && states[n] === "opened") {
          stillOpen.push({ ref: a.issue.ref, title: a.text, url: a.issue.url, why: "still open" });
        }
      });
      const byIssue = unsure(
        left(
          stillOpen,
          (n) => `${plural(n, "action")} from the last retro still open`,
          ownedActions.length
            ? "Your actions from the last retro are done"
            : "No actions of yours from the last retro",
        ),
        states.filter((x) => x === null).length + (ownedActions.length - checked.length),
        "action",
      );
      // Never shown as done while some are left to look at; what the issues said is kept.
      out["retro-actions"] = toLookAt.length
        ? {
            state: byIssue.state === "todo" ? "todo" : "info",
            summary: ownedActions.length
              ? `${byIssue.summary}; ${toLookAt.length} more to look at yourself`
              : `${plural(toLookAt.length, "action")} from the last retro to look at yourself`,
            items: [...byIssue.items, ...toLookAt],
          }
        : byIssue;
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
  // The backlog's checks for whoever it's for: the leads, or a product owner (#298).
  const ownsBacklog = me.lead || me.roles.includes("product_owner");
  if (ownsBacklog && next && nextItems) {
    const ready = new Set(settings.session.ready.labels.map((l) => l.toLowerCase()));
    out["backlog-ready"] = left(
      nextItems
        .filter((i) => i.state === "open" && !i.labels.some((l) => ready.has(l.toLowerCase())))
        .map((i) => line(i, "not marked Ready")),
      (n) => `${plural(n, "ticket")} in ${next.title} not ready yet`,
      `Every ticket in ${next.title} is marked Ready`,
    );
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
