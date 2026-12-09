import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type Attachment,
  AttachmentSchema,
  AttachmentStatusSchema,
  AttachmentUsageSchema,
  attachmentIds,
  attachmentKind,
  attachmentMarkdown,
  attachmentPath,
  attachmentType,
  cleanFileName,
  encodeName,
  isInlineImage,
  sizeText,
} from "@openrituals/shared";
import type { MiddlewareHandler } from "hono";
import type { AuthVariables } from "./auth/routes.js";
import { json, unauthenticated } from "./http.js";
import type { ObjectStore } from "./storage.js";
import { settingsOf } from "./team/health.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./team/routes.js";
import type { AvailabilityStore, StoredAttachment } from "./team/store.js";

export interface AttachmentDeps {
  availability: AvailabilityDeps | null;
  /** The bucket; attachments are off without it. */
  objects: ObjectStore | null;
  /** The largest file any team may allow, in MB. */
  maxMb: number;
  now?: () => Date;
}

const MB = 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
/** An upload no update, reply or message links is removed after this (#506). */
export const PENDING_MS = DAY;
/** A file whose item went (or dropped its link) is removed after this, in case it comes back. */
export const UNLINKED_MS = 60 * 60 * 1000;

const OFF = {
  error: "attachments_off",
  message: "File attachments aren't set up on this OpenRituals (no storage)",
};
const NOT_FOUND = { error: "not_found", message: "No such file" };

const groupQuery = z.object({ group: groupParam });
const idParam = z.object({ id: z.uuid() });

const statusRoute = createRoute({
  method: "get",
  path: "/api/v1/attachments",
  tags: ["rituals"],
  summary:
    "Whether you can attach files in a team, its limits, the space used and your files (#506)",
  request: { query: groupQuery },
  responses: { 200: json(AttachmentStatusSchema, "Attachments in this team"), ...errors },
});

const uploadRoute = createRoute({
  method: "post",
  path: "/api/v1/attachments",
  tags: ["rituals"],
  summary:
    "Upload a file to attach (#506): link it from an update, reply or message with the Markdown it answers, within a day",
  request: {
    query: groupQuery,
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({
            file: z.any().meta({ type: "string", format: "binary", description: "The file" }),
          }),
        },
      },
    },
  },
  responses: {
    201: json(AttachmentSchema, "Uploaded"),
    413: json(z.object({ error: z.string(), message: z.string() }), "The file is too large"),
    ...errors,
  },
});

const downloadRoute = createRoute({
  method: "get",
  path: "/api/v1/attachments/{id}/{name}",
  tags: ["rituals"],
  summary:
    "A file, for the team's people only (#506): images inline, everything else as a download",
  request: { params: idParam.extend({ name: z.string() }) },
  responses: {
    200: { description: "The file" },
    410: {
      description: "Past the team's retention: said in plain text, as it's opened in a tab",
      content: { "text/plain": { schema: z.string() } },
    },
    ...errors,
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/attachments/{id}",
  tags: ["rituals"],
  summary: "Delete a file: yours, or any in the team for a lead (#506)",
  request: { params: idParam, query: groupQuery },
  responses: {
    204: { description: "Deleted" },
    ...errors,
  },
});

const usageRoute = createRoute({
  method: "get",
  path: "/api/v1/attachments/usage",
  tags: ["rituals"],
  summary: "The space each person's files take in the team, for leads (#506)",
  request: { query: groupQuery },
  responses: { 200: json(AttachmentUsageSchema, "Space used, by person"), ...errors },
});

const shown = (a: StoredAttachment): Attachment => ({
  id: a.id,
  name: a.name,
  size: a.size,
  url: attachmentPath(a.id, a.name),
  markdown: attachmentMarkdown(a),
  uploaderId: a.uploaderId,
  createdAt: a.createdAt,
  attached: Boolean(a.attachedAt),
  expiresAt: a.expiresAt,
});

const bytesOf = (list: readonly StoredAttachment[]) => list.reduce((n, a) => n + a.size, 0);

export function registerAttachmentRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: AttachmentDeps,
) {
  const now = deps.now ?? (() => new Date());

  // Before the body is read: a file far over the instance's limit is refused at once.
  app.use("/api/v1/attachments", async (c, next) => {
    if (c.req.method !== "POST") return next();
    // Signed in, and a stated length (#515 review): nothing is read before both.
    if (!c.get("session")) return c.json(unauthenticated, 401);
    const stated = c.req.header("content-length");
    if (!stated) {
      return c.json(
        { error: "length_required", message: "Send the upload with a Content-Length" },
        411 as never,
      );
    }
    const length = Number(stated);
    if (length > deps.maxMb * MB + MB) {
      return c.json(
        { error: "too_large", message: `Files can be at most ${deps.maxMb} MB here` },
        413,
      );
    }
    return next();
  });

  app.openapi(statusRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    try {
      const { team } = await availability.directory.team(session, c.req.valid("query").group);
      const { attachments } = await settingsOf(availability, team);
      const all = await stored(availability.store.attachmentsIn(team.group.id));
      const mine = all.filter((a) => a.uploaderId === session.gitlabUserId);
      return c.json(
        {
          // Not with no kind allowed (#515 review): every upload would be refused.
          available: Boolean(deps.objects) && attachments.enabled && attachments.kinds.length > 0,
          storage: Boolean(deps.objects),
          limits: { ...attachments, maxFileMb: Math.min(attachments.maxFileMb, deps.maxMb) },
          instanceMaxFileMb: deps.maxMb,
          used: { mine: bytesOf(mine), team: bytesOf(all) },
          files: mine.map(shown),
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(uploadRoute, async (c) => {
    const session = c.get("session");
    const { availability, objects } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    if (!objects) return c.json(OFF, 503);
    const bad = (message: string) => c.json({ error: "invalid_request", message }, 400);
    try {
      const { team } = await availability.directory.team(session, c.req.valid("query").group, {
        fresh: true,
      });
      const { attachments: limits } = await settingsOf(availability, team);
      if (!limits.enabled) return bad("This team has turned file attachments off");
      const file = c.req.valid("form").file as unknown;
      if (!(file instanceof File)) return bad("Send the file as the form field file");
      const name = cleanFileName(file.name);
      const kind = attachmentKind(name);
      if (!kind || !limits.kinds.includes(kind)) {
        return bad(`${name}: this team doesn't take that kind of file`);
      }
      const maxMb = Math.min(limits.maxFileMb, deps.maxMb);
      if (file.size > maxMb * MB) {
        return c.json(
          {
            error: "too_large",
            message: `${name} is ${sizeText(file.size)}; files can be at most ${maxMb} MB`,
          },
          413,
        );
      }
      const all = await stored(availability.store.attachmentsIn(team.group.id));
      const mine = bytesOf(all.filter((a) => a.uploaderId === session.gitlabUserId));
      if (mine + file.size > limits.personMb * MB) {
        return bad(
          `Your files in this team would pass ${limits.personMb} MB; delete some in Settings → Attachments first`,
        );
      }
      if (bytesOf(all) + file.size > limits.teamMb * MB) {
        return bad(`The team's files would pass ${limits.teamMb} MB; ask a lead to make room`);
      }
      const id = crypto.randomUUID();
      const objectKey = `${team.group.id}/${id}`;
      await objects.put(objectKey, new Uint8Array(await file.arrayBuffer()), attachmentType(name));
      const at = now();
      // The bytes are stored first; if the row can't be, they go too (#515 review), as
      // nothing else would ever find them.
      let kept: StoredAttachment;
      try {
        kept = await stored(
          availability.store.addAttachment({
            id,
            groupId: team.group.id,
            uploaderId: session.gitlabUserId,
            name,
            contentType: attachmentType(name),
            size: file.size,
            objectKey,
            createdAt: at.toISOString(),
            expiresAt:
              limits.keepDays > 0
                ? new Date(at.getTime() + limits.keepDays * DAY).toISOString()
                : null,
          }),
        );
      } catch (err) {
        await objects.delete(objectKey).catch((e) => {
          console.error(`Attachment ${id}: its bytes are left in storage at ${objectKey}`, e);
        });
        throw err;
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `attachment ${id} uploaded (${sizeText(file.size)})`);
      return c.json(shown(kept), 201);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Storage:")) {
        console.error(err);
        return c.json(
          { error: "storage_failed", message: "The file couldn't be stored; try again" },
          503,
        );
      }
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(downloadRoute, async (c) => {
    const session = c.get("session");
    const { availability, objects } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    try {
      const a = await stored(availability.store.attachment(c.req.valid("param").id));
      if (!a) return c.json(NOT_FOUND, 404);
      // Only the team's people: by its ID, so it holds after the group is renamed.
      await availability.directory.team(session, String(a.groupId));
      if (a.expiredAt) {
        return c.text(
          `${a.name} has expired: the team keeps files for a set time, and this one is past it.`,
          410,
          { "x-content-type-options": "nosniff" },
        );
      }
      const body = objects ? await objects.get(a.objectKey) : null;
      if (!body) return c.json(NOT_FOUND, 404);
      const inline = isInlineImage(a.name);
      const disposition = `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeName(a.name)}`;
      return new Response(body, {
        status: 200,
        headers: {
          // Images as themselves; everything else downloads, never shown as a page.
          "content-type": inline ? a.contentType : "application/octet-stream",
          "content-disposition": disposition,
          "content-length": String(a.size),
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          // Checked each time (#515 review): a deleted or expired file isn't kept in browsers.
          "cache-control": "private, no-cache",
        },
      }) as never;
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    try {
      const { team, me } = await availability.directory.team(session, c.req.valid("query").group, {
        fresh: true,
      });
      const a = await stored(availability.store.attachment(c.req.valid("param").id));
      if (!a || a.groupId !== team.group.id) return c.json(NOT_FOUND, 404);
      if (a.uploaderId !== me.gitlabUserId && !me.lead) {
        return c.json(
          { error: "forbidden", message: "Only who uploaded a file, or a lead, can delete it" },
          403,
        );
      }
      if (!a.expiredAt) {
        // Without storage the row stays (#515 review): it's how the bytes are found later.
        if (!deps.objects) return c.json(OFF, 503);
        await deps.objects.delete(a.objectKey);
      }
      await stored(availability.store.removeAttachment(a.id));
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `attachment ${a.id} deleted`);
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(usageRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    try {
      const { team, me } = await availability.directory.team(session, c.req.valid("query").group);
      if (!me.lead) {
        return c.json({ error: "forbidden", message: "Only a lead can see everyone's space" }, 403);
      }
      const all = await stored(availability.store.attachmentsIn(team.group.id));
      const by = new Map<number, { bytes: number; files: number }>();
      for (const a of all) {
        const p = by.get(a.uploaderId) ?? { bytes: 0, files: 0 };
        by.set(a.uploaderId, { bytes: p.bytes + a.size, files: p.files + 1 });
      }
      return c.json(
        {
          people: [...by]
            .map(([gitlabUserId, u]) => ({
              gitlabUserId,
              name: team.everyone.find((m) => m.gitlabUserId === gitlabUserId)?.name ?? null,
              ...u,
            }))
            .sort((x, y) => y.bytes - x.bytes),
          team: bytesOf(all),
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/**
 * The team's files per item (#506): a write that links more files than the team allows in
 * one update, reply or message is refused. Counted over the whole body, so it holds for every
 * way of writing one (form, API, MCP).
 */
export function attachmentCount(
  availability: AvailabilityDeps | null,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const group = c.req.query("group");
    const session = c.get("session");
    if (
      !availability ||
      !session ||
      !group ||
      !["POST", "PUT", "PATCH"].includes(c.req.method) ||
      !c.req.header("content-type")?.includes("application/json") ||
      // Many updates at once (#515 review): the limit is per item, checked as each is shown.
      c.req.path === "/api/v1/standups/import"
    ) {
      return next();
    }
    // The strings as decoded (#515 review): "\/" is a slash too.
    let ids: string[];
    try {
      ids = attachmentIds(stringsIn(JSON.parse(await c.req.text())).join("\n"));
    } catch {
      return next();
    }
    if (ids.length === 0) return next();
    try {
      const { team } = await availability.directory.team(session, group);
      const { attachments } = await settingsOf(availability, team);
      if (ids.length > attachments.maxPerItem) {
        return c.json(
          {
            error: "invalid_request",
            message: `At most ${attachments.maxPerItem} files in one update, reply or message`,
          },
          400,
        );
      }
    } catch {
      // The route itself says what's wrong (not a member, no database).
    }
    return next();
  };
}

/** Every string in a JSON value. */
function stringsIn(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(stringsIn);
  if (v && typeof v === "object") return Object.values(v).flatMap(stringsIn);
  return [];
}

/** Whether texts that make one item link more files than the team allows (#506). */
export const tooManyFiles = (texts: readonly string[], maxPerItem: number) =>
  attachmentIds(texts.join("\n")).length > maxPerItem;

/**
 * Keeps files to what's used (#506), run by the worker: marks files linked from an item as
 * attached; removes uploads nothing linked within a day, and files whose item went; and
 * removes the bytes of files past the team's retention, keeping the row so links say
 * "expired". Returns how many files were removed or expired.
 */
export async function sweepAttachments(
  store: AvailabilityStore,
  objects: ObjectStore,
  now: Date,
): Promise<number> {
  let n = 0;
  for (const a of await store.liveAttachments()) {
    // One file failing (#515 review) doesn't stop the rest; it's tried again next run.
    try {
      n += await sweepOne(store, objects, a, now);
    } catch (err) {
      console.error(`Attachment ${a.id}: the sweep failed`, err);
    }
  }
  return n;
}

async function sweepOne(
  store: AvailabilityStore,
  objects: ObjectStore,
  a: StoredAttachment & { linked: boolean },
  now: Date,
): Promise<number> {
  const t = now.getTime();
  if (a.expiresAt && Date.parse(a.expiresAt) <= t) {
    await objects.delete(a.objectKey);
    await store.markAttachment(a.id, { expiredAt: now.toISOString() });
    return 1;
  }
  if (a.linked) {
    if (!a.attachedAt || a.unlinkedAt) {
      await store.markAttachment(a.id, {
        attachedAt: a.attachedAt ?? now.toISOString(),
        unlinkedAt: null,
      });
    }
    return 0;
  }
  const gone = a.attachedAt
    ? a.unlinkedAt && t - Date.parse(a.unlinkedAt) >= UNLINKED_MS
    : t - Date.parse(a.createdAt) >= PENDING_MS;
  if (gone) {
    // Looked at again just before (#515 review): an item may have linked it since the sweep began.
    const fresh = (await store.liveAttachments([a.id]))[0];
    if (!fresh) return 0;
    if (fresh.linked) {
      await store.markAttachment(a.id, {
        attachedAt: a.attachedAt ?? now.toISOString(),
        unlinkedAt: null,
      });
      return 0;
    }
    await objects.delete(a.objectKey);
    await store.removeAttachment(a.id);
    return 1;
  }
  if (a.attachedAt && !a.unlinkedAt) {
    await store.markAttachment(a.id, { unlinkedAt: now.toISOString() });
  }
  return 0;
}
