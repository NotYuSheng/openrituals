import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type Draft,
  DraftEditSchema,
  type DraftKind,
  DraftSchema,
  type DraftStatus,
  DraftsResponseSchema,
  type TeamSettings,
} from "@openrituals/shared";
import type { Sql } from "postgres";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { browserOnly, canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { Team } from "./directory.js";
import { postWebhook } from "./fetch-ics.js";
import { type AvailabilityDeps, errors, plainFail, stored } from "./routes.js";

/**
 * Drafts and approvals (#31). An API token's writes that reach people or GitLab wait here for
 * the person it acts for, unless it has write:direct and the team allows direct writes. They
 * approve (it's sent as them, from their browser), edit the text first, or reject.
 */

/** What a draft needs to be sent, by kind. */
export type DraftPayload =
  | { kind: "chat_post"; groupId: number; text: string }
  | { kind: "ticket_comment"; ref: string; body: string };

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
  /** Changes a pending draft's text; null when it isn't pending (or isn't theirs). */
  edit(
    gitlabUserId: number,
    id: string,
    preview: string,
    payload: DraftPayload,
  ): Promise<StoredDraft | null>;
  /**
   * Claims a pending, unexpired draft for a decision (so it's sent at most once); null when
   * it was decided already or has expired.
   */
  claim(gitlabUserId: number, id: string, now: Date): Promise<StoredDraft | null>;
  decide(
    id: string,
    status: Exclude<DraftStatus, "pending">,
    result: string | null,
    now: Date,
  ): Promise<void>;
}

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
        and editable
      returning ${this.sql.unsafe(COLUMNS)}`;
    return row ? fromRow(row) : null;
  }

  async claim(gitlabUserId: number, id: string, now: Date) {
    if (!UUID.test(id)) return null;
    // 'sending' isn't a status people see: it only stops a second approval racing this one.
    const [row] = await this.sql<DraftRow[]>`
      update drafts set decided_at = ${now}
      where id = ${id}::uuid and gitlab_user_id = ${gitlabUserId} and status = 'pending'
        and expires_at > ${now} and decided_at is null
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
}

/** In-memory store for tests and for running without a database. */
export class MemoryDraftStore implements DraftStore {
  readonly #drafts = new Map<string, StoredDraft & { claimed: boolean }>();

  async create(d: Omit<StoredDraft, "id" | "createdAt" | "status" | "result">) {
    const row = {
      ...d,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: "pending" as const,
      result: null,
      claimed: false,
    };
    this.#drafts.set(row.id, row);
    const { claimed: _c, ...out } = row;
    return out;
  }
  async list(gitlabUserId: number, now: Date, status?: DraftStatus) {
    for (const d of this.#drafts.values()) {
      if (d.status === "pending" && Date.parse(d.expiresAt) <= now.getTime()) d.status = "expired";
    }
    return [...this.#drafts.values()]
      .filter((d) => d.gitlabUserId === gitlabUserId && (!status || d.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ claimed: _c, ...d }) => d);
  }
  async get(gitlabUserId: number, id: string) {
    const d = this.#drafts.get(id);
    if (!d || d.gitlabUserId !== gitlabUserId) return null;
    const { claimed: _c, ...out } = d;
    return out;
  }
  async edit(gitlabUserId: number, id: string, preview: string, payload: DraftPayload) {
    const d = this.#drafts.get(id);
    if (!d || d.gitlabUserId !== gitlabUserId || d.status !== "pending" || !d.editable) return null;
    Object.assign(d, { preview, payload });
    const { claimed: _c, ...out } = d;
    return out;
  }
  async claim(gitlabUserId: number, id: string, now: Date) {
    const d = this.#drafts.get(id);
    if (!d || d.gitlabUserId !== gitlabUserId || d.status !== "pending" || d.claimed) return null;
    if (Date.parse(d.expiresAt) <= now.getTime()) return null;
    d.claimed = true;
    const { claimed: _c, ...out } = d;
    return out;
  }
  async decide(id: string, status: Exclude<DraftStatus, "pending">, result: string | null) {
    const d = this.#drafts.get(id);
    if (d) Object.assign(d, { status, result });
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

  /** Sends a claimed draft as the approving person; returns what happened, in words. */
  async function send(session: Session, d: StoredDraft): Promise<{ ok: boolean; result: string }> {
    const availability = deps.availability;
    if (!availability) return { ok: false, result: "OpenRituals isn't set up to send this" };
    // Still in the team: a person who has left can't send as a member.
    await availability.directory.team(session, d.group, { fresh: true });
    const p = d.payload;
    if (p.kind === "chat_post") {
      const url = await stored(availability.store.chatWebhook(d.groupId));
      if (!url) return { ok: false, result: "This team has no chat webhook any more" };
      await (availability.postWebhook ?? postWebhook)(url, { text: p.text });
      return { ok: true, result: "Posted to the team chat" };
    }
    const m = REF.exec(p.ref);
    if (!m) return { ok: false, result: "Not a ticket or merge request reference" };
    if (!deps.gitlab) return { ok: false, result: "GitLab isn't connected here" };
    if (!canWrite(session)) return { ok: false, result: whyCantWrite(session) };
    const res = await deps.gitlab.fetch(
      session,
      `/api/v4/projects/${encodeURIComponent(m[1] ?? "")}/${m[2] === "!" ? "merge_requests" : "issues"}/${m[3]}/notes`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: p.body }),
      },
    );
    return res.ok
      ? { ok: true, result: `Commented on ${p.ref}` }
      : { ok: false, result: `GitLab answered ${res.status}` };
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
      let outcome: { ok: boolean; result: string };
      try {
        outcome = await send(session, d);
      } catch (err) {
        outcome = { ok: false, result: (err as Error).message };
      }
      await stored(
        drafts.decide(d.id, outcome.ok ? "approved" : "failed", outcome.result, clock()),
      );
      return c.json(
        present({ ...d, status: outcome.ok ? "approved" : "failed", result: outcome.result }),
        200,
      );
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
      await stored(drafts.decide(d.id, "rejected", null, clock()));
      return c.json(present({ ...d, status: "rejected", result: null }), 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
