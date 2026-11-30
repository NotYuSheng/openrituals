import type { RetroColumn, RetroPhase } from "@openrituals/shared";
import type { Sql } from "postgres";

export interface RetroRow {
  id: string;
  groupId: number;
  milestoneId: string;
  milestoneTitle: string;
  phase: RetroPhase;
  timerEndsAt: string | null;
  version: number;
  createdAt: string;
}

export interface CardRow {
  id: string;
  column: RetroColumn;
  text: string;
  authorId: number;
  fact: boolean;
  groupedUnder: string | null;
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
  status: "proposed" | "approved";
  issue: { ref: string; url: string; projectId: number; iid: number } | null;
}

/** Where retros live. Every change bumps the retro's version, which events carry. */
export interface RetroStore {
  /** The team's retro for a milestone, made if there isn't one yet. */
  open(groupId: number, milestone: { id: string; title: string }, by: number): Promise<RetroRow>;
  get(id: string): Promise<RetroRow | null>;
  list(groupId: number): Promise<RetroRow[]>;
  /** The team's retro before this one. */
  previous(groupId: number, before: RetroRow): Promise<RetroRow | null>;
  update(
    id: string,
    change: { phase?: RetroPhase; timerEndsAt?: string | null },
  ): Promise<RetroRow>;
  /** Bumps the version after a change to cards, votes or actions. */
  touch(id: string): Promise<RetroRow>;
  cards(retroId: string): Promise<CardRow[]>;
  addCard(retroId: string, c: Omit<CardRow, "id" | "groupedUnder">): Promise<CardRow>;
  updateCard(
    retroId: string,
    cardId: string,
    change: Partial<Pick<CardRow, "text" | "groupedUnder">>,
  ): Promise<boolean>;
  deleteCard(retroId: string, cardId: string): Promise<boolean>;
  votes(retroId: string): Promise<VoteRow[]>;
  /** Sets someone's votes on a card (0 removes them). */
  setVotes(cardId: string, userId: number, votes: number): Promise<void>;
  actions(retroId: string): Promise<ActionRow[]>;
  addAction(
    retroId: string,
    a: Omit<ActionRow, "id" | "status" | "issue">,
    by: number,
  ): Promise<ActionRow>;
  approveAction(
    retroId: string,
    actionId: string,
    issue: NonNullable<ActionRow["issue"]>,
  ): Promise<boolean>;
  deleteAction(retroId: string, actionId: string): Promise<boolean>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface RetroDbRow {
  id: string;
  group_id: string;
  milestone_id: string;
  milestone_title: string;
  phase: RetroPhase;
  timer_ends_at: Date | null;
  version: number;
  created_at: Date;
}

const fromRetro = (r: RetroDbRow): RetroRow => ({
  id: r.id,
  groupId: Number(r.group_id),
  milestoneId: r.milestone_id,
  milestoneTitle: r.milestone_title,
  phase: r.phase,
  timerEndsAt: r.timer_ends_at?.toISOString() ?? null,
  version: r.version,
  createdAt: r.created_at.toISOString(),
});

const RETRO = `id, group_id, milestone_id, milestone_title, phase, timer_ends_at, version, created_at`;

export class PgRetroStore implements RetroStore {
  constructor(private readonly sql: Sql) {}

  async open(groupId: number, milestone: { id: string; title: string }, by: number) {
    const [row] = await this.sql<RetroDbRow[]>`
      insert into retros (group_id, milestone_id, milestone_title, created_by)
      values (${groupId}, ${milestone.id}, ${milestone.title}, ${by})
      on conflict (group_id, milestone_id) do update set milestone_title = excluded.milestone_title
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
    const [row] = await this.sql<RetroDbRow[]>`
      select ${this.sql.unsafe(RETRO)} from retros
      where group_id = ${groupId} and created_at < ${before.createdAt}::timestamptz
      order by created_at desc limit 1`;
    return row ? fromRetro(row) : null;
  }

  async update(id: string, change: { phase?: RetroPhase; timerEndsAt?: string | null }) {
    const [row] = await this.sql<RetroDbRow[]>`
      update retros set
        phase = coalesce(${change.phase ?? null}, phase),
        timer_ends_at = case when ${change.timerEndsAt !== undefined}
          then ${change.timerEndsAt ?? null}::timestamptz else timer_ends_at end,
        version = version + 1
      where id = ${id}::uuid
      returning ${this.sql.unsafe(RETRO)}`;
    return fromRetro(row as RetroDbRow);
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
        grouped_under: string | null;
      }[]
    >`
      select id, column_name, text, author_id, fact, grouped_under from retro_cards
      where retro_id = ${retroId}::uuid order by created_at`;
    return rows.map((r) => ({
      id: r.id,
      column: r.column_name,
      text: r.text,
      authorId: Number(r.author_id),
      fact: r.fact,
      groupedUnder: r.grouped_under,
    }));
  }

  async addCard(retroId: string, c: Omit<CardRow, "id" | "groupedUnder">) {
    const [row] = await this.sql<{ id: string }[]>`
      insert into retro_cards (retro_id, column_name, text, author_id, fact)
      values (${retroId}::uuid, ${c.column}, ${c.text}, ${c.authorId}, ${c.fact})
      returning id`;
    return { ...c, id: (row as { id: string }).id, groupedUnder: null };
  }

  async updateCard(
    retroId: string,
    cardId: string,
    change: Partial<Pick<CardRow, "text" | "groupedUnder">>,
  ) {
    if (!UUID.test(cardId)) return false;
    const res = await this.sql`
      update retro_cards set
        text = coalesce(${change.text ?? null}, text),
        grouped_under = case when ${change.groupedUnder !== undefined}
          then ${change.groupedUnder ?? null}::uuid else grouped_under end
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

  async setVotes(cardId: string, userId: number, votes: number) {
    if (votes <= 0) {
      await this
        .sql`delete from retro_votes where card_id = ${cardId}::uuid and user_id = ${userId}`;
      return;
    }
    await this.sql`
      insert into retro_votes (card_id, user_id, votes) values (${cardId}::uuid, ${userId}, ${votes})
      on conflict (card_id, user_id) do update set votes = excluded.votes`;
  }

  async actions(retroId: string) {
    const rows = await this.sql<
      {
        id: string;
        text: string;
        owner: string | null;
        card_id: string | null;
        status: "proposed" | "approved";
        issue_ref: string | null;
        issue_url: string | null;
        issue_project_id: string | null;
        issue_iid: number | null;
      }[]
    >`
      select id, text, owner, card_id, status, issue_ref, issue_url, issue_project_id, issue_iid
      from retro_actions where retro_id = ${retroId}::uuid order by created_at`;
    return rows.map((r) => ({
      id: r.id,
      text: r.text,
      owner: r.owner,
      cardId: r.card_id,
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
    }));
  }

  async addAction(retroId: string, a: Omit<ActionRow, "id" | "status" | "issue">, by: number) {
    const [row] = await this.sql<{ id: string }[]>`
      insert into retro_actions (retro_id, text, owner, card_id, created_by)
      values (${retroId}::uuid, ${a.text}, ${a.owner}, ${a.cardId}::uuid, ${by}) returning id`;
    return { ...a, id: (row as { id: string }).id, status: "proposed" as const, issue: null };
  }

  async approveAction(retroId: string, actionId: string, issue: NonNullable<ActionRow["issue"]>) {
    if (!UUID.test(actionId)) return false;
    const res = await this.sql`
      update retro_actions set status = 'approved', issue_ref = ${issue.ref},
        issue_url = ${issue.url}, issue_project_id = ${issue.projectId}, issue_iid = ${issue.iid}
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
  #clock = 0;

  async open(groupId: number, milestone: { id: string; title: string }) {
    const found = [...this.#retros.values()].find(
      (r) => r.groupId === groupId && r.milestoneId === milestone.id,
    );
    if (found) return { ...found };
    const r: RetroRow = {
      id: crypto.randomUUID(),
      groupId,
      milestoneId: milestone.id,
      milestoneTitle: milestone.title,
      phase: "last_actions",
      timerEndsAt: null,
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
    return (await this.list(groupId)).find((r) => r.createdAt < before.createdAt) ?? null;
  }
  async update(id: string, change: { phase?: RetroPhase; timerEndsAt?: string | null }) {
    const r = this.#retros.get(id);
    if (!r) throw new Error("No such retro");
    if (change.phase) r.phase = change.phase;
    if (change.timerEndsAt !== undefined) r.timerEndsAt = change.timerEndsAt;
    r.version++;
    return { ...r };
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
    change: Partial<Pick<CardRow, "text" | "groupedUnder">>,
  ) {
    const c = this.#cards.get(cardId);
    if (!c || c.retroId !== retroId) return false;
    if (change.text !== undefined) c.text = change.text;
    if (change.groupedUnder !== undefined) c.groupedUnder = change.groupedUnder;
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
  async setVotes(cardId: string, userId: number, votes: number) {
    const key = `${cardId}:${userId}`;
    if (votes <= 0) this.#votes.delete(key);
    else this.#votes.set(key, { cardId, userId, votes });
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
  async approveAction(retroId: string, actionId: string, issue: NonNullable<ActionRow["issue"]>) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "proposed") return false;
    Object.assign(a, { status: "approved", issue });
    return true;
  }
  async deleteAction(retroId: string, actionId: string) {
    const a = this.#actions.get(actionId);
    if (!a || a.retroId !== retroId || a.status !== "proposed") return false;
    return this.#actions.delete(actionId);
  }
}
