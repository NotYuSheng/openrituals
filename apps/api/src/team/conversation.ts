import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  clip,
  MAX_PINNED,
  messageForChat,
  TeamConversationSchema,
  type TeamMessage,
  TeamMessageEditSchema,
  TeamMessageInputSchema,
  TeamMessageSchema,
  TeamReactionInputSchema,
  threadPage,
  updateMentions,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import { chatTarget, sendChat } from "./chat.js";
import type { Member, Team } from "./directory.js";
import { settingsOf } from "./health.js";
import { deliver } from "./notify.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";
import type { NewNotification } from "./store.js";

const groupQuery = z.object({ group: groupParam });
const idParam = z.object({ id: z.uuid().toLowerCase().meta({ description: "Message ID" }) });

/** A page's `start` (#538). */
const cursor = z
  .string()
  .max(100)
  .regex(/^\d{4}-\d\d-\d\dT[\d:.]+Z~[\w-]+$/, "Not a page's `start`");

const listRoute = createRoute({
  method: "get",
  path: "/api/v1/team-conversation",
  tags: ["rituals"],
  summary: "The team conversation: messages to the whole team, outside anyone's standup (#323)",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).max(200).optional().meta({
        description: "A sprint's messages, and those in no sprint; without, every message",
      }),
      limit: z.coerce.number().int().min(1).max(100).optional().meta({
        description:
          "At most this many messages to the team, the newest, each with all its answers (#538); without, all of them",
      }),
      before: cursor.optional().meta({
        description: "The ones before a page: its `start`",
      }),
      from: cursor.optional().meta({
        description: "Reach back at least to this `start`, whatever the limit",
      }),
      message: z.uuid().toLowerCase().optional().meta({
        description:
          "Reach back at least to this message, whatever the limit, in the sprint it was written in",
      }),
    }),
  },
  responses: { 200: json(TeamConversationSchema, "The conversation"), ...errors },
});

const postRoute = createRoute({
  method: "post",
  path: "/api/v1/team-conversation/messages",
  tags: ["rituals"],
  summary: "Write to the team conversation; @mentions are told, and so is whoever you answer",
  request: {
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: TeamMessageInputSchema } } },
  },
  responses: { 201: json(TeamMessageSchema, "Written"), ...errors },
});

const editRoute = createRoute({
  method: "patch",
  path: "/api/v1/team-conversation/messages/{id}",
  tags: ["rituals"],
  summary: "Change your message in the team conversation",
  request: {
    params: idParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: TeamMessageEditSchema } } },
  },
  responses: { 200: json(TeamMessageSchema, "Changed"), ...errors },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/team-conversation/messages/{id}",
  tags: ["rituals"],
  summary: "Delete your message (or anyone's, as a lead); answers to it stay",
  request: { params: idParam, query: groupQuery },
  responses: { 204: { description: "Deleted" }, ...errors },
});

const reactRoute = createRoute({
  method: "put",
  path: "/api/v1/team-conversation/messages/{id}/reactions",
  tags: ["rituals"],
  summary: "React to a message with one of the team's emoji, or take it back",
  request: {
    params: idParam,
    query: groupQuery,
    body: { required: true, content: { "application/json": { schema: TeamReactionInputSchema } } },
  },
  responses: { 200: json(TeamMessageSchema, "Its reactions now"), ...errors },
});

const pinRoute = createRoute({
  method: "put",
  path: "/api/v1/team-conversation/messages/{id}/pin",
  tags: ["rituals"],
  summary: "Pin a message for the whole team (#520); who may is the team's setting",
  request: { params: idParam, query: groupQuery },
  responses: { 200: json(TeamMessageSchema, "Pinned"), ...errors },
});

const unpinRoute = createRoute({
  method: "delete",
  path: "/api/v1/team-conversation/messages/{id}/pin",
  tags: ["rituals"],
  summary: "Unpin a message for the whole team (#520)",
  request: { params: idParam, query: groupQuery },
  responses: { 200: json(TeamMessageSchema, "Unpinned"), ...errors },
});

/** Whether someone may pin, by the team's setting (#520). */
const canPin = (pinning: "everyone" | "leads", me: Pick<Member, "lead">) =>
  pinning === "everyone" || me.lead;

const NOT_FOUND = {
  error: "not_found",
  message: "That message isn't in this team's conversation",
} as const;

/**
 * Who's told about a team message (#323): the people it @mentions, and the author of the
 * message it answers; never the writer, and each once (a mention over an answer).
 */
export function teamMessageRecipients(
  message: Pick<TeamMessage, "author" | "text">,
  answered: Pick<TeamMessage, "author"> | null,
  people: readonly { gitlabUserId: number; username: string }[],
): { gitlabUserId: number; kind: "team_mention" | "team_reply" }[] {
  const mentioned: { gitlabUserId: number; kind: "team_mention" | "team_reply" }[] = updateMentions(
    [message.text],
    message.author,
    people,
  ).map((m) => ({
    gitlabUserId: m.gitlabUserId,
    kind: "team_mention",
  }));
  if (
    answered &&
    answered.author !== message.author &&
    people.some((p) => p.gitlabUserId === answered.author) &&
    !mentioned.some((m) => m.gitlabUserId === answered.author)
  ) {
    mentioned.push({ gitlabUserId: answered.author, kind: "team_reply" });
  }
  return mentioned;
}

async function notify(
  availability: AvailabilityDeps,
  team: Team,
  author: Member,
  message: TeamMessage,
  answered: TeamMessage | null,
  only?: ReadonlySet<number>,
) {
  try {
    const to = teamMessageRecipients(message, answered, team.members).filter(
      (r) => !only || only.has(r.gitlabUserId),
    );
    if (!to.length) return;
    const list: NewNotification[] = to.map((r) => ({
      groupId: team.group.id,
      groupPath: team.group.path,
      recipient: r.gitlabUserId,
      kind: r.kind,
      actor: { gitlabUserId: author.gitlabUserId, name: author.name, avatarUrl: author.avatarUrl },
      owner: { gitlabUserId: author.gitlabUserId, username: author.username, name: author.name },
      date: message.createdAt.slice(0, 10),
      responseId: null,
      messageId: message.id,
      onReply: false,
      text: clip(message.text),
    }));
    await stored(deliver(availability.store, availability.push, list, availability.pushMember));
  } catch (err) {
    console.warn("Notifications failed:", String(err));
  }
}

/**
 * Posts a new message to the team's chat when the team asks for it (#551). Returns a promise
 * that never rejects, so it can run unawaited. Through a Slack app
 * a reply goes in the thread of the message it answers, if that was posted there; otherwise it
 * says whom it answers. A failure is logged: the message is saved either way.
 */
export async function messageToChat(
  availability: AvailabilityDeps,
  team: Team,
  author: Member,
  message: TeamMessage,
  root: TeamMessage | null,
  publicUrl: string | null,
  /** What it answers directly (a reply in the thread, or the root): named when not threaded. */
  parent: TeamMessage | null = root,
) {
  try {
    if (!(await settingsOf(availability, team)).standup.chatConversation) return;
    const target = await chatTarget(availability, team.group.id);
    if (!target) return;
    const thread =
      root && target.kind === "slack"
        ? await availability.store.messageChatPost(team.group.id, root.id)
        : null;
    const threadTs =
      thread && target.kind === "slack" && thread.channel === target.channel ? thread.ts : null;
    const answered = parent
      ? team.members.find((m) => m.gitlabUserId === parent.author)
      : undefined;
    const link = publicUrl
      ? `${publicUrl.replace(/\/+$/, "")}/rituals/standup?group=${encodeURIComponent(team.group.path)}&message=${message.id}`
      : null;
    const text = messageForChat(message, author.name, {
      link,
      threaded: Boolean(threadTs),
      replyTo: root ? (answered?.name ?? "a message") : null,
    });
    const { ts } = await sendChat(availability, target, { text, threadTs });
    // A message that starts a thread keeps its ts, so its replies can go under it.
    if (ts && !root && target.kind === "slack") {
      await availability.store.setMessageChatPost(team.group.id, message.id, target.channel, ts);
    }
  } catch (err) {
    console.warn(`Chat post of a team message for group ${team.group.id} failed:`, String(err));
  }
}

export function registerConversationRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; publicUrl?: string | null },
) {
  app.openapi(listRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const { store } = availability;
      const linked = q.message ? await stored(store.teamMessage(team.group.id, q.message)) : null;
      const milestone = linked?.milestone ?? q.milestone ?? null;
      const readPage = async () => {
        const page = threadPage(await store.teamThreads(team.group.id, milestone), {
          limit: q.limit,
          before: q.before,
          from: q.from,
          thread: linked ? (linked.replyTo ?? linked.id) : undefined,
        });
        const messages = await store.teamMessages(team.group.id, { threads: page.ids });
        return { start: page.start, hasOlder: page.hasOlder, messages };
      };
      const [{ start, hasOlder, messages }, pinned, settings] = await Promise.all([
        stored(readPage()),
        stored(availability.store.pinnedTeamMessages(team.group.id)),
        settingsOf(availability, team),
      ]);
      const ids = new Set(
        [...messages, ...pinned].flatMap((m) => [
          m.author,
          ...(m.pinned ? [m.pinned.by] : []),
          ...m.reactions.flatMap((r) => r.authors),
        ]),
      );
      return c.json(
        {
          group: team.group,
          milestone,
          messages,
          start,
          hasOlder,
          pinned,
          canPin: canPin(settings.standup.pinning, me),
          people: team.everyone
            .filter((m) => ids.has(m.gitlabUserId))
            .map((m) => ({
              gitlabUserId: m.gitlabUserId,
              username: m.username,
              name: m.name,
              avatarUrl: m.avatarUrl,
            })),
          reactions: settings.standup.reactions,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  for (const [route, pin] of [
    [pinRoute, true],
    [unpinRoute, false],
  ] as const) {
    app.openapi(route, async (c) => {
      const session = c.get("session");
      const { availability } = deps;
      if (!session || !availability) return c.json(unauthenticated, 401);
      try {
        const { team, me } = await availability.directory.team(
          session,
          c.req.valid("query").group,
          {
            fresh: true,
          },
        );
        const { standup } = await settingsOf(availability, team);
        if (!canPin(standup.pinning, me)) {
          return c.json(
            { error: "forbidden", message: "In this team, only leads pin messages" },
            403,
          );
        }
        const id = c.req.valid("param").id;
        const done = await stored(
          availability.store.pinTeamMessage(
            team.group.id,
            id,
            pin ? me.gitlabUserId : null,
            MAX_PINNED,
          ),
        );
        if (done === "full") {
          return c.json(
            {
              error: "invalid_request",
              message: `The team has ${MAX_PINNED} pinned messages; unpin one first`,
            },
            400,
          );
        }
        if (!done) return c.json(NOT_FOUND, 404);
        c.set("auditGroup", team.group.path);
        c.set("auditDetail", `message ${id} ${pin ? "pinned" : "unpinned"}`);
        return c.json(done, 200);
      } catch (err) {
        const f = plainFail(err);
        return c.json(f.body, f.status);
      }
    });
  }

  app.openapi(postRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      // One level: an answer to an answer answers the first.
      const parent = input.replyTo
        ? await stored(availability.store.teamMessage(team.group.id, input.replyTo))
        : null;
      if (input.replyTo && !parent) return c.json(NOT_FOUND, 404);
      const root = parent?.replyTo
        ? ((await stored(availability.store.teamMessage(team.group.id, parent.replyTo))) ?? parent)
        : parent;
      const saved = await stored(
        availability.store.addTeamMessage(team.group.id, {
          author: me.gitlabUserId,
          // An answer is in the sprint of what it answers; only a new message chooses.
          milestone: root ? root.milestone : input.milestone,
          text: input.text,
          replyTo: root?.id ?? null,
        }),
      );
      if (!saved) throw new Error("The message wasn't saved");
      // The author of what was answered directly is told, even within a thread.
      await notify(availability, team, me, saved, parent);
      // To the team's chat when it asks (#551), not waited for: a slow chat doesn't hold the
      // reply up. An agent's message isn't posted (outward writes by agents are drafts).
      if (!session.via) {
        void messageToChat(availability, team, me, saved, root, deps.publicUrl ?? null, parent);
      }
      return c.json(saved, 201);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(editRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { text } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const before = await stored(availability.store.teamMessage(team.group.id, id));
      if (!before) return c.json(NOT_FOUND, 404);
      if (before.author !== me.gitlabUserId) {
        return c.json({ error: "forbidden", message: "Only its author can change a message" }, 403);
      }
      const saved = await stored(availability.store.editTeamMessage(team.group.id, id, text));
      if (!saved) return c.json(NOT_FOUND, 404);
      // Only people the edit newly mentions are told.
      const was = new Set(
        teamMessageRecipients(before, null, team.members).map((r) => r.gitlabUserId),
      );
      const now = teamMessageRecipients(saved, null, team.members)
        .map((r) => r.gitlabUserId)
        .filter((u) => !was.has(u));
      if (now.length) await notify(availability, team, me, saved, null, new Set(now));
      return c.json(saved, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const m = await stored(availability.store.teamMessage(team.group.id, id));
      if (!m) return c.json(NOT_FOUND, 404);
      if (m.author !== me.gitlabUserId && !me.lead) {
        return c.json(
          { error: "forbidden", message: "Only its author or a lead can delete a message" },
          403,
        );
      }
      await stored(availability.store.deleteTeamMessage(team.group.id, id));
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(reactRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { id } = c.req.valid("param");
    const { group } = c.req.valid("query");
    const { emoji, on } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const { standup } = await settingsOf(availability, team);
      if (on && !standup.reactions.includes(emoji)) {
        return c.json(
          { error: "invalid_request", message: "That isn't one of the team's reactions" },
          400,
        );
      }
      const m = await stored(availability.store.teamMessage(team.group.id, id));
      if (!m) return c.json(NOT_FOUND, 404);
      await stored(
        availability.store.reactTeamMessage(team.group.id, id, me.gitlabUserId, emoji, on),
      );
      const now = await stored(availability.store.teamMessage(team.group.id, id));
      return now ? c.json(now, 200) : c.json(NOT_FOUND, 404);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
