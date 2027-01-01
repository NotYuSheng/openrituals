import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  addDays,
  HealthResponseSchema,
  HOURS_PER_DAY,
  looksLikeBot,
  RagReportedSchema,
  RagReportSchema,
  readTeamSettings,
  rolesOf,
  sortingSettingsProblem,
  sprintHealth,
  type TeamAccount,
  TeamAccountSchema,
  type TeamRole,
  type TeamSettings,
  TeamSettingsChangeSchema,
  TeamSettingsSchema,
  withCurrentWording,
  zonedNow,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { loadSprintInput } from "./capacity.js";
import type { Team } from "./directory.js";
import { type AvailabilityDeps, errors, groupParam, plainFail, stored } from "./routes.js";

const groupQuery = z.object({ group: groupParam });

const healthRoute = createRoute({
  method: "get",
  path: "/api/v1/health",
  tags: ["team"],
  summary: "Computed RAG for the sprint: per person, for the team and per ticket, with reasons",
  description:
    "Capacity (as GET /api/v1/capacity) plus what the tickets say, under the team's thresholds: " +
    "amber when a due date has passed or estimates exceed the days left, red when a ticket " +
    "can't fit before it's due, is blocked, or work is far beyond the days left.",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).meta({
        description: "Milestone global ID (preferred) or title",
        example: "gid://gitlab/Milestone/1",
      }),
      today: z.iso.date().optional().meta({
        description: "Today in your time zone. Defaults to the server's UTC date",
      }),
      refresh: z.enum(["true", "false"]).optional().meta({
        description: "Read the sprint from GitLab now, not a copy a few minutes old (#582)",
      }),
    }),
  },
  responses: { 200: json(HealthResponseSchema, "Health"), ...errors },
});

const reportRoute = createRoute({
  method: "put",
  path: "/api/v1/health/report",
  tags: ["team"],
  summary: "Report your own RAG for a sprint, to set against the computed one",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).meta({
        description: "Milestone global ID",
        example: "gid://gitlab/Milestone/1",
      }),
    }),
    body: { required: true, content: { "application/json": { schema: RagReportSchema } } },
  },
  responses: { 200: json(RagReportedSchema, "Saved"), ...errors },
});

/** Saved roles with a change's (#298): the people named replace theirs, any case; [] removes. */
function mergeRoles(
  saved: Record<string, TeamRole[]>,
  change: Record<string, TeamRole[]> | undefined,
): Record<string, TeamRole[]> {
  if (!change) return saved;
  const out = { ...saved };
  for (const [user, roles] of Object.entries(change)) {
    for (const u of Object.keys(out)) if (u.toLowerCase() === user.toLowerCase()) delete out[u];
    if (roles.length) out[user] = roles;
  }
  return out;
}

/** GitLab's name for an access level. */
const GITLAB_ROLE: Record<number, string> = {
  5: "Minimal access",
  10: "Guest",
  15: "Planner",
  20: "Reporter",
  30: "Developer",
  40: "Maintainer",
  50: "Owner",
};

/**
 * The group's accounts (#68): everyone, hidden ones too, for choosing who isn't a person, and
 * each one's roles (#298) as the settings in hand give them.
 */
function teamAccounts(team: Team, settings: TeamSettings): TeamAccount[] {
  const hidden = new Set(settings.members.notPeople.map((u) => u.toLowerCase()));
  return [...team.everyone]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => {
      const r = rolesOf(m, settings.members);
      const fromGitLab = rolesOf(m, { ...settings.members, roles: {} });
      return {
        username: m.username,
        name: m.name,
        avatarUrl: m.avatarUrl ?? null,
        notPerson: hidden.has(m.username.toLowerCase()),
        roles: r.roles,
        rolesFrom: r.from,
        gitlabRole: GITLAB_ROLE[m.accessLevel] ?? `Access level ${m.accessLevel}`,
        defaultRoles: fromGitLab.roles,
        looksLikeBot: looksLikeBot(m.username, m.name),
      };
    });
}

const SettingsResponseSchema = z
  .object({
    settings: TeamSettingsSchema,
    editable: z.boolean().meta({ description: "True for the group's Maintainers and Owners" }),
    configured: z.boolean().meta({
      description:
        "The team has saved settings; false for a team still on the defaults, which a lead can set up (#299)",
    }),
  })
  .meta({ id: "TeamSettingsResponse" });

const accountsRoute = createRoute({
  method: "get",
  path: "/api/v1/team-settings/accounts",
  tags: ["team"],
  summary:
    "The group's accounts (#68), people and those listed as not people, with bot suggestions and each one's roles (#298): for leads choosing, and for everyone to see",
  request: { query: groupQuery },
  responses: {
    200: json(z.object({ accounts: z.array(TeamAccountSchema) }), "The accounts"),
    ...errors,
  },
});

const getSettingsRoute = createRoute({
  method: "get",
  path: "/api/v1/team-settings",
  tags: ["team"],
  summary: "The team's settings, such as RAG thresholds (defaults when never saved)",
  request: { query: groupQuery },
  responses: { 200: json(SettingsResponseSchema, "Settings"), ...errors },
});

const patchSettingsRoute = createRoute({
  method: "patch",
  path: "/api/v1/team-settings",
  tags: ["team"],
  summary: "Change some of the team's settings; others keep their values (Maintainers and Owners)",
  description:
    "`agents`, `members`, `standup` and `cadence` change only from a signed-in browser: an API token gets 403 `browser_only` for them.",
  request: {
    query: groupQuery,
    body: {
      required: true,
      content: { "application/json": { schema: TeamSettingsChangeSchema } },
    },
  },
  responses: { 200: json(SettingsResponseSchema, "Saved"), ...errors },
});

/** Saved settings, keeping every value still valid and defaulting the rest. */
export async function settingsOf(deps: AvailabilityDeps, team: Team): Promise<TeamSettings> {
  const { settings, dropped } = readTeamSettings(
    await stored(deps.store.getSettings(team.group.id)),
  );
  if (dropped.length) {
    console.warn(`Team settings for group ${team.group.id}: using defaults for`, dropped);
  }
  return settings;
}

export function registerHealthRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
  clock: () => Date = () => new Date(),
) {
  app.openapi(healthRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const {
      group,
      milestone,
      today = clock().toISOString().slice(0, 10),
      refresh,
    } = c.req.valid("query");
    try {
      const { team, sprint, sync, input } = await loadSprintInput(availability, sprints, session, {
        group,
        milestone,
        today,
        refresh: refresh === "true",
      });
      const settings = await settingsOf(availability, team);
      const reports = await stored(availability.store.reports(team.group.id, sprint.milestone.id));
      // The time now, or the end of an earlier day asked for (#536 review). `today` is the
      // caller's local date, up to a day behind UTC, so only a day before that is the past.
      const nowIso = clock().toISOString();
      const now = today < addDays(nowIso.slice(0, 10), -1) ? `${today}T23:59:59Z` : nowIso;
      const health = sprintHealth({ ...input, now }, settings);
      return c.json(
        {
          group,
          milestone: sprint.milestone,
          today,
          hoursPerDay: HOURS_PER_DAY,
          settings,
          ...health,
          people: health.people.map((p) => ({
            ...p,
            reported: (p.gitlabUserId !== null && reports.get(p.gitlabUserId)) || null,
          })),
          truncated: sprint.truncated,
          sync,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(reportRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const { group, milestone } = c.req.valid("query");
    const report = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group);
      // Only milestones the team can see, by global ID, so reports can't pile up under junk.
      const known = async (refresh: boolean) =>
        (await sprints.milestones(session, group, refresh)).data.some((m) => m.id === milestone);
      // The cached list may predate a new milestone: look again before refusing.
      if (!(await known(false)) && !(await known(true))) {
        return c.json(
          { error: "not_found", message: `No milestone ${milestone} in ${team.group.path}` },
          404,
        );
      }
      const saved = await stored(
        availability.store.setReport(team.group.id, milestone, me.gitlabUserId, report),
      );
      return c.json(saved, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  // Only for leads' Team settings, on request: not with every settings read (#68).
  app.openapi(accountsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      // Everyone in the team sees it (#298), to know who has which role; leads change it.
      const { team } = await availability.directory.team(session, group);
      const settings = await settingsOf(availability, team);
      return c.json({ accounts: teamAccounts(team, settings) }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(getSettingsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, group);
      const settings = await settingsOf(availability, team);
      // Set up (#299): finished, or settings it covers saved (one read of the stored row).
      return c.json({ settings, editable: me.lead, configured: settings.setup.done }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });

  app.openapi(patchSettingsRoute, async (c) => {
    const session = c.get("session");
    const { availability } = deps;
    if (!session || !availability) return c.json(unauthenticated, 401);
    const { group } = c.req.valid("query");
    const change = c.req.valid("json");
    try {
      const { team, me } = await availability.directory.team(session, group, { fresh: true });
      if (!me.lead) {
        return c.json(
          {
            error: "forbidden",
            message: `Only Maintainers and Owners of ${team.group.path} can change its settings`,
          },
          403,
        );
      }
      // How far agents may go, who counts as a person, and the team's ritual rhythm are for a
      // person in a browser, never a token (#31, #128, #132, #133).
      if (
        (change.agents ||
          change.members ||
          change.setup ||
          change.standup ||
          change.cadence ||
          change.assist ||
          change.prep ||
          change.session ||
          change.attachments) &&
        session.via
      ) {
        return c.json(
          {
            error: "browser_only",
            message: change.agents
              ? "Change agent settings from a signed-in browser"
              : "Change the team's members, standup and ritual settings from a signed-in browser",
          },
          403,
        );
      }
      const current = await settingsOf(availability, team);
      const merged = TeamSettingsSchema.safeParse({
        rag: { ...current.rag, ...change.rag },
        statusLabels: { ...current.statusLabels, ...change.statusLabels },
        planning: { ...current.planning, ...change.planning },
        agents: {
          ...current.agents,
          ...change.agents,
          writes: { ...current.agents.writes, ...change.agents?.writes },
        },
        members: {
          ...current.members,
          ...change.members,
          // Only the people named change (#298); [] goes back to GitLab's roles. Usernames match
          // in any case.
          roles: mergeRoles(current.members.roles, change.members?.roles),
        },
        standup: {
          ...current.standup,
          ...change.standup,
          // A new deadline counts from today, in the team's time zone (#183).
          ...(change.standup?.postBy !== undefined &&
            change.standup.postBy !== current.standup.postBy && {
              postByFrom: change.standup.postBy
                ? zonedNow(change.standup.timeZone ?? current.standup.timeZone ?? "UTC", clock())
                    .date
                : null,
            }),
          // A new chat reminder time (#93) starts today only if it hasn't passed yet: setting
          // one for earlier in the day doesn't post at once.
          ...(change.standup?.chatReminderAt !== undefined &&
            change.standup.chatReminderAt !== current.standup.chatReminderAt && {
              chatReminderFrom: change.standup.chatReminderAt
                ? (() => {
                    const here = zonedNow(
                      change.standup.timeZone ?? current.standup.timeZone ?? "UTC",
                      clock(),
                    );
                    return here.time < change.standup.chatReminderAt
                      ? here.date
                      : addDays(here.date, 1);
                  })()
                : null,
            }),
        },
        cadence: { ...current.cadence, ...change.cadence },
        assist: { ...current.assist, ...change.assist },
        prep: { ...current.prep, ...change.prep },
        attachments: { ...current.attachments, ...change.attachments },
        session: {
          ...current.session,
          ...change.session,
          ready: { ...current.session.ready, ...change.session?.ready },
        },
        // Set up once a lead finishes setup (#299), or saves any of the settings it covers.
        setup: {
          done:
            change.setup?.done ??
            (current.setup.done ||
              Boolean(
                change.members ||
                  change.standup ||
                  change.cadence ||
                  change.planning ||
                  change.assist ||
                  change.rag ||
                  change.prep,
              )),
        },
      });
      if (!merged.success) {
        return c.json({ error: "invalid_request", message: z.prettifyError(merged.error) }, 400);
      }
      // Sorting labels that contradict each other, or Health (#335), are refused.
      const sortProblem = sortingSettingsProblem(
        merged.data.planning,
        merged.data.statusLabels.blocked,
      );
      if (sortProblem) return c.json({ error: "invalid_request", message: sortProblem }, 400);
      // A draft opened before a rewording still has the old shipped text: stored in today's (#275).
      const settings = {
        ...merged.data,
        prep: { ...merged.data.prep, items: withCurrentWording(merged.data.prep.items) },
      };
      await stored(availability.store.setSettings(team.group.id, settings, me.gitlabUserId));
      // Who counts as a person may have changed (#132).
      if (change.members) availability.directory.forget(team.group.id);
      return c.json({ settings, editable: true, configured: settings.setup.done }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
