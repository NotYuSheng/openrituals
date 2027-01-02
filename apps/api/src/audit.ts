import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  AUDIT_OUTCOMES,
  type AuditEntry,
  type AuditOutcome,
  AuditResponseSchema,
  type AuditVia,
  auditCsv,
  isRetroCardWrite,
  RETRO_CARD_WRITE,
  RETRO_NOTES_TICK,
} from "@openrituals/shared";
import { createMiddleware } from "hono/factory";
import type { Sql } from "postgres";
import type { AuthVariables } from "./auth/routes.js";
import type { Session } from "./auth/sessions.js";
import { json, unauthenticated } from "./http.js";
import { badCursor, cursorParam, decodeCursor, limitParam, NUMERIC_ID, pageOf } from "./paging.js";
import type { AvailabilityDeps } from "./team/routes.js";
import { errors, groupParam, plainFail, stored } from "./team/routes.js";

/**
 * Audit log (#32): every write through the API (anything but GET, HEAD and OPTIONS) by a
 * signed-in person or their agent, with how it ended. Request bodies are never kept.
 */

/** An entry as kept: always with who made it. */
export interface KeptAuditEntry extends AuditEntry {
  gitlabUserId: number;
  username: string;
  via: AuditVia;
}

export interface StoredAuditEntry extends Omit<KeptAuditEntry, "id"> {
  tokenId: string | null;
}

export interface AuditFilter {
  /** Only this person's entries. */
  gitlabUserId?: number;
  /** Only entries for this group (any case). */
  group?: string;
  username?: string;
  /** agents: only those made with a token; people: only from a browser. */
  made?: "agents" | "people";
  /** Leave out retro card writes by anyone but this person (#593). */
  noCardsBut?: number;
  outcome?: AuditOutcome;
  from?: Date;
  to?: Date;
  /** Only entries older than this one (#207): the last of the previous page. */
  before?: { at: Date; id: string };
  limit: number;
}

export interface AuditStore {
  add(e: StoredAuditEntry): Promise<void>;
  /** Newest first, at most `limit`. */
  list(f: AuditFilter): Promise<KeptAuditEntry[]>;
  /** Deletes entries older than `before`; returns how many. */
  prune(before: Date): Promise<number>;
  /**
   * Usernames with entries for a group (any case), for choosing a person (#143); not those with
   * only retro card writes, which choosing them wouldn't show (#593).
   */
  usernames(group: string): Promise<string[]>;
}

interface AuditRow {
  id: string;
  at: Date;
  gitlab_user_id: string;
  username: string;
  via: AuditVia;
  agent: string | null;
  group_path: string | null;
  method: string;
  path: string;
  action: string;
  status: number;
  outcome: AuditOutcome;
  detail: string | null;
}

const fromRow = (r: AuditRow): KeptAuditEntry => ({
  id: String(r.id),
  at: r.at.toISOString(),
  gitlabUserId: Number(r.gitlab_user_id),
  username: r.username,
  via: r.via,
  agent: r.agent,
  group: r.group_path,
  method: r.method,
  path: r.path,
  action: r.action,
  status: r.status,
  outcome: r.outcome,
  detail: r.detail,
});

export class PgAuditStore implements AuditStore {
  constructor(private readonly sql: Sql) {}

  async add(e: StoredAuditEntry) {
    await this.sql`
      insert into audit_log (at, gitlab_user_id, username, via, agent, token_id, group_path,
        method, path, action, status, outcome, detail)
      values (${e.at}, ${e.gitlabUserId}, ${e.username}, ${e.via}, ${e.agent}, ${e.tokenId},
        ${e.group}, ${e.method}, ${e.path}, ${e.action}, ${e.status}, ${e.outcome}, ${e.detail})`;
  }

  async list(f: AuditFilter) {
    const sql = this.sql;
    const rows = await sql<AuditRow[]>`
      select id, at, gitlab_user_id, username, via, agent, group_path, method, path, action, status, outcome,
        detail
      from audit_log
      where true
        ${f.gitlabUserId !== undefined ? sql`and gitlab_user_id = ${f.gitlabUserId}` : sql``}
        ${f.group !== undefined ? sql`and lower(group_path) = ${f.group.toLowerCase()}` : sql``}
        ${f.username !== undefined ? sql`and lower(username) = ${f.username.toLowerCase()}` : sql``}
        ${f.made === "agents" ? sql`and via <> 'browser'` : f.made === "people" ? sql`and via = 'browser'` : sql``}
        ${f.noCardsBut !== undefined ? sql`and (gitlab_user_id = ${f.noCardsBut} or ${this.#notCards()})` : sql``}
        ${f.outcome !== undefined ? sql`and outcome = ${f.outcome}` : sql``}
        ${f.from !== undefined ? sql`and at >= ${f.from}` : sql``}
        ${f.to !== undefined ? sql`and at < ${f.to}` : sql``}
        ${f.before !== undefined ? sql`and (date_trunc('milliseconds', at), id) < (${f.before.at}, ${f.before.id}::bigint)` : sql``}
      order by date_trunc('milliseconds', at) desc, id desc
      limit ${f.limit}`;
    return rows.map(fromRow);
  }

  #notCards() {
    return this.sql`(path !~ ${RETRO_CARD_WRITE} and coalesce(detail, '') !~ ${RETRO_NOTES_TICK})`;
  }

  async usernames(group: string) {
    const rows = await this.sql<{ username: string }[]>`
      select distinct username from audit_log where lower(group_path) = ${group.toLowerCase()}
        and ${this.#notCards()}
      order by username limit 1000`;
    return rows.map((r) => r.username);
  }

  async prune(before: Date) {
    const rows = await this.sql`delete from audit_log where at < ${before} returning id`;
    return rows.length;
  }
}

/** Entries an in-memory store keeps (no database: tests and demos). */
const MEMORY_CAP = 10_000;

export class MemoryAuditStore implements AuditStore {
  readonly #entries: (StoredAuditEntry & { id: string })[] = [];
  #next = 1;

  async add(e: StoredAuditEntry) {
    this.#entries.push({ ...e, id: String(this.#next++) });
    // Without a database nothing prunes it: keep the newest, so memory stays bounded.
    if (this.#entries.length > MEMORY_CAP)
      this.#entries.splice(0, this.#entries.length - MEMORY_CAP);
  }

  async list(f: AuditFilter) {
    return this.#entries
      .filter(
        (e) =>
          (f.gitlabUserId === undefined || e.gitlabUserId === f.gitlabUserId) &&
          (f.group === undefined || e.group?.toLowerCase() === f.group.toLowerCase()) &&
          (f.username === undefined || e.username.toLowerCase() === f.username.toLowerCase()) &&
          (f.made === undefined || (f.made === "agents") === (e.via !== "browser")) &&
          (f.noCardsBut === undefined || e.gitlabUserId === f.noCardsBut || !isRetroCardWrite(e)) &&
          (f.outcome === undefined || e.outcome === f.outcome) &&
          (f.from === undefined || Date.parse(e.at) >= f.from.getTime()) &&
          (f.to === undefined || Date.parse(e.at) < f.to.getTime()) &&
          (f.before === undefined ||
            Date.parse(e.at) < f.before.at.getTime() ||
            (Date.parse(e.at) === f.before.at.getTime() && Number(e.id) < Number(f.before.id))),
      )
      .sort((a, b) => b.at.localeCompare(a.at) || Number(b.id) - Number(a.id))
      .slice(0, f.limit)
      .map(({ tokenId: _t, ...e }) => e);
  }

  async usernames(group: string) {
    const g = group.toLowerCase();
    return [
      ...new Set(
        this.#entries
          .filter((e) => e.group?.toLowerCase() === g && !isRetroCardWrite(e))
          .map((e) => e.username),
      ),
    ].sort();
  }

  async prune(before: Date) {
    const keep = this.#entries.filter((e) => Date.parse(e.at) >= before.getTime());
    const gone = this.#entries.length - keep.length;
    this.#entries.splice(0, this.#entries.length, ...keep);
    return gone;
  }
}

/** How a write ended, from its status: 202 is a draft waiting for approval (#31). */
export function outcomeOf(status: number): AuditOutcome {
  if (status === 202) return "drafted";
  if (status >= 500) return "failed";
  if (status >= 400) return "refused";
  return "done";
}

const READS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Writes that only change the writer's own view, not team data: not worth an entry. */
const NOT_AUDITED = new Set([
  "/api/v1/notifications/read",
  "/api/v1/notifications/unread",
  "/api/v1/standups/views",
]);

/** Longest a write's answer waits for its audit entry; past it the entry is still tried. */
const RECORD_WAIT_MS = 2_000;

/**
 * Records every write under /api/v1 once it's answered. Registered before the sign-in
 * middleware, so writes it refuses (a read-only token) are recorded too. A failure to record
 * is logged and never fails the write.
 */
export function auditWrites(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  store: AuditStore,
  now: () => Date = () => new Date(),
  /**
   * The team's path for a ?group= the person really belongs to, else null: an entry is filed
   * under a team only when its writer is in it, so nobody can add to another team's log.
   */
  teamOf: (session: Session, group: string) => Promise<string | null> = async () => null,
) {
  /** Route summaries in the spec, as the action's words. Built on first use. */
  let actions: { method: string; match: RegExp; summary: string }[] | null = null;
  const actionOf = (method: string, path: string): string => {
    actions ??= app.openAPIRegistry.definitions.flatMap((d) =>
      d.type === "route" && d.route.summary
        ? [
            {
              method: d.route.method.toUpperCase(),
              match: new RegExp(
                `^${d.route.path.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+")}$`,
              ),
              summary: d.route.summary,
            },
          ]
        : [],
    );
    return (
      actions.find((a) => a.method === method && a.match.test(path))?.summary ?? `${method} ${path}`
    );
  };

  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    await next();
    const method = c.req.method.toUpperCase();
    if (READS.has(method) || !c.req.path.startsWith("/api/v1/")) return;
    if (NOT_AUDITED.has(c.req.path)) return;
    const session = c.get("session");
    if (!session) return; // nobody to trace it to (not signed in)
    const status = c.res.status;
    const via = session.via;
    const asked = c.req.query("group");
    // Recording is bounded in time: a slow database or GitLab never holds the answer for long.
    const record = async () => {
      const group =
        c.get("auditGroup") ?? (asked ? await teamOf(session, asked).catch(() => null) : null);
      await store.add({ ...entry, group });
    };
    const entry: StoredAuditEntry = {
      at: now().toISOString(),
      gitlabUserId: session.gitlabUserId,
      username: session.username,
      via: via?.kind ?? "browser",
      agent: via?.name ?? null,
      tokenId: via?.id ?? null,
      group: null,
      method,
      path: c.req.path,
      action: actionOf(method, c.req.path),
      status,
      outcome: c.get("auditOutcome") ?? outcomeOf(status),
      detail: c.get("auditDetail")?.slice(0, 500) ?? null,
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        record(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out")), RECORD_WAIT_MS);
        }),
      ]);
    } catch (err) {
      console.error("Recording an audit entry failed:", (err as Error).message);
    } finally {
      clearTimeout(timer);
    }
  });
}

/** As `reader` may see it (#593): others' retro card writes without who made them. */
const shownTo = (reader: number, { gitlabUserId, ...e }: KeptAuditEntry): AuditEntry =>
  // By ID: a username can change hands.
  isRetroCardWrite(e) && gitlabUserId !== reader
    ? { ...e, username: null, via: null, agent: null, detail: null }
    : e;

/** Most entries one answer gives: a page (see `limit`), or CSV for export. */
const PAGE = 100;
const MOST = 500;
const EXPORT = 10_000;

const instant = z.iso.datetime({ offset: true }).meta({ example: "2026-11-30T16:00:00Z" });

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/audit",
  tags: ["agents"],
  summary:
    "The audit log: writes by people and their agents (leads see the team's; others their own)",
  request: {
    query: z.object({
      group: groupParam.optional().meta({
        description:
          "A team: its leads see everyone's entries for it, others their own. Without it, your own everywhere",
      }),
      person: z.string().min(1).optional().meta({ description: "Username (leads only)" }),
      made: z
        .enum(["agents", "people"])
        .optional()
        .meta({ description: "agents: only with a token; people: only from a browser" }),
      outcome: z.enum(AUDIT_OUTCOMES).optional(),
      from: instant.optional().meta({
        description: "From this moment, inclusive (e.g. the start of a day in your time zone)",
      }),
      to: instant.optional().meta({ description: "Up to this moment, exclusive" }),
      format: z.enum(["json", "csv"]).default("json"),
      limit: limitParam(PAGE, MOST),
      cursor: cursorParam,
      people: z
        .enum(["true", "false"])
        .default("false")
        .transform((v) => v === "true")
        .meta({ description: "Leads: also list who can be filtered by (the response's people)" }),
    }),
  },
  responses: {
    200: {
      description: "Entries, newest first",
      content: {
        "application/json": { schema: AuditResponseSchema },
        "text/csv": { schema: z.string() },
      },
    },
    ...errors,
  },
});

export function registerAuditRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { store: AuditStore; availability: AvailabilityDeps | null },
) {
  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    if (!session) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      let lead = false;
      let group: string | undefined;
      let people: { username: string; name: string }[] = [];
      if (q.group) {
        if (!deps.availability) {
          return c.json(
            { error: "not_configured", message: "Teams aren't set up on this instance" },
            503,
          );
        }
        const { team, me } = await deps.availability.directory.team(session, q.group);
        lead = me.lead;
        group = team.group.path;
        // Only when asked (it changes rarely): every member, accounts marked as not people
        // (#132) too, plus anyone else with entries here (who has left, say).
        if (lead && q.people) {
          const known = team.everyone.map((m) => ({ username: m.username, name: m.name }));
          const seen = new Set(known.map((p) => p.username.toLowerCase()));
          const others = (await stored(deps.store.usernames(team.group.path)))
            .filter((u) => !seen.has(u.toLowerCase()))
            .map((u) => ({ username: u, name: `${u} (not in the team now)` }));
          people = [...known, ...others];
        }
      }

      const limit = q.format === "csv" ? EXPORT : q.limit;
      // Pages go on from the last entry shown (#207); CSV always exports from the newest.
      const before = q.cursor && q.format === "json" ? decodeCursor(q.cursor, NUMERIC_ID) : null;
      if (q.cursor && q.format === "json" && !before) return c.json(badCursor, 400);
      const entries = await stored(
        deps.store.list({
          ...(lead ? {} : { gitlabUserId: session.gitlabUserId }),
          ...(group !== undefined && { group }),
          ...(lead && q.person && { username: q.person }),
          ...(q.made && { made: q.made }),
          // Filtering by who or how would name the writer after all.
          ...(lead && (q.person || q.made) && { noCardsBut: session.gitlabUserId }),
          ...(q.outcome && { outcome: q.outcome }),
          ...(q.from && { from: new Date(q.from) }),
          ...(q.to && { to: new Date(q.to) }),
          ...(before && { before: { at: new Date(before.at), id: before.id } }),
          limit: limit + 1,
        }),
      );
      const more = entries.length > limit;
      const shown = entries.slice(0, limit).map((e) => shownTo(session.gitlabUserId, e));
      if (q.format === "csv") {
        const name = `openrituals-audit-${(group ?? session.username).replaceAll("/", "-")}.csv`;
        return c.body(auditCsv(shown), 200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${name}"`,
          // Only the newest EXPORT entries: say so, so a review knows it's incomplete.
          ...(more && { "x-audit-truncated": String(EXPORT) }),
        });
      }
      const { next } = pageOf(entries, limit, (e) => ({ at: e.at, id: e.id }));
      return c.json({ entries: shown, lead, more, next, people }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
