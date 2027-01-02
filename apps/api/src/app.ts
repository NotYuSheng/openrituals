import { swaggerUI } from "@hono/swagger-ui";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ApiError,
  ErrorSchema,
  GroupsResponseSchema,
  type Health,
  HealthSchema,
  MeSchema,
  MetaSchema,
} from "@openrituals/shared";
import { registerLlmConnectionRoutes } from "./assist/connection.js";
import type { Llm } from "./assist/llm.js";
import { registerAssistRoutes } from "./assist/routes.js";
import { attachmentCount, registerAttachmentRoutes } from "./attachments.js";
import { type AuditStore, auditWrites, MemoryAuditStore, registerAuditRoutes } from "./audit.js";
import {
  type AuthDeps,
  type AuthVariables,
  authRoutes,
  SESSION_COOKIE,
  sessionMiddleware,
} from "./auth/routes.js";
import { registerTokenRoutes, tokenResolver } from "./auth/tokens.js";
import { GitLabClient, SessionExpiredError } from "./gitlab/client.js";
import { registerEditionRoutes } from "./gitlab/edition.js";
import { GitLabError, GitLabUser } from "./gitlab/oauth.js";
import { registerLlmsRoute } from "./llms.js";
import { registerMcpRoute } from "./mcp.js";
import { registerSprintRoutes } from "./sprints/routes.js";
import type { SprintService } from "./sprints/service.js";
import type { ObjectStore } from "./storage.js";
import { registerCadenceRoutes } from "./team/cadence.js";
import { registerCalendarRoutes } from "./team/calendar.js";
import { registerCapacityRoutes } from "./team/capacity.js";
import { registerConversationRoutes } from "./team/conversation.js";
import {
  type DraftStore,
  draftGitLabWrites,
  GITLAB_WRITE_PATHS,
  MemoryDraftStore,
  registerDraftRoutes,
} from "./team/drafts.js";
import { registerHealthRoutes } from "./team/health.js";
import { registerNewSprintRoute } from "./team/newsprint.js";
import { registerNotificationRoutes } from "./team/notifications.js";
import { registerPlanningRoutes } from "./team/planning.js";
import { registerPrepRoutes } from "./team/prep.js";
import { type PushSender, registerPushRoutes } from "./team/push.js";
import { registerRefRoutes } from "./team/refs.js";
import { registerReminderRoutes } from "./team/reminders.js";
import { registerRetroRoutes } from "./team/retro.js";
import type { RetroBus } from "./team/retro-bus.js";
import type { RetroStore } from "./team/retro-store.js";
import { registerReviewRoutes } from "./team/reviews.js";
import { type AvailabilityDeps, registerAvailabilityRoutes } from "./team/routes.js";
import { registerSessionRoutes } from "./team/session.js";
import { registerStandupRoutes } from "./team/standup.js";
import { registerTemplateRoutes } from "./team/templates.js";
import { registerTicketCheckRoutes } from "./team/ticket-checks.js";
import { registerWaitingRoutes } from "./team/waiting.js";
import { registerWhatsNewRoutes } from "./whats-new.js";

export interface AppDeps {
  version: string;
  gitlabUrl: string | null;
  /** Returns true when the database answers; undefined when no database is configured. */
  pingDatabase?: () => Promise<boolean>;
  /** Present when GitLab sign-in is configured. */
  auth?: AuthDeps;
  /** GitLab data through the per-person cache; present with `auth`. */
  sprints?: SprintService;
  /** Team membership and availability storage; present with `auth`. */
  availability?: AvailabilityDeps;
  /** Shared GitLab client: one per process, so token refreshes are serialised per session. */
  gitlab?: GitLabClient;
  /** Group the web app opens by default. */
  defaultGroup?: string | null;
  /** People's pictures from outside GitLab (#212); false shows initials instead. */
  outsideAvatars?: boolean;
  /** Teams' own LLM endpoints may be on private networks (#202). */
  llmAllowPrivate?: boolean;
  /** Where the documentation is (#197). */
  docsUrl?: string;
  fetch?: typeof fetch;
  /** Sends push reminders; absent when no VAPID keys are configured. */
  push?: PushSender;
  /** Retro boards and the bus that tells viewers about changes; present with `auth`. */
  retros?: { store: RetroStore; bus: RetroBus };
  /** Where agents' outward writes wait for approval (#31); in memory when not given. */
  drafts?: DraftStore;
  /** The model for ritual assistance (#145); none: assistance is off. */
  llm?: Llm;
  /** Where every write is recorded (#32); in memory when not given. */
  audit?: AuditStore;
  /** Where attachments' bytes are kept (#506); attachments are off without it. */
  objects?: ObjectStore | null;
  /** The largest file any team may allow, in MB (#506). */
  attachmentMaxMb?: number;
  /** Whether API tokens may never expire (#522); off, each expires within 365 days. */
  tokensNeverExpire?: boolean;
  /** The time, for date-relative answers such as calendar feeds; tests pass a fixed one. */
  now?: () => Date;
}

const json = <T>(schema: T, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const healthRoute = createRoute({
  method: "get",
  path: "/healthz",
  tags: ["system"],
  summary: "Liveness and dependency status",
  responses: {
    200: json(HealthSchema, "Healthy"),
    503: json(HealthSchema, "A dependency is down"),
  },
});

const metaRoute = createRoute({
  method: "get",
  path: "/api/v1/meta",
  tags: ["system"],
  summary: "Facts about this OpenRituals instance",
  responses: { 200: json(MetaSchema, "Instance facts") },
});

const meRoute = createRoute({
  method: "get",
  path: "/api/v1/me",
  tags: ["auth"],
  summary: "The signed-in person, fetched from GitLab with their own token",
  responses: {
    200: json(MeSchema, "Signed in"),
    401: json(ErrorSchema, "Not signed in, or the GitLab session has expired"),
    502: json(ErrorSchema, "GitLab could not be reached or returned an error"),
  },
});

const groupsRoute = createRoute({
  method: "get",
  path: "/api/v1/groups",
  tags: ["auth"],
  summary: "Groups you belong to (up to 100), for choosing a team; read from GitLab as you",
  responses: {
    200: json(GroupsResponseSchema, "Your groups"),
    401: json(ErrorSchema, "Not signed in, or the GitLab session has expired"),
    502: json(ErrorSchema, "GitLab could not be reached or returned an error"),
  },
});

const unauthenticated = (message = "Sign in with GitLab first"): ApiError => ({
  error: "unauthenticated",
  message,
});

export function createApp(deps: AppDeps) {
  const app = new OpenAPIHono<{ Variables: AuthVariables }>({
    // Invalid input gets the same error body as every other failure.
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          { error: "invalid_request", message: z.prettifyError(result.error) } satisfies ApiError,
          400,
        );
      }
    },
  });
  const auth = deps.auth;
  const gitlab = auth
    ? (deps.gitlab ?? new GitLabClient(auth.oauth, auth.sessions, deps.fetch))
    : null;

  // Public and first: an agent with a bad token can still read how to get a good one (#34).
  registerLlmsRoute(app as never);
  // Before sign-in too: MCP speaks POST whatever a tool does, and each tool call goes through
  // the routes (and their sign-in and scope checks) itself (#33).
  registerMcpRoute(app as never);
  // Before sign-in, so writes the sign-in middleware refuses are recorded too (#32).
  const audit = deps.audit ?? new MemoryAuditStore();
  const availabilityForAudit = deps.availability;
  app.use(
    "*",
    auditWrites(app, audit, deps.now, async (session, group) =>
      availabilityForAudit
        ? (await availabilityForAudit.directory.team(session, group)).team.group.path
        : null,
    ),
  );
  app.use(
    "*",
    sessionMiddleware(
      auth?.sessions ?? null,
      auth?.tokens
        ? tokenResolver({
            tokens: auth.tokens,
            sessions: auth.sessions,
            gitlabUrl: auth.oauth.config.url,
            ...(deps.fetch && { fetch: deps.fetch }),
            ...(auth.now && { now: auth.now }),
            neverExpireAllowed: deps.tokensNeverExpire ?? false,
          })
        : undefined,
    ),
  );
  registerTokenRoutes(app, auth?.tokens ?? null, auth?.now, deps.tokensNeverExpire ?? false);

  app.openapi(healthRoute, async (c) => {
    let database: Health["database"] = "not_configured";
    if (deps.pingDatabase) {
      database = (await deps.pingDatabase().catch(() => false)) ? "ok" : "unreachable";
    }
    const body: Health = { status: database === "unreachable" ? "degraded" : "ok", database };
    return c.json(body, body.status === "ok" ? 200 : 503);
  });

  app.openapi(metaRoute, (c) =>
    c.json(
      {
        name: "OpenRituals" as const,
        version: deps.version,
        gitlabUrl: deps.gitlabUrl,
        signIn: {
          gitlab: Boolean(auth),
          scopes: auth ? auth.oauth.config.scopes.split(/\s+/).filter(Boolean) : [],
        },
        defaultGroup: deps.defaultGroup ?? null,
        outsideAvatars: deps.outsideAvatars ?? true,
        docsUrl: deps.docsUrl ?? "https://notyusheng.github.io/openrituals/",
      },
      200,
    ),
  );

  app.openapi(meRoute, async (c) => {
    const session = c.get("session");
    if (!session || !gitlab) return c.json(unauthenticated(), 401);
    try {
      const user = GitLabUser.parse(await gitlab.json(session, "/api/v4/user"));
      return c.json(
        {
          gitlabUserId: user.id,
          username: user.username,
          name: user.name,
          avatarUrl: user.avatar_url ?? null,
          webUrl: user.web_url ?? null,
        },
        200,
      );
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        await auth?.sessions.delete(session.idHash);
        c.header("set-cookie", `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
        return c.json(unauthenticated("Your GitLab session expired; sign in again"), 401);
      }
      console.error("GitLab request for /api/v1/me failed", err);
      const message =
        err instanceof GitLabError
          ? `GitLab returned ${err.status}`
          : "GitLab could not be reached";
      return c.json({ error: "gitlab_unavailable", message }, 502);
    }
  });

  app.openapi(groupsRoute, async (c) => {
    const session = c.get("session");
    if (!session || !gitlab) return c.json(unauthenticated(), 401);
    try {
      const raw = z
        .array(z.object({ full_path: z.string(), full_name: z.string() }))
        .parse(
          await gitlab.json(
            session,
            "/api/v4/groups?min_access_level=10&per_page=100&order_by=path&sort=asc",
          ),
        );
      return c.json({ groups: raw.map((g) => ({ path: g.full_path, name: g.full_name })) }, 200);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        return c.json(unauthenticated("Your GitLab session expired; sign in again"), 401);
      }
      const message =
        err instanceof GitLabError
          ? `GitLab returned ${err.status}`
          : err instanceof z.ZodError
            ? "GitLab returned an unexpected response"
            : "GitLab could not be reached";
      return c.json({ error: "gitlab_unavailable", message }, 502);
    }
  });

  const drafts = deps.drafts ?? new MemoryDraftStore();
  // An agent's GitLab changes become drafts before the routes run (#31).
  const gitlabDrafts = draftGitLabWrites({
    availability: deps.availability ?? null,
    drafts,
    retros: deps.retros?.store ?? null,
    now: deps.now ?? (() => new Date()),
  });
  for (const path of GITLAB_WRITE_PATHS) app.use(path, gitlabDrafts);
  // Files per update, reply or message (#506), for every way of writing one.
  app.use("/api/v1/*", attachmentCount(deps.availability ?? null));
  registerAttachmentRoutes(app, {
    availability: deps.availability ?? null,
    objects: deps.objects ?? null,
    maxMb: deps.attachmentMaxMb ?? 25,
    ...(deps.now && { now: deps.now }),
  });
  registerEditionRoutes(app, gitlab, deps.now);
  registerSprintRoutes(app, deps.sprints ?? null);
  registerAvailabilityRoutes(app, deps.availability ?? null);
  const teamDeps = { availability: deps.availability ?? null, sprints: deps.sprints ?? null };
  registerCapacityRoutes(app, teamDeps);
  registerHealthRoutes(app, teamDeps, deps.now);
  registerPlanningRoutes(app, teamDeps, deps.now);
  registerSessionRoutes(app, { ...teamDeps, gitlab: deps.gitlab ?? null }, deps.now);
  registerNewSprintRoute(app, { ...teamDeps, gitlab: deps.gitlab ?? null });
  registerTemplateRoutes(app, {
    availability: deps.availability ?? null,
    gitlab: deps.gitlab ?? null,
  });
  registerCadenceRoutes(app, { ...teamDeps, retros: deps.retros?.store ?? null }, deps.now);
  registerPrepRoutes(
    app,
    {
      ...teamDeps,
      retros: deps.retros?.store ?? null,
      bus: deps.retros?.bus ?? null,
      gitlab: deps.gitlab ?? null,
    },
    deps.now,
  );
  registerWaitingRoutes(app, teamDeps, deps.now);
  registerTicketCheckRoutes(app, teamDeps);
  registerReminderRoutes(app, { availability: deps.availability ?? null }, deps.now);
  registerReviewRoutes(app, {
    availability: deps.availability ?? null,
    gitlab: deps.gitlab ?? null,
  });
  registerRefRoutes(
    app,
    { availability: deps.availability ?? null, gitlab: deps.gitlab ?? null },
    deps.now,
  );
  registerPushRoutes(app, { availability: deps.availability ?? null, push: deps.push ?? null });
  registerNotificationRoutes(app, { availability: deps.availability ?? null });
  registerWhatsNewRoutes(app, { availability: deps.availability ?? null });
  registerRetroRoutes(
    app,
    {
      ...teamDeps,
      gitlab: deps.gitlab ?? null,
      retros: deps.retros?.store ?? null,
      bus: deps.retros?.bus ?? null,
    },
    deps.now,
  );
  registerStandupRoutes(
    app,
    { ...teamDeps, gitlab: deps.gitlab ?? null, gitlabUrl: deps.gitlabUrl, drafts },
    deps.now,
  );
  registerConversationRoutes(app, { availability: deps.availability ?? null });
  registerDraftRoutes(
    app,
    {
      availability: deps.availability ?? null,
      gitlab: deps.gitlab ?? null,
      drafts,
      retros: deps.retros?.store ?? null,
    },
    deps.now,
  );
  registerCalendarRoutes(
    app,
    {
      ...teamDeps,
      retros: deps.retros?.store ?? null,
      sessions: deps.auth?.sessions ?? null,
      publicUrl: deps.auth?.publicUrl ?? null,
    },
    deps.now,
  );

  registerAuditRoutes(app, { store: audit, availability: deps.availability ?? null });
  const llmDeps = {
    availability: deps.availability ?? null,
    llm: deps.llm ?? null,
    sealer: deps.auth?.sealer ?? null,
    // As the config's default (#266).
    allowPrivate: deps.llmAllowPrivate ?? true,
  };
  registerAssistRoutes(app, llmDeps);
  registerLlmConnectionRoutes(app, llmDeps);

  if (auth) app.route("/", authRoutes(auth));

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: "OpenRituals API", version: deps.version, license: { name: "AGPL-3.0-only" } },
  });
  app.get("/docs", swaggerUI({ url: "/openapi.json" }));

  return app;
}
