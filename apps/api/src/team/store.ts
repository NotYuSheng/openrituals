import type { TimeOff, WorkingPattern } from "@openrituals/shared";
import type { Sql } from "postgres";

/** Time off as validated input (defaults applied), plus who added it. */
export type TimeOffRecord = Omit<TimeOff, "id" | "updatedAt">;

/** Where working patterns and time off are kept. */
export interface AvailabilityStore {
  /** Saved patterns for these people; anyone missing uses the default. */
  patterns(userIds: number[]): Promise<Map<number, WorkingPattern>>;
  setPattern(userId: number, days: WorkingPattern, by: number): Promise<void>;
  /** Entries for these people overlapping from–to (inclusive), by start date. */
  timeOff(userIds: number[], from: string, to: string): Promise<TimeOff[]>;
  getTimeOff(id: string): Promise<TimeOff | null>;
  createTimeOff(t: TimeOffRecord): Promise<TimeOff>;
  /** Changes an entry; createdBy is kept. Null when it no longer exists. */
  updateTimeOff(id: string, t: Omit<TimeOffRecord, "createdBy">): Promise<TimeOff | null>;
  deleteTimeOff(id: string): Promise<boolean>;
}

interface TimeOffRow {
  id: string;
  gitlab_user_id: string;
  kind: TimeOff["kind"];
  start_date: string;
  end_date: string;
  portion: TimeOff["portion"];
  reachable: boolean;
  note: string;
  created_by: string;
  updated_at: Date;
}

const fromRow = (r: TimeOffRow): TimeOff => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  kind: r.kind,
  startDate: r.start_date,
  endDate: r.end_date,
  portion: r.portion,
  reachable: r.reachable,
  note: r.note,
  createdBy: Number(r.created_by),
  updatedAt: r.updated_at.toISOString(),
});

/** UUID shape: anything else can't exist, and Postgres would reject it with an error. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Dates come back as text so no time zone conversion can shift them by a day.
const COLUMNS = `id, gitlab_user_id, kind, start_date::text as start_date,
  end_date::text as end_date, portion, reachable, note, created_by, updated_at`;

export class PgAvailabilityStore implements AvailabilityStore {
  constructor(private readonly sql: Sql) {}

  async patterns(userIds: number[]) {
    if (!userIds.length) return new Map<number, WorkingPattern>();
    const rows = await this.sql<{ gitlab_user_id: string; days: number[] }[]>`
      select gitlab_user_id, days from working_patterns
      where gitlab_user_id = any(${userIds}::bigint[])`;
    return new Map(rows.map((r) => [Number(r.gitlab_user_id), r.days as WorkingPattern]));
  }

  async setPattern(userId: number, days: WorkingPattern, by: number) {
    await this.sql`
      insert into working_patterns (gitlab_user_id, days, updated_by)
      values (${userId}, ${days}::real[], ${by})
      on conflict (gitlab_user_id)
      do update set days = excluded.days, updated_by = excluded.updated_by, updated_at = now()`;
  }

  async timeOff(userIds: number[], from: string, to: string) {
    if (!userIds.length) return [];
    const rows = await this.sql<TimeOffRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from time_off
      where gitlab_user_id = any(${userIds}::bigint[])
        and start_date <= ${to}::date and end_date >= ${from}::date
      order by start_date, created_at`;
    return rows.map(fromRow);
  }

  async getTimeOff(id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TimeOffRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from time_off where id = ${id}::uuid`;
    return row ? fromRow(row) : null;
  }

  async createTimeOff(t: TimeOffRecord) {
    const [row] = await this.sql<TimeOffRow[]>`
      insert into time_off (gitlab_user_id, kind, start_date, end_date, portion, reachable,
        note, created_by)
      values (${t.gitlabUserId}, ${t.kind}, ${t.startDate}::date, ${t.endDate}::date,
        ${t.portion}, ${t.reachable}, ${t.note}, ${t.createdBy})
      returning ${this.sql.unsafe(COLUMNS)}`;
    return fromRow(row as TimeOffRow);
  }

  async updateTimeOff(id: string, t: Omit<TimeOffRecord, "createdBy">) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TimeOffRow[]>`
      update time_off set gitlab_user_id = ${t.gitlabUserId}, kind = ${t.kind},
        start_date = ${t.startDate}::date, end_date = ${t.endDate}::date,
        portion = ${t.portion}, reachable = ${t.reachable}, note = ${t.note},
        updated_at = now()
      where id = ${id}::uuid
      returning ${this.sql.unsafe(COLUMNS)}`;
    return row ? fromRow(row) : null;
  }

  async deleteTimeOff(id: string) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`delete from time_off where id = ${id}::uuid`;
    return res.count > 0;
  }
}

/** In-memory store for tests and for running without a database. */
export class MemoryAvailabilityStore implements AvailabilityStore {
  readonly #patterns = new Map<number, WorkingPattern>();
  readonly #timeOff = new Map<string, TimeOff>();

  async patterns(userIds: number[]) {
    const out = new Map<number, WorkingPattern>();
    for (const id of userIds) {
      const p = this.#patterns.get(id);
      if (p) out.set(id, [...p]);
    }
    return out;
  }
  async setPattern(userId: number, days: WorkingPattern) {
    this.#patterns.set(userId, [...days]);
  }
  async timeOff(userIds: number[], from: string, to: string) {
    const ids = new Set(userIds);
    return [...this.#timeOff.values()]
      .filter((t) => ids.has(t.gitlabUserId) && t.startDate <= to && t.endDate >= from)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map((t) => ({ ...t }));
  }
  async getTimeOff(id: string) {
    const t = this.#timeOff.get(id);
    return t ? { ...t } : null;
  }
  async createTimeOff(t: TimeOffRecord) {
    const row: TimeOff = { ...t, id: crypto.randomUUID(), updatedAt: new Date().toISOString() };
    this.#timeOff.set(row.id, row);
    return { ...row };
  }
  async updateTimeOff(id: string, t: Omit<TimeOffRecord, "createdBy">) {
    const existing = this.#timeOff.get(id);
    if (!existing) return null;
    const row: TimeOff = { ...existing, ...t, updatedAt: new Date().toISOString() };
    this.#timeOff.set(id, row);
    return { ...row };
  }
  async deleteTimeOff(id: string) {
    return this.#timeOff.delete(id);
  }
}
