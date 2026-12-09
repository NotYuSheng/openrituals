import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  MAX_REMINDERS,
  notificationUrl,
  REMINDER_MAX_DAYS,
  type Reminder,
  ReminderInputSchema,
  ReminderSchema,
  RemindersSchema,
  reminderExcerpt,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import { pushAll } from "./notify.js";
import type { MemberCheck, PushSender } from "./push.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";
import type { AvailabilityStore, StoredReminder } from "./store.js";

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/reminders",
  tags: ["team"],
  summary: "Your upcoming reminders (#518), in every team, soonest first",
  responses: { 200: json(RemindersSchema, "Your reminders"), ...errors },
});

const addRoute = createRoute({
  method: "post",
  path: "/api/v1/reminders",
  tags: ["team"],
  summary:
    "Remind me (#518): about a standup update, a reply or comment on one, or a team conversation message, at a time; only you see it",
  request: {
    query: z.object({ group: groupParam }),
    body: { required: true, content: { "application/json": { schema: ReminderInputSchema } } },
  },
  responses: { 201: json(ReminderSchema, "Set"), ...errors },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/reminders/{id}",
  tags: ["team"],
  summary: "Cancel one of your reminders (#518)",
  request: { params: z.object({ id: z.string().min(1).max(64) }) },
  responses: { 204: { description: "Cancelled" }, ...errors },
});

const NOT_FOUND = { error: "not_found", message: "No such reminder of yours" };

/** A kept reminder as the API shows it. */
export const shownReminder = (r: StoredReminder): Reminder => ({
  id: r.id,
  group: r.groupPath,
  dueAt: r.dueAt,
  kind: r.messageId ? "message" : r.responseId ? "response" : "update",
  owner: { username: r.owner.username, name: r.owner.name },
  date: r.date,
  responseId: r.responseId,
  messageId: r.messageId,
  excerpt: r.excerpt,
  url: notificationUrl({
    kind: "reminder",
    group: r.groupPath,
    update: { ...r.owner, date: r.date },
    message: r.messageId,
  }),
  createdAt: r.createdAt,
});

/** The routes for Remind me (#518). */
export function registerReminderRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null },
  clock: () => Date = () => new Date(),
) {
  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    try {
      const list = await stored(availability.store.reminders(session.gitlabUserId));
      return c.json({ reminders: list.map(shownReminder) }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(addRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { item, dueAt } = c.req.valid("json");
    const bad = (message: string) => c.json({ error: "invalid_request", message }, 400);
    const missing = (what: string) =>
      c.json({ error: "not_found", message: `No such ${what} in this team` }, 404);
    try {
      // Membership as of now, as for any write (#519 review).
      const { team, me } = await availability.directory.team(session, c.req.valid("query").group, {
        fresh: true,
      });
      const now = clock();
      const at = Date.parse(dueAt);
      if (at <= now.getTime()) return bad("Pick a time that hasn't passed");
      if (at > now.getTime() + REMINDER_MAX_DAYS * 86_400_000) {
        return bad(`Reminders can be at most ${REMINDER_MAX_DAYS} days ahead`);
      }
      const store = availability.store;
      const person = (id: number) => team.everyone.find((m) => m.gitlabUserId === id);
      // What it's about, found in this team, and the start of its text.
      let about: Pick<
        StoredReminder,
        "owner" | "date" | "responseId" | "messageId" | "excerpt"
      > | null = null;
      if (item.kind === "update") {
        const owner = team.everyone.find(
          (m) => m.username.toLowerCase() === item.username.toLowerCase(),
        );
        const update = owner
          ? (await stored(store.standups(team.group.id, item.date, item.date))).find(
              (s) => s.gitlabUserId === owner.gitlabUserId && !s.notWorking,
            )
          : undefined;
        if (!owner || !update) return missing("update");
        about = {
          owner: { gitlabUserId: owner.gitlabUserId, username: owner.username, name: owner.name },
          date: item.date,
          responseId: null,
          messageId: null,
          excerpt: reminderExcerpt(
            // Notes too (#519 review): a team may not ask for Done and Next.
            [update.done, update.next, update.blockers, update.notes].filter(Boolean).join(" · "),
          ),
        };
      } else if (item.kind === "response") {
        const r = await stored(store.standupResponse(team.group.id, item.id));
        const owner = r && person(r.owner);
        if (!r || r.kind !== "reply" || !owner) return missing("reply");
        about = {
          owner: { gitlabUserId: owner.gitlabUserId, username: owner.username, name: owner.name },
          date: r.date,
          responseId: r.id,
          messageId: null,
          excerpt: reminderExcerpt(r.text),
        };
      } else {
        const m = await stored(store.teamMessage(team.group.id, item.id));
        const author = m && person(m.author);
        if (!m) return missing("message");
        about = {
          owner: author
            ? { gitlabUserId: author.gitlabUserId, username: author.username, name: author.name }
            : { gitlabUserId: m.author, username: "", name: "Someone no longer in the team" },
          date: m.createdAt.slice(0, 10),
          responseId: null,
          messageId: m.id,
          excerpt: reminderExcerpt(m.text),
        };
      }
      const kept = await stored(
        store.addReminder(
          {
            ...about,
            gitlabUserId: me.gitlabUserId,
            groupId: team.group.id,
            groupPath: team.group.path,
            dueAt: new Date(at).toISOString(),
          },
          MAX_REMINDERS,
        ),
      );
      if (kept === "full") {
        return bad(`You have ${MAX_REMINDERS} reminders already; cancel some first`);
      }
      if (!kept) return missing(item.kind === "message" ? "message" : "reply");
      return c.json(shownReminder(kept), 201);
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
      const gone = await stored(
        availability.store.deleteReminder(session.gitlabUserId, c.req.valid("param").id),
      );
      return gone ? c.body(null, 204) : c.json(NOT_FOUND, 404);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/**
 * Sends the reminders due by `now` (#518), run by the worker each minute: each becomes a
 * notification once, and a push to the person's browsers when they take them. Returns how many
 * were sent.
 */
export async function sendReminders(
  store: AvailabilityStore,
  now: Date,
  push: PushSender | null | undefined,
  member?: MemberCheck,
): Promise<number> {
  const added = await store.fireReminders(now);
  if (push && added.length) await pushAll(store, push, added, member);
  return added.length;
}
