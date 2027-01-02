import {
  type ActionAnswer,
  type RetroColumn,
  type RetroOrder,
  type RetroPhase,
  type RetroSteps,
  type RetroVoting,
  retroPhases,
} from "@openrituals/shared";
import type { Sql } from "postgres";

export interface RetroRow {
  id: string;
  groupId: number;
  milestoneId: string;
  milestoneTitle: string;
  milestoneDue: string | null;
  phase: RetroPhase;
  timerEndsAt: string | null;
  /** Seconds left on a paused timer (#281). */
  timerPausedLeft: number | null;
  /** The timer's length in seconds (#281). */
  timerTotal: number | null;
  hideAuthors: boolean;
  /** Others' cards while writing (#394), fixed when it opens; a lead can change it. */
  cardsWhileWriting: "hidden" | "shown";
  /** Dot votes or deciding each card (#345), fixed when the retro opens. */
  voting: RetroVoting;
  /** The order of the first two steps (#374), fixed when it opened. */
  order: RetroOrder;
  /** Free steps or led by the lead (#413), fixed when it opened. */
  steps: RetroSteps;
  version: number;
  createdAt: string;
}

export interface CardRow {
  id: string;
  column: RetroColumn;
  text: string;
  authorId: number;
  fact: boolean;
  /** Written while authors were shown. */
  named: boolean;
  groupedUnder: string | null;
  /** The team's decision on it (#345), recorded by a lead. */
  decision?: "agree" | "disagree" | null;
}

export interface VoteRow {
  cardId: string;
  userId: number;
  votes: number;
}

export interface ActionRow {
  id: string;
  text: string;
  owner: string | null;
  cardId: string | null;
  dueDate: string | null;
  status: "proposed" | "approving" | "approved";
  issue: { ref: string; url: string; projectId: number; iid: number } | null;
  /** At the next retro, what became of it (#368). */
  review?: "done" | "forward" | "dropped" | null;
  /** At the next retro's Decide (#458): committed or dropped there; null until then. */
  decided?: "agree" | "disagree" | null;
  /** The last retro's action this one was brought forward from (#368). */
  carriedFrom?: string | null;
}

export type RetroUpdate = {
  phase?: RetroPhase;
  timerEndsAt?: string | null;
  timerPausedLeft?: number | null;
  timerTotal?: number | null;
  hideAuthors?: boolean;
  cardsWhileWriting?: "hidden" | "shown";
};

/** Where retros live. Every change bumps the retro's version, which events carry. */
/** The card an action came from (#597). */
export interface ActionCardRow {
  column: RetroColumn;
  text: string;
  /** null when it was written anonymously, or its retro hides authors. */
  authorId: number | null;
}

/** What someone said about an action before the next retro (#594). */
export interface AnswerRow {
  actionId: string;
  userId: number;
  answer: ActionAnswer;
  note: string;
}

export interface RetroStore {
  /** Opens a milestone's retro, or returns the one there is; a new one hides authors if asked. */
  open(
    groupId: number,
    milestone: { id: string; title: string; dueDate: string | null },
    by: number,
    hideAuthors?: boolean,
    voting?: RetroVoting,
    order?: RetroOrder,
    cardsWhileWriting?: "hidden" | "shown",
    steps?: RetroSteps,
  ): Promise<RetroRow>;
  get(id: string): Promise<RetroRow | null>;
  list(groupId: number): Promise<RetroRow[]>;
  /** The team's retro for the sprint before this one (by milestone due date). */
  previous(groupId: number, before: RetroRow): Promise<RetroRow | null>;
  update(id: string, change: RetroUpdate): Promise<RetroRow>;
  /**
   * The same, only if the retro is still at `version`; null when someone changed it meanwhile,
   * so a change worked out from what was read never overwrites a newer one (#281).
   */
  updateIf(id: string, version: number, change: RetroUpdate): Promise<RetroRow | null>;
  /** Bumps the version after a change to cards, votes or actions. */
  touch(id: string): Promise<RetroRow>;
  cards(retroId: string): Promise<CardRow[]>;
  addCard(retroId: string, c: Omit<CardRow, "id" | "groupedUnder">): Promise<CardRow>;
  updateCard(
    retroId: string,
    cardId: string,
    change: Partial<Pick<CardRow, "text" | "groupedUnder" | "decision">>,
  ): Promise<boolean>;
  deleteCard(retroId: string, cardId: string): Promise<boolean>;
  votes(retroId: string): Promise<VoteRow[]>;
  /**
   * Sets someone's votes on a card (0 removes them), unless that would take their total in
   * the retro past `max`: checked and written together, so parallel votes can't exceed it.
   */
  vote(
    retroId: string,
    cardId: string,
    userId: number,
    votes: number,
    max: number,
  ): Promise<boolean>;
  /** Moves votes from one card to another (when grouping), at most `cap` per person per card. */
  moveVotes(retroId: string, from: string, to: string, cap: number): Promise<void>;
  actions(retroId: string): Promise<ActionRow[]>;
  addAction(
    retroId: string,
    a: Omit<ActionRow, "id" | "status" | "issue">,
    by: number,
  ): Promise<ActionRow>;
  /**
   * Adds a card's action unless the card has one (#409): checked and written together, so two
   * agrees at once make one. Null when it had one already.
   */
  addCardAction(
    retroId: string,
    a: Omit<ActionRow, "id" | "status" | "issue"> & { cardId: string },
    by: number,
  ): Promise<ActionRow | null>;
  /** Claims a proposed action for approval; false if someone else got there first. */
  claimAction(retroId: string, actionId: string): Promise<boolean>;
  /** Hands a claimed action back (its issue couldn't be made). */
  releaseAction(retroId: string, actionId: string): Promise<void>;
  /**
   * Records the issue for a claimed action; null approves it with none (#366), as for actions
   * brought in from notes kept before the team used the board.
   */
  approveAction(retroId: string, actionId: string, issue: ActionRow["issue"]): Promise<boolean>;
  /**
   * Brings one of last retro's actions forward into this one (#368): proposed, or already
   * approved when it has an issue (the same issue, not a second one). Null when it already was.
   */
  carryAction(
    retroId: string,
    a: Pick<ActionRow, "text" | "owner" | "dueDate" | "issue"> & { carriedFrom: string },
    by: number,
  ): Promise<ActionRow | null>;
  /** Takes back the copy of a brought-forward action, whatever its status. */
  removeCarried(retroId: string, carriedFrom: string): Promise<boolean>;
  /** Records what became of an approved action, at the next retro (#368). */
  reviewAction(
    retroId: string,
    actionId: string,
    review: NonNullable<ActionRow["review"]> | null,
    /** At Decide (#458); reviewing at Last actions clears it. */
    decided?: "agree" | "disagree" | null,
  ): Promise<boolean>;
  /** Changes a proposed action; false if it isn't proposed (any more). */
  updateAction(
    retroId: string,
    actionId: string,
    change: Partial<Pick<ActionRow, "text" | "owner" | "dueDate">>,
  ): Promise<boolean>;
  deleteAction(retroId: string, actionId: string): Promise<boolean>;
  /**
   * The card each of a retro's actions was agreed on (#597), by action ID; one carried over
   * leads back to the card it first came from. The author only where the card shows one, and
   * no card while its retro still hides cards from others.
   */
  actionCards(retroId: string): Promise<Map<string, ActionCardRow>>;
  /** What people said about a retro's actions (#594), first answered first. */
  answers(retroId: string): Promise<AnswerRow[]>;
  /** Sets someone's answer on an action; null takes it back. */
  answerAction(
    actionId: string,
    userId: number,
    answer: { answer: ActionAnswer; note: string } | null,
  ): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RetroDbRow {
  id: string;
  group_id: string;
  milestone_id: string;
  milestone_title: string;
  milestone_due: string | null;
  phase: RetroPhase;
  timer_ends_at: Date | null;
  timer_paused_left: number | null;
  timer_total: number | null;
  hide_authors: boolean;
  voting: RetroVoting;
  phase_order: RetroOrder;
  cards_while_writing: "hidden" | "shown";
  steps: RetroSteps;
  version: number;
  created_at: Date;
}

const fromRetro = (r: RetroDbRow): RetroRow => ({
  id: r.id,
  groupId: Number(r.group_id),
  milestoneId: r.milestone_id,
  milestoneTitle: r.milestone_title,
  milestoneDue: r.milestone_due,
  phase: r.phase,
  timerEndsAt: r.timer_ends_at?.toISOString() ?? null,
  timerPausedLeft: r.timer_paused_left,
  timerTotal: r.timer_total,
  hideAuthors: r.hide_authors,
  voting: r.voting,
  order: r.phase_order,
  cardsWhileWriting: r.cards_while_writing,
  steps: r.steps,
  version: r.version,
  createdAt: r.created_at.toISOString(),
});

const RETRO = `id, group_id, milestone_id, milestone_title, milestone_due::text as milestone_due,
  phase, timer_ends_at, timer_paused_left, timer_total, hide_authors, voting, phase_order, cards_while_writing, steps, version, created_at`;

/** How many retros back an action's card is looked for (#597). */
const MOST_CARRIED = 50;

export class PgRetroStore implements RetroStore {
  constructor(private readonly sql: Sql) {}

  async open(
    groupId: number,
    milestone: { id: string; title: string; dueDate: string | null },
    by: number,
    hideAuthors = false,
    voting: RetroVoting = "dots",
    order: RetroOrder = "last_actions_first",
    cardsWhileWriting: "hidden" | "shown" = "hidden",
    steps: RetroSteps = "free",
  ) {
    // A retro opens on its first step, in its order (#374).
    const [row] = await this.sql<RetroDbRow[]>`
      insert into retros (group_id, milestone_id, milestone_title, milestone_due, created_by,
        hide_authors, voting, phase_order, phase, cards_while_writing, steps)
      values (${groupId}, ${milestone.id}, ${milestone.title}, ${milestone.dueDate}::date, ${by},
        ${hideAuthors}, ${voting}, ${order}, ${retroPhases(order, voting)[0] as RetroPhase},
        ${cardsWhileWriting}, ${steps})
      on conflict (group_id, milestone_id) do update set milestone_title = excluded.milestone_title,
        milestone_due = excluded.milestone_due
      returning ${this.sql.unsafe(RETRO)}`;
    return fromRetro(row as RetroDbRow);
  }

  async get(id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<RetroDbRow[]>`
      select ${this.sql.unsafe(RETRO)} from retros where id = ${id}::uuid`;
    return row ? fromRetro(row) : null;
  }

  async list(groupId: number) {
    const rows = await this.sql<RetroDbRow[]>`
      select ${this.sql.unsafe(RETRO)} from retros where group_id = ${groupId}
      order by created_at desc limit 20`;
    return rows.map(fromRetro);
  }

  async previous(groupId: number, before: RetroRow) {
    // Sprint order where both have due dates; creation order otherwise.
    const [row] = before.milestoneDue
      ? await this.sql<RetroDbRow[]>`
          select ${this.sql.unsafe(RETRO)} from retros
          where group_id = ${groupId} and milestone_due < ${before.milestoneDue}::date
          order by milestone_due desc limit 1`
      : await this.sql<RetroDbRow[]>`
          select ${this.sql.unsafe(RETRO)} from retros
          where group_id = ${groupId} and created_at < ${before.createdAt}::timestamptz
          order by created_at desc limit 1`;
    return row ? fromRetro(row) : null;
  }

  async update(id: string, change: RetroUpdate) {
    return (await this.#update(id, change, null)) as RetroRow;
  }

  async updateIf(id: string, version: number, change: RetroUpdate) {
    return this.#update(id, change, version);
  }

  async #update(id: string, change: RetroUpdate, ifVersion: number | null) {
    const [row] = await this.sql<RetroDbRow[]>`
      update retros set
        phase = coalesce(${change.phase ?? null}, phase),
        timer_ends_at = case when ${change.timerEndsAt !== undefined}
          then ${change.timerEndsAt ?? null}::timestamptz else timer_ends_at end,
        timer_paused_left = case when ${change.timerPausedLeft !== undefined}
          then ${change.timerPausedLeft ?? null}::integer else timer_paused_left end,
        timer_total = case when ${change.timerTotal !== undefined}
          then ${change.timerTotal ?? null}::integer else timer_total end,
        hide_authors = coalesce(${change.hideAuthors ?? null}::boolean, hide_authors),
        cards_while_writing = coalesce(${change.cardsWhileWriting ?? null}, cards_while_writing),
        version = version + 1
      where id = ${id}::uuid and (${ifVersion}::integer is null or version = ${ifVersion})
      returning ${this.sql.unsafe(RETRO)}`;
    return row ? fromRetro(row) : null;
  }

  async touch(id: string) {
    return this.update(id, {});
  }

  async cards(retroId: string) {
    const rows = await this.sql<
      {
        id: string;
        column_name: RetroColumn;
        text: string;
        author_id: string;
        fact: boolean;
        named: boolean;
        grouped_under: string | null;
        decision: "agree" | "disagree" | null;
      }[]
    >`
      select id, column_name, text, author_id, fact, named, grouped_under, decision from retro_cards
      where retro_id = ${retroId}::uuid order by created_at`;
    return rows.map((r) => ({
      id: r.id,
      column: r.column_name,
      text: r.text,
      authorId: Number(r.author_id),
      fact: r.fact,
      named: r.named,
      groupedUnder: r.grouped_under,
      decision: r.decision,
    }));
  }

  async addCard(retroId: string, c: Omit<CardRow, "id" | "groupedUnder">) {
    const [row] = await this.sql<{ id: string }[]>`
      insert into retro_cards (retro_id, column_name, text, author_id, fact, named)
      values (${retroId}::uuid, ${c.column}, ${c.text}, ${c.authorId}, ${c.fact}, ${c.named ?? false})
      returning id`;
    return { ...c, id: (row as { id: string }).id, groupedUnder: null };
  }

  async updateCard(
    retroId: string,
    cardId: string,
    change: Partial<Pick<CardRow, "text" | "groupedUnder" | "decision">>,
  ) {
    if (!UUID.test(cardId)) return false;
    const res = await this.sql`
      update retro_cards set
        text = coalesce(${change.text ?? null}, text),
        grouped_under = case when ${change.groupedUnder !== undefined}
          then ${change.groupedUnder ?? null}::uuid else grouped_under end,
        -- Never a decision on a grouped card, even if another request just grouped it (#345).
        decision = case
          when (case when ${change.groupedUnder !== undefined}
            then ${change.groupedUnder ?? null}::uuid else grouped_under end) is not null then null
          when ${change.decision !== undefined} then ${change.decision ?? null}
          else decision end
      where id = ${cardId}::uuid and retro_id = ${retroId}::uuid`;
    return res.count > 0;
  }

  async deleteCard(retroId: string, cardId: string) {
    if (!UUID.test(cardId)) return false;
    const res = await this.sql`
      delete from retro_cards where id = ${cardId}::uuid and retro_id = ${retroId}::uuid`;
    return res.count > 0;
  }

  async votes(retroId: string) {
    const rows = await this.sql<{ card_id: string; user_id: string; votes: number }[]>`
      select v.card_id, v.user_id, v.votes from retro_votes v
      join retro_cards c on c.id = v.card_id where c.retro_id = ${retroId}::uuid`;
    return rows.map((r) => ({ cardId: r.card_id, userId: Number(r.user_id), votes: r.votes }));
  }

  async vote(retroId: string, cardId: string, userId: number, votes: number, max: number) {
    return this.sql.begin(async (tx) => {
      // One vote change per person and retro at a time.
      await tx`select pg_advisory_xact_lock(hashtext(${`retro-vote:${retroId}:${userId}`}))`;
      const [row] = await tx<{ total: string | null }[]>`
        select sum(v.votes) as total from retro_votes v join retro_cards c on c.id = v.card_id
        where c.retro_id = ${retroId}::uuid and v.user_id = ${userId}
          and v.card_id <> ${cardId}::uuid`;
      if (Number(row?.total ?? 0) + votes > max) return false;
      if (votes <= 0) {
        await tx`delete from retro_votes where card_id = ${cardId}::uuid and user_id = ${userId}`;
      } else {
        await tx`
          insert into retro_votes (card_id, user_id, votes)
          values (${cardId}::uuid, ${userId}, ${votes})
          on conflict (card_id, user_id) do update set votes = excluded.votes`;
      }
      return true;
    });
  }

  async moveVotes(_retroId: string, from: string, to: string, cap: number) {
    await this.sql.begin(async (tx) => {
      await tx`
        insert into retro_votes (card_id, user_id, votes)
        select ${to}::uuid, user_id, least(votes, ${cap}) from retro_votes
        where card_id = ${from}::uuid
        on conflict (card_id, user_id) do update
        set votes = least(retro_votes.votes + excluded.votes, ${cap})`;
      await tx`delete from retro_votes where card_id = ${from}::uuid`;
    });
  }

  async actions(retroId: string) {
    const rows = await this.sql<
      {
        id: string;
        text: string;
        owner: string | null;
        card_id: string | null;
        due_date: string | null;
        status: "proposed" | "approving" | "approved";
        issue_ref: string | null;
        issue_url: string | null;
        issue_project_id: string | null;
        issue_iid: number | null;
        review: "done" | "forward" | "dropped" | null;
        decided: "agree" | "disagree" | null;
        carried_from: string | null;
      }[]
    >`
      select id, text, owner, card_id, due_date::text as due_date, status, issue_ref, issue_url, issue_project_id, issue_iid, review, decided, carried_from
      from retro_actions where retro_id = ${retroId}::uuid order by created_at`;
    return rows.map((r) => ({
      id: r.id,
      text: r.text,
      owner: r.owner,
      cardId: r.card_id,
      dueDate: r.due_date,
      status: r.status,
      issue:
        r.issue_ref && r.issue_url && r.issue_project_id && r.issue_iid
          ? {
              ref: r.issue_ref,
              url: r.issue_url,
              projectId: Number(r.issue_project_id),
              iid: r.issue_iid,
            }
          : null,
      review: r.review,
      decided: r.decided,
      carriedFrom: r.carried_from,
    }));
  }

  async addAction(retroId: string, a: Omit<ActionRow, "id" | "status" | "issue">, by: number) {
    const [row] = await this.sql<{ id: string }[]>`
      insert into retro_actions (retro_id, text, owner, card_id, due_date, carried_from, created_by)
      values (${retroId}::uuid, ${a.text}, ${a.owner}, ${a.cardId}::uuid, ${a.dueDate ?? null}::date,
        ${a.carriedFrom ?? null}::uuid, ${by}) returning id`;
    return { ...a, id: (row as { id: string }).id, status: "proposed" as const, issue: null };
  }

  async addCardAction(
    retroId: string,
    a: Omit<ActionRow, "id" | "status" | "issue"> & { cardId: string },
    by: number,
  ) {
    if (!UUID.test(a.cardId)) return null;
    const id = await this.sql.begin(async (tx) => {
      // One at a time per card, so the check and the insert can't interleave.
      await tx`select pg_advisory_xact_lock(hashtext(${a.cardId}))`;
      const [row] = await tx<{ id: string }[]>`
        insert into retro_actions (retro_id, text, owner, card_id, due_date, created_by)
        select ${retroId}::uuid, ${a.text}, ${a.owner}, ${a.cardId}::uuid,
          ${a.dueDate ?? null}::date, ${by}
        where not exists (
          select 1 from retro_actions where retro_id = ${retroId}::uuid and card_id = ${a.cardId}::uuid)
        returning id`;
      return row?.id ?? null;
    });
    return id ? { ...a, id, status: "proposed" as const, issue: null } : null;
  }

  async carryAction(
    retroId: string,
    a: Pick<ActionRow, "text" | "owner" | "dueDate" | "issue"> & { carriedFrom: string },
    by: number,
  ) {
    const i = a.issue;
    const [row] = await this.sql<{ id: string }[]>`
      insert into retro_actions (retro_id, text, owner, due_date, carried_from, status,
        issue_ref, issue_url, issue_project_id, issue_iid, created_by)
      values (${retroId}::uuid, ${a.text}, ${a.owner}, ${a.dueDate ?? null}::date,
        ${a.carriedFrom}::uuid, ${i ? "approved" : "proposed"}, ${i?.ref ?? null},
        ${i?.url ?? null}, ${i?.projectId ?? null}, ${i?.iid ?? null}, ${by})
      on conflict (retro_id, carried_from) where carried_from is not null do nothing
      returning id`;
    if (!row) return null;
    return {
      ...a,
      id: row.id,
      cardId: null,
      status: i ? ("approved" as const) : ("proposed" as const),
      review: null,
    };
  }

  async removeCarried(retroId: string, carriedFrom: string) {
    if (!UUID.test(carriedFrom)) return false;
    const res = await this.sql`
      delete from retro_actions where retro_id = ${retroId}::uuid
        and carried_from = ${carriedFrom}::uuid`;
    return res.count > 0;
  }

  async actionCards(retroId: string) {
    const rows = await this.sql<
      { id: string; column_name: RetroColumn; text: string; author_id: string | null }[]
    >`
      with recursive back as (
        select id, card_id, carried_from, 0 as steps
        from retro_actions where retro_id = ${retroId}::uuid
        union all
        select b.id, a.card_id, a.carried_from, b.steps + 1
        from back b join retro_actions a on a.id = b.carried_from
        where b.card_id is null and b.steps < ${MOST_CARRIED}
      )
      select b.id, c.column_name, c.text,
        case when c.named and not r.hide_authors then c.author_id end as author_id
      from back b
        join retro_cards c on c.id = b.card_id
        join retros r on r.id = c.retro_id
      where not (r.phase in ('last_actions', 'write') and r.cards_while_writing = 'hidden')`;
    return new Map(
      rows.map((r) => [
        r.id,
        {
          column: r.column_name,
          text: r.text,
          authorId: r.author_id === null ? null : Number(r.author_id),
        },
      ]),
    );
  }

  async answers(retroId: string) {
    const rows = await this.sql<
      { action_id: string; gitlab_user_id: string; answer: ActionAnswer; note: string }[]
    >`
      select x.action_id, x.gitlab_user_id, x.answer, x.note
      from retro_action_answers x join retro_actions a on a.id = x.action_id
      where a.retro_id = ${retroId}::uuid
      order by x.answered_at, x.gitlab_user_id`;
    return rows.map((r) => ({
      actionId: r.action_id,
      userId: Number(r.gitlab_user_id),
      answer: r.answer,
      note: r.note,
    }));
  }

  async answerAction(
    actionId: string,
    userId: number,
    answer: { answer: ActionAnswer; note: string } | null,
  ) {
    if (!UUID.test(actionId)) return;
    if (!answer) {
      await this.sql`
        delete from retro_action_answers
        where action_id = ${actionId}::uuid and gitlab_user_id = ${userId}`;
      return;
    }
    await this.sql`
      insert into retro_action_answers (action_id, gitlab_user_id, answer, note)
      values (${actionId}::uuid, ${userId}, ${answer.answer}, ${answer.note})
      on conflict (action_id, gitlab_user_id)
      do update set answer = excluded.answer, note = excluded.note`;
  }

  async reviewAction(
    retroId: string,
    actionId: string,
    review: NonNullable<ActionRow["review"]> | null,
    decided: "agree" | "disagree" | null = null,
  ) {
    if (!UUID.test(actionId)) return false;
    const res = await this.sql`
      update retro_actions set review = ${review}, decided = ${decided}
      where id = ${actionId}::uuid and retro_id = ${retroId}::uuid and status = 'approved'`;
    return res.count > 0;
  }

  async claimAction(retroId: string, actionId: string) {
    if (!UUID.test(actionId)) return false;
    const res = await this.sql`
      update retro_actions set status = 'approving'
      where id = ${actionId}::uuid and retro_id = ${retroId}::uuid and status = 'proposed'`;
    return res.count > 0;
  }

  async releaseAction(retroId: string, actionId: string) {
    if (!UUID.test(actionId)) return;
    await this.sql`
      update retro_actions set status = 'proposed'
      where id = ${actionId}::uuid and retro_id = ${retroId}::uuid and status = 'approving'`;
  }

  async approveAction(retroId: string, actionId: string, issue: ActionRow["issue"]) {
    if (!UUID.test(actionId)) return false;
    const res = await this.sql`
      update retro_actions set status = 'approved', issue_ref = ${issue?.ref ?? null},
        issue_url = ${issue?.url ?? null}, issue_project_id = ${issue?.projectId ?? null},
        issue_iid = ${issue?.iid ?? null}
      where id = ${actionId}::uuid and retro_id = ${retroId}::uuid and status = 'approving'`;
    return res.count > 0;
  }

  async updateAction(
    retroId: string,
    actionId: string,
    change: Partial<Pick<ActionRow, "text" | "owner" | "dueDate">>,
  ) {
    if (!UUID.test(actionId)) return false;
    const res = await this.sql`
      update retro_actions set
        text = coalesce(${change.text ?? null}, text),
        owner = case when ${change.owner !== undefined} then ${change.owner ?? null} else owner end,
        due_date = case when ${change.dueDate !== undefined}
          then ${change.dueDate ?? null}::date else due_date end
      where id = ${actionId}::uuid and retro_id = ${retroId}::uuid and status = 'proposed'`;
    return res.count > 0;
  }

  async deleteAction(retroId: string, actionId: string) {
    if (!UUID.test(actionId)) return false;
    const res = await this.sql`
      delete from retro_actions where id = ${actionId}::uuid and retro_id = ${retroId}::uuid
        and status = 'proposed'`;
    return res.count > 0;
  }
}

/** In-memory store for tests and for running without a database. */
export class MemoryRetroStore implements RetroStore {
  readonly #retros = new Map<string, RetroRow>();
  readonly #cards = new Map<string, CardRow & { retroId: string }>();
  readonly #votes = new Map<string, VoteRow>();
  readonly #actions = new Map<string, ActionRow & { retroId: string }>();
  readonly #answers = new Map<string, AnswerRow>();
  #clock = 0;

  async open(
    groupId: number,
    milestone: { id: string; title: string; dueDate: string | null },
    _by = 0,
    hideAuthors = false,
    voting: RetroVoting = "dots",
    order: RetroOrder = "last_actions_first",
    cardsWhileWriting: "hidden" | "shown" = "hidden",
    steps: RetroSteps = "free",
  ) {
    const found = [...this.#retros.values()].find(
      (r) => r.groupId === groupId && r.milestoneId === milestone.id,
    );
    if (found) return { ...found };
    const r: RetroRow = {
      id: crypto.randomUUID(),
      groupId,
      milestoneId: milestone.id,
      milestoneTitle: milestone.title,
      milestoneDue: milestone.dueDate,
      phase: retroPhases(order, voting)[0] as RetroPhase,
      timerEndsAt: null,
      timerPausedLeft: null,
      timerTotal: null,
      hideAuthors,
      voting,
      order,
      cardsWhileWriting,
      steps,
      version: 1,
      // Strictly increasing, so "previous" is well defined even within one millisecond.
      createdAt: new Date(Date.UTC(2026, 0, 1) + ++this.#clock * 1000).toISOString(),
    };
    this.#retros.set(r.id, r);
    return { ...r };
  }
  async get(id: string) {
    const r = this.#retros.get(id);
    return r ? { ...r } : null;
  }
  async list(groupId: number) {
    return [...this.#retros.values()]
      .filter((r) => r.groupId === groupId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => ({ ...r }));
  }
  async previous(groupId: number, before: RetroRow) {
    const all = await this.list(groupId);
    const due = before.milestoneDue;
    if (due) {
      return (
        all
          .filter((r) => r.milestoneDue && r.milestoneDue < due)
          .sort((a, b) => (b.milestoneDue ?? "").localeCompare(a.milestoneDue ?? ""))[0] ?? null
      );
    }
    return all.find((r) => r.createdAt < before.createdAt) ?? null;
  }
  async update(id: string, change: RetroUpdate) {
    const r = this.#retros.get(id);
    if (!r) throw new Error("No such retro");
    if (change.phase) r.phase = change.phase;
    if (change.timerEndsAt !== undefined) r.timerEndsAt = change.timerEndsAt;
    if (change.timerPausedLeft !== undefined) r.timerPausedLeft = change.timerPausedLeft;
    if (change.timerTotal !== undefined) r.timerTotal = change.timerTotal;
    if (change.hideAuthors !== undefined) r.hideAuthors = change.hideAuthors;
    if (change.cardsWhileWriting !== undefined) r.cardsWhileWriting = change.cardsWhileWriting;
    r.version++;
    return { ...r };
  }
  async updateIf(id: string, version: number, change: RetroUpdate) {
    const r = this.#retros.get(id);
    if (!r || r.version !== version) return null;
    return this.update(id, change);
  }
  async touch(id: string) {
    return this.update(id, {});
  }
  async cards(retroId: string) {
    return [...this.#cards.values()]
      .filter((c) => c.retroId === retroId)
      .map(({ retroId: _, ...c }) => ({ ...c }));
  }
  async addCard(retroId: string, c: Omit<CardRow, "id" | "groupedUnder">) {
    const card = { ...c, id: crypto.randomUUID(), groupedUnder: null };
    this.#cards.set(card.id, { ...card, retroId });
    return { ...card };
  }
  async updateCard(
    retroId: string,
    cardId: string,
    change: Partial<Pick<CardRow, "text" | "groupedUnder" | "decision">>,
  ) {
    const c = this.#cards.get(cardId);
    if (!c || c.retroId !== retroId) return false;
    if (change.text !== undefined) c.text = change.text;
    if (change.groupedUnder !== undefined) c.groupedUnder = change.groupedUnder;
    if (change.decision !== undefined) c.decision = change.decision;
    if (c.groupedUnder) c.decision = null;
    return true;
  }
  async deleteCard(retroId: string, cardId: string) {
    const c = this.#cards.get(cardId);
    if (!c || c.retroId !== retroId) return false;
    this.#cards.delete(cardId);
    for (const other of this.#cards.values())
      if (other.groupedUnder === cardId) other.groupedUnder = null;
    for (const key of [...this.#votes.keys()])
      if (key.startsWith(`${cardId}:`)) this.#votes.delete(key);
    return true;
  }
  async votes(retroId: string) {
    return [...this.#votes.values()].filter((v) => this.#cards.get(v.cardId)?.retroId === retroId);
  }
  // No awaits inside: each runs to completion, so check and write can't interleave.
  async vote(retroId: string, cardId: string, userId: number, votes: number, max: number) {
    const others = [...this.#votes.values()]
      .filter(
        (v) =>
          v.userId === userId &&
          v.cardId !== cardId &&
          this.#cards.get(v.cardId)?.retroId === retroId,
      )
      .reduce((t, v) => t + v.votes, 0);
    if (others + votes > max) return false;
    const key = `${cardId}:${userId}`;
    if (votes <= 0) this.#votes.delete(key);
    else this.#votes.set(key, { cardId, userId, votes });
    return true;
  }
  async moveVotes(_retroId: string, from: string, to: string, cap: number) {
    for (const [key, v] of [...this.#votes]) {
      if (v.cardId !== from) continue;
      const target = `${to}:${v.userId}`;
      const now = this.#votes.get(target)?.votes ?? 0;
      this.#votes.set(target, {
        cardId: to,
        userId: v.userId,
        votes: Math.min(cap, now + v.votes),
      });
      this.#votes.delete(key);
    }
  }
  async actions(retroId: string) {
    return [...this.#actions.values()]
      .filter((a) => a.retroId === retroId)
      .map(({ retroId: _, ...a }) => ({ ...a }));
  }
  async addAction(retroId: string, a: Omit<ActionRow, "id" | "status" | "issue">) {
    const action = { ...a, id: crypto.randomUUID(), status: "proposed" as const, issue: null };
    this.#actions.set(action.id, { ...action, retroId });
    return { ...action };
  }
  async addCardAction(retroId: string, a: Omit<ActionRow, "id" | "status" | "issue">) {
    for (const x of this.#actions.values()) {
      if (x.retroId === retroId && x.cardId === a.cardId) return null;
    }
    return this.addAction(retroId, a);
  }
  async claimAction(retroId: string, actionId: string) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "proposed") return false;
    a.status = "approving";
    return true;
  }
  async releaseAction(retroId: string, actionId: string) {
    const a = this.#actions.get(actionId);
    if (a && a.retroId === retroId && a.status === "approving") a.status = "proposed";
  }
  async approveAction(retroId: string, actionId: string, issue: ActionRow["issue"]) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "approving") return false;
    Object.assign(a, { status: "approved", issue });
    return true;
  }
  async carryAction(
    retroId: string,
    a: Pick<ActionRow, "text" | "owner" | "dueDate" | "issue"> & { carriedFrom: string },
  ) {
    const there = [...this.#actions.values()].some(
      (x) => x.retroId === retroId && x.carriedFrom === a.carriedFrom,
    );
    if (there) return null;
    const action: ActionRow = {
      ...a,
      id: crypto.randomUUID(),
      cardId: null,
      status: a.issue ? "approved" : "proposed",
      review: null,
    };
    this.#actions.set(action.id, { ...action, retroId });
    return { ...action };
  }
  async removeCarried(retroId: string, carriedFrom: string) {
    const copy = [...this.#actions.values()].find(
      (x) => x.retroId === retroId && x.carriedFrom === carriedFrom,
    );
    return copy ? this.#actions.delete(copy.id) : false;
  }
  async actionCards(retroId: string) {
    const out = new Map<string, ActionCardRow>();
    for (const a of this.#actions.values()) {
      if (a.retroId !== retroId) continue;
      let from: (ActionRow & { retroId: string }) | undefined = a;
      for (let i = 0; from && !from.cardId && i < MOST_CARRIED; i++)
        from = from.carriedFrom ? this.#actions.get(from.carriedFrom) : undefined;
      const card = from?.cardId ? this.#cards.get(from.cardId) : undefined;
      const retro = card && this.#retros.get(card.retroId);
      const hidden =
        (retro?.phase === "last_actions" || retro?.phase === "write") &&
        retro.cardsWhileWriting === "hidden";
      if (!card || hidden) continue;
      const shown = card.named && !retro?.hideAuthors;
      out.set(a.id, {
        column: card.column,
        text: card.text,
        authorId: shown ? card.authorId : null,
      });
    }
    return out;
  }
  async answers(retroId: string) {
    return [...this.#answers.values()].filter(
      (x) => this.#actions.get(x.actionId)?.retroId === retroId,
    );
  }
  async answerAction(
    actionId: string,
    userId: number,
    answer: { answer: ActionAnswer; note: string } | null,
  ) {
    const key = `${actionId}:${userId}`;
    if (answer) this.#answers.set(key, { actionId, userId, ...answer });
    else this.#answers.delete(key);
  }
  async reviewAction(
    retroId: string,
    actionId: string,
    review: NonNullable<ActionRow["review"]> | null,
    decided: "agree" | "disagree" | null = null,
  ) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "approved") return false;
    a.review = review;
    a.decided = decided;
    return true;
  }
  async updateAction(
    retroId: string,
    actionId: string,
    change: Partial<Pick<ActionRow, "text" | "owner" | "dueDate">>,
  ) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "proposed") return false;
    if (change.text !== undefined) a.text = change.text;
    if (change.owner !== undefined) a.owner = change.owner;
    if (change.dueDate !== undefined) a.dueDate = change.dueDate;
    return true;
  }
  async deleteAction(retroId: string, actionId: string) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "proposed") return false;
    return this.#actions.delete(actionId);
  }
}
