import type { Holiday, HolidayCalendar, TimeOff, WorkingPattern } from "@openrituals/shared";
import type { Sql } from "postgres";

/** Time off as validated input (defaults applied), plus who added it. */
export type TimeOffRecord = Omit<TimeOff, "id" | "updatedAt">;

/**
 * Where working patterns and time off are kept. Every call names a scope (the top-level
 * group's lowercase path); data in one scope is invisible from another.
 */
export interface AvailabilityStore {
  /**
   * The scope to store a team's availability under, given its top-level group's lowercase path
   * and GitLab ID (null when the viewer can't see it). Follows renames; see resolveScope.
   */
  resolveScope(path: string, topGroupId: number | null): Promise<string>;
  /** Saved patterns for these people; anyone missing uses the default. */
  patterns(scope: string, userIds: number[]): Promise<Map<number, WorkingPattern>>;
  setPattern(scope: string, userId: number, days: WorkingPattern, by: number): Promise<void>;
  /** Entries for these people overlapping from–to (inclusive), by start date. */
  timeOff(scope: string, userIds: number[], from: string, to: string): Promise<TimeOff[]>;
  getTimeOff(scope: string, id: string): Promise<TimeOff | null>;
  createTimeOff(scope: string, t: TimeOffRecord): Promise<TimeOff>;
  /** Changes an entry; createdBy is kept. Null when it no longer exists. */
  updateTimeOff(
    scope: string,
    id: string,
    t: Omit<TimeOffRecord, "createdBy">,
  ): Promise<TimeOff | null>;
  deleteTimeOff(scope: string, id: string): Promise<boolean>;

  /**
   * Holidays from–to (inclusive) in calendars of these groups (lowercase paths). `own` is the
   * group being viewed: a calendar at its path owned by another group ID is left out (it
   * belonged to a group that was renamed away, and this is a new group at the old path).
   */
  holidays(groupPaths: string[], own: OwnGroup, from: string, to: string): Promise<Holiday[]>;
  calendars(groupPaths: string[], own: OwnGroup): Promise<StoredCalendar[]>;
  /** Points a group's calendars at its current path, after a rename. */
  relinkCalendars(own: OwnGroup): Promise<void>;
  getCalendar(id: string): Promise<StoredCalendar | null>;
  createCalendar(
    c: { groupId: number; groupPath: string; name: string; url: string | null; importedBy: number },
    holidays: HolidayRecord[],
  ): Promise<StoredCalendar>;
  /** Swaps in a fresh import; null when the calendar no longer exists. */
  replaceHolidays(
    id: string,
    holidays: HolidayRecord[],
    importedBy: number,
  ): Promise<StoredCalendar | null>;
  deleteCalendar(id: string): Promise<boolean>;
}

/** Scope bookkeeping that resolveScope needs; run in one transaction. */
export interface ScopeOps {
  find(by: { scope: string } | { groupId: number }): Promise<ScopeRow | null>;
  /** Records the scope; sets its group ID only if it has none yet. */
  claim(scope: string, groupId: number | null): Promise<void>;
  /** Moves a scope and all its data to a new name that isn't in use. */
  rename(from: string, to: string): Promise<void>;
  /** Moves a scope's data into another; where both have a pattern, the newer one wins. */
  merge(from: string, into: string): Promise<void>;
}

export interface ScopeRow {
  scope: string;
  groupId: number | null;
}

/**
 * Keeps a scope with its top-level group (#55). Scopes are named by path, so data needs no
 * rewriting day to day, but each is tied to the group's ID once someone who can see the group
 * opens it:
 * - a new group at a path whose data belongs to another ID gets an empty scope; the old data
 *   is parked under "#<id>" (paths can't contain "#") until its group is seen again;
 * - a group seen under a new path takes its scope along, merging anything written at the new
 *   path in the meantime by people who couldn't see the group.
 */
export async function resolveScope(
  ops: ScopeOps,
  path: string,
  groupId: number | null,
): Promise<string> {
  if (groupId === null) {
    await ops.claim(path, null);
    return path;
  }
  const atPath = await ops.find({ scope: path });
  if (atPath?.groupId != null && atPath.groupId !== groupId) {
    await ops.rename(path, `#${atPath.groupId}`);
  }
  const mine = await ops.find({ groupId });
  if (mine && mine.scope !== path) {
    if (await ops.find({ scope: path })) await ops.merge(path, mine.scope);
    await ops.rename(mine.scope, path);
    return path;
  }
  await ops.claim(path, groupId);
  return path;
}

export type HolidayRecord = { date: string; name: string };
/** A calendar as stored, with its address; routes decide who may see it and edit. */
export type StoredCalendar = Omit<HolidayCalendar, "editable" | "source">;
/** A group by GitLab ID and lowercase full path. */
export type OwnGroup = { id: number; path: string };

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

interface CalendarRow {
  id: string;
  group_id: string;
  group_path: string;
  name: string;
  url: string | null;
  imported_by: string;
  imported_at: Date;
  holidays: number;
  first_date: string | null;
  last_date: string | null;
}

const fromCalendarRow = (r: CalendarRow): StoredCalendar => ({
  id: r.id,
  name: r.name,
  group: r.group_path,
  groupId: Number(r.group_id),
  url: r.url,
  holidays: Number(r.holidays),
  firstDate: r.first_date,
  lastDate: r.last_date,
  importedBy: Number(r.imported_by),
  importedAt: r.imported_at.toISOString(),
});

export class PgAvailabilityStore implements AvailabilityStore {
  constructor(private readonly sql: Sql) {}

  async resolveScope(path: string, groupId: number | null) {
    // Nearly always already settled: answer without a transaction or lock.
    const [row] = await this.sql<{ group_id: string | null }[]>`
      select group_id from scopes where scope = ${path}`;
    if (row && (groupId === null || Number(row.group_id) === groupId)) return path;
    return this.sql.begin(async (tx) => {
      // One resolution at a time: they read and move several rows.
      await tx`select pg_advisory_xact_lock(hashtext('openrituals:scopes'))`;
      const q = tx as unknown as Sql;
      const toRow = (r: { scope: string; group_id: string | null } | undefined) =>
        r ? { scope: r.scope, groupId: r.group_id === null ? null : Number(r.group_id) } : null;
      return resolveScope(
        {
          async find(by) {
            const [r] =
              "scope" in by
                ? await q<{ scope: string; group_id: string | null }[]>`
                    select scope, group_id from scopes where scope = ${by.scope}`
                : await q<{ scope: string; group_id: string | null }[]>`
                    select scope, group_id from scopes where group_id = ${by.groupId}`;
            return toRow(r);
          },
          async claim(scope, id) {
            await q`insert into scopes (scope, group_id) values (${scope}, ${id})
              on conflict (scope) do update
              set group_id = coalesce(scopes.group_id, excluded.group_id)`;
          },
          async rename(from, to) {
            await q`update scopes set scope = ${to} where scope = ${from}`;
            await q`update working_patterns set scope = ${to} where scope = ${from}`;
            await q`update time_off set scope = ${to} where scope = ${from}`;
          },
          async merge(from, into) {
            await q`
              insert into working_patterns (scope, gitlab_user_id, days, updated_by, updated_at)
              select ${into}, gitlab_user_id, days, updated_by, updated_at
              from working_patterns where scope = ${from}
              on conflict (scope, gitlab_user_id) do update
              set days = excluded.days, updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
              where excluded.updated_at > working_patterns.updated_at`;
            await q`delete from working_patterns where scope = ${from}`;
            await q`update time_off set scope = ${into} where scope = ${from}`;
            await q`delete from scopes where scope = ${from}`;
          },
        },
        path,
        groupId,
      );
    });
  }

  async patterns(scope: string, userIds: number[]) {
    if (!userIds.length) return new Map<number, WorkingPattern>();
    const rows = await this.sql<{ gitlab_user_id: string; days: number[] }[]>`
      select gitlab_user_id, days from working_patterns
      where scope = ${scope} and gitlab_user_id = any(${userIds}::bigint[])`;
    return new Map(rows.map((r) => [Number(r.gitlab_user_id), r.days as WorkingPattern]));
  }

  async setPattern(scope: string, userId: number, days: WorkingPattern, by: number) {
    await this.sql`
      insert into working_patterns (scope, gitlab_user_id, days, updated_by)
      values (${scope}, ${userId}, ${days}::real[], ${by})
      on conflict (scope, gitlab_user_id)
      do update set days = excluded.days, updated_by = excluded.updated_by, updated_at = now()`;
  }

  async timeOff(scope: string, userIds: number[], from: string, to: string) {
    if (!userIds.length) return [];
    const rows = await this.sql<TimeOffRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from time_off
      where scope = ${scope} and gitlab_user_id = any(${userIds}::bigint[])
        and start_date <= ${to}::date and end_date >= ${from}::date
      order by start_date, created_at`;
    return rows.map(fromRow);
  }

  async getTimeOff(scope: string, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TimeOffRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from time_off where scope = ${scope} and id = ${id}::uuid`;
    return row ? fromRow(row) : null;
  }

  async createTimeOff(scope: string, t: TimeOffRecord) {
    const [row] = await this.sql<TimeOffRow[]>`
      insert into time_off (scope, gitlab_user_id, kind, start_date, end_date, portion,
        reachable, note, created_by)
      values (${scope}, ${t.gitlabUserId}, ${t.kind}, ${t.startDate}::date, ${t.endDate}::date,
        ${t.portion}, ${t.reachable}, ${t.note}, ${t.createdBy})
      returning ${this.sql.unsafe(COLUMNS)}`;
    return fromRow(row as TimeOffRow);
  }

  async updateTimeOff(scope: string, id: string, t: Omit<TimeOffRecord, "createdBy">) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<TimeOffRow[]>`
      update time_off set gitlab_user_id = ${t.gitlabUserId}, kind = ${t.kind},
        start_date = ${t.startDate}::date, end_date = ${t.endDate}::date,
        portion = ${t.portion}, reachable = ${t.reachable}, note = ${t.note},
        updated_at = now()
      where scope = ${scope} and id = ${id}::uuid
      returning ${this.sql.unsafe(COLUMNS)}`;
    return row ? fromRow(row) : null;
  }

  async deleteTimeOff(scope: string, id: string) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`delete from time_off where scope = ${scope} and id = ${id}::uuid`;
    return res.count > 0;
  }

  async holidays(groupPaths: string[], own: OwnGroup, from: string, to: string) {
    if (!groupPaths.length) return [];
    const rows = await this.sql<{ date: string; name: string; calendar_id: string }[]>`
      select h.date::text as date, h.name, h.calendar_id from holidays h
      join holiday_calendars c on c.id = h.calendar_id
      where c.group_path = any(${groupPaths}::text[])
        and not (c.group_path = ${own.path} and c.group_id <> ${own.id})
        and h.date between ${from}::date and ${to}::date
      order by h.date, h.name`;
    return rows.map((r) => ({ date: r.date, name: r.name, calendarId: r.calendar_id }));
  }

  #calendarQuery(where: ReturnType<Sql>, sql: Sql = this.sql) {
    return sql<CalendarRow[]>`
      select c.id, c.group_id, c.group_path, c.name, c.url, c.imported_by, c.imported_at,
        count(distinct h.date)::int as holidays, min(h.date)::text as first_date,
        max(h.date)::text as last_date
      from holiday_calendars c left join holidays h on h.calendar_id = c.id
      where ${where}
      group by c.id order by c.group_path, c.name, c.imported_at`;
  }

  async calendars(groupPaths: string[], own: OwnGroup) {
    if (!groupPaths.length) return [];
    const rows = await this.#calendarQuery(
      this.sql`c.group_path = any(${groupPaths}::text[])
        and not (c.group_path = ${own.path} and c.group_id <> ${own.id})`,
    );
    return rows.map(fromCalendarRow);
  }

  async relinkCalendars(own: OwnGroup) {
    await this.sql`
      update holiday_calendars set group_path = ${own.path}
      where group_id = ${own.id} and group_path <> ${own.path}`;
  }

  async getCalendar(id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.#calendarQuery(this.sql`c.id = ${id}::uuid`);
    return row ? fromCalendarRow(row) : null;
  }

  async createCalendar(
    c: { groupId: number; groupPath: string; name: string; url: string | null; importedBy: number },
    holidays: HolidayRecord[],
  ) {
    // Read back inside the transaction, so a delete right after commit can't empty the reply.
    const created = await this.sql.begin(async (tx) => {
      const [row] = await tx<{ id: string }[]>`
        insert into holiday_calendars (group_id, group_path, name, url, imported_by)
        values (${c.groupId}, ${c.groupPath}, ${c.name}, ${c.url}, ${c.importedBy})
        returning id`;
      const calendarId = (row as { id: string }).id;
      await insertHolidays(tx, calendarId, holidays);
      const sql = tx as unknown as Sql;
      const [summary] = await this.#calendarQuery(sql`c.id = ${calendarId}::uuid`, sql);
      return summary as CalendarRow;
    });
    return fromCalendarRow(created);
  }

  async replaceHolidays(id: string, holidays: HolidayRecord[], importedBy: number) {
    if (!UUID.test(id)) return null;
    const found = await this.sql.begin(async (tx) => {
      const res = await tx`
        update holiday_calendars set imported_by = ${importedBy}, imported_at = now()
        where id = ${id}::uuid`;
      if (!res.count) return false;
      await tx`delete from holidays where calendar_id = ${id}::uuid`;
      await insertHolidays(tx, id, holidays);
      return true;
    });
    return found ? this.getCalendar(id) : null;
  }

  async deleteCalendar(id: string) {
    if (!UUID.test(id)) return false;
    const res = await this.sql`delete from holiday_calendars where id = ${id}::uuid`;
    return res.count > 0;
  }
}

// Sql and TransactionSql share the tagged-template call; that is all this needs.
async function insertHolidays(
  tx: (strings: TemplateStringsArray, ...values: never[]) => PromiseLike<unknown>,
  calendarId: string,
  holidays: HolidayRecord[],
) {
  const sql = tx as unknown as Sql;
  // In chunks, to stay well under Postgres's limit on parameters per statement.
  for (let i = 0; i < holidays.length; i += 1000) {
    const rows = holidays
      .slice(i, i + 1000)
      .map((h) => ({ calendar_id: calendarId, date: h.date, name: h.name }));
    await sql`insert into holidays ${sql(rows, "calendar_id", "date", "name")}
      on conflict do nothing`;
  }
}

/** In-memory store for tests and for running without a database. */
export class MemoryAvailabilityStore implements AvailabilityStore {
  readonly #patterns = new Map<string, WorkingPattern>();
  readonly #timeOff = new Map<string, TimeOff & { scope: string }>();
  readonly #scopes = new Map<string, number | null>();

  async resolveScope(path: string, groupId: number | null) {
    const scopes = this.#scopes;
    const patterns = this.#patterns;
    const timeOff = this.#timeOff;
    // Patterns are keyed "scope:userId"; the user ID never contains a colon.
    const movePatterns = (from: string, to: string, overwrite: boolean) => {
      for (const [key, days] of [...patterns]) {
        const cut = key.lastIndexOf(":");
        if (key.slice(0, cut) !== from) continue;
        const target = `${to}:${key.slice(cut + 1)}`;
        if (overwrite || !patterns.has(target)) patterns.set(target, days);
        patterns.delete(key);
      }
    };
    const moveTimeOff = (from: string, to: string) => {
      for (const t of timeOff.values()) if (t.scope === from) t.scope = to;
    };
    return resolveScope(
      {
        async find(by) {
          for (const [scope, id] of scopes) {
            if ("scope" in by ? scope === by.scope : id === by.groupId)
              return { scope, groupId: id };
          }
          return null;
        },
        async claim(scope, id) {
          scopes.set(scope, scopes.get(scope) ?? id);
        },
        async rename(from, to) {
          scopes.set(to, scopes.get(from) ?? null);
          scopes.delete(from);
          movePatterns(from, to, true);
          moveTimeOff(from, to);
        },
        async merge(from, into) {
          // No timestamps here: what was written at the new path is the more recent.
          movePatterns(from, into, true);
          moveTimeOff(from, into);
          scopes.delete(from);
        },
      },
      path,
      groupId,
    );
  }
  readonly #calendars = new Map<
    string,
    Omit<StoredCalendar, "holidays" | "firstDate" | "lastDate"> & { days: HolidayRecord[] }
  >();

  #visible(groupPaths: string[], own: OwnGroup) {
    return [...this.#calendars.values()].filter(
      (c) => groupPaths.includes(c.group) && !(c.group === own.path && c.groupId !== own.id),
    );
  }
  async holidays(groupPaths: string[], own: OwnGroup, from: string, to: string) {
    const out: Holiday[] = [];
    for (const c of this.#visible(groupPaths, own)) {
      for (const h of c.days) {
        if (h.date >= from && h.date <= to) out.push({ ...h, calendarId: c.id });
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
  }
  async calendars(groupPaths: string[], own: OwnGroup) {
    return this.#visible(groupPaths, own).map(summarise);
  }
  async relinkCalendars(own: OwnGroup) {
    for (const c of this.#calendars.values()) if (c.groupId === own.id) c.group = own.path;
  }
  async getCalendar(id: string) {
    const c = this.#calendars.get(id);
    return c ? summarise(c) : null;
  }
  async createCalendar(
    c: { groupId: number; groupPath: string; name: string; url: string | null; importedBy: number },
    holidays: HolidayRecord[],
  ) {
    const id = crypto.randomUUID();
    this.#calendars.set(id, {
      id,
      name: c.name,
      group: c.groupPath,
      groupId: c.groupId,
      url: c.url,
      importedBy: c.importedBy,
      importedAt: new Date().toISOString(),
      days: [...holidays],
    });
    return summarise(this.#calendars.get(id) as never);
  }
  async replaceHolidays(id: string, holidays: HolidayRecord[], importedBy: number) {
    const c = this.#calendars.get(id);
    if (!c) return null;
    Object.assign(c, { days: [...holidays], importedBy, importedAt: new Date().toISOString() });
    return summarise(c);
  }
  async deleteCalendar(id: string) {
    return this.#calendars.delete(id);
  }

  async patterns(scope: string, userIds: number[]) {
    const out = new Map<number, WorkingPattern>();
    for (const id of userIds) {
      const p = this.#patterns.get(`${scope}:${id}`);
      if (p) out.set(id, [...p]);
    }
    return out;
  }
  async setPattern(scope: string, userId: number, days: WorkingPattern) {
    this.#patterns.set(`${scope}:${userId}`, [...days]);
  }
  async timeOff(scope: string, userIds: number[], from: string, to: string) {
    const ids = new Set(userIds);
    return [...this.#timeOff.values()]
      .filter(
        (t) =>
          t.scope === scope && ids.has(t.gitlabUserId) && t.startDate <= to && t.endDate >= from,
      )
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .map(strip);
  }
  async getTimeOff(scope: string, id: string) {
    const t = this.#timeOff.get(id);
    return t && t.scope === scope ? strip(t) : null;
  }
  async createTimeOff(scope: string, t: TimeOffRecord) {
    const row = { ...t, scope, id: crypto.randomUUID(), updatedAt: new Date().toISOString() };
    this.#timeOff.set(row.id, row);
    return strip(row);
  }
  async updateTimeOff(scope: string, id: string, t: Omit<TimeOffRecord, "createdBy">) {
    const existing = this.#timeOff.get(id);
    if (!existing || existing.scope !== scope) return null;
    const row = { ...existing, ...t, updatedAt: new Date().toISOString() };
    this.#timeOff.set(id, row);
    return strip(row);
  }
  async deleteTimeOff(scope: string, id: string) {
    const t = this.#timeOff.get(id);
    return Boolean(t && t.scope === scope && this.#timeOff.delete(id));
  }
}

function summarise(
  c: Omit<StoredCalendar, "holidays" | "firstDate" | "lastDate"> & { days: HolidayRecord[] },
): StoredCalendar {
  const { days, ...rest } = c;
  const dates = [...new Set(days.map((d) => d.date))].sort();
  return {
    ...rest,
    holidays: dates.length,
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
  };
}

const strip = ({ scope: _, ...t }: TimeOff & { scope: string }): TimeOff => ({ ...t });
