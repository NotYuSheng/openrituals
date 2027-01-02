import type { ActionCard, LastAction, PrepCheck } from "@openrituals/shared";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import type { Member, Team } from "./directory.js";
import { issueState } from "./prep-checks.js";
import type { ActionCardRow, ActionRow, AnswerRow, RetroRow, RetroStore } from "./retro-store.js";
import { stored } from "./routes.js";

/**
 * Get ready's question about the last retro's actions (#594): did each get done? Everyone
 * answers for all of them, and the item is done when they have. Worked out from the answers
 * alone, never a stored tick, so the two can't disagree; and from our own data but for the
 * issues' states, so an answer saves whatever GitLab is doing.
 */
export interface LastRetro {
  /** This sprint's retro, if it's open already. */
  retro: RetroRow | null;
  /** The one before it. */
  previous: RetroRow | null;
  /** What was agreed there, and what people have said of it. */
  actions: ActionRow[];
  answers: AnswerRow[];
}

export async function lastRetro(
  retros: RetroStore,
  groupId: number,
  milestoneId: string,
  /** The sprint's due date, asked for only when its retro isn't open yet. */
  due: () => Promise<string>,
): Promise<LastRetro> {
  const list = await stored(retros.list(groupId));
  const retro = list.find((r) => r.milestoneId === milestoneId) ?? null;
  let previous: RetroRow | null;
  if (retro) previous = await stored(retros.previous(groupId, retro));
  else {
    const before = await due();
    previous =
      list
        .filter((r) => r.milestoneDue && r.milestoneDue < before)
        .sort((a, b) => (b.milestoneDue ?? "").localeCompare(a.milestoneDue ?? ""))[0] ?? null;
  }
  if (!previous) return { retro, previous, actions: [], answers: [] };
  const [actions, answers] = await stored(
    Promise.all([retros.actions(previous.id), retros.answers(previous.id)]),
  );
  return {
    retro,
    previous,
    actions: actions.filter((a) => a.status === "approved"),
    answers,
  };
}

/** An action's card as people see it (#597): its writer by name, where the card shows one. */
export const cardOf = (team: Team, c: ActionCardRow | undefined): ActionCard | null =>
  c
    ? {
        column: c.column,
        text: c.text,
        author:
          c.authorId === null
            ? null
            : (team.everyone.find((m) => m.gitlabUserId === c.authorId)?.name ??
              "Someone who left"),
      }
    : null;

/** Whether there's anything to ask: not once this sprint's retro is over. */
export const asksAbout = (last: LastRetro) =>
  last.retro?.phase !== "done" && last.actions.length > 0;

export const answeredAll = (last: LastRetro, userId: number) =>
  last.actions.every((a) => last.answers.some((x) => x.actionId === a.id && x.userId === userId));

/** At most this many issues are read. */
const READ_CAP = 12;

export async function lastActionsCheck(
  deps: { retros: RetroStore; gitlab: GitLabClient | null },
  session: Session,
  team: Team,
  me: Member,
  last: LastRetro,
): Promise<PrepCheck> {
  const { previous, retro } = last;
  const nothing = (state: PrepCheck["state"], summary: string): PrepCheck => ({
    state,
    summary,
    items: [],
  });
  if (retro?.phase === "done")
    return nothing("done", `${retro.milestoneTitle}'s retro is finished`);
  if (!previous) return nothing("done", "No retro before this one");
  const sprint = previous.milestoneTitle;
  if (!last.actions.length) {
    return previous.phase === "done"
      ? nothing("done", `No actions were agreed at ${sprint}'s retro`)
      : nothing("info", `${sprint}'s retro isn't finished yet: its actions show here once it is`);
  }
  const before = last.actions.some((a) => a.carriedFrom)
    ? await stored(deps.retros.previous(team.group.id, previous))
    : null;
  const carried = new Set(
    before ? (await stored(deps.retros.actions(before.id))).map((a) => a.id) : [],
  );
  const cards = await stored(deps.retros.actionCards(previous.id));
  const read = new Set(last.actions.filter((a) => a.issue).slice(0, READ_CAP));
  const actions: LastAction[] = await Promise.all(
    last.actions.map(async (a) => {
      const said = last.answers.find((x) => x.actionId === a.id && x.userId === me.gitlabUserId);
      const state =
        deps.gitlab && a.issue && read.has(a)
          ? await issueState(deps.gitlab, session, a.issue).catch(() => null)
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
        card: cardOf(team, cards.get(a.id)),
        mine: owner === me.username.toLowerCase(),
        issue: a.issue
          ? {
              ref: a.issue.ref,
              url: a.issue.url,
              state: state === "opened" ? "open" : state === "closed" ? "closed" : null,
            }
          : null,
        carriedOverFrom:
          before && a.carriedFrom && carried.has(a.carriedFrom) ? before.milestoneTitle : null,
        answer: said?.answer ?? null,
        note: said?.note ?? "",
      };
    }),
  );
  const all = actions.length;
  const toSay = actions.filter((a) => !a.answer).length;
  return {
    state: toSay ? "todo" : "done",
    summary: toSay
      ? `${toSay === all ? "" : `${toSay} of `}${all} action${all === 1 ? "" : "s"} from ${sprint}'s retro to answer`
      : `You've answered for ${all === 1 ? "the action" : `all ${all} actions`} from ${sprint}'s retro`,
    items: [],
    actions,
  };
}
