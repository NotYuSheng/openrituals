import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type Draft,
  DraftEditSchema,
  type DraftKind,
  DraftSchema,
  type DraftSource,
  type DraftStatus,
  DraftsResponseSchema,
  EstimatesInputSchema,
  NewSprintSchema,
  RefineEditInputSchema,
  RefineNewInputSchema,
  scopesCanWrite,
  type TeamSettings,
} from "@openrituals/shared";
import { createMiddleware } from "hono/factory";
import type { Sql } from "postgres";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { browserOnly, canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import { badCursor, cursorParam, decodeCursor, limitParam, pageOf, UUID_ID } from "../paging.js";
import { CHAT_FAILED, chatTarget, sendChat } from "./chat.js";
import { NotAMemberError, type Team } from "./directory.js";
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
  | { kind: "chat_post"; groupId: number; text: string; standup?: StandupOrigin }
  | { kind: "ticket_comment"; ref: string; body: string; standup?: StandupOrigin }
  /** A GitLab change (plan commit, session decisions or export, retro issue): the request
   * itself, replayed as the approving person from their browser. */
  | { kind: "replay"; method: string; path: string; body: unknown };

/**
 * The standup a chat post or ticket comment was drafted from (#203): when that update has been
 * deleted (or deleted and posted again), the draft isn't sent.
 */
export interface StandupOrigin {
  owner: number;
  date: string;
  postedAt: string | null;
}

export interface StoredDraft extends Omit<Draft, "changeIn"> {
  gitlabUserId: number;
  groupId: number;
  payload: DraftPayload;
}

export interface DraftStore {
  create(d: Omit<StoredDraft, "id" | "createdAt" | "status" | "result">): Promise<StoredDraft>;
  /**
   * Someone's drafts, newest first (pending ones past their time are marked expired first):
   * all, one status, or the decided ones (any but pending);
   * `limit` of them, older than `before` when given (#207).
   */
  list(
    gitlabUserId: number,
    now: Date,
    status?: DraftStatus | "decided",
    page?: { limit: number; before?: { at: string; id: string } },
  ): Promise<StoredDraft[]>;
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
  /** Back to pending with a new preview: what it would do changed since it was drafted. */
  repreview(id: string, preview: string, result: string): Promise<void>;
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

  async list(
    gitlabUserId: number,
    now: Date,
    status?: DraftStatus | "decided",
    page: { limit: number; before?: { at: string; id: string } } = { limit: 200 },
  ) {
    await this.sql`
      update drafts set status = 'expired', decided_at = ${now}
      where gitlab_user_id = ${gitlabUserId} and status = 'pending' and expires_at <= ${now}`;
    const sql = this.sql;
    const which =
      status === "decided"
        ? sql`and status <> 'pending'`
        : status
          ? sql`and status = ${status}`
          : sql``;
    // To the millisecond, as cursors carry it (#207): rows in one millisecond are never skipped.
    const after = page.before
      ? sql`and (date_trunc('milliseconds', created_at), id) < (${page.before.at}::timestamptz, ${page.before.id}::uuid)`
      : sql``;
    const rows = await sql<DraftRow[]>`
      select ${sql.unsafe(COLUMNS)} from drafts
      where gitlab_user_id = ${gitlabUserId} ${which} ${after}
      order by date_trunc('milliseconds', created_at) desc, id desc limit ${page.limit}`;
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

  async repreview(id: string, preview: string, result: string) {
    await this.sql`
      update drafts set decided_at = null, preview = ${preview}, result = ${result}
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
  async list(
    gitlabUserId: number,
    now: Date,
    status?: DraftStatus | "decided",
    page: { limit: number; before?: { at: string; id: string } } = { limit: 200 },
  ) {
    for (const d of this.#drafts.values()) {
      if (d.status === "pending" && Date.parse(d.expiresAt) <= now.getTime()) d.status = "expired";
    }
    const before = page.before;
    return [...this.#drafts.values()]
      .filter(
        (d) =>
          d.gitlabUserId === gitlabUserId &&
          (!status || (status === "decided" ? d.status !== "pending" : d.status === status)) &&
          (!before || d.createdAt < before.at || (d.createdAt === before.at && d.id < before.id)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      .slice(0, page.limit)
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
  async repreview(id: string, preview: string, result: string) {
    const d = this.#drafts.get(id);
    if (d && d.status === "pending") Object.assign(d, { claimedAt: null, preview, result });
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
 * What happens to a request's outward write of one kind (#128): a browser sign-in writes; an
 * API token writes at once only when the team allows it for that kind and the token has
 * write:direct, drafts it when the team asks for approval (or the token lacks write:direct),
 * and can't do it at all when the team has it off.
 */
export function agentWrite(
  session: Session,
  settings: TeamSettings,
  kind: DraftKind,
): "write" | "draft" | "off" {
  if (!session.via) return "write";
  const mode = settings.agents.writes[kind];
  if (mode === "off") return "off";
  if (mode === "direct" && session.via.scopes.includes("write:direct")) return "write";
  return "draft";
}

/** What an agent is told when its team has a kind of write off. */
export const AGENTS_OFF: Record<DraftKind, string> = {
  chat_post: "This team doesn't let agents post to its chat",
  ticket_comment: "This team doesn't let agents comment on tickets",
  gitlab_issue: "This team doesn't let agents create GitLab issues",
  gitlab_change: "This team doesn't let agents change GitLab",
  gitlab_milestone: "This team doesn't let agents create sprints",
};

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

/** Where a drafted GitLab change can be changed in OpenRituals before approving. */
export function sourceOf(p: DraftPayload): DraftSource | null {
  if (p.kind !== "replay") return null;
  const url = new URL(p.path, "http://openrituals.invalid");
  const milestone = url.searchParams.get("milestone");
  if (url.pathname.endsWith("/plans/commit")) return { page: "planning", milestone, retro: null };
  if (
    /\/sessions\/(apply|export|feedback|refinement\/(ready|note|issue|issues))$/.test(url.pathname)
  ) {
    return { page: "session", milestone, retro: null };
  }
  const retro = url.pathname.match(/^\/api\/v1\/retros\/([^/]+)\//)?.[1];
  return retro ? { page: "retro", milestone: null, retro } : null;
}

const present = ({ gitlabUserId: _u, groupId: _g, payload, ...d }: StoredDraft): Draft => ({
  ...d,
  changeIn: sourceOf(payload),
});

/** What a draft's result says when its preview was brought up to date. */
export const REPREVIEWED = "Changed since it was drafted: this is what approving sends now";

/** Approve's optional body (read by hand, so a bodiless POST still works). */
const ApproveSchema = z.object({ preview: z.string().max(100_000).optional() });

const idParam = z.object({ id: z.string().min(1).meta({ description: "Draft ID" }) });

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/drafts",
  tags: ["agents"],
  summary: "Your drafts: what agents would send as you, waiting for approval (or decided)",
  request: {
    query: z.object({
      status: z
        .enum(["pending", "approved", "rejected", "failed", "expired", "decided", "all"])
        .default("pending")
        .meta({ description: "decided: any but pending (the Inbox's history)" }),
      limit: limitParam(200, 200),
      cursor: cursorParam,
      current: z
        .enum(["true", "false"])
        .default("false")
        .transform((v) => v === "true")
        .meta({
          description:
            "Show waiting GitLab changes as they'd be sent now (the plan, session or action may have changed); send that preview back when approving",
        }),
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
  description:
    'Optional JSON body `{"preview": "…"}`: the preview you approve, as shown to you. If what would be sent differs, nothing is sent: the draft comes back pending with the new preview.',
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
  deps: {
    availability: AvailabilityDeps | null;
    gitlab: GitLabClient | null;
    drafts: DraftStore;
    retros?: RetroStore | null;
  },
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
    /** The preview the approver saw, when they say; otherwise the stored one. */
    seen: string | undefined,
  ): Promise<{
    outcome: "sent" | "failed" | "retry" | "changed";
    result: string;
    preview?: string;
  }> {
    const availability = deps.availability;
    if (!availability)
      return { outcome: "failed", result: "OpenRituals isn't set up to send this" };
    // Still in the team: a person who has left can't send as a member.
    let lead = false;
    let team: Team;
    try {
      const t = await availability.directory.team(session, d.group, { fresh: true });
      lead = t.me.lead;
      team = t.team;
    } catch (err) {
      if (err instanceof NotAMemberError) return { outcome: "failed", result: err.message };
      throw err;
    }
    const settings = await settingsOf(availability, team);
    // The team may have stopped agents doing this kind since it was drafted (#128).
    if (settings.agents.writes[d.kind] === "off") {
      return { outcome: "failed", result: `${AGENTS_OFF[d.kind]} any more` };
    }
    // Or stopped adding standups to tickets (#133).
    if (d.payload.kind === "ticket_comment" && !settings.standup.ticketComments) {
      return {
        outcome: "failed",
        result: "This team doesn't add standups to its tickets any more",
      };
    }
    const p = d.payload;
    if (p.kind === "replay") {
      // Send only what the person saw: if the plan, decisions or action changed since, show
      // them the new preview instead.
      const url = new URL(p.path, "http://openrituals.invalid");
      const now = await describeWrite(
        { availability, retros: deps.retros ?? null },
        team,
        url.pathname,
        url.searchParams,
        (p.body ?? {}) as Record<string, unknown>,
      );
      if (!now)
        return {
          outcome: "failed",
          result: "This can't be done any more (what it changes is gone)",
        };
      if (now.preview !== (seen ?? d.preview)) {
        return {
          outcome: "changed",
          result: `It changed since ${seen === undefined ? "it was drafted" : "you saw it"}: check the new preview and approve again`,
          preview: now.preview,
        };
      }
      return replay(p, cookie);
    }
    // Text edited elsewhere (another tab) since the approver saw it: show them, don't send.
    if (seen !== undefined && seen !== d.preview) {
      return {
        outcome: "changed",
        result: "It changed since you saw it: check the text and approve again",
        preview: d.preview,
      };
    }
    if (p.standup) {
      const { owner, date, postedAt } = p.standup;
      const still = (await stored(availability.store.standups(team.group.id, date, date))).some(
        (e) => e.gitlabUserId === owner && !e.notWorking && (e.postedAt ?? null) === postedAt,
      );
      if (!still) {
        return { outcome: "failed", result: "The standup it was drafted from has been deleted" };
      }
    }
    if (p.kind === "chat_post") {
      const target = await stored(chatTarget(availability, d.groupId));
      if (!target) return { outcome: "failed", result: "This team has no chat set up any more" };
      try {
        await sendChat(availability, target, { text: p.text });
      } catch (err) {
        // The detail can name the webhook's host, which only leads may see.
        const detail = (err as Error).message;
        console.warn(`Chat post for group ${d.groupId} failed:`, detail);
        return { outcome: "retry", result: lead ? detail : CHAT_FAILED };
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
      error?: string;
      message?: string;
      results?: { ok: boolean; ref?: string; error?: string | null }[];
    } | null;
    if (res.ok) {
      const results = body?.results;
      if (!results) return { outcome: "sent", result: "Done in GitLab" };
      const ok = results.filter((r) => r.ok).length;
      // Which failed and why, not only how many (#341).
      const failed = results
        .filter((r) => !r.ok)
        .map((r) => (r.ref ? `${r.ref}${r.error ? ` (${r.error})` : ""}` : (r.error ?? "")))
        .filter(Boolean);
      const said = `${ok} of ${results.length} done in GitLab${failed.length ? `; not done: ${failed.join(", ")}` : ""}`;
      // Nothing went through: not "sent", whatever the status code.
      return { outcome: ok === 0 && results.length > 0 ? "failed" : "sent", result: said };
    }
    const why = body?.message ?? `It answered ${res.status}`;
    // GitLab being down or busy (also when a route words it as a refusal) is worth retrying.
    const busy =
      res.status >= 500 || res.status === 429 || /answered (5\d\d|429)\b/.test(body?.message ?? "");
    return { outcome: busy ? "retry" : "failed", result: why };
  }

  /**
   * A waiting GitLab change as it would be sent now (#31): the person may have changed the
   * plan, session or action since. Only shown, never saved: approving sends what the person
   * saw (it checks the preview they approve against what's stored then). Best effort: if it
   * can't be worked out, the stored preview stays.
   */
  async function current(
    session: Session,
    d: StoredDraft,
    teams: Map<string, Promise<Team>>,
  ): Promise<Draft> {
    const p = d.payload;
    const availability = deps.availability;
    if (d.status !== "pending" || p.kind !== "replay" || !availability) return present(d);
    try {
      let team = teams.get(d.group);
      if (!team) {
        team = availability.directory.team(session, d.group).then((t) => t.team);
        teams.set(d.group, team);
      }
      const url = new URL(p.path, "http://openrituals.invalid");
      const now = await describeWrite(
        { availability, retros: deps.retros ?? null },
        await team,
        url.pathname,
        url.searchParams,
        (p.body ?? {}) as Record<string, unknown>,
      );
      if (!now || now.preview === d.preview) return present(d);
      return present({
        ...d,
        title: now.title,
        preview: now.preview,
        result: d.result ? `${REPREVIEWED}. Before: ${d.result}` : REPREVIEWED,
      });
    } catch {
      return present(d);
    }
  }

  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    if (!session) return c.json(unauthenticated, 401);
    const { status, current: current_, limit, cursor } = c.req.valid("query");
    const before = cursor ? decodeCursor(cursor, UUID_ID) : null;
    if (cursor && !before) return c.json(badCursor, 400);
    try {
      const fetched = await stored(
        drafts.list(session.gitlabUserId, clock(), status === "all" ? undefined : status, {
          limit: limit + 1,
          ...(before && { before }),
        }),
      );
      // Older ones on request (#207).
      const { items: list, next } = pageOf(fetched, limit, (d) => ({ at: d.createdAt, id: d.id }));
      if (!current_) return c.json({ drafts: list.map(present), next }, 200);
      const teams = new Map<string, Promise<Team>>();
      return c.json(
        { drafts: await Promise.all(list.map((d) => current(session, d, teams))), next },
        200,
      );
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
      c.set("auditGroup", d.group);
      c.set("auditDetail", d.title);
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
      // The body is optional: without it, the stored preview is what was approved.
      const raw = await c.req.json().catch(() => ({}));
      const asked = ApproveSchema.safeParse(raw ?? {});
      if (!asked.success) {
        return c.json({ error: "invalid_request", message: z.prettifyError(asked.error) }, 400);
      }
      const seen = asked.data.preview;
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
      c.set("auditGroup", d.group);
      c.set("auditDetail", d.title);
      let sent: Awaited<ReturnType<typeof send>>;
      try {
        sent = await send(session, d, c.req.header("cookie"), seen);
      } catch (err) {
        console.warn(`Sending draft ${d.id} failed:`, (err as Error).message);
        sent = { outcome: "retry", result: "Something went wrong sending it; try again" };
      }
      if (sent.outcome === "changed") {
        c.set("auditOutcome", "refused");
        c.set("auditDetail", `${d.title}: not sent, it changed since it was seen`);
        await stored(drafts.repreview(d.id, sent.preview ?? d.preview, sent.result));
        return c.json(
          present({
            ...d,
            status: "pending",
            preview: sent.preview ?? d.preview,
            result: sent.result,
          }),
          200,
        );
      }
      if (sent.outcome === "retry") {
        c.set("auditOutcome", "failed");
        c.set("auditDetail", `${d.title}: not sent yet (still waiting), ${sent.result}`);
        // Not sent: it stays waiting, with why, for another try.
        await stored(drafts.release(d.id, sent.result));
        return c.json(present({ ...d, status: "pending", result: sent.result }), 200);
      }
      const status = sent.outcome === "sent" ? "approved" : "failed";
      if (status === "failed") c.set("auditOutcome", "failed");
      c.set(
        "auditDetail",
        `${d.title}: ${status === "approved" ? "sent" : "failed"}, ${sent.result}`,
      );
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
      c.set("auditGroup", d.group);
      c.set("auditDetail", d.title);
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

type GitLabWriteKind = "gitlab_issue" | "gitlab_change" | "ticket_comment" | "gitlab_milestone";

/** The GitLab-changing routes an agent's request is drafted from, and what kind each is. */
const GITLAB_WRITES: {
  match: RegExp;
  kind: GitLabWriteKind | ((body: Record<string, unknown>) => GitLabWriteKind);
}[] = [
  { match: /^\/api\/v1\/plans\/commit$/, kind: "gitlab_change" },
  // A new sprint (#175): a group milestone.
  { match: /^\/api\/v1\/milestones$/, kind: "gitlab_milestone" },
  // The review's feedback (#236): a new ticket is an issue; a comment is a ticket comment, so
  // the team's setting for agents' comments applies.
  {
    match: /^\/api\/v1\/sessions\/feedback$/,
    kind: (body) => (body.kind === "ticket" ? "gitlab_issue" : "ticket_comment"),
  },
  // Refinement (#238): marking a ticket ready changes its labels; a note is a comment.
  { match: /^\/api\/v1\/sessions\/refinement\/ready$/, kind: "gitlab_change" },
  { match: /^\/api\/v1\/sessions\/refinement\/note$/, kind: "ticket_comment" },
  // Estimates (#341) change the tickets.
  { match: /^\/api\/v1\/sessions\/refinement\/estimates$/, kind: "gitlab_change" },
  // Refinement before the session (#349): editing changes a ticket; creating makes an issue.
  { match: /^\/api\/v1\/sessions\/refinement\/issue$/, kind: "gitlab_change" },
  { match: /^\/api\/v1\/sessions\/refinement\/issues$/, kind: "gitlab_issue" },
  { match: /^\/api\/v1\/sessions\/apply$/, kind: "gitlab_change" },
  // Closing the sprint's milestone (#448).
  { match: /^\/api\/v1\/sessions\/close-milestone$/, kind: "gitlab_change" },
  // A ticket proposed for the review, created when the team agrees (#424).
  { match: /^\/api\/v1\/sessions\/review\/proposals\/([^/]+)\/create$/, kind: "gitlab_issue" },
  { match: /^\/api\/v1\/sessions\/export$/, kind: "gitlab_change" },
  { match: /^\/api\/v1\/retros\/([^/]+)\/actions\/([^/]+)\/approve$/, kind: "gitlab_issue" },
];

/** Paths the drafting middleware covers, for app.use. */
export const GITLAB_WRITE_PATHS = [
  "/api/v1/plans/commit",
  "/api/v1/milestones",
  "/api/v1/sessions/apply",
  "/api/v1/sessions/close-milestone",
  "/api/v1/sessions/export",
  "/api/v1/sessions/feedback",
  "/api/v1/sessions/review/proposals/:id/create",
  "/api/v1/sessions/refinement/ready",
  "/api/v1/sessions/refinement/note",
  "/api/v1/sessions/refinement/estimates",
  "/api/v1/sessions/refinement/issue",
  "/api/v1/sessions/refinement/issues",
  "/api/v1/retros/:id/actions/:actionId/approve",
];

/** The start of a text, on one line, for a draft's title. */
const excerpt = (text: string, n = 60) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > n ? `${line.slice(0, n - 1)}…` : line;
};

const kindOf = (w: (typeof GITLAB_WRITES)[number], body: Record<string, unknown>) =>
  typeof w.kind === "function" ? w.kind(body) : w.kind;

/**
 * Why a request must not write itself, or null when it may (#31, #128): it comes from a token
 * the team's setting doesn't let write this kind at once (drafts_required), or doesn't let do
 * it at all (agents_off). The GitLab-changing routes check this themselves too, so the
 * drafting middleware is never the only thing standing between a token and GitLab.
 */
export async function agentRefusal(
  availability: AvailabilityDeps,
  session: Session,
  team: Team,
  kind: GitLabWriteKind,
): Promise<{ error: "drafts_required" | "agents_off"; message: string } | null> {
  if (!session.via) return null;
  const mode = agentWrite(session, await settingsOf(availability, team), kind);
  if (mode === "off") return { error: "agents_off", message: AGENTS_OFF[kind] };
  if (mode === "draft") return { error: "drafts_required", message: UNDRAFTED };
  return null;
}

/** What a route says when a token's write reached it undrafted: it never writes then. */
export const UNDRAFTED =
  "From this token, this change needs its person's approval, and it wasn't drafted; try again";

/** "milestone 3", from gid://gitlab/Milestone/3. */
const milestoneLabel = (gid: string) => `milestone ${gid.slice(gid.lastIndexOf("/") + 1)}`;

/**
 * What a GitLab change would do, as a draft's title and preview, from what's stored now; null
 * when it can't be drafted (the route will refuse it: no plan, not the team's retro, a project
 * outside the group…). Used when drafting, and again when approving, to send only what was seen.
 */
export async function describeWrite(
  deps: { availability: AvailabilityDeps; retros: RetroStore | null },
  team: Team,
  path: string,
  query: URLSearchParams,
  body: Record<string, unknown>,
): Promise<{ kind: GitLabWriteKind; title: string; preview: string } | null> {
  const write = GITLAB_WRITES.find((w) => w.match.test(path));
  if (!write) return null;
  const kind = kindOf(write, body);
  const { store } = deps.availability;
  const milestone = query.get("milestone") ?? "";
  const lines: string[] = [];
  if (path.endsWith("/plans/commit")) {
    if (!milestone) return null;
    const plan = await stored(store.getPlan(team.group.id, milestone));
    if (!plan?.items.length) return null;
    for (const i of plan.items) {
      lines.push(
        `${i.ref} → ${i.assignees.join(", ") || "unassigned"} · ${i.startDate ?? "no start"} – ${i.dueDate ?? "no due date"}`,
      );
    }
    if ((await settingsOf(deps.availability, team)).planning.backlogLabel) {
      lines.push(
        "Status labels change too: To Do on planned tickets not started yet, Backlog on To Do ones taken out, and any sorting saved with the plan",
      );
    }
    if (typeof body.overrideReason === "string") lines.push(`Override: ${body.overrideReason}`);
    return {
      kind,
      title: `Commit the sprint plan to GitLab (${milestoneLabel(milestone)})`,
      preview: lines.join("\n"),
    };
  }
  if (path === "/api/v1/milestones") {
    // One the route would refuse isn't drafted: it says why at once.
    const sprint = NewSprintSchema.safeParse(body);
    if (!sprint.success) return null;
    const { title, startDate, dueDate, description } = sprint.data;
    return {
      kind,
      title: `Create sprint ${excerpt(title)} in ${team.group.path}`,
      preview: [`${startDate} – ${dueDate}`, description].filter(Boolean).join("\n\n"),
    };
  }
  if (path.endsWith("/sessions/refinement/ready") || path.endsWith("/sessions/refinement/note")) {
    // Checked again by the route when it's approved: the ticket must be up for refinement.
    const ref = typeof body.ref === "string" ? body.ref : "";
    if (!milestone || !ref) return null;
    if (path.endsWith("/ready")) {
      if (typeof body.ready !== "boolean") return null;
      return {
        kind,
        // One title either way, so a newer draft for the ticket replaces the older one.
        title: `Ready for a sprint: ${ref}`,
        preview: body.ready
          ? "Mark it ready: adds the team's Ready label"
          : "Mark it not ready: takes its Ready labels off",
      };
    }
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return null;
    return { kind, title: `Comment on ${ref} from refinement: ${excerpt(text)}`, preview: text };
  }
  if (path.endsWith("/sessions/refinement/estimates")) {
    // Checked again by the route when it's approved: each ticket in refinement, and a lead's or
    // its assignee's, with no estimate yet unless the assignee replaces the one they saw.
    // One the route would refuse isn't drafted: it says why at once.
    const parsed = EstimatesInputSchema.safeParse(body);
    if (!milestone || !parsed.success) return null;
    const { estimates } = parsed.data;
    const refs = estimates.map((e) => e.ref).sort();
    return {
      kind,
      // The sprint and the tickets: a corrected batch replaces its own, never another's.
      title: excerpt(`Estimates (${milestoneLabel(milestone)}): ${refs.join(", ")}`, 300),
      preview: estimates.map((e) => `${e.ref}: ${e.days} d`).join("\n"),
    };
  }
  if (path.endsWith("/sessions/refinement/issue")) {
    // Checked again by the route when it's approved: the ticket must be up for refinement.
    const parsed = RefineEditInputSchema.safeParse(body);
    if (!milestone || !parsed.success) return null;
    const e = parsed.data;
    const said = (v: string | null) => v ?? "none";
    if (e.title !== undefined) lines.push(`Title: ${e.title}`);
    if (e.estimateDays !== undefined) lines.push(`Estimate: ${e.estimateDays} d`);
    if (e.priority !== undefined) lines.push(`Priority: ${said(e.priority)}`);
    if (e.assignee !== undefined) lines.push(`Assignee: ${e.assignee ?? "nobody"}`);
    if (e.startDate !== undefined) lines.push(`Start: ${said(e.startDate)}`);
    if (e.dueDate !== undefined) lines.push(`Due: ${said(e.dueDate)}`);
    if (e.description !== undefined) lines.push("", "Description:", e.description);
    // The fields in the title: a corrected edit of the same fields replaces the older draft,
    // and an edit of other fields doesn't (review).
    const fields = (
      [
        ["title", e.title],
        ["description", e.description],
        ["estimate", e.estimateDays],
        ["priority", e.priority],
        ["assignee", e.assignee],
        ["start date", e.startDate],
        ["due date", e.dueDate],
      ] as const
    )
      .filter(([, v]) => v !== undefined)
      .map(([name]) => name);
    return {
      kind,
      title: `Edit ${e.ref} from refinement: ${fields.join(", ")}`,
      preview: lines.join("\n"),
    };
  }
  if (path.endsWith("/sessions/refinement/issues")) {
    const parsed = RefineNewInputSchema.safeParse(body);
    if (!milestone || !parsed.success) return null;
    const n = parsed.data;
    return {
      kind,
      title: `Create an issue to refine in ${n.project}: ${excerpt(n.title)}`,
      preview: [
        n.place === "backlog" ? "In the backlog" : "In the next sprint",
        ...(n.priority ? [`Priority: ${n.priority}`] : []),
        ...(n.estimateDays ? [`Estimate: ${n.estimateDays} d`] : []),
        ...(n.labels?.length ? [`Labels: ${n.labels.join(", ")}`] : []),
        "",
        n.description,
      ].join("\n"),
    };
  }
  if (path.endsWith("/sessions/feedback")) {
    // Checked again by the route when it's approved: the ticket must be in the session.
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const ref = typeof body.ref === "string" ? body.ref : "";
    if (!milestone || !text || !ref) return null;
    if (body.kind === "ticket") {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title) return null;
      return {
        kind,
        title: `Create an issue from the review: ${excerpt(title)} (${excerpt(text, 30)})`,
        preview: [
          `In the project of ${ref}`,
          // What's written with it (#470 review): the approver sees all of it.
          ...(typeof body.estimateDays === "number" && body.estimateDays > 0
            ? [`Estimate: ${body.estimateDays} d`]
            : []),
          ...(Array.isArray(body.labels) && body.labels.length
            ? [`Labels: ${body.labels.filter((l) => typeof l === "string").join(", ")}`]
            : []),
          "",
          text,
        ].join("\n"),
      };
    }
    // The text in the title: drafts with the same title replace each other.
    return { kind, title: `Comment on ${ref} from the review: ${excerpt(text)}`, preview: text };
  }
  if (path.endsWith("/sessions/close-milestone")) {
    if (!milestone) return null;
    return {
      kind,
      // Which one, so drafts for two sprints never replace each other (#449 review).
      title: `Close the sprint's milestone in GitLab (${milestoneLabel(milestone)})`,
      preview: `Close ${milestoneLabel(milestone)} in GitLab, so pages move on to the next sprint.`,
    };
  }
  const proposal = /\/sessions\/review\/proposals\/([^/]+)\/create$/.exec(path);
  if (proposal) {
    if (!milestone) return null;
    const state = await stored(store.getSession(team.group.id, milestone));
    const p = state?.review?.proposals?.find((x) => x.id === proposal[1]);
    if (!p || p.status !== "proposed") return null;
    // Its id in the title, so two proposals alike never replace each other's draft.
    return {
      kind,
      title: `Create an issue proposed for the review in ${p.project}: ${excerpt(p.title)} (${p.id.slice(0, 8)})`,
      preview: [
        `In ${p.project}`,
        `Title: ${p.title}`,
        ...(p.estimateDays ? [`Estimate: ${p.estimateDays} d`] : []),
        ...(p.labels?.length ? [`Labels: ${p.labels.join(", ")}`] : []),
        "",
        p.text || "(no description)",
      ].join("\n"),
    };
  }
  if (path.endsWith("/sessions/apply") || path.endsWith("/sessions/export")) {
    if (!milestone) return null;
    const state = await stored(store.getSession(team.group.id, milestone));
    if (!state) return null;
    if (path.endsWith("/apply")) {
      const decisions = Object.entries(state.decisions);
      if (!decisions.length) return null;
      for (const [ref, decision] of decisions)
        lines.push(`${ref}: ${decision.replaceAll("_", " ")}`);
      return {
        kind,
        title: `Carry out session decisions in GitLab (${milestoneLabel(milestone)})`,
        preview: lines.join("\n"),
      };
    }
    lines.push("Into the milestone's description, between OpenRituals' markers:");
    if (state.notes) lines.push(state.notes);
    return {
      kind,
      title: `Write the session summary to the milestone (${milestoneLabel(milestone)})`,
      preview: lines.join("\n"),
    };
  }
  // A retro action's issue: only the team's own retro, an action on it, a project in the group.
  const [, retroId, actionId] = path.match(write.match) ?? [];
  const project = typeof body.project === "string" ? body.project : "";
  if (
    !retroId ||
    !deps.retros ||
    !project.toLowerCase().startsWith(`${team.group.path.toLowerCase()}/`)
  ) {
    return null;
  }
  const retro = await deps.retros.get(retroId);
  if (!retro || retro.groupId !== team.group.id) return null;
  const action = (await deps.retros.actions(retroId)).find((a) => a.id === actionId);
  if (!action) return null;
  lines.push(action.text);
  lines.push(
    `Project: ${project}` +
      (action.owner ? ` · owner: ${action.owner}` : "") +
      (action.dueDate ? ` · due: ${action.dueDate}` : ""),
  );
  return {
    kind,
    title: `Create an issue: ${action.text.length > 60 ? `${action.text.slice(0, 59)}…` : action.text}`,
    preview: lines.join("\n"),
  };
}

/**
 * Drafts an agent's GitLab change instead of making it (#31): for a token request the team
 * wants drafted, by a lead whose sign-in can write, the request is saved for them to approve
 * and answered 202 with the draft. It matches the decoded path the router uses, and fails
 * closed: an error here is answered, never passed on to a route that might write.
 */
export function draftGitLabWrites(deps: {
  availability: AvailabilityDeps | null;
  drafts: DraftStore;
  retros: RetroStore | null;
  now: () => Date;
}) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const session = c.get("session");
    const availability = deps.availability;
    // Every drafted route is a POST, but for editing an issue in refinement (#349), a PATCH.
    const method = c.req.method;
    if (!session?.via || (method !== "POST" && method !== "PATCH") || !availability) {
      return next();
    }
    const path = c.req.path; // decoded, as the router matched it
    if (!GITLAB_WRITES.some((w) => w.match.test(path))) return next();
    const query = new URL(c.req.url).searchParams;
    const group = query.get("group");
    if (!group) return next(); // the route refuses it (no group): nothing is written
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const settings = await settingsOf(availability, team);
      const write = GITLAB_WRITES.find((w) => w.match.test(path));
      // Read once here (Hono keeps it for the route): some routes' kind depends on it.
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const kind = write ? kindOf(write, body) : null;
      const mode = kind ? agentWrite(session, settings, kind) : "write";
      if (mode === "off" && kind) {
        return c.json({ error: "agents_off", message: AGENTS_OFF[kind] }, 403);
      }
      // Not drafted: direct writes allowed (the route writes), or the route refuses anyway.
      // Creating a sprint is up to GitLab's permissions, not the team's leads (#175).
      // Nor is refinement's editing and creating (#349): the whole team refines. Nor an
      // assignee's estimate on their own ticket (#392): the route checks each ticket.
      const leadsOnly =
        kind !== "gitlab_milestone" && !/\/sessions\/refinement\/(issues?|estimates)$/.test(path);
      if (mode === "write" || (leadsOnly && !me.lead) || !scopesCanWrite(session.scopes)) {
        return next();
      }
      const what = await describeWrite(
        { availability, retros: deps.retros },
        team,
        path,
        query,
        body,
      );
      if (!what) return next(); // the route says why; its own check stops any write
      const url = new URL(c.req.url);
      const draft = await stored(
        saveDraft(
          deps.drafts,
          session,
          team,
          settings,
          {
            kind: what.kind,
            title: what.title,
            preview: what.preview,
            editable: false,
            payload: { kind: "replay", method, path: url.pathname + url.search, body },
          },
          deps.now(),
        ),
      );
      c.set("auditDetail", what.title);
      return c.json(present(draft), 202);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
