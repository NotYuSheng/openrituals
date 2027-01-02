import { createHash } from "node:crypto";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type AuditOutcome,
  addDays,
  asksForHelp,
  clip,
  DEFAULT_PATTERN,
  dayAvailability,
  daysBetween,
  doesTheWork,
  holidayDates,
  latenessOf,
  MAX_RANGE_DAYS,
  type MemberSettings,
  type MergeRequestChoice,
  mentionsIn,
  missingTicketsMessage,
  noTicketParts,
  notificationRecipients,
  type Patterns,
  partsWithoutTicket,
  patternOn,
  pickedProjects,
  RECORD_DAYS,
  type RefContext,
  readTeamSettings,
  rolesOf,
  STANDUP_AHEAD_DAYS,
  type Standup,
  type StandupConversation,
  StandupDaysChangeSchema,
  StandupDraftInputSchema,
  StandupDraftSchema,
  StandupEntrySchema,
  StandupFeedSchema,
  StandupHistorySchema,
  type StandupImportResult,
  StandupImportResultSchema,
  StandupImportSchema,
  StandupInputSchema,
  type StandupPart,
  StandupPostedSchema,
  StandupReferencesSchema,
  StandupReplyEditSchema,
  type StandupResponse,
  StandupResponseInputSchema,
  StandupResponseSchema,
  StandupSchema,
  StandupTextEditSchema,
  scopesCanWrite,
  standupComment,
  standupDaysFor,
  standupDigest,
  standupHistoryOf,
  standupMarks,
  TeamIntegrationsChangeSchema,
  TeamIntegrationsSchema,
  teamStart,
  updateMentions,
  weekdayIndex,
} from "@openrituals/shared";
import { tooManyFiles } from "../attachments.js";
import type { AuditStore } from "../audit.js";
import type { AuthVariables } from "../auth/routes.js";
import type { Session, SessionStore } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { canWrite, json, unauthenticated, whyCantWrite } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import {
  CHAT_FAILED,
  chatTarget,
  checkSlackToken,
  hasChat,
  NO_CHAT,
  SlackTokenRefused,
  sendChat,
  slackApi,
} from "./chat.js";
import { type Member, NotAMemberError, type Team } from "./directory.js";
import { AGENTS_OFF, agentWrite, type DraftStore, saveDraft } from "./drafts.js";
import { settingsOf } from "./health.js";
import { deliver } from "./notify.js";
import {
  type AvailabilityDeps,
  errors,
  groupParam,
  plainFail,
  scopeOf,
  stored,
  teamHolidays,
} from "./routes.js";
import type {
  ImportedMessage,
  ImportedStandup,
  ReportChange,
  Roster,
  StoredAhead,
} from "./store.js";

const today = z.iso.date().optional().meta({
  description: "Today in your time zone. Defaults to the server's UTC date",
});

const feedRoute = createRoute({
  method: "get",
  path: "/api/v1/standups",
  tags: ["rituals"],
  summary: "The team's standups and a five-day posted / missed / off record",
  request: { query: z.object({ group: groupParam, today }) },
  responses: { 200: json(StandupFeedSchema, "Standups"), ...errors },
});

const historyRoute = createRoute({
  method: "get",
  path: "/api/v1/standups/history",
  tags: ["rituals"],
  summary: "Each person's standups over a sprint or dates: expected, posted, late, missed (#321)",
  description:
    "For a sprint (`milestone`, its dates) or `from`/`to` (at most 186 days). Each day is judged with that day's working pattern, time off and holidays, and the person's standup days; days after `today` don't count, and today isn't missed. Days before the team's first standup in OpenRituals (`countedFrom`) aren't counted unless `countBeforeFirst=true`; from then on everyone counts, posted ever or not. With `entries=true`, the standups and their replies and reactions too.",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).max(200).optional().meta({
        description: "A sprint's milestone ID; its start and due dates are the range",
        example: "gid://gitlab/Milestone/4",
      }),
      from: z.iso.date().optional().meta({ description: "First day, without `milestone`" }),
      to: z.iso.date().optional().meta({ description: "Last day, without `milestone`" }),
      today,
      entries: z.enum(["true", "false"]).optional().meta({
        description: "Include the standups themselves, with replies and reactions",
      }),
      countBeforeFirst: z.enum(["true", "false"]).optional().meta({
        description: "Count days before the team's first standup too",
      }),
    }),
  },
  responses: { 200: json(StandupHistorySchema, "Each person's standups"), ...errors },
});

const importRoute = createRoute({
  method: "post",
  path: "/api/v1/standups/import",
  tags: ["rituals"],
  summary: "Import standups from elsewhere, back-dated, with replies and reactions (leads, #322)",
  description:
    "For a team moving to OpenRituals: each standup for one of the team's people, on its own day and time. Nothing is notified, pushed, posted to chat or commented on tickets. A standup already there for that person and day is left alone (or replaced, with `existing: replace`); either way its imported replies and reactions are added. Give replies a `key` so importing again adds nothing twice. `dryRun` says what would happen and changes nothing.",
  request: {
    query: z.object({ group: groupParam }),
    body: { required: true, content: { "application/json": { schema: StandupImportSchema } } },
  },
  responses: { 200: json(StandupImportResultSchema, "What was imported"), ...errors },
});

const postRoute = createRoute({
  method: "put",
  path: "/api/v1/standups/mine",
  tags: ["rituals"],
  summary: "Post (or change) your standup for a day; also sets your reported RAG for the sprint",
  request: {
    query: z.object({
      group: groupParam,
      date: z.iso.date().meta({
        description:
          "The day it's for: today in your time zone; a past day within the team's `backfillDays` (#452); or one of your standup days in the next two weeks, written ahead",
      }),
      tz: z.string().min(1).max(64).optional().meta({
        description: "Your IANA time zone, e.g. Europe/London, so `date` is checked as your today",
        example: "Europe/London",
      }),
    }),
    body: { required: true, content: { "application/json": { schema: StandupInputSchema } } },
  },
  responses: { 200: json(StandupPostedSchema, "Saved, with what sharing did"), ...errors },
});

const groupQuery = z.object({ group: groupParam });

const draftQuery = z.object({
  group: groupParam,
  date: z.iso.date(),
  tz: z.string().min(1).max(64).optional().meta({
    description:
      "Your IANA time zone, so how far back a draft may be (the team's days back, #452) is judged from your today",
    example: "Europe/London",
  }),
});

const getDraftRoute = createRoute({
  method: "get",
  path: "/api/v1/standups/mine/draft",
  tags: ["rituals"],
  summary: "Your standup draft for a day (#440): what you saved without posting; only you see it",
  request: { query: draftQuery },
  responses: { 200: json(StandupDraftSchema, "Your draft, or null"), ...errors },
});

const saveDraftRoute = createRoute({
  method: "put",
  path: "/api/v1/standups/mine/draft",
  tags: ["rituals"],
  summary:
    "Save your standup for a day as a draft (#440), replacing the day's: not posted, shared with no one; posting the day's standup removes it",
  request: {
    query: draftQuery,
    body: { required: true, content: { "application/json": { schema: StandupDraftInputSchema } } },
  },
  responses: { 200: json(StandupDraftSchema, "The draft as saved"), ...errors },
});

const deleteDraftRoute = createRoute({
  method: "delete",
  path: "/api/v1/standups/mine/draft",
  tags: ["rituals"],
  summary: "Discard your standup draft for a day (#440)",
  request: { query: draftQuery },
  responses: { 204: { description: "Discarded" }, ...errors },
});

const entryRoute = createRoute({
  method: "get",
  path: "/api/v1/standups/entry",
  tags: ["rituals"],
  summary: "One person's standup for a day, with its replies, help and seen (#162)",
  request: {
    query: z.object({
      group: groupParam,
      person: z.string().min(1).meta({ description: "Username" }),
      date: z.iso.date(),
    }),
  },
  responses: { 200: json(StandupEntrySchema, "The update and its conversation"), ...errors },
});

const respondRoute = createRoute({
  method: "post",
  path: "/api/v1/standups/responses",
  tags: ["rituals"],
  summary:
    "Reply to a teammate's standup, offer help on an amber or red one, or mark it seen (#146)",
  request: {
    query: z.object({ group: groupParam }),
    body: {
      required: true,
      content: { "application/json": { schema: StandupResponseInputSchema } },
    },
  },
  responses: {
    200: json(StandupResponseSchema, "Added (or, for help and seen, already there)"),
    ...errors,
    409: json(z.object({ error: z.string(), message: z.string() }), "Changed meanwhile; try again"),
  },
});

const unrespondRoute = createRoute({
  method: "delete",
  path: "/api/v1/standups/responses/{id}",
  tags: ["rituals"],
  summary: "Take back your reply, help or seen",
  request: {
    params: z.object({ id: z.string().min(1) }),
    query: z.object({ group: groupParam }),
  },
  responses: { 204: { description: "Removed" }, ...errors },
});

const viewRoute = createRoute({
  method: "post",
  path: "/api/v1/standups/views",
  tags: ["rituals"],
  summary: "Record that you opened an update's page (#182): what's new to you is since then",
  request: {
    query: z.object({ group: groupParam }),
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            owner: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
            date: z.iso.date(),
            at: z.iso.datetime({ offset: true }).optional().meta({
              description: "When you read what you saw (the entry's loadedAt); default now",
            }),
          }),
        },
      },
    },
  },
  responses: {
    200: json(z.object({ viewedAt: z.iso.datetime({ offset: true }) }), "Recorded"),
    ...errors,
  },
});

const editReplyRoute = createRoute({
  method: "patch",
  path: "/api/v1/standups/responses/{id}",
  tags: ["rituals"],
  summary: "Change the text of your reply (#178)",
  request: {
    params: z.object({ id: z.string().min(1) }),
    query: z.object({ group: groupParam }),
    body: { required: true, content: { "application/json": { schema: StandupReplyEditSchema } } },
  },
  responses: { 200: json(StandupResponseSchema, "The reply as it is now"), ...errors },
});

const editTextRoute = createRoute({
  method: "patch",
  path: "/api/v1/standups/mine/text",
  tags: ["rituals"],
  summary: "Change what your update for a day says, on any day (#178); due dates and tickets stay",
  request: {
    query: z.object({ group: groupParam, date: z.iso.date() }),
    body: { required: true, content: { "application/json": { schema: StandupTextEditSchema } } },
  },
  responses: { 200: json(StandupSchema, "The update as it is now"), ...errors },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/api/v1/standups/mine",
  tags: ["rituals"],
  summary:
    "Delete your update for a day, with its replies, help, reactions, read receipts and the notifications about them and its mentions (late notices stay) (#203). The sprint's reported RAG goes back to your update before it. Chat posts and ticket comments already sent stay; drafts of them can't be approved",
  request: {
    query: z.object({
      group: groupParam,
      date: z.iso.date(),
      ahead: z.enum(["true", "false"]).optional().meta({
        description:
          "true: delete what you wrote ahead for that day (#214), not yet posted; never the posted one",
      }),
    }),
  },
  responses: { 204: { description: "Deleted" }, ...errors },
});

const daysRoute = createRoute({
  method: "put",
  path: "/api/v1/standups/days",
  tags: ["rituals"],
  summary:
    "Set someone's own standup days in a team, or none (yours; a lead's for anyone); null for the team's",
  request: {
    query: z.object({
      group: groupParam,
      person: z.string().min(1).optional().meta({ description: "Username; yours by default" }),
    }),
    body: {
      required: true,
      content: { "application/json": { schema: StandupDaysChangeSchema } },
    },
  },
  responses: {
    200: json(
      z.object({ standupDays: z.array(z.boolean()).length(7), ownDays: z.boolean() }),
      "Their standup days now",
    ),
    ...errors,
  },
});

const referencesRoute = createRoute({
  method: "get",
  path: "/api/v1/standups/references",
  tags: ["rituals"],
  summary:
    "What a standup can mention: your merge requests in the group (open ones you wrote or are assigned, and ones merged in the last 3 days), and the group's projects",
  request: { query: groupQuery },
  responses: { 200: json(StandupReferencesSchema, "Merge requests and projects"), ...errors },
});

/** At most this many projects read for resolving references. */
const MAX_PROJECTS = 100;

/** Project paths in the group and its subgroups, as the person sees them. */
export async function groupProjects(gitlab: GitLabClient, session: Session, groupId: number) {
  const list = await gitlab.json(
    session,
    `/api/v4/groups/${groupId}/projects?include_subgroups=true&simple=true&archived=false&per_page=${MAX_PROJECTS}`,
  );
  return z
    .array(z.object({ path_with_namespace: z.string() }))
    .parse(list)
    .map((p) => p.path_with_namespace);
}

const GitLabMr = z.object({
  iid: z.number().int(),
  title: z.string(),
  web_url: z.string(),
  state: z.string(),
  references: z.object({ full: z.string() }),
  updated_at: z.string(),
});

/** At most this many merge requests offered. */
const MAX_MRS = 30;

/** The person's merge requests in the group: open (written or assigned), or just merged. */
async function myMergeRequests(
  gitlab: GitLabClient,
  session: Session,
  groupId: number,
  now: Date,
): Promise<MergeRequestChoice[]> {
  const since = new Date(now.getTime() - 3 * 86_400_000).toISOString();
  const base = `/api/v4/groups/${groupId}/merge_requests?per_page=${MAX_MRS}&order_by=updated_at`;
  const lists = await Promise.all([
    gitlab.json(session, `${base}&scope=created_by_me&state=opened`),
    gitlab.json(session, `${base}&scope=assigned_to_me&state=opened`),
    // merged_after, not updated_after: a long-merged MR with a new comment isn't "just merged".
    gitlab.json(session, `${base}&scope=created_by_me&state=merged&merged_after=${since}`),
  ]);
  const seen = new Map<string, MergeRequestChoice>();
  for (const list of lists) {
    for (const m of z.array(GitLabMr).parse(list)) {
      const ref = m.references.full;
      const projectPath = ref.slice(0, ref.lastIndexOf("!"));
      if (seen.has(ref) || (m.state !== "opened" && m.state !== "merged")) continue;
      seen.set(ref, {
        ref,
        projectPath,
        iid: m.iid,
        title: m.title,
        webUrl: m.web_url,
        state: m.state,
      });
    }
  }
  return [...seen.values()].slice(0, MAX_MRS);
}

const integrationsRoute = createRoute({
  method: "get",
  path: "/api/v1/team-integrations",
  tags: ["rituals"],
  summary: "Where standups can be shared: the team's chat, and comments on tickets",
  request: { query: groupQuery },
  responses: { 200: json(TeamIntegrationsSchema, "Integrations"), ...errors },
});

const setIntegrationsRoute = createRoute({
  method: "patch",
  path: "/api/v1/team-integrations",
  tags: ["rituals"],
  summary: "Set or remove the team's chat webhook (Maintainers and Owners)",
  request: {
    query: groupQuery,
    body: {
      required: true,
      content: { "application/json": { schema: TeamIntegrationsChangeSchema } },
    },
  },
  responses: { 200: json(TeamIntegrationsSchema, "Saved"), ...errors },
});

/** A reference such as my-team/core#5 or my-team/core!34: project path, kind, IID. */
const REF = /^([\w.-]+(?:\/[\w.-]+)+)([#!])(\d+)$/;

/**
 * Whether asking for ticket comments does anything: the sign-in can write to GitLab, and the
 * request either writes directly or (an API token) its comments become drafts (#31).
 */
const commentsAvailable = (session: Session) =>
  canWrite(session) || Boolean(session.via && scopesCanWrite(session.scopes));

/** At most this many ticket comments per standup. */
const MAX_COMMENTS = 10;

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/**
 * The last RECORD_DAYS days up to today that someone in the team works (by their patterns),
 * always including today, so weekend teams and weekend posts show.
 */
export function recordDays(todayIso: string, patterns: readonly Patterns[]): string[] {
  const out: string[] = [];
  // Each day with the pattern in effect then (#315).
  const anyoneWorks = (d: string) =>
    patterns.some((p) => (patternOn(p, d)[weekdayIndex(d)] ?? 0) > 0);
  for (let i = 0, d = todayIso; out.length < RECORD_DAYS && i < 21; i++, d = addDays(d, -1)) {
    if (d === todayIso || anyoneWorks(d)) out.unshift(d);
  }
  return out;
}

/** Today's date in a time zone, or null if the zone is unknown. */
export function todayIn(zone: string, now: Date): string | null {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);
  } catch {
    return null;
  }
}

/** The dates it is somewhere on Earth right now (UTC−12 to UTC+14). */
const datesOnEarth = (now: Date) => [
  new Date(now.getTime() - 12 * 3_600_000).toISOString().slice(0, 10),
  new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10),
];

/** What happens to an agent's chat post and ticket comments (#128), and how to draft one. */
export interface AgentWrites {
  chat: "write" | "draft" | "off";
  comment: "write" | "draft" | "off";
  save: (d: Parameters<typeof saveDraft>[4]) => Promise<string>;
}

/** What posting a standup needs: the routes and the worker (#214) build it from the same. */
export interface StandupDeps {
  availability: AvailabilityDeps | null;
  sprints: SprintService | null;
  gitlab: GitLabClient | null;
  /** GitLab's address people open, for links in chat posts (#112). */
  gitlabUrl?: string | null;
  /** Where an agent's outward writes wait for approval (#31). */
  drafts: DraftStore;
}

/**
 * Posting a standup and sharing it (#214): used by the routes, and by the worker to post an
 * update written ahead when its day starts.
 */
export function standupService(deps: StandupDeps, clock: () => Date = () => new Date()) {
  /** Posts a saved standup where asked; failures are reported, never thrown. */
  async function share(
    availability: AvailabilityDeps,
    session: Session,
    groupId: number,
    who: { name: string; lead: boolean },
    saved: Standup,
    ask: { chat: boolean; comment: boolean },
    refs: RefContext | undefined,
    /** For an agent (#31, #128): what happens to each kind, and how to save a draft. */
    agent: AgentWrites | null,
  ) {
    const draft = agent?.save;
    const when = longDate(saved.date);
    // So a draft from an update deleted since isn't sent (#203).
    const origin = {
      owner: saved.gitlabUserId,
      date: saved.date,
      postedAt: saved.postedAt ?? null,
    };
    /** Saves one draft; a failure is that item's error, never the whole request's. */
    const saveOne = async (save: () => Promise<string>) => {
      try {
        return { ok: false, error: null, draftId: await save() };
      } catch (err) {
        console.warn("Saving a draft failed:", (err as Error).message);
        return { ok: false, error: "Couldn't save it as a draft; try again", draftId: null };
      }
    };
    let chat: { ok: boolean; error: string | null; draftId: string | null } | null = null;
    if (ask.chat && agent?.chat === "off") {
      chat = { ok: false, error: AGENTS_OFF.chat_post, draftId: null };
    } else if (ask.chat && agent?.chat === "draft" && draft) {
      // Only a draft that could be sent: no chat set up means it never could.
      const ready = await stored(hasChat(availability.store, groupId)).catch(() => undefined);
      if (ready === false) {
        chat = { ok: false, error: NO_CHAT, draftId: null };
      } else {
        const text = standupDigest(saved, who.name, when, refs);
        chat = await saveOne(() =>
          draft({
            kind: "chat_post",
            title: `Standup for the team chat, ${when}`,
            preview: text,
            editable: true,
            payload: { kind: "chat_post", groupId, text, standup: origin },
          }),
        );
      }
    } else if (ask.chat && session.via && !session.via.scopes.includes("write:direct")) {
      // No way to draft it here: a token without write:direct never posts directly.
      chat = { ok: false, error: whyCantWrite(session), draftId: null };
    } else if (ask.chat) {
      try {
        const target = await stored(chatTarget(availability, groupId));
        if (!target) throw new Error(NO_CHAT);
        await sendChat(availability, target, {
          text: standupDigest(saved, who.name, when, refs),
        });
        chat = { ok: true, error: null, draftId: null };
      } catch (err) {
        // The detail can name the webhook's host, which only leads may see.
        const detail = (err as Error).message;
        console.warn(`Chat post for group ${groupId} failed:`, detail);
        chat = { ok: false, error: who.lead ? detail : CHAT_FAILED, draftId: null };
      }
    }
    const comments: { ref: string; ok: boolean; error: string | null; draftId: string | null }[] =
      [];
    if (ask.comment && !saved.notWorking) {
      for (const ref of saved.tickets.slice(0, MAX_COMMENTS)) {
        const m = REF.exec(ref);
        if (!m) {
          comments.push({
            ref,
            ok: false,
            error: "Not a ticket or merge request reference",
            draftId: null,
          });
          continue;
        }
        if (agent?.comment === "off") {
          comments.push({ ref, ok: false, error: AGENTS_OFF.ticket_comment, draftId: null });
          continue;
        }
        if (agent?.comment === "draft" && draft) {
          // Only a draft that could be sent: GitLab connected and a sign-in that can write.
          if (!deps.gitlab || !scopesCanWrite(session.scopes)) {
            comments.push({
              ref,
              ok: false,
              error: deps.gitlab
                ? "Your GitLab sign-in can only read; OpenRituals needs the api scope"
                : "GitLab isn't connected here",
              draftId: null,
            });
            continue;
          }
          const body = standupComment(saved, when);
          const one = await saveOne(() =>
            draft({
              kind: "ticket_comment",
              title: `Standup comment on ${ref}, ${when}`,
              preview: body,
              editable: true,
              payload: { kind: "ticket_comment", ref, body, standup: origin },
            }),
          );
          comments.push({ ref, ...one });
          continue;
        }
        if (!deps.gitlab) {
          comments.push({ ref, ok: false, error: "GitLab isn't connected here", draftId: null });
          continue;
        }
        if (!canWrite(session)) {
          comments.push({ ref, ok: false, error: whyCantWrite(session), draftId: null });
          continue;
        }
        try {
          const res = await deps.gitlab.fetch(
            session,
            // Issues and merge requests take notes alike, under their own path.
            `/api/v4/projects/${encodeURIComponent(m[1] ?? "")}/${m[2] === "!" ? "merge_requests" : "issues"}/${m[3]}/notes`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ body: standupComment(saved, when) }),
            },
          );
          comments.push(
            res.ok
              ? { ref, ok: true, error: null, draftId: null }
              : { ref, ok: false, error: `GitLab answered ${res.status}`, draftId: null },
          );
        } catch (err) {
          comments.push({ ref, ok: false, error: (err as Error).message, draftId: null });
        }
      }
    }
    return { chat, comments };
  }

  /**
   * What #12 and core!34 resolve against in a chat post: the group's projects (the list the app
   * uses too, so a post links the same everywhere) and the picked tickets'.
   */
  async function refContext(
    session: Session,
    group: { id: number; path: string },
    tickets: readonly string[],
    /** Team members' usernames, so @mentions link to them (#134). */
    people: readonly string[] = [],
  ): Promise<RefContext | undefined> {
    if (!deps.gitlabUrl) return undefined;
    const projects = new Set(tickets.map((t) => REF.exec(t)?.[1]).filter(Boolean) as string[]);
    if (deps.gitlab) {
      try {
        for (const p of await groupProjects(deps.gitlab, session, group.id)) projects.add(p);
      } catch {
        // Links are a help: the post goes out with full paths and the tickets' projects.
      }
    }
    return {
      gitlabUrl: deps.gitlabUrl,
      projects: [...projects],
      groupPath: group.path,
      ...pickedProjects(tickets),
      people,
    };
  }

  /** For an agent (#31, #128): what happens to its chat post and comments; null for a person. */
  async function drafting(
    session: Session,
    team: Team,
    ask: { chat: boolean; comment: boolean },
  ): Promise<AgentWrites | null> {
    if (!session.via || (!ask.chat && !ask.comment) || !deps.availability) return null;
    let settings: Awaited<ReturnType<typeof settingsOf>>;
    try {
      settings = await settingsOf(deps.availability, team);
    } catch (err) {
      // Unsure whether it may go direct: it doesn't. Each draft save then reports the failure.
      return {
        chat: "draft",
        comment: "draft",
        save: async () => {
          throw err;
        },
      };
    }
    const drafts = deps.drafts;
    return {
      chat: agentWrite(session, settings, "chat_post"),
      comment: agentWrite(session, settings, "ticket_comment"),
      save: async (d) => (await stored(saveDraft(drafts, session, team, settings, d, clock()))).id,
    };
  }

  /** A milestone the team has, or null, so reports can't pile up under made-up IDs. */
  async function validMilestone(session: Session, group: string, milestone: string | null) {
    const { sprints } = deps;
    if (!milestone || !sprints) return null;
    const known = async (refresh: boolean) =>
      (await sprints.milestones(session, group, refresh)).data.some((m) => m.id === milestone);
    return (await known(false)) || (await known(true)) ? milestone : null;
  }

  /**
   * Saves someone's update for a day and does what posting does: tells who it @mentions, sets
   * the sprint's reported RAG, and shares it where asked (#214: also for an update written
   * ahead, on its day). Without a session (nobody signed in to post as), it isn't shared.
   */
  async function postStandup(
    availability: AvailabilityDeps,
    session: Session | null,
    team: Team,
    me: Member,
    date: string,
    input: StandupInputParsed,
    milestone: string | null,
  ) {
    const { standup } = await settingsOf(availability, team);
    // Yours around the day: whether a newer update sets the sprint's report, and what the
    // day's update said before this replaces it (#452).
    const mine = (
      await stored(
        availability.store.standups(team.group.id, addDays(date, -400), addDays(date, 400)),
      )
    ).filter((e) => e.gitlabUserId === me.gitlabUserId);
    const before = mine.find((e) => e.date === date);
    const saved = await stored(
      availability.store.saveStandup(team.group.id, {
        gitlabUserId: me.gitlabUserId,
        date,
        milestone: input.notWorking ? null : milestone,
        tickets: input.notWorking ? [] : input.tickets,
        // Only tickets it lists, each tag at most once (#404); null when not said.
        doneTickets: input.notWorking ? null : tagsOn(input.doneTickets, input.tickets),
        nextTickets: input.notWorking ? null : tagsOn(input.nextTickets, input.tickets),
        noTicket: input.notWorking ? [] : keptNoTicket(input),
        done: input.notWorking ? "" : input.done,
        next: input.notWorking ? "" : input.next,
        blockers: input.notWorking ? "" : input.blockers,
        notes: input.notWorking ? "" : input.notes,
        rag: input.notWorking ? null : input.rag,
        notWorking: input.notWorking,
      }),
    );
    await notifyMentions(availability, team, me, saved);
    // The standup's answer is what Health shows as reported for the sprint.
    // Blockers become its note; with none, a note written in Health stays. A day posted late
    // or changed (#452) doesn't replace what a newer update in the sprint said.
    const newer = mine.some(
      (e) => e.date > date && e.milestone === saved.milestone && !e.notWorking && e.rag !== null,
    );
    // Moved off a sprint (another sprint, no answer, not working): that sprint's report goes
    // back to what it was before this update, as deleting it would (#452).
    if (
      before?.milestone &&
      before.rag &&
      !before.notWorking &&
      (before.milestone !== saved.milestone || !saved.rag || saved.notWorking)
    ) {
      const change = await reportAfter(
        availability,
        team.group.id,
        me.gitlabUserId,
        before,
        mine.filter((e) => e.date !== date),
      );
      if (change?.to) {
        await stored(
          availability.store.setReport(
            team.group.id,
            change.milestoneId,
            me.gitlabUserId,
            change.to,
          ),
        );
      } else if (change) {
        await stored(
          availability.store.dropReport(team.group.id, change.milestoneId, me.gitlabUserId),
        );
      }
    }
    if (saved.milestone && saved.rag && !newer) {
      const previous = (
        await stored(availability.store.reports(team.group.id, saved.milestone))
      ).get(me.gitlabUserId);
      await stored(
        availability.store.setReport(team.group.id, saved.milestone, me.gitlabUserId, {
          level: saved.rag,
          note: saved.blockers ? saved.blockers.slice(0, 280) : (previous?.note ?? ""),
        }),
      );
    }
    // A team can keep standups off its tickets (#133).
    const ask = { ...input.share, comment: input.share.comment && standup.ticketComments };
    const sharedRaw = session
      ? await share(
          availability,
          session,
          team.group.id,
          { name: me.name, lead: me.lead },
          saved,
          ask,
          input.share.chat
            ? await refContext(
                session,
                team.group,
                saved.tickets,
                team.members.map((m) => m.username),
              )
            : undefined,
          await drafting(session, team, input.share),
        )
      : {
          chat: input.share.chat
            ? { ok: false, error: "You weren't signed in to post it as", draftId: null }
            : null,
          comments: [],
        };
    const shared =
      input.share.comment && !standup.ticketComments && !saved.notWorking
        ? {
            ...sharedRaw,
            comments: saved.tickets.slice(0, MAX_COMMENTS).map((ref) => ({
              ref,
              ok: false,
              error: "This team doesn't add standups to its tickets",
              draftId: null,
            })),
          }
        : sharedRaw;
    // For the audit log (#32): the standup is saved either way; say what became of sharing.
    const items = [
      ...(shared.chat ? [{ what: "chat post", ...shared.chat }] : []),
      ...shared.comments.map((x) => ({ what: `comment on ${x.ref}`, ...x })),
    ];
    const drafted = items.filter((x) => x.draftId).map((x) => x.what);
    const notShared = items.filter((x) => !x.ok && !x.draftId).map((x) => x.what);
    const said = [
      ...(drafted.length ? [`drafted: ${drafted.join(", ")}`] : []),
      ...(notShared.length ? [`not shared: ${notShared.join(", ")}`] : []),
    ];
    return { saved, shared, drafted: drafted.length > 0, said };
  }

  /**
   * Posts the updates written ahead whose day has started (#214), in the team's time zone (or
   * the author's, for a team without one): as the author, through their latest sign-in. Each is
   * taken from the store first, so it's posted once. One that can't be posted (its author left
   * the team) is dropped. Returns how many were posted.
   */
  async function publishAhead(
    now: Date,
    extra: { sessions?: SessionStore | undefined; audit?: AuditStore | null } = {},
  ): Promise<number> {
    const { availability } = deps;
    if (!availability) return 0;
    let posted = 0;
    const audit = async (a: StoredAhead, username: string, outcome: AuditOutcome, detail: string) =>
      extra.audit
        ?.add({
          at: now.toISOString(),
          gitlabUserId: a.gitlabUserId,
          username,
          via: a.agent ? "token" : "browser",
          agent: a.agent,
          tokenId: a.tokenId,
          group: a.groupPath,
          method: "PUT",
          path: "/api/v1/standups/mine",
          action: "Post an update written ahead, on its day",
          status: outcome === "done" ? 200 : 409,
          outcome,
          detail,
        })
        .catch((err: Error) =>
          console.warn("Auditing an update written ahead failed:", err.message),
        );
    for (const a of await stored(availability.store.allAhead())) {
      try {
        const { standup, members } = readTeamSettings(
          await stored(availability.store.getSettings(a.groupId)),
        ).settings;
        // The team's time zone, as when it was written (the author's for a team without one).
        const today = todayIn(aheadZone(standup.timeZone, a.timeZone), now) ?? utcToday(now);
        if (a.date > today) continue;
        // The team as last seen: who's in it and where their availability lives.
        const roster = (await stored(availability.store.rosters())).find(
          (r) => r.groupId === a.groupId,
        );
        const rosterTeam = roster ? teamFromRoster(roster, members) : null;
        const rosterMe = rosterTeam?.members.find((m) => m.gitlabUserId === a.gitlabUserId);
        // Nobody has loaded the team, or not since the author joined it: next run. (Never dropped
        // here: a roster can be older than the team.)
        if (!rosterTeam || !rosterMe) continue;
        // Posted by hand that day meanwhile: that one stands, and this is dropped (said so).
        const already = (await stored(availability.store.standups(a.groupId, a.date, a.date))).some(
          (e) => e.gitlabUserId === a.gitlabUserId,
        );
        // Not working that day any more (time off since, other standup days): not posted.
        // Kept while the day lasts, in case that changes; dropped once it's over.
        // Written for a day off (#513): posted all the same.
        const works =
          !already &&
          (a.offDay ||
            (await standupDayFrom(
              availability,
              rosterTeam,
              a.gitlabUserId,
              a.date,
              a.date,
              standup.days,
            )) === a.date);
        if (!already && !works && a.date === today) continue;
        if (already || !works) {
          if (await stored(availability.store.takeAhead(a.groupId, a.gitlabUserId, a.date))) {
            await audit(
              a,
              rosterMe.username,
              "refused",
              already
                ? `standup ${a.date} written ahead not posted: an update for that day was posted already`
                : `standup ${a.date} written ahead not posted: not a working standup day any more`,
            );
          }
          continue;
        }
        // As the author, through their latest sign-in; by the group's ID, so a renamed group
        // still works. Signed out everywhere: the team as last seen, and no sharing.
        const session = (await extra.sessions?.latestForUser(a.gitlabUserId, now)) ?? null;
        let found: { team: Team; me: Member } | null = { team: rosterTeam, me: rosterMe };
        if (session) {
          found = await availability.directory
            .team(session, String(a.groupId), { fresh: true })
            .then((t) => (t.team.group.id === a.groupId ? t : null))
            .catch((err) => {
              if (err instanceof NotAMemberError) return null;
              throw err; // GitLab unreachable: next run
            });
        }
        // In the team but not one of its people (a stakeholder, or an account that isn't a person,
        // #298): it isn't theirs to post.
        const notPerson =
          found !== null &&
          !found.team.members.some((m) => m.gitlabUserId === found?.me.gitlabUserId);
        if (notPerson) {
          if (await stored(availability.store.takeAhead(a.groupId, a.gitlabUserId, a.date))) {
            await audit(
              a,
              rosterMe.username,
              "refused",
              `standup ${a.date} written ahead not posted: not one of the team's people any more`,
            );
          }
          continue;
        }
        if (!found) {
          // Not in the team any more: it isn't theirs to post.
          if (await stored(availability.store.takeAhead(a.groupId, a.gitlabUserId, a.date))) {
            await audit(
              a,
              rosterMe.username,
              "refused",
              `standup ${a.date} written ahead not posted: not in the team any more`,
            );
          }
          continue;
        }
        // Taken first, so it's posted once; put back if posting fails, for the next run.
        const taken = await stored(availability.store.takeAhead(a.groupId, a.gitlabUserId, a.date));
        if (!taken) continue;
        const { team, me } = found;
        let said: string[];
        try {
          ({ said } = await postStandup(
            availability,
            session,
            team,
            me,
            a.date,
            // With the tags it was written with (#404), or none said.
            {
              ...taken,
              notWorking: false,
              anyway: false,
              doneTickets: taken.doneTickets ?? null,
              nextTickets: taken.nextTickets ?? null,
              noTicket: taken.noTicket ?? [],
            },
            taken.milestone,
          ));
        } catch (err) {
          const { updatedAt: _, ...back } = taken;
          await stored(availability.store.saveAhead(back)).catch(() => undefined);
          throw err;
        }
        posted++;
        // The day's draft, if any, is done with too (#440).
        await stored(
          availability.store.setStandupDraft(a.groupId, a.gitlabUserId, a.date, null, ""),
        ).catch((err: unknown) => console.warn("Removing a standup draft failed:", String(err)));
        await audit(
          a,
          me.username,
          "done",
          [`standup ${a.date} posted (written ahead)`, ...said].join("; "),
        );
      } catch (err) {
        console.warn(`Posting an update written ahead (group ${a.groupId}) failed:`, String(err));
      }
    }
    return posted;
  }

  return { share, refContext, drafting, validMilestone, postStandup, publishAhead };
}

/** The chat part of the integrations view: secrets only for leads, a token never. */
async function integrationsView(availability: AvailabilityDeps, groupId: number, lead: boolean) {
  const url = await stored(availability.store.chatWebhook(groupId));
  const app = await stored(availability.store.slackApp(groupId));
  return {
    chat: {
      configured: Boolean(app || url),
      kind: app ? ("slack" as const) : url ? ("webhook" as const) : null,
      url: lead ? url : null,
    },
    slack: {
      available: Boolean(availability.secrets),
      configured: Boolean(app),
      channel: lead ? (app?.channel ?? null) : null,
      workspace: lead ? (app?.workspace ?? null) : null,
    },
  };
}

export function registerStandupRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: StandupDeps,
  clock: () => Date = () => new Date(),
) {
  const { refContext, drafting, postStandup, validMilestone } = standupService(deps, clock);
  app.openapi(integrationsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      let { team, me } = await availability.directory.team(session, group);
      // The address is a secret: confirm a lead's role with GitLab before showing it.
      if (me.lead)
        ({ team, me } = await availability.directory.team(session, group, { fresh: true }));
      return c.json(
        {
          ...(await integrationsView(availability, team.group.id, me.lead)),
          comments: { available: commentsAvailable(session) },
          editable: me.lead,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(setIntegrationsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { chatWebhookUrl, slack } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      if (!me.lead) {
        return c.json(
          {
            error: "forbidden",
            message: `Only Maintainers and Owners of ${team.group.path} can change where it posts`,
          },
          403,
        );
      }
      const groupId = team.group.id;
      if (slack) {
        const { secrets } = availability;
        if (!secrets) {
          return c.json(
            { error: "invalid_request", message: "This server can't keep a Slack bot token" },
            400,
          );
        }
        const saved = await stored(availability.store.slackApp(groupId));
        if (!slack.botToken && !saved) {
          return c.json(
            { error: "invalid_request", message: "Give the Slack app's bot token" },
            400,
          );
        }
        let token = saved?.token ?? "";
        let workspace = saved?.workspace ?? null;
        if (slack.botToken) {
          try {
            workspace = await checkSlackToken(availability.slack ?? slackApi, slack.botToken);
          } catch (err) {
            const message = (err as Error).message;
            // Slack refusing the token is the request's fault; Slack being unreachable isn't.
            if (err instanceof SlackTokenRefused) {
              return c.json({ error: "invalid_request", message }, 400);
            }
            return c.json({ error: "slack_unavailable", message: `${message}; try again` }, 502);
          }
          token = secrets.seal(slack.botToken);
        }
        await stored(
          availability.store.setSlackApp(
            groupId,
            { token, channel: slack.channel.replace(/^#/, ""), workspace },
            me.gitlabUserId,
          ),
        );
      } else if (slack === null) {
        await stored(availability.store.setSlackApp(groupId, null, me.gitlabUserId));
      }
      if (chatWebhookUrl !== undefined) {
        await stored(availability.store.setChatWebhook(groupId, chatWebhookUrl, me.gitlabUserId));
      }
      return c.json(
        {
          ...(await integrationsView(availability, groupId, true)),
          comments: { available: commentsAvailable(session) },
          editable: true,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(historyRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const day = q.today ?? clock().toISOString().slice(0, 10);
    const bad = (message: string) => c.json({ error: "invalid_request", message }, 400);
    try {
      const { team } = await availability.directory.team(session, q.group);
      let milestone: { id: string; title: string } | null = null;
      let from = q.from;
      let to = q.to;
      if (q.milestone) {
        if (!sprints) return bad("Sprints aren't available here");
        const find = async (refresh: boolean) =>
          (await sprints.milestones(session, q.group, refresh)).data.find(
            (m) => m.id === q.milestone,
          );
        const m = (await find(false)) ?? (await find(true));
        if (!m) return bad(`No milestone ${q.milestone} in ${q.group}`);
        if (!m.startDate || !m.dueDate) return bad(`${m.title} has no start or due date`);
        milestone = { id: m.id, title: m.title };
        from = m.startDate;
        to = m.dueDate;
      }
      if (!from || !to) return bad("Give a `milestone`, or `from` and `to`");
      if (to < from) return bad("`to` is before `from`");
      if (daysBetween(from, to) >= MAX_RANGE_DAYS) {
        return bad(`Ask for at most ${MAX_RANGE_DAYS} days at a time`);
      }
      const scope = await scopeOf(availability, team);
      const ids = team.members.map((m) => m.gitlabUserId);
      const { paths, own } = await teamHolidays(availability, team);
      const [patterns, ownDays, settings, timeOff, holidays, entries, firsts] = await Promise.all([
        stored(availability.store.patternChanges(scope, ids)),
        stored(availability.store.standupDays(team.group.id, ids)),
        settingsOf(availability, team),
        stored(availability.store.timeOff(scope, ids, from, to)),
        stored(availability.store.holidays(paths, own, from, to)),
        stored(availability.store.standups(team.group.id, from, to)),
        stored(availability.store.firstStandups(team.group.id)),
      ]);
      const members = new Set(ids);
      const mine = entries.filter((e) => members.has(e.gitlabUserId));
      const rows = standupHistoryOf({
        people: team.members.map((m) => ({
          gitlabUserId: m.gitlabUserId,
          pattern: DEFAULT_PATTERN,
          changes: patterns.get(m.gitlabUserId) ?? [],
          standupDays: standupDaysFor(settings.standup.days, ownDays.get(m.gitlabUserId), m.works),
        })),
        timeOff,
        holidays: holidayDates(holidays),
        entries: mine,
        from,
        to,
        today: day,
        firstStandups: firsts,
        countBeforeFirst: q.countBeforeFirst === "true",
        deadline: {
          postBy: settings.standup.postBy,
          timeZone: settings.standup.timeZone,
          from: settings.standup.postByFrom,
          flagPosted: settings.standup.flagPostedLate,
        },
        now: clock(),
      });
      const withEntries = q.entries === "true";
      const responses = withEntries
        ? shownResponses(
            settings,
            await stored(availability.store.standupResponses(team.group.id, from, to)),
          ).filter((r) => members.has(r.owner) && members.has(r.author) && r.kind !== "seen")
        : [];
      return c.json(
        {
          group: team.group,
          milestone,
          from,
          to,
          today: day,
          countedFrom: q.countBeforeFirst === "true" ? null : teamStart(firsts),
          people: team.members.map((m) => ({
            gitlabUserId: m.gitlabUserId,
            username: m.username,
            name: m.name,
            avatarUrl: m.avatarUrl,
            ...(rows.get(m.gitlabUserId) as NonNullable<ReturnType<typeof rows.get>>),
          })),
          ...(withEntries && {
            entries: [...mine].sort(
              (a, b) => a.date.localeCompare(b.date) || a.gitlabUserId - b.gitlabUserId,
            ),
            responses,
            // The team conversation in the range too (#323).
            messages: await stored(availability.store.teamMessages(team.group.id, { from, to })),
          }),
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(importRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      if (!me.lead) {
        return c.json(
          { error: "forbidden", message: "Only Maintainers and Owners can import standups" },
          403,
        );
      }
      // Each item within the team's files per item (#515 review); the import as a whole isn't.
      const { attachments } = await settingsOf(availability, team);
      const crowded = [
        ...body.standups.flatMap((s) => [
          ...(tooManyFiles([s.done, s.next, s.blockers, s.notes ?? ""], attachments.maxPerItem)
            ? [`${s.person}'s update for ${s.date}`]
            : []),
          ...s.replies
            .filter((r) => tooManyFiles([r.text], attachments.maxPerItem))
            .map(() => `a reply on ${s.person}'s update for ${s.date}`),
        ]),
        ...body.messages
          .filter((m) => tooManyFiles([m.text], attachments.maxPerItem))
          .map((m) => `team message ${m.key}`),
      ];
      if (crowded.length > 0) {
        return c.json(
          {
            error: "invalid_request",
            message: `At most ${attachments.maxPerItem} files in one update, reply or message: ${crowded.slice(0, 5).join("; ")}`,
          },
          400,
        );
      }
      const byName = new Map(team.everyone.map((m) => [m.username.toLowerCase(), m]));
      const unknown = new Set<string>();
      const who = (username: string) => {
        const m = byName.get(username.toLowerCase());
        if (!m) unknown.add(username);
        return m;
      };
      const result: StandupImportResult = {
        dryRun: body.dryRun,
        imported: 0,
        replaced: 0,
        skipped: [],
        replies: 0,
        reactions: 0,
        messages: 0,
        left: 0,
        unknownPeople: [],
      };
      const dates = body.standups.map((s) => s.date).sort();
      if (!dates.length) dates.push("9999-12-31");
      const [first = "", last = ""] = [dates[0], dates.at(-1)];
      // What's there already: standups, replies by ID, reactions by who, what and on what.
      const [haveStandups, haveResponses] = await Promise.all([
        stored(availability.store.standups(team.group.id, first, last)),
        stored(availability.store.standupResponses(team.group.id, first, last)),
      ]);
      const haveStandup = new Set(haveStandups.map((x) => `${x.gitlabUserId}:${x.date}`));
      const haveId = new Set(haveResponses.map((r) => r.id));
      const reactionKey = (r: {
        owner: number;
        date: string;
        author: number;
        on: string | null;
        text: string;
      }) => `${r.owner}:${r.date}:${r.author}:${r.on ?? ""}:${r.text}`;
      const haveReaction = new Set(
        haveResponses.filter((r) => r.kind === "reaction").map(reactionKey),
      );
      // The plan: standups, then replies and reactions in order, each checked before writing.
      const standups: ImportedStandup[] = [];
      const outcomes: ("imported" | "replaced" | "exists")[] = [];
      const responses: Omit<StandupResponse, "editedAt">[] = [];
      const seen = new Set<string>();
      for (const item of body.standups) {
        const person = who(item.person);
        if (!person) {
          result.skipped.push({ person: item.person, date: item.date, reason: "not_in_team" });
          continue;
        }
        const k = `${person.gitlabUserId}:${item.date}`;
        if (seen.has(k)) {
          result.skipped.push({ person: item.person, date: item.date, reason: "duplicate" });
          continue;
        }
        seen.add(k);
        const postedAt = item.postedAt ?? `${item.date}T00:00:00Z`;
        standups.push({
          gitlabUserId: person.gitlabUserId,
          date: item.date,
          milestone: item.milestone,
          tickets: item.tickets,
          done: item.done,
          next: item.next,
          blockers: item.blockers,
          notes: item.notes,
          rag: item.rag,
          notWorking: item.notWorking,
          postedAt,
        });
        outcomes.push(
          haveStandup.has(k) ? (body.existing === "replace" ? "replaced" : "exists") : "imported",
        );
        // Every reply has an ID that's the same each time it's imported: from its key, else from
        // where it is and what it says, so importing again adds nothing twice.
        const idOf = (seed: string) => stableId(`${team.group.id}:${k}:${seed}`);
        const replyId = new Map<string, string>();
        const usable = new Set<string>();
        item.replies.forEach((r, i) => {
          const id = idOf(
            r.key ? `key:${r.key}` : `#${i}:${r.author}:${r.createdAt ?? ""}:${r.text}`,
          );
          if (r.key) replyId.set(r.key, id);
          const author = who(r.author);
          if (!author) {
            result.left++;
            return;
          }
          usable.add(id);
          const answers = r.replyTo ? replyId.get(r.replyTo) : undefined;
          if (haveId.has(id)) return;
          haveId.add(id);
          responses.push({
            id,
            owner: person.gitlabUserId,
            date: item.date,
            author: author.gitlabUserId,
            kind: "reply",
            text: r.text,
            on: null,
            // A reply to one that was left out answers the standup.
            replyTo: answers && usable.has(answers) ? answers : null,
            createdAt: r.createdAt ?? postedAt,
          });
          result.replies++;
        });
        for (const x of item.reactions) {
          const author = who(x.author);
          const on = x.on ? (replyId.get(x.on) ?? null) : null;
          // Not by someone in the team, or on a reply that was left out.
          if (!author || (on && !usable.has(on))) {
            result.left++;
            continue;
          }
          const r = {
            id: crypto.randomUUID(),
            owner: person.gitlabUserId,
            date: item.date,
            author: author.gitlabUserId,
            kind: "reaction" as const,
            text: x.emoji,
            on,
            replyTo: null,
            createdAt: x.createdAt ?? postedAt,
          };
          if (haveReaction.has(reactionKey(r))) continue;
          haveReaction.add(reactionKey(r));
          responses.push(r);
          result.reactions++;
        }
      }
      // Team conversation messages (#323): each with a stable ID from its key; one already
      // there is left, and an answer to an answer answers the first.
      const haveMessage = new Set(
        body.messages.length
          ? (await stored(availability.store.teamMessages(team.group.id, {}))).map((m) => m.id)
          : [],
      );
      const messageId = (key: string) => stableId(`${team.group.id}:message:${key}`);
      // Whatever order they come in: each message's first in its thread, from the keys.
      const byKey = new Map(body.messages.map((m) => [m.key, m]));
      const rootKey = (key: string) => {
        let k = key;
        const seenKeys = new Set<string>();
        for (;;) {
          const up = byKey.get(k)?.replyTo;
          if (!up || seenKeys.has(up) || !byKey.has(up)) return k;
          seenKeys.add(k);
          k = up;
        }
      };
      // The firsts of threads before their answers, so what an answer answers is there.
      const ordered = [...body.messages].sort(
        (a, b) => Number(rootKey(a.key) !== a.key) - Number(rootKey(b.key) !== b.key),
      );
      const messages: ImportedMessage[] = [];
      const planned = new Set<string>();
      for (const m of ordered) {
        const id = messageId(m.key);
        const author = who(m.author);
        const top = rootKey(m.key);
        const root = top !== m.key ? byKey.get(top) : undefined;
        if (!author) {
          result.left++;
          continue;
        }
        // An answer is in the sprint of what it answers, as a posted one is.
        const milestone = root ? root.milestone : m.milestone;
        const rootId = root ? messageId(root.key) : null;
        if (haveMessage.has(id)) continue;
        haveMessage.add(id);
        const reactions = m.reactions.flatMap((x) => {
          const by = who(x.author);
          if (!by) {
            result.left++;
            return [];
          }
          return [
            { author: by.gitlabUserId, emoji: x.emoji, createdAt: x.createdAt ?? m.createdAt },
          ];
        });
        messages.push({
          id,
          author: author.gitlabUserId,
          milestone,
          text: m.text,
          // Kept only when what it answers is (or will be) there.
          replyTo: rootId && (haveMessage.has(rootId) || planned.has(rootId)) ? rootId : null,
          quotes: m.replyTo ? messageId(m.replyTo) : null,
          createdAt: m.createdAt,
          reactions,
          // Pinned by someone in the team, or left unpinned (#521 review).
          pinned: (() => {
            if (!m.pinned) return null;
            const by = who(m.pinned.by);
            if (!by) result.left++;
            return by ? { by: by.gitlabUserId, at: m.pinned.at } : null;
          })(),
        });
        planned.add(id);
      }
      // Exactly what each answers, if it's there (#624 review); else the first of its thread.
      for (const m of messages) {
        if (!m.replyTo || !m.quotes || !haveMessage.has(m.quotes)) m.quotes = m.replyTo;
      }
      // All or nothing: a failure partway leaves nothing half done.
      const written = body.dryRun
        ? {
            standups: outcomes,
            responses: responses.map(() => true),
            messages: messages.map(() => true),
          }
        : await stored(
            availability.store.importBatch(
              team.group.id,
              standups,
              responses,
              body.existing === "replace",
              messages,
            ),
          );
      result.messages = written.messages.filter(Boolean).length;
      written.standups.forEach((o, i) => {
        const st = standups[i] as ImportedStandup;
        if (o === "imported") result.imported++;
        else if (o === "replaced") result.replaced++;
        else {
          const name = team.everyone.find((m) => m.gitlabUserId === st.gitlabUserId)?.username;
          result.skipped.push({
            person: name ?? String(st.gitlabUserId),
            date: st.date,
            reason: "exists",
          });
        }
      });
      if (!body.dryRun) {
        // What was actually added, should anything have changed since it was read.
        const added = responses.filter((_, i) => written.responses[i]);
        result.replies = added.filter((r) => r.kind === "reply").length;
        result.reactions = added.filter((r) => r.kind === "reaction").length;
      }
      result.unknownPeople = [...unknown];
      c.set(
        "auditDetail",
        `${body.dryRun ? "dry run: " : ""}imported ${result.imported}, replaced ${result.replaced}, skipped ${result.skipped.length}, ${result.replies} replies, ${result.reactions} reactions, ${result.messages} messages`,
      );
      return c.json(result, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(feedRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const day = q.today ?? clock().toISOString().slice(0, 10);
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const scope = await scopeOf(availability, team);
      const ids = team.members.map((m) => m.gitlabUserId);
      const [patterns, ownDays, settings] = await Promise.all([
        stored(availability.store.patternChanges(scope, ids)),
        // Yours too, even if the team lists you as not a person (#132).
        stored(availability.store.standupDays(team.group.id, [...ids, me.gitlabUserId])),
        settingsOf(availability, team),
      ]);
      // Each person's standup days (#133): their own, else the team's.
      const standupDays = new Map(
        team.members.map((m) => [
          m.gitlabUserId,
          standupDaysFor(settings.standup.days, ownDays.get(m.gitlabUserId), m.works),
        ]),
      );
      // The record's days: ones someone works. A day without a standup shows as off, and a
      // post made on one anyway still has its column.
      const days = recordDays(
        day,
        ids.map((id) => patterns.get(id) ?? []),
      );
      const from = days[0] ?? day;
      const { paths, own } = await teamHolidays(availability, team);
      const [timeOff, holidays, entries, responses, views] = await stored(
        Promise.all([
          availability.store.timeOff(scope, ids, from, day),
          availability.store.holidays(paths, own, from, day),
          availability.store.standups(team.group.id, from, day),
          availability.store.standupResponses(team.group.id, from, day),
          availability.store.standupViews(team.group.id, me.gitlabUserId, from, day),
        ]),
      );
      const members = new Set(ids);
      const mine = entries.filter((e) => members.has(e.gitlabUserId));
      // Yours, written ahead (#214, #253): only you see them, each until its day.
      const aheads = await stored(availability.store.aheadsOf(team.group.id, me.gitlabUserId));
      // Judged from today where it'll be posted, as the PUT judges it (#253): the team's
      // time zone, else yours. Never today or earlier by yours, which the PUT refuses.
      const aheadToday = settings.standup.timeZone
        ? (todayIn(settings.standup.timeZone, clock()) ?? day)
        : day;
      const aheadDays = (
        await aheadDaysFor(availability, team, me.gitlabUserId, aheadToday, settings.standup.days)
      ).filter((d) => d > day);
      const ownAhead = await standupDaysIn(
        availability,
        team,
        me.gitlabUserId,
        addDays(aheadToday, 1),
        addDays(aheadToday, AHEAD_DAYS),
        settings.standup.days,
      );
      const shown = (a: StoredAhead) => ({
        date: a.date,
        milestone: a.milestone,
        tickets: a.tickets,
        done: a.done,
        next: a.next,
        blockers: a.blockers,
        notes: a.notes,
        rag: a.rag,
        share: a.share,
        offDay: a.offDay ?? false,
        updatedAt: a.updatedAt,
      });
      // The team as seen now, for the deadline run when nobody's signed in (#183).
      await keepRoster(availability, team, scope);
      const marks = standupMarks({
        people: team.members.map((m) => ({
          gitlabUserId: m.gitlabUserId,
          pattern: DEFAULT_PATTERN,
          // Each day with the pattern in effect then (#315).
          changes: patterns.get(m.gitlabUserId) ?? [],
        })),
        timeOff,
        holidays: holidayDates(holidays),
        entries: mine,
        days,
        today: day,
        standupDays,
      });
      return c.json(
        {
          group: team.group,
          today: day,
          me: {
            gitlabUserId: me.gitlabUserId,
            standupDays: [
              ...standupDaysFor(settings.standup.days, ownDays.get(me.gitlabUserId), me.works),
            ],
            ownDays: ownDays.has(me.gitlabUserId),
            works: me.works,
            // Your next own standup day, else the next day you work (#478 review).
            nextDay: aheadDays.find((d) => ownAhead.includes(d)) ?? aheadDays[0] ?? null,
            ahead: aheads[0] ? shown(aheads[0]) : null,
            aheads: aheads.map(shown),
            aheadDays,
            // The window the PUT allows (#514 review), so the page offers only those days.
            aheadFrom: [addDays(aheadToday, 1), addDays(day, 1)].sort()[1] as string,
            aheadUntil: addDays(aheadToday, AHEAD_DAYS),
          },
          days,
          people: team.members.map((m) => ({
            gitlabUserId: m.gitlabUserId,
            username: m.username,
            name: m.name,
            avatarUrl: m.avatarUrl,
            marks: marks.get(m.gitlabUserId) ?? [],
            standupDays: [...(standupDays.get(m.gitlabUserId) ?? settings.standup.days)],
            ownDays: ownDays.has(m.gitlabUserId),
            works: m.works,
            // Against the team's deadline (#183), per day.
            late: (marks.get(m.gitlabUserId) ?? []).map((mark, i) => {
              const date = days[i] ?? "";
              const entry = mine.find((e) => e.gitlabUserId === m.gitlabUserId && e.date === date);
              return latenessOf({
                date,
                mark,
                postedAt: entry ? (entry.postedAt ?? entry.updatedAt) : null,
                postBy: settings.standup.postBy,
                timeZone: settings.standup.timeZone,
                from: settings.standup.postByFrom,
                flagPosted: settings.standup.flagPostedLate,
                now: clock(),
              });
            }),
          })),
          entries: mine,
          // On and by the team's people (as listed), so every name shows.
          responses: shownResponses(settings, responses).filter(
            (r) => members.has(r.owner) && members.has(r.author),
          ),
          conversation: conversationOf(settings),
          views,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(entryRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, person, date } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group);
      const who = team.members.find((m) => m.username.toLowerCase() === person.toLowerCase());
      if (!who) {
        return c.json(
          { error: "not_found", message: `${person} isn't one of ${team.group.path}'s people` },
          404,
        );
      }
      // Before reading, so anything posted meanwhile counts as after it (#182).
      const loadedAt = clock().toISOString();
      const [entries, responses, settings] = await Promise.all([
        stored(availability.store.standups(team.group.id, date, date)),
        stored(availability.store.standupResponses(team.group.id, date, date)),
        settingsOf(availability, team),
      ]);
      const members = new Set(team.members.map((m) => m.gitlabUserId));
      return c.json(
        {
          group: team.group,
          me: { gitlabUserId: me.gitlabUserId },
          person: {
            gitlabUserId: who.gitlabUserId,
            username: who.username,
            name: who.name,
            avatarUrl: who.avatarUrl,
          },
          entry: entries.find((e) => e.gitlabUserId === who.gitlabUserId) ?? null,
          responses: shownResponses(settings, responses).filter(
            (r) => r.owner === who.gitlabUserId && members.has(r.author),
          ),
          conversation: conversationOf(settings),
          people: team.members.map((m) => ({
            gitlabUserId: m.gitlabUserId,
            username: m.username,
            name: m.name,
            avatarUrl: m.avatarUrl,
          })),
          loadedAt,
          // What references link against, as Team today has it; links are a help, so a
          // GitLab failure only leaves them plain.
          refs: {
            gitlabUrl: deps.gitlabUrl ?? null,
            projects: deps.gitlab
              ? await groupProjects(deps.gitlab, session, team.group.id).catch(() => [])
              : [],
          },
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(respondRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const input = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group);
      if (!team.members.some((m) => m.gitlabUserId === input.owner)) {
        return c.json(
          { error: "not_found", message: `That person isn't in ${team.group.path}` },
          404,
        );
      }
      const [entry] = (
        await stored(availability.store.standups(team.group.id, input.date, input.date))
      ).filter((e) => e.gitlabUserId === input.owner);
      if (!entry || entry.notWorking) {
        return c.json(
          { error: "not_found", message: "No standup update for that person and day" },
          404,
        );
      }
      // Help and seen are for someone else's update; help only when they asked (amber/red).
      if ((input.kind === "help" || input.kind === "seen") && input.owner === me.gitlabUserId) {
        return c.json({ error: "invalid_request", message: "That's your own update" }, 400);
      }
      const { standup } = await settingsOf(availability, team);
      if (input.kind === "seen" && standup.readReceipts === "off") {
        return c.json(
          { error: "invalid_request", message: "Read receipts are off in this team" },
          400,
        );
      }
      // Accounts the team lists as not people (#132) aren't shown, so their receipts and
      // reactions wouldn't be.
      const person = team.members.some((m) => m.gitlabUserId === me.gitlabUserId);
      if (input.kind === "seen" && !person) {
        return c.json(
          { error: "invalid_request", message: "Only the team's people leave read receipts" },
          400,
        );
      }
      if (input.kind === "reaction") {
        if (standup.reactions.length === 0) {
          return c.json(
            { error: "invalid_request", message: "Reactions are off in this team" },
            400,
          );
        }
        if (!person) {
          return c.json({ error: "invalid_request", message: "Only the team's people react" }, 400);
        }
        // On a reply, it must be a reply on this same update.
        if (input.on) {
          const reply = (
            await stored(availability.store.standupResponses(team.group.id, input.date, input.date))
          ).find((x) => x.id === input.on);
          if (!reply || reply.kind !== "reply" || reply.owner !== input.owner) {
            return c.json({ error: "not_found", message: "No such reply on that update" }, 404);
          }
        }
      }
      // Answering a comment (#206): another reply on this same update.
      if (input.kind === "reply" && input.replyTo) {
        const answered = (
          await stored(availability.store.standupResponses(team.group.id, input.date, input.date))
        ).find((x) => x.id === input.replyTo);
        if (!answered || answered.kind !== "reply" || answered.owner !== input.owner) {
          return c.json({ error: "not_found", message: "No such comment on that update" }, 404);
        }
      }
      // On amber or red, or an update that names a blocker (#564).
      if (input.kind === "help" && !asksForHelp(entry)) {
        return c.json(
          {
            error: "invalid_request",
            message: "Help is offered on amber or red updates, or ones that name a blocker",
          },
          400,
        );
      }
      const r = {
        owner: input.owner,
        date: input.date,
        author: me.gitlabUserId,
        kind: input.kind,
        text: input.kind === "reply" || input.kind === "reaction" ? input.text : "",
        on: input.kind === "reaction" ? input.on : null,
        replyTo: input.kind === "reply" ? input.replyTo : null,
      };
      const saved = await stored(availability.store.addStandupResponse(team.group.id, r));
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `${input.kind} on ${input.date}`);
      if (saved) {
        // Reply and help in one (#569): the help is kept quietly, the reply's notice covers it.
        if (
          saved.kind === "reply" &&
          input.alsoHelp &&
          input.owner !== me.gitlabUserId &&
          asksForHelp(entry)
        ) {
          await stored(
            availability.store.addStandupResponse(team.group.id, {
              ...r,
              kind: "help",
              text: "",
              replyTo: null,
            }),
          );
        }
        await notifyResponse(availability, team, me, saved);
        return c.json(saved, 200);
      }
      // Already there (help, seen or that reaction): answer with the one there is.
      const existing = (
        await stored(availability.store.standupResponses(team.group.id, input.date, input.date))
      ).find(
        (x) =>
          x.owner === r.owner &&
          x.author === r.author &&
          x.kind === r.kind &&
          (r.kind !== "reaction" || (x.text === r.text && x.on === r.on)),
      );
      return existing
        ? c.json(existing, 200)
        : c.json({ error: "conflict", message: "Try again" }, 409);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(viewRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { owner, date, at } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group);
      // Only an update that's there, by someone in the team.
      const exists = (await stored(availability.store.standups(team.group.id, date, date))).some(
        (e) => e.gitlabUserId === owner && team.everyone.some((m) => m.gitlabUserId === owner),
      );
      if (!exists) {
        return c.json(
          { error: "not_found", message: "No standup update for that person and day" },
          404,
        );
      }
      // Never later than now (a clock ahead mustn't hide what's still to come).
      const now = clock().toISOString();
      const viewedAt = await stored(
        availability.store.viewStandup(
          team.group.id,
          me.gitlabUserId,
          owner,
          date,
          at && at < now ? new Date(at).toISOString() : now,
        ),
      );
      return c.json({ viewedAt }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(editReplyRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { id } = c.req.valid("param");
    const { text } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group);
      const edited = await stored(
        availability.store.editStandupReply(team.group.id, id, me.gitlabUserId, text),
      );
      if (!edited) {
        return c.json({ error: "not_found", message: "No such reply of yours" }, 404);
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `reply on ${edited.date} edited`);
      // Someone newly @mentioned hears about it (once: one notification per reply each); someone
      // the edit took out has theirs withdrawn.
      const still = mentionsIn(
        edited.text,
        team.members.map((m) => m.username),
      ).flatMap((u) => team.members.filter((m) => m.username === u).map((m) => m.gitlabUserId));
      await stored(availability.store.dropReplyMentions(edited.id, still));
      await notifyResponse(availability, team, me, edited, true);
      return c.json(edited, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(editTextRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, date } = c.req.valid("query");
    const body = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group);
      // From that day on: the update itself, and whether a newer one has replaced it.
      const mine = (
        await stored(availability.store.standups(team.group.id, date, "9999-12-31"))
      ).filter((e) => e.gitlabUserId === me.gitlabUserId);
      const before = mine.find((e) => e.date === date);
      if (!before || before.notWorking) {
        return c.json({ error: "not_found", message: "You have no update that day to edit" }, 404);
      }
      // A field left out keeps what it says.
      const input = {
        done: body.done ?? before.done,
        next: body.next ?? before.next,
        blockers: body.blockers ?? before.blockers,
        notes: body.notes ?? before.notes,
      };
      // The same rules as posting (#157, #134).
      const { standup, attachments } = await settingsOf(availability, team);
      // The whole update as it will be, fields left out included (#515 review).
      if (tooManyFiles(Object.values(input), attachments.maxPerItem)) {
        return c.json(
          {
            error: "invalid_request",
            message: `At most ${attachments.maxPerItem} files in one update, reply or message`,
          },
          400,
        );
      }
      if (standup.requireDoneNext && (!input.done.trim() || !input.next.trim())) {
        return c.json(
          {
            error: "invalid_request",
            message: "Say what got done and what's next (blockers are optional)",
          },
          400,
        );
      }
      if (before.rag === "red" && standup.requireHelpOnRed && !input.blockers.trim()) {
        return c.json(
          {
            error: "invalid_request",
            message: `Red needs "What would help" filled in: ${standup.redPrompt}`,
          },
          400,
        );
      }
      const saved = await stored(
        availability.store.editStandupText(team.group.id, me.gitlabUserId, date, input),
      );
      if (!saved) {
        return c.json({ error: "not_found", message: "You have no update that day to edit" }, 404);
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `standup ${date} edited`);
      // Its blockers are the sprint's reported note, as when posting, unless a newer update in
      // the sprint has said something since (editing an old day mustn't undo today's).
      const newer = mine.some(
        (e) => e.date > date && !e.notWorking && e.milestone === saved.milestone,
      );
      if (saved.milestone && saved.rag && saved.blockers && !newer) {
        await stored(
          availability.store.setReport(team.group.id, saved.milestone, me.gitlabUserId, {
            level: saved.rag,
            note: saved.blockers.slice(0, 280),
          }),
        );
      }
      await notifyMentions(availability, team, me, saved);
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
    const { group, date, ahead: aheadParam } = c.req.valid("query");
    const ahead = aheadParam === "true";
    try {
      const { team, me } = await availability.directory.team(session, group);
      // A sprint is weeks, not years: a year back covers the updates before it in its sprint.
      const from = new Date(Date.parse(`${date}T00:00:00Z`) - 366 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const mine = (
        await stored(availability.store.standups(team.group.id, from, "9999-12-31"))
      ).filter((e) => e.gitlabUserId === me.gitlabUserId);
      // Written ahead and not yet posted (#214): nobody else has seen it; it just goes. Asked
      // for by name, so one posted meanwhile is never deleted in its place.
      if (ahead) {
        if (!(await stored(availability.store.takeAhead(team.group.id, me.gitlabUserId, date)))) {
          return c.json(
            {
              error: "not_found",
              message: "Nothing written ahead for that day: it may have been posted just now",
            },
            404,
          );
        }
        c.set("auditGroup", team.group.path);
        c.set("auditDetail", `standup ${date} (written ahead) deleted`);
        return c.body(null, 204);
      }
      const gone = mine.find((e) => e.date === date);
      if (!gone) {
        return c.json({ error: "not_found", message: "You have no update that day" }, 404);
      }
      const report = gone.milestone
        ? await reportAfter(availability, team.group.id, me.gitlabUserId, gone, mine)
        : undefined;
      const deleted = await stored(
        availability.store.deleteStandup(team.group.id, me.gitlabUserId, date, report),
      );
      if (!deleted) {
        return c.json({ error: "not_found", message: "You have no update that day" }, 404);
      }
      c.set("auditGroup", team.group.path);
      c.set("auditDetail", `standup ${date} deleted`);
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(unrespondRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const { id } = c.req.valid("param");
    try {
      const { team, me } = await availability.directory.team(session, group);
      const gone = await stored(
        availability.store.deleteStandupResponse(team.group.id, id, me.gitlabUserId),
      );
      return gone
        ? c.body(null, 204)
        : c.json({ error: "not_found", message: "No such response of yours" }, 404);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(daysRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, person } = c.req.valid("query");
    const { days } = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const who = person
        ? team.everyone.find((m) => m.username.toLowerCase() === person.toLowerCase())
        : me;
      if (!who) {
        return c.json(
          { error: "not_found", message: `${person} isn't a member of ${team.group.path}` },
          404,
        );
      }
      // Someone else's days: a lead, from a browser (a token never changes others' rhythm).
      if (who.gitlabUserId !== me.gitlabUserId && session.via) {
        return c.json(
          {
            error: "browser_only",
            message: "Set someone else's standup days from a signed-in browser",
          },
          403,
        );
      }
      if (who.gitlabUserId !== me.gitlabUserId && !me.lead) {
        return c.json(
          {
            error: "forbidden",
            message: "Only Maintainers and Owners can set someone else's standup days",
          },
          403,
        );
      }
      await stored(
        availability.store.setStandupDays(team.group.id, who.gitlabUserId, days, me.gitlabUserId),
      );
      const { standup } = await settingsOf(availability, team);
      return c.json(
        {
          standupDays: [...standupDaysFor(standup.days, days, who.works)],
          ownDays: days !== null,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(referencesRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability || !deps.gitlab) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      const { team } = await availability.directory.team(session, group);
      const [mergeRequests, projects] = await Promise.all([
        myMergeRequests(deps.gitlab, session, team.group.id, clock()),
        groupProjects(deps.gitlab, session, team.group.id),
      ]);
      return c.json({ mergeRequests, projects }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(getDraftRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, date } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group);
      const d = await stored(availability.store.standupDraft(team.group.id, me.gitlabUserId, date));
      return c.json({ draft: d ? { ...d.body, savedAt: d.savedAt } : null }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(saveDraftRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, date, tz } = c.req.valid("query");
    const body = c.req.valid("json");
    // A day near now: the team's days back (#452), as posting judges it, to two weeks ahead,
    // as standups are written.
    const now = clock();
    const to = new Date(now.getTime() + 15 * 86_400_000).toISOString().slice(0, 10);
    if (date > to) {
      return c.json(
        { error: "invalid_request", message: "A draft is for a day in the next two weeks at most" },
        400,
      );
    }
    try {
      const { team, me } = await availability.directory.team(session, group);
      const { standup } = await settingsOf(availability, team);
      if (date < backfillFrom(tz ? todayIn(tz, now) : null, now, standup.backfillDays)) {
        return c.json(
          { error: "invalid_request", message: backfillRule(standup.backfillDays) },
          400,
        );
      }
      const at = now.toISOString();
      await stored(
        availability.store.setStandupDraft(team.group.id, me.gitlabUserId, date, body, at),
      );
      return c.json({ draft: { ...body, savedAt: at } }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(deleteDraftRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, date } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group);
      await stored(
        availability.store.setStandupDraft(team.group.id, me.gitlabUserId, date, null, ""),
      );
      return c.body(null, 204);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(postRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group, date, tz } = c.req.valid("query");
    const input = c.req.valid("json");
    // Today: yours, when you say where you are; otherwise a date it is somewhere now. Or
    // ahead, for any of your standup days in the next two weeks (#214, #253); or a day
    // within the team's days back (#452), posted late or changed.
    const now = clock();
    const yours = tz ? todayIn(tz, now) : null;
    if (tz && !yours) {
      return c.json({ error: "invalid_request", message: `Unknown time zone ${tz}` }, 400);
    }
    const isToday = yours ? date === yours : datesOnEarth(now).includes(date);
    const latest = yours ?? datesOnEarth(now).at(-1) ?? date;
    const past = !isToday && date <= latest;
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      const { standup, ...settings } = await settingsOf(availability, team);
      if (past && date < backfillFrom(yours, now, standup.backfillDays)) {
        return c.json(
          {
            error: "invalid_request",
            message: backfillRule(standup.backfillDays),
          },
          400,
        );
      }
      // Done and Doing next are the update; blockers only when there are some (#157).
      if (
        standup.requireDoneNext &&
        !input.notWorking &&
        (!input.done.trim() || !input.next.trim())
      ) {
        return c.json(
          {
            error: "invalid_request",
            message: "Say what got done and what's next (blockers are optional)",
          },
          400,
        );
      }
      // A team can ask that each part names its ticket, or says it's not on one (#491).
      if (standup.requireTickets && !input.notWorking) {
        // As it's kept: only tags on tickets it lists (#491 review).
        const missing = partsWithoutTicket({
          ...input,
          doneTickets: tagsOn(input.doneTickets, input.tickets),
          nextTickets: tagsOn(input.nextTickets, input.tickets),
        });
        if (missing.length) {
          return c.json({ error: "invalid_request", message: missingTicketsMessage(missing) }, 400);
        }
      }
      // A team can ask that red says what would help (#134).
      if (input.rag === "red" && !input.notWorking && !input.blockers.trim()) {
        if (standup.requireHelpOnRed) {
          return c.json(
            {
              error: "invalid_request",
              message: `Red needs "What would help" filled in: ${standup.redPrompt}`,
            },
            400,
          );
        }
      }
      // A day gone by isn't news (#452): like an import, it's never shared.
      if (past && (input.share.chat || input.share.comment)) {
        return c.json(
          {
            error: "invalid_request",
            message:
              "An update for an earlier day isn't posted to chat or the tickets; post it without sharing",
          },
          400,
        );
      }
      if (!isToday && !past) {
        if (input.notWorking) {
          return c.json(
            {
              error: "invalid_request",
              message: "Not working that day is time off: add it in Availability",
            },
            400,
          );
        }
        if (!input.rag) {
          return c.json(
            {
              error: "invalid_request",
              message: "Say whether your due dates will hold (green, amber or red)",
            },
            400,
          );
        }
        // An agent's chat post and comments are drafts, or direct writes the team allows now:
        // neither can wait for a day (the token or the team's rules may change), so an agent
        // writes ahead without sharing (#128).
        if (session.via && (input.share.chat || input.share.comment)) {
          return c.json(
            {
              error: "invalid_request",
              message: "An agent can write ahead only without sharing; share it on the day instead",
            },
            400,
          );
        }
        // Today where it'll be posted: the team's time zone, else yours (#214).
        const today =
          todayIn(aheadZone(standup.timeZone, yours ? (tz ?? null) : null), now) ?? utcToday(now);
        // Any day in the next two weeks (#253, #513); one you don't work is kept as such, and
        // posts on its day all the same.
        if (date <= today || date > addDays(today, AHEAD_DAYS)) {
          return c.json(
            {
              error: "invalid_request",
              message: `You can write ahead for a day in the next two weeks, up to ${longDate(addDays(today, AHEAD_DAYS))}`,
            },
            400,
          );
        }
        // A day you don't work only when asked (#514 review), or already written as such: a
        // re-save after booking the day off doesn't quietly make it post.
        const offDay = !(
          await aheadDaysFor(availability, team, me.gitlabUserId, today, standup.days)
        ).includes(date);
        const was = (
          await stored(availability.store.aheadsOf(team.group.id, me.gitlabUserId))
        ).find((a) => a.date === date);
        if (offDay && !input.anyway && !was?.offDay) {
          return c.json(
            {
              error: "invalid_request",
              message: `${longDate(date)} isn't a day you work; write it anyway (anyway: true) to post it on that day all the same`,
            },
            400,
          );
        }
        const kept = await stored(
          availability.store.saveAhead({
            groupId: team.group.id,
            groupPath: team.group.path,
            gitlabUserId: me.gitlabUserId,
            date,
            milestone: await validMilestone(session, group, input.milestone),
            tickets: input.tickets,
            doneTickets: tagsOn(input.doneTickets, input.tickets),
            nextTickets: tagsOn(input.nextTickets, input.tickets),
            noTicket: keptNoTicket(input),
            done: input.done,
            next: input.next,
            blockers: input.blockers,
            notes: input.notes,
            rag: input.rag,
            share: input.share,
            offDay,
            timeZone: yours ? (tz ?? null) : null,
            agent: session.via?.name ?? null,
            tokenId: session.via?.id ?? null,
          }),
        );
        c.set("auditGroup", team.group.path);
        c.set("auditDetail", `standup ${date} written ahead`);
        return c.json(
          {
            ...aheadAsStandup(kept),
            shared: { chat: null, comments: [] },
            ahead: true,
          },
          200,
        );
      }
      const milestone = input.notWorking
        ? null
        : await validMilestone(session, group, input.milestone);
      const { saved, shared, drafted, said } = await postStandup(
        availability,
        session,
        team,
        me,
        date,
        input,
        milestone,
      );
      // Posting today replaces anything written ahead for it, and its draft (#440).
      await stored(availability.store.takeAhead(team.group.id, me.gitlabUserId, date));
      await stored(
        availability.store.setStandupDraft(team.group.id, me.gitlabUserId, date, null, ""),
      ).catch((err: unknown) => console.warn("Removing a standup draft failed:", String(err)));
      if (drafted) c.set("auditOutcome", "drafted");
      if (said.length) c.set("auditDetail", said.join("; "));
      return c.json({ ...saved, shared, ahead: false }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}

/**
 * The earliest day a standup can be posted for (#452): the team's days back from your today,
 * or, not knowing your time zone, from the earliest date on Earth now, so the window is never
 * shorter than the setting.
 */
function backfillFrom(yours: string | null, now: Date, days: number): string {
  return addDays(yours ?? datesOnEarth(now)[0] ?? utcToday(now), -days);
}

/** What a team's days back (#452) allow, said when a day is further back than that. */
function backfillRule(days: number): string {
  return days === 0
    ? "This team posts standups for today only, or written ahead for the next two weeks"
    : `Standups can be posted or changed up to ${days} ${days === 1 ? "day" : "days"} back, or written ahead for the next two weeks`;
}

/** How far ahead someone can write their standup (#214, #253, #513): any day in this many. */
const AHEAD_DAYS = STANDUP_AHEAD_DAYS;

/** Where "today" is judged for writing and posting ahead (#214): the team's, else the author's. */
const aheadZone = (team: string | null, author: string | null) => team ?? author ?? "UTC";
const utcToday = (now: Date) => now.toISOString().slice(0, 10);

/**
 * Someone's first standup day from `first` to `last` (#214): one of their standup days that
 * they work (not off for time off, a holiday or their pattern); null when there's none.
 */
async function standupDayFrom(
  availability: AvailabilityDeps,
  team: Team,
  userId: number,
  first: string,
  last: string,
  teamDays: readonly boolean[],
): Promise<string | null> {
  // An update written ahead posts on any day they work (#478).
  return (await standupDaysIn(availability, team, userId, first, last, teamDays, true))[0] ?? null;
}

/**
 * The days someone can write ahead for (#214, #478), from `first` to `last`: the days they work,
 * the team's standup days or their own (so one whose own days are none still has the next
 * working day), less time off, holidays and days their pattern has off. When one is due from
 * them is still their own days alone (standupDaysFor).
 */
async function standupDaysIn(
  availability: AvailabilityDeps,
  team: Team,
  userId: number,
  first: string,
  last: string,
  teamDays: readonly boolean[],
  /** The team's days too (#478), for someone who does the work: the days they work. */
  withTeamDays = false,
): Promise<string[]> {
  const out: string[] = [];
  const scope = await scopeOf(availability, team);
  const { paths, own } = await teamHolidays(availability, team);
  const [patterns, ownDays, timeOff, holidays] = await stored(
    Promise.all([
      availability.store.patternChanges(scope, [userId]),
      availability.store.standupDays(team.group.id, [userId]),
      availability.store.timeOff(scope, [userId], first, last),
      availability.store.holidays(paths, own, first, last),
    ]),
  );
  // From everyone, as the feed's `me` is: someone the team hides (#132) too.
  const works = team.everyone.find((m) => m.gitlabUserId === userId)?.works ?? true;
  const theirs = standupDaysFor(teamDays, ownDays.get(userId), works);
  // Not for someone who doesn't do the work (#313, #479 review): they have their own alone.
  const days = withTeamDays && works ? theirs.map((d, i) => d || Boolean(teamDays[i])) : theirs;
  const holidaySet = holidayDates(holidays);
  for (let d = first; d <= last; d = addDays(d, 1)) {
    if (!days[weekdayIndex(d)]) continue;
    const day = dayAvailability(
      d,
      patterns.get(userId) ?? DEFAULT_PATTERN,
      timeOff.filter((t) => t.gitlabUserId === userId),
      holidaySet,
    );
    if (day.available > 0) out.push(d);
  }
  return out;
}

/** Someone's standup days after `today`, within two weeks: the days to write ahead for (#253). */
const aheadDaysFor = (
  availability: AvailabilityDeps,
  team: Team,
  userId: number,
  today: string,
  teamDays: readonly boolean[],
) =>
  standupDaysIn(
    availability,
    team,
    userId,
    addDays(today, 1),
    addDays(today, AHEAD_DAYS),
    teamDays,
    true,
  );

/** The team as last seen (#183), for work done with nobody signed in (#214). */
function teamFromRoster(roster: Roster, members: MemberSettings): Team {
  const people = roster.members.map((m) => {
    // As kept with the roster; an older roster says only whether they lead.
    const accessLevel = m.accessLevel ?? (m.lead ? 40 : 30);
    // Roles as the team set them, or as GitLab gives them (#298).
    const r = rolesOf({ username: m.username, accessLevel }, members);
    return {
      ...m,
      avatarUrl: null,
      accessLevel,
      roles: r.roles,
      rolesFrom: r.from,
      works: doesTheWork(r.roles, members),
    };
  });
  return {
    group: { id: roster.groupId, path: roster.groupPath, name: roster.groupPath },
    scope: roster.scope,
    topGroupId: null,
    members: people,
    everyone: people,
  };
}

/** An update written ahead, shaped like a posted one (not yet posted, so no times). */
/** A standup's tags (#404) kept to the tickets it lists, each once; null stays not said. */
const tagsOn = (tags: readonly string[] | null | undefined, tickets: readonly string[]) =>
  tags == null ? null : [...new Set(tags.filter((r) => tickets.includes(r)))];

/** The parts kept as not on a ticket (#491): those with no ticket tagged, as kept. */
const keptNoTicket = (input: {
  tickets: readonly string[];
  doneTickets?: readonly string[] | null | undefined;
  nextTickets?: readonly string[] | null | undefined;
  noTicket?: readonly StandupPart[] | undefined;
}) =>
  noTicketParts({
    ...input,
    doneTickets: tagsOn(input.doneTickets, input.tickets),
    nextTickets: tagsOn(input.nextTickets, input.tickets),
  });

const aheadAsStandup = (a: StoredAhead): Standup => ({
  gitlabUserId: a.gitlabUserId,
  date: a.date,
  milestone: a.milestone,
  tickets: a.tickets,
  doneTickets: a.doneTickets ?? null,
  nextTickets: a.nextTickets ?? null,
  noTicket: a.noTicket ?? [],
  done: a.done,
  next: a.next,
  blockers: a.blockers,
  notes: a.notes,
  rag: a.rag,
  notWorking: false,
  updatedAt: a.updatedAt,
  editedAt: null,
});

/** What the PUT body becomes once parsed. */
type StandupInputParsed = z.output<typeof StandupInputSchema>;

/**
 * What deleting an update does to the sprint's reported RAG (#203). The report follows the
 * newest update in the sprint that set one: when that's the one deleted, it goes back to the one
 * before it (or is cleared when there's none). An older update's deletion, or a report changed
 * in Health since, is left alone; a note written in Health stays when the update didn't set it.
 */
async function reportAfter(
  availability: AvailabilityDeps,
  groupId: number,
  userId: number,
  gone: Standup,
  mine: readonly Standup[],
): Promise<ReportChange | undefined> {
  const milestone = gone.milestone;
  if (!milestone || !gone.rag || gone.notWorking) return undefined;
  const sets = (e: Standup) => e.milestone === milestone && !e.notWorking && e.rag !== null;
  if (mine.some((e) => e.date > gone.date && sets(e))) return undefined;
  const current = (await stored(availability.store.reports(groupId, milestone))).get(userId);
  if (!current || current.level !== gone.rag) return undefined;
  const fromGone = gone.blockers ? gone.blockers.slice(0, 280) : null;
  const kept = fromGone !== null && current.note === fromGone ? "" : current.note;
  const before = mine
    .filter((e) => e.date < gone.date && sets(e))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return {
    milestoneId: milestone,
    to:
      before?.rag != null
        ? { level: before.rag, note: before.blockers ? before.blockers.slice(0, 280) : kept }
        : null,
  };
}

/**
 * Responses as the team's settings show them: no read receipts when they're off (#171), no
 * reactions when the team has none (#172).
 */
function shownResponses(
  settings: Awaited<ReturnType<typeof settingsOf>>,
  responses: StandupResponse[],
): StandupResponse[] {
  return responses.filter(
    (r) =>
      !(r.kind === "seen" && settings.standup.readReceipts === "off") &&
      !(r.kind === "reaction" && settings.standup.reactions.length === 0),
  );
}

/** How conversations on updates work in a team (#171), for the feed and an update's page. */
function conversationOf(settings: Awaited<ReturnType<typeof settingsOf>>): StandupConversation {
  return {
    readReceipts: settings.standup.readReceipts,
    reactions: settings.standup.reactions,
    deadline: settings.standup.postBy,
    timeZone: settings.standup.timeZone,
  };
}

type Person = Pick<Member, "gitlabUserId" | "username" | "name" | "avatarUrl">;

/**
 * Tells people about a new response (#173): the update's author, a reply's author for a
 * reaction to it, others in the conversation, and anyone @mentioned. A failure here never
 * fails the response; it's logged.
 */
async function notifyResponse(
  availability: AvailabilityDeps,
  team: Team,
  actor: Person,
  saved: StandupResponse,
  /** An edited reply: only people it newly @mentions. */
  mentionsOnly = false,
): Promise<void> {
  try {
    if (saved.kind === "seen") return;
    const day = await stored(
      availability.store.standupResponses(team.group.id, saved.date, saved.date),
    );
    const onThis = day.filter((x) => x.owner === saved.owner && x.id !== saved.id);
    const reply = saved.on ? onThis.find((x) => x.id === saved.on) : undefined;
    // The comment a reply answers (#206), when it's still there.
    const answered = saved.replyTo ? onThis.find((x) => x.id === saved.replyTo) : undefined;
    // Among everyone: a hidden account's update still has a conversation (#132).
    const owner = team.everyone.find((m) => m.gitlabUserId === saved.owner);
    if (!owner) return;
    const all = notificationRecipients({
      kind: saved.kind,
      author: actor.gitlabUserId,
      owner: saved.owner,
      text: saved.text,
      replyAuthor: reply?.author ?? null,
      answeredAuthor: answered?.author ?? null,
      earlierRepliers: [...new Set(onThis.filter((x) => x.kind === "reply").map((x) => x.author))],
      people: team.members,
    });
    const who = mentionsOnly ? new Map([...all].filter(([, k]) => k === "mention")) : all;
    await stored(
      deliver(
        availability.store,
        availability.push,
        [...who].map(([recipient, kind]) => ({
          groupId: team.group.id,
          groupPath: team.group.path,
          recipient,
          kind,
          actor: { gitlabUserId: actor.gitlabUserId, name: actor.name, avatarUrl: actor.avatarUrl },
          owner: { gitlabUserId: owner.gitlabUserId, username: owner.username, name: owner.name },
          date: saved.date,
          responseId: saved.id,
          onReply: Boolean(reply),
          text: clip(saved.text),
        })),
        availability.pushMember,
      ),
    );
  } catch (err) {
    console.warn("Notifications failed:", String(err));
  }
}

/** Tells people @mentioned in an update (#173), once a day however often it's edited. */
async function notifyMentions(
  availability: AvailabilityDeps,
  team: Team,
  author: Person,
  saved: Standup,
): Promise<void> {
  try {
    const found = saved.notWorking
      ? []
      : updateMentions(
          [saved.done, saved.next, saved.blockers, saved.notes],
          author.gitlabUserId,
          team.members,
        );
    // Mentions an edit took out (or a day now off) are withdrawn.
    await stored(
      availability.store.dropUpdateMentions(
        team.group.id,
        author.gitlabUserId,
        saved.date,
        found.map((m) => m.gitlabUserId),
      ),
    );
    if (!found.length) return;
    await stored(
      deliver(
        availability.store,
        availability.push,
        found.map((m) => ({
          groupId: team.group.id,
          groupPath: team.group.path,
          recipient: m.gitlabUserId,
          kind: "mention" as const,
          actor: {
            gitlabUserId: author.gitlabUserId,
            name: author.name,
            avatarUrl: author.avatarUrl,
          },
          owner: {
            gitlabUserId: author.gitlabUserId,
            username: author.username,
            name: author.name,
          },
          date: saved.date,
          responseId: null,
          onReply: false,
          text: m.text,
        })),
        availability.pushMember,
      ),
    );
  } catch (err) {
    console.warn("Notifications failed:", String(err));
  }
}

/** When each team's people were last kept, so the feed doesn't write them on every load. */
const rosterKept = new WeakMap<object, Map<number, number>>();
const ROSTER_EVERY_MS = 10 * 60_000;

/** Keeps a team's people for work on a timer (#183): at most every ten minutes per team. */
async function keepRoster(availability: AvailabilityDeps, team: Team, scope: string) {
  // Per store, so separate instances (and tests) don't share it.
  const kept = rosterKept.get(availability.store) ?? new Map<number, number>();
  rosterKept.set(availability.store, kept);
  const last = kept.get(team.group.id) ?? 0;
  if (Date.now() - last < ROSTER_EVERY_MS) return;
  kept.set(team.group.id, Date.now());
  await availability.store
    .saveRoster({
      groupId: team.group.id,
      groupPath: team.group.path,
      scope,
      members: team.members.map((m) => ({
        gitlabUserId: m.gitlabUserId,
        username: m.username,
        name: m.name,
        lead: m.lead,
        accessLevel: m.accessLevel,
      })),
    })
    .catch((err) => {
      kept.delete(team.group.id);
      console.warn("Keeping the team's people failed:", String(err));
    });
}

/**
 * A UUID that's always the same for the same seed (#322: an imported reply's key), so importing
 * again finds it already there. Shaped as a version 5 UUID.
 */
function stableId(seed: string): string {
  const h = createHash("sha1").update(`openrituals-import:${seed}`).digest();
  h[6] = ((h[6] ?? 0) & 0x0f) | 0x50;
  h[8] = ((h[8] ?? 0) & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
