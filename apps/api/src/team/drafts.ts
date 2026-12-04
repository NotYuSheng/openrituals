import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type Draft,
  DraftEditSchema,
  type DraftKind,
  DraftSchema,
  type DraftStatus,
  DraftsResponseSchema,
  scopesCanWrite,
  type TeamSettings,
} from "@openrituals/shared";
import { createMiddleware } from "hono/factory";
import type { Sql } from "postgres";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { browserOnly, canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import { NotAMemberError, type Team } from "./directory.js";
import { postWebhook } from "./fetch-ics.js";
import { settingsOf } from "./health.js";
import type { RetroStore } from "./retro-store.js";
import { type AvailabilityDeps, errors, plainFail, stored } from "./routes.js";

/**
 * Drafts and approvals (#31). An API token's writes that reach people or GitLab wait here for
 * the person it acts for, unless it has write:direct and the team allows direct writes. They
 * approve (it's sent as them, from their browser), edit the text first, or reject.
 */

/** What a draft needs to be sent, by kind. */
export type DraftPayload =
  | { kind: "chat_post"; groupId: number; text: string }
  | { kind: "ticket_comment"; ref: string; body: string }
  /** A GitLab change (plan commit, session decisions or export, retro issue): the request
   * itself, replayed as the approving person from their browser. */
  | { kind: "replay"; method: string; path: string; body: unknown };

export interface StoredDraft extends Draft {
  gitlabUserId: number;
  groupId: number;
  payload: DraftPayload;
}

export interface DraftStore {
  create(d: Omit<StoredDraft, "id" | "createdAt" | "status" | "result">): Promise<StoredDraft>;
  /** The person's drafts, newest first; pending ones past their time are marked expired first. */
  list(gitlabUserId: number, now: Date, status?: DraftStatus): Promise<StoredDraft[]>;
  get(gitlabUserId: number, id: string): Promise<StoredDraft | null>;
  /** Changes a pending draft's text, unless it's being sent; null otherwise (or not theirs). */
  edit(
    gitlabUserId: number,
    id: string,
    preview: string,
    payload: DraftPayload,
  ): Promise<StoredDraft | null>;
  /**
   * Claims a pending, unexpired draft for a decision, so it's sent at most once; null when it
   * was decided or is being decided. A claim older than CLAIM_STALE_MS (a crash) can be retaken.
   */
  claim(gitlabUserId: number, id: string, now: Date): Promise<StoredDraft | null>;
  decide(
    id: string,
    status: Exclude<DraftStatus, "pending">,
    result: string | null,
    now: Date,
  ): Promise<void>;
  /** Puts a claimed draft back to pending after a failure worth retrying, noting why. */
  release(id: string, result: string | null): Promise<void>;
  /** Replaces the person's older pending drafts with this title (no stale copies to approve). */
  supersede(
    gitlabUserId: number,
    groupId: number,
    kind: DraftKind,
    title: string,
    now: Date,
  ): Promise<void>;
}

/** A claim older than this is taken to have crashed, so the draft can be decided again. */
export const CLAIM_STALE_MS = 10 * 60_000;

interface DraftRow {
  id: string;
  gitlab_user_id: string;
  group_id: string;
  group_path: string;
  kind: DraftKind;
  title: string;
  preview: string;
  editable: boolean;
  payload: DraftPayload;
  agent: string;
  created_at: Date;
  expires_at: Date;
  status: DraftStatus;
  result: string | null;
}

const fromRow = (r: DraftRow): StoredDraft => ({
  id: r.id,
  gitlabUserId: Number(r.gitlab_user_id),
  groupId: Number(r.group_id),
  group: r.group_path,
  kind: r.kind,
  title: r.title,
  preview: r.preview,
  editable: r.editable,
  payload: r.payload,
  agent: r.agent,
  createdAt: r.created_at.toISOString(),
  expiresAt: r.expires_at.toISOString(),
  status: r.status,
  result: r.result,
});

const COLUMNS = `id, gitlab_user_id, group_id, group_path, kind, title, preview, editable,
  payload, agent, created_at, expires_at, status, result`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REPLACED = "Replaced by a newer draft";

export class PgDraftStore implements DraftStore {
  constructor(private readonly sql: Sql) {}

  async create(d: Omit<StoredDraft, "id" | "createdAt" | "status" | "result">) {
    const [row] = await this.sql<DraftRow[]>`
      insert into drafts (gitlab_user_id, group_id, group_path, kind, title, preview, editable,
        payload, agent, expires_at)
      values (${d.gitlabUserId}, ${d.groupId}, ${d.group}, ${d.kind}, ${d.title}, ${d.preview},
        ${d.editable}, ${this.sql.json(d.payload as never)}, ${d.agent}, ${d.expiresAt})
      returning ${this.sql.unsafe(COLUMNS)}`;
    return fromRow(row as DraftRow);
  }

  async list(gitlabUserId: number, now: Date, status?: DraftStatus) {
    await this.sql`
      update drafts set status = 'expired', decided_at = ${now}
      where gitlab_user_id = ${gitlabUserId} and status = 'pending' and expires_at <= ${now}`;
    const rows = status
      ? await this.sql<DraftRow[]>`
          select ${this.sql.unsafe(COLUMNS)} from drafts
          where gitlab_user_id = ${gitlabUserId} and status = ${status}
          order by created_at desc limit 200`
      : await this.sql<DraftRow[]>`
          select ${this.sql.unsafe(COLUMNS)} from drafts
          where gitlab_user_id = ${gitlabUserId} order by created_at desc limit 200`;
    return rows.map(fromRow);
  }

  async get(gitlabUserId: number, id: string) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<DraftRow[]>`
      select ${this.sql.unsafe(COLUMNS)} from drafts
      where id = ${id}::uuid and gitlab_user_id = ${gitlabUserId}`;
    return row ? fromRow(row) : null;
  }

  async edit(gitlabUserId: number, id: string, preview: string, payload: DraftPayload) {
    if (!UUID.test(id)) return null;
    const [row] = await this.sql<DraftRow[]>`
      update drafts set preview = ${preview}, payload = ${this.sql.json(payload as never)}
      where id = ${id}::uuid and gitlab_user_id = ${gitlabUserId} and status = 'pending'
        and editable and decided_at is null
      returning ${this.sql.unsafe(COLUMNS)}`;
    return row ? fromRow(row) : null;
  }

  async claim(gitlabUserId: number, id: string, now: Date) {
    if (!UUID.test(id)) return null;
    // A claim is decided_at on a pending draft: it stops a second decision racing this one.
    const stale = new Date(now.getTime() - CLAIM_STALE_MS);
    const [row] = await this.sql<DraftRow[]>`
      update drafts set decided_at = ${now}
      where id = ${id}::uuid and gitlab_user_id = ${gitlabUserId} and status = 'pending'
        and expires_at > ${now} and (decided_at is null or decided_at < ${stale})
      returning ${this.sql.unsafe(COLUMNS)}`;
    return row ? fromRow(row) : null;
  }

  async decide(
    id: string,
    status: Exclude<DraftStatus, "pending">,
    result: string | null,
    now: Date,
  ) {
    await this.sql`
      update drafts set status = ${status}, result = ${result}, decided_at = ${now}
      where id = ${id}::uuid`;
  }

  async release(id: string, result: string | null) {
    await this.sql`
      update drafts set decided_at = null, result = ${result}
      where id = ${id}::uuid and status = 'pending'`;
  }

  async supersede(
    gitlabUserId: number,
    groupId: number,
    kind: DraftKind,
    title: string,
    now: Date,
  ) {
    await this.sql`
      update drafts set status = 'rejected', result = ${REPLACED}, decided_at = ${now}
      where gitlab_user_id = ${gitlabUserId} and group_id = ${groupId} and kind = ${kind}
        and title = ${title} and status = 'pending' and decided_at is null`;
  }
}

/** In-memory store for tests and for running without a database. */
export class MemoryDraftStore implements DraftStore {
  readonly #drafts = new Map<string, StoredDraft & { claimedAt: number | null }>();

  #out({ claimedAt: _c, ...d }: StoredDraft & { claimedAt: number | null }): StoredDraft {
    return d;
  }
  async create(d: Omit<StoredDraft, "id" | "createdAt" | "status" | "result">) {
    const row = {
      ...d,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: "pending" as const,
      result: null,
      claimedAt: null,
    };
    this.#drafts.set(row.id, row);
    return this.#out(row);
  }
  async list(gitlabUserId: number, now: Date, status?: DraftStatus) {
    for (const d of this.#drafts.values()) {
      if (d.status === "pending" && Date.parse(d.expiresAt) <= now.getTime()) d.status = "expired";
    }
    return [...this.#drafts.values()]
      .filter((d) => d.gitlabUserId === gitlabUserId && (!status || d.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((d) => this.#out(d));
  }
  async get(gitlabUserId: number, id: string) {
    const d = this.#drafts.get(id);
    return d && d.gitlabUserId === gitlabUserId ? this.#out(d) : null;
  }
  async edit(gitlabUserId: number, id: string, preview: string, payload: DraftPayload) {
    const d = this.#drafts.get(id);
    if (!d || d.gitlabUserId !== gitlabUserId || d.status !== "pending" || !d.editable) return null;
    if (d.claimedAt !== null) return null;
    Object.assign(d, { preview, payload });
    return this.#out(d);
  }
  async claim(gitlabUserId: number, id: string, now: Date) {
    const d = this.#drafts.get(id);
    if (!d || d.gitlabUserId !== gitlabUserId || d.status !== "pending") return null;
    if (Date.parse(d.expiresAt) <= now.getTime()) return null;
    if (d.claimedAt !== null && now.getTime() - d.claimedAt < CLAIM_STALE_MS) return null;
    d.claimedAt = now.getTime();
    return this.#out(d);
  }
  async decide(id: string, status: Exclude<DraftStatus, "pending">, result: string | null) {
    const d = this.#drafts.get(id);
    if (d) Object.assign(d, { status, result });
  }
  async release(id: string, result: string | null) {
    const d = this.#drafts.get(id);
    if (d && d.status === "pending") Object.assign(d, { claimedAt: null, result });
  }
  async supersede(gitlabUserId: number, groupId: number, kind: DraftKind, title: string) {
    for (const d of this.#drafts.values()) {
      if (
        d.gitlabUserId === gitlabUserId &&
        d.groupId === groupId &&
        d.kind === kind &&
        d.title === title &&
        d.status === "pending" &&
        d.claimedAt === null
      ) {
        Object.assign(d, { status: "rejected", result: REPLACED });
      }
    }
  }
}

/**
 * Whether a request's outward write becomes a draft: it comes from an API token, and either
 * the token lacks write:direct or the team doesn't allow direct writes.
 */
export function asDraft(session: Session, settings: TeamSettings): boolean {
  return Boolean(
    session.via && (!session.via.scopes.includes("write:direct") || !settings.agents.allowDirect),
  );
}

/** Saves a draft for the token's person, due to expire after the team's set time. */
export async function saveDraft(
  drafts: DraftStore,
  session: Session,
  team: Team,
  settings: TeamSettings,
  d: { kind: DraftKind; title: string; preview: string; editable: boolean; payload: DraftPayload },
  now: Date,
) {
  // A newer draft of the same thing (say, a corrected standup) replaces the waiting one.
  await drafts.supersede(session.gitlabUserId, team.group.id, d.kind, d.title, now);
  return drafts.create({
    ...d,
    gitlabUserId: session.gitlabUserId,
    groupId: team.group.id,
    group: team.group.path,
    agent: session.via?.name ?? "an agent",
    expiresAt: new Date(now.getTime() + settings.agents.draftExpiryDays * 86_400_000).toISOString(),
  });
}

/**
 * Edited comment text as a GitLab note: a line starting with "/" would run as a quick action
 * (/close, /assign…) as the approver, so its slash is escaped.
 */
export const noteSafe = (text: string) => text.replace(/^(\s*)\//gm, "$1\\/");

/** A reference such as my-team/core#5 or my-team/core!34: project path, kind, IID. */
const REF = /^([\w.-]+(?:\/[\w.-]+)+)([#!])(\d+)$/;

const present = ({ gitlabUserId: _u, groupId: _g, payload: _p, ...d }: StoredDraft): Draft => d;

const idParam = z.object({ id: z.string().min(1).meta({ description: "Draft ID" }) });

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/drafts",
  tags: ["agents"],
  summary: "Your drafts: what agents would send as you, waiting for approval (or decided)",
  request: {
    query: z.object({
      status: z
        .enum(["pending", "approved", "rejected", "failed", "expired", "all"])
        .default("pending"),
    }),
  },
  responses: { 200: json(DraftsResponseSchema, "Drafts"), ...errors },
});
const editRoute = createRoute({
  method: "patch",
  path: "/api/v1/drafts/{id}",
  tags: ["agents"],
  summary: "Change a pending draft's text before sending it (from a browser)",
  request: {
    params: idParam,
    body: { required: true, content: { "application/json": { schema: DraftEditSchema } } },
  },
  responses: {
    200: json(DraftSchema, "Changed"),
    ...errors,
    409: json(z.object({ error: z.string(), message: z.string() }), "Not pending, or not editable"),
  },
});
const approveRoute = createRoute({
  method: "post",
  path: "/api/v1/drafts/{id}/approve",
  tags: ["agents"],
  summary: "Approve a draft: it's sent at once, as you (from a browser, never with a token)",
  request: { params: idParam },
  responses: {
    200: json(DraftSchema, "Sent, or failed (see status and result)"),
    ...errors,
    409: json(z.object({ error: z.string(), message: z.string() }), "Already decided, or expired"),
  },
});
const rejectRoute = createRoute({
  method: "post",
  path: "/api/v1/drafts/{id}/reject",
  tags: ["agents"],
  summary: "Reject a draft: nothing is sent (from a browser)",
  request: { params: idParam },
  responses: {
    200: json(DraftSchema, "Rejected"),
    ...errors,
    409: json(z.object({ error: z.string(), message: z.string() }), "Already decided, or expired"),
  },
});

export function registerDraftRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; gitlab: GitLabClient | null; drafts: DraftStore },
  clock: () => Date = () => new Date(),
) {
  const { drafts } = deps;

  /**
   * Sends a claimed draft as the approving person. "retry" is a failure worth trying again
   * (a network error, GitLab 5xx or 429): the draft stays pending. "failed" is for good.
   */
  async function send(
    session: Session,
    d: StoredDraft,
    /** The approver's browser cookie, so a replayed GitLab change runs as them. */
    cookie: string | undefined,
  ): Promise<{ outcome: "sent" | "failed" | "retry"; result: string }> {
    const availability = deps.availability;
    if (!availability)
      return { outcome: "failed", result: "OpenRituals isn't set up to send this" };
    // Still in the team: a person who has left can't send as a member.
    let lead = false;
    try {
      lead = (await availability.directory.team(session, d.group, { fresh: true })).me.lead;
    } catch (err) {
      if (err instanceof NotAMemberError) return { outcome: "failed", result: err.message };
      throw err;
    }
    const p = d.payload;
    if (p.kind === "replay") return replay(p, cookie);
    if (p.kind === "chat_post") {
      const url = await stored(availability.store.chatWebhook(d.groupId));
      if (!url) return { outcome: "failed", result: "This team has no chat webhook any more" };
      try {
        await (availability.postWebhook ?? postWebhook)(url, { text: p.text });
      } catch (err) {
        // The detail can name the webhook's host, which only leads may see.
        const detail = (err as Error).message;
        console.warn(`Chat post for group ${d.groupId} failed:`, detail);
        return {
          outcome: "retry",
          result: lead
            ? detail
            : "The chat post failed; ask a lead to check the team's chat webhook",
        };
      }
      return { outcome: "sent", result: "Posted to the team chat" };
    }
    const m = REF.exec(p.ref);
    if (!m) return { outcome: "failed", result: "Not a ticket or merge request reference" };
    if (!deps.gitlab) return { outcome: "failed", result: "GitLab isn't connected here" };
    if (!canWrite(session)) return { outcome: "failed", result: whyCantWrite(session) };
    let res: Response;
    try {
      res = await deps.gitlab.fetch(
        session,
        `/api/v4/projects/${encodeURIComponent(m[1] ?? "")}/${m[2] === "!" ? "merge_requests" : "issues"}/${m[3]}/notes`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body: p.body }),
        },
      );
    } catch {
      return { outcome: "retry", result: "GitLab couldn't be reached; try again" };
    }
    if (res.ok) return { outcome: "sent", result: `Commented on ${p.ref}` };
    return {
      outcome: res.status >= 500 || res.status === 429 ? "retry" : "failed",
      result: `GitLab answered ${res.status}`,
    };
  }

  /**
   * Runs a drafted GitLab change as the approver: the same request, through the same route
   * and its checks (lead, api scope, plan rules), with their browser session.
   */
  async function replay(
    p: Extract<DraftPayload, { kind: "replay" }>,
    cookie: string | undefined,
  ): Promise<{ outcome: "sent" | "failed" | "retry"; result: string }> {
    const res = await app.request(p.path, {
      method: p.method,
      headers: { ...(cookie && { cookie }), "content-type": "application/json" },
      body: JSON.stringify(p.body ?? {}),
    });
    const body = (await res.json().catch(() => null)) as {
      message?: string;
      results?: { ok: boolean }[];
    } | null;
    if (res.ok) {
      const results = body?.results;
      return {
        outcome: "sent",
        result: results
          ? `${results.filter((r) => r.ok).length} of ${results.length} done in GitLab`
          : "Done in GitLab",
      };
    }
    const why = body?.message ?? `It answered ${res.status}`;
    return { outcome: res.status >= 500 || res.status === 429 ? "retry" : "failed", result: why };
  }

  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    if (!session) return c.json(unauthenticated, 401);
    const { status } = c.req.valid("query");
    try {
      const list = await stored(
        drafts.list(session.gitlabUserId, clock(), status === "all" ? undefined : status),
      );
      return c.json({ drafts: list.map(present) }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(editRoute, async (c) => {
    const session = c.get("session");
    if (!session) return c.json(unauthenticated, 401);
    const denied = browserOnly(session);
    if (denied) return c.json(denied, 403);
    const { id } = c.req.valid("param");
    const { text } = c.req.valid("json");
    try {
      const d = await stored(drafts.get(session.gitlabUserId, id));
      if (!d) return c.json({ error: "not_found", message: "No such draft" }, 404);
      const payload: DraftPayload =
        d.payload.kind === "chat_post"
          ? { ...d.payload, text }
          : { ...d.payload, body: noteSafe(text) };
      const edited = await stored(drafts.edit(session.gitlabUserId, id, text, payload));
      if (!edited) {
        return c.json(
          { error: "not_pending", message: "Only a pending draft with text can be changed" },
          409,
        );
      }
      return c.json(present(edited), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(approveRoute, async (c) => {
    const session = c.get("session");
    if (!session) return c.json(unauthenticated, 401);
    const denied = browserOnly(session);
    if (denied) return c.json(denied, 403);
    const { id } = c.req.valid("param");
    try {
      const d = await stored(drafts.claim(session.gitlabUserId, id, clock()));
      if (!d) {
        const known = await stored(drafts.get(session.gitlabUserId, id));
        return known
          ? c.json(
              { error: "decided", message: "This draft was already decided, or has expired" },
              409,
            )
          : c.json({ error: "not_found", message: "No such draft" }, 404);
      }
      let sent: { outcome: "sent" | "failed" | "retry"; result: string };
      try {
        sent = await send(session, d, c.req.header("cookie"));
      } catch (err) {
        console.warn(`Sending draft ${d.id} failed:`, (err as Error).message);
        sent = { outcome: "retry", result: "Something went wrong sending it; try again" };
      }
      if (sent.outcome === "retry") {
        // Not sent: it stays waiting, with why, for another try.
        await stored(drafts.release(d.id, sent.result));
        return c.json(present({ ...d, status: "pending", result: sent.result }), 200);
      }
      const status = sent.outcome === "sent" ? "approved" : "failed";
      try {
        await stored(drafts.decide(d.id, status, sent.result, clock()));
      } catch (err) {
        // Already sent: say so rather than invite a second send. The claim lapses later.
        console.error(`Recording draft ${d.id} as ${status} failed:`, (err as Error).message);
      }
      return c.json(present({ ...d, status, result: sent.result }), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(rejectRoute, async (c) => {
    const session = c.get("session");
    if (!session) return c.json(unauthenticated, 401);
    const denied = browserOnly(session);
    if (denied) return c.json(denied, 403);
    const { id } = c.req.valid("param");
    try {
      const d = await stored(drafts.claim(session.gitlabUserId, id, clock()));
      if (!d) {
        const known = await stored(drafts.get(session.gitlabUserId, id));
        return known
          ? c.json(
              { error: "decided", message: "This draft was already decided, or has expired" },
              409,
            )
          : c.json({ error: "not_found", message: "No such draft" }, 404);
      }
      try {
        await stored(drafts.decide(d.id, "rejected", null, clock()));
      } catch (err) {
        await drafts.release(d.id, null).catch(() => undefined);
        throw err;
      }
      return c.json(present({ ...d, status: "rejected", result: null }), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/** The GitLab-changing routes an agent's request is drafted from, and how each reads. */
const GITLAB_WRITES: {
  match: RegExp;
  kind: "gitlab_issue" | "gitlab_change";
  title: string;
}[] = [
  {
    match: /^\/api\/v1\/plans\/commit$/,
    kind: "gitlab_change",
    title: "Commit the sprint plan to GitLab",
  },
  {
    match: /^\/api\/v1\/sessions\/apply$/,
    kind: "gitlab_change",
    title: "Carry out session decisions in GitLab",
  },
  {
    match: /^\/api\/v1\/sessions\/export$/,
    kind: "gitlab_change",
    title: "Write the session summary to the milestone",
  },
  {
    match: /^\/api\/v1\/retros\/([^/]+)\/actions\/([^/]+)\/approve$/,
    kind: "gitlab_issue",
    title: "Create an issue from a retro action",
  },
];

/** Paths the drafting middleware covers, for app.use. */
export const GITLAB_WRITE_PATHS = [
  "/api/v1/plans/commit",
  "/api/v1/sessions/apply",
  "/api/v1/sessions/export",
  "/api/v1/retros/:id/actions/:actionId/approve",
];

/**
 * Drafts an agent's GitLab change instead of making it (#31): for a token request the team
 * wants drafted, by a lead whose sign-in can write, the request is saved for them to approve
 * and answered 202 with the draft. Anything else (browser requests, direct-allowed tokens,
 * requests the route would refuse anyway) goes on to the route, which answers as usual.
 */
export function draftGitLabWrites(deps: {
  availability: AvailabilityDeps | null;
  drafts: DraftStore;
  retros: RetroStore | null;
  now: () => Date;
}) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const session = c.get("session");
    const url = new URL(c.req.url);
    const write = GITLAB_WRITES.find((w) => w.match.test(url.pathname));
    const group = url.searchParams.get("group");
    const availability = deps.availability;
    if (!session?.via || c.req.method !== "POST" || !write || !group || !availability) {
      return next();
    }
    let team: Team;
    let lead: boolean;
    try {
      const t = await availability.directory.team(session, group, { fresh: true });
      team = t.team;
      lead = t.me.lead;
    } catch {
      return next(); // the route says why (not a member, GitLab down…)
    }
    const settings = await settingsOf(availability, team);
    // Not drafted: direct writes allowed, or the route will refuse it anyway (and say why).
    if (!asDraft(session, settings) || !lead || !scopesCanWrite(session.scopes)) return next();
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const milestone = url.searchParams.get("milestone") ?? "";
    const lines: string[] = [];
    if (url.pathname.endsWith("/plans/commit")) {
      const plan = await stored(availability.store.getPlan(team.group.id, milestone));
      for (const i of plan?.items ?? []) {
        lines.push(
          `${i.ref} → ${i.assignees.join(", ") || "unassigned"} · ${i.startDate ?? "no start"} – ${i.dueDate ?? "no due date"}`,
        );
      }
      if (typeof body.overrideReason === "string") lines.push(`Override: ${body.overrideReason}`);
    } else if (url.pathname.endsWith("/sessions/apply")) {
      const state = await stored(availability.store.getSession(team.group.id, milestone));
      for (const [ref, decision] of Object.entries(state?.decisions ?? {})) {
        lines.push(`${ref}: ${decision.replaceAll("_", " ")}`);
      }
    } else if (url.pathname.endsWith("/sessions/export")) {
      const state = await stored(availability.store.getSession(team.group.id, milestone));
      lines.push("Into the milestone's description, between OpenRituals' markers:");
      if (state?.notes) lines.push(state.notes);
    } else {
      const [, retroId, actionId] = url.pathname.match(write.match) ?? [];
      const action =
        retroId && deps.retros
          ? (await deps.retros.actions(retroId)).find((a) => a.id === actionId)
          : undefined;
      lines.push(action?.text ?? "A retro action");
      lines.push(
        `Project: ${String(body.project ?? "")}` +
          (action?.owner ? ` · owner: ${action.owner}` : "") +
          (action?.dueDate ? ` · due: ${action.dueDate}` : ""),
      );
    }
    const draft = await stored(
      saveDraft(
        deps.drafts,
        session,
        team,
        settings,
        {
          kind: write.kind,
          title: write.title,
          preview: lines.join("\n") || write.title,
          editable: false,
          payload: { kind: "replay", method: "POST", path: url.pathname + url.search, body },
        },
        deps.now(),
      ),
    );
    return c.json(present(draft), 202);
  });
}
