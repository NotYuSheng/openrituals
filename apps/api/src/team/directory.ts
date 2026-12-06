import {
  doesTheWork,
  type MemberSettings,
  readTeamSettings,
  rolesOf,
  type TeamRole,
} from "@openrituals/shared";
import { z } from "zod";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { GitLabError } from "../gitlab/oauth.js";

/** GitLab access levels: Maintainer and Owner are treated as team leads. */
export const LEAD_ACCESS_LEVEL = 40;

/** Members fetched per group at most: 50 pages of 100. Larger groups get a clear error. */
const MAX_PAGES = 50;

/** Membership changes rarely; re-check at most this often per person and group. */
const TTL_MS = 60_000;

export interface Member {
  gitlabUserId: number;
  username: string;
  name: string;
  avatarUrl: string | null;
  accessLevel: number;
  lead: boolean;
  /** OpenRituals roles (#298): set by a lead, or from the GitLab role. */
  roles: TeamRole[];
  rolesFrom: "team" | "gitlab";
  /** Asked for standups and counted in capacity (#313): see `doesTheWork`. */
  works: boolean;
}

export interface Team {
  group: { id: number; path: string; name: string };
  /**
   * Where this team's availability lives: the top-level group's lowercase path. Teams in the
   * same organisation share it; a group someone creates elsewhere can't reach it.
   */
  scope: string;
  /**
   * GitLab ID of the top-level group, or null when the viewer can't see it (a member of only a
   * subgroup of a private group). Ties the scope to the group, so it survives renames.
   */
  topGroupId: number | null;
  /** The team's people: the group's members, less accounts the team says aren't people. */
  members: Member[];
  /**
   * Every member, including accounts the team hides (#132): for names on what they wrote and
   * IDs for GitLab writes, never for listing people.
   */
  everyone: Member[];
}

const GroupJson = z.object({ id: z.number(), full_path: z.string(), name: z.string() });
const MemberJson = z.object({
  id: z.number(),
  username: z.string(),
  name: z.string(),
  state: z.string(),
  avatar_url: z.string().nullish(),
  access_level: z.number(),
  bot: z.boolean().nullish(),
});

/** Project and group access tokens show up as members named like `project_12_bot_ab12…`. */
const BOT_USERNAME = /^(project|group|service_account)_\d+_bot/;

export class NotAMemberError extends Error {}

/**
 * Who is in a team. A team is a GitLab group; its people are the group's members including
 * inherited ones, as the signed-in person can see them. Results are cached briefly in memory
 * per person, so every availability request doesn't call GitLab.
 */
export class TeamDirectory {
  /** `all` keeps everyone, so a person the team hides (#132) can still use their own team. */
  readonly #cache = new Map<string, { at: number; team: Team; generation: number }>();
  /** Bumped by forget(), so a read that started before it never caches the old list. */
  readonly #generations = new Map<number, number>();

  constructor(
    private readonly gitlab: GitLabClient,
    private readonly now: () => number = Date.now,
    /**
     * A team's member settings, by group ID: who isn't a person (integration accounts, #132) and
     * people's roles (#298).
     */
    private readonly memberSettings: (
      groupId: number,
    ) => Promise<
      Pick<MemberSettings, "notPeople" | "roles" | "reportersAreStakeholders" | "developersOnly">
    > = async () => ({
      notPeople: [],
      roles: {},
      reportersAreStakeholders: false,
      developersOnly: false,
    }),
  ) {}

  /** Drops what's cached for a group, e.g. after its settings change. */
  forget(groupId: number) {
    this.#generations.set(groupId, (this.#generations.get(groupId) ?? 0) + 1);
    for (const [key, hit] of this.#cache) {
      if (hit.team.group.id === groupId) this.#cache.delete(key);
    }
  }

  /**
   * The team, with the caller among its members; NotAMemberError otherwise. Pass
   * `fresh: true` before a write, so a removed or demoted person loses access at once.
   */
  async team(
    session: Session,
    groupPath: string,
    { fresh = false } = {},
  ): Promise<{ team: Team; me: Member }> {
    const key = `${session.gitlabUserId}:${groupPath.toLowerCase()}`;
    const hit = fresh ? undefined : this.#cache.get(key);
    let entry =
      hit &&
      this.now() - hit.at < TTL_MS &&
      hit.generation === (this.#generations.get(hit.team.group.id) ?? 0)
        ? hit
        : null;
    if (!entry) {
      const fetched = await this.#fetch(session, groupPath);
      const generation = this.#generations.get(fetched.group.id) ?? 0;
      const settings = await this.memberSettings(fetched.group.id);
      const hidden = new Set(settings.notPeople.map((u) => u.toLowerCase()));
      const everyone = fetched.members.map((m) => {
        const r = rolesOf(m, settings);
        return { ...m, roles: r.roles, rolesFrom: r.from, works: doesTheWork(r.roles, settings) };
      });
      entry = {
        at: this.now(),
        generation,
        team: {
          ...fetched,
          everyone,
          // The team's people: not integration accounts, and not stakeholders (#298), who can
          // still sign in and read.
          members: everyone.filter(
            (m) => !hidden.has(m.username.toLowerCase()) && !m.roles.includes("stakeholder"),
          ),
        },
      };
      if (this.#cache.size > 1000) this.#cache.clear();
      // Not if the list changed while this read ran: the next read fetches afresh.
      if (generation === (this.#generations.get(fetched.group.id) ?? 0)) {
        this.#cache.set(key, entry);
      }
    }
    const team = entry.team;
    // Found among everyone: a hidden account can still sign in and read (it just isn't listed).
    const me = team.everyone.find((m) => m.gitlabUserId === session.gitlabUserId);
    if (!me) throw new NotAMemberError(`You're not a member of ${team.group.path}`);
    return { team, me };
  }

  async #fetch(session: Session, groupPath: string): Promise<Omit<Team, "everyone">> {
    const g = GroupJson.parse(
      await this.gitlab.json(session, `/api/v4/groups/${encodeURIComponent(groupPath)}`),
    );
    const members: Member[] = [];
    let page = "1";
    for (let i = 0; page; i++) {
      if (i === MAX_PAGES) {
        throw new GitLabError(
          `${g.full_path} has more than ${MAX_PAGES * 100} members; OpenRituals reads at most that many`,
          413,
        );
      }
      const res = await this.gitlab.fetch(
        session,
        `/api/v4/groups/${g.id}/members/all?per_page=100&page=${page}`,
      );
      if (!res.ok) throw new GitLabError(`GitLab group members returned ${res.status}`, res.status);
      for (const m of z.array(MemberJson).parse(await res.json())) {
        if (m.state !== "active" || m.bot || BOT_USERNAME.test(m.username)) continue;
        // members/all can list someone twice (direct and inherited); keep the higher role.
        const existing = members.find((x) => x.gitlabUserId === m.id);
        if (existing) {
          existing.accessLevel = Math.max(existing.accessLevel, m.access_level);
          existing.lead = existing.accessLevel >= LEAD_ACCESS_LEVEL;
          continue;
        }
        members.push({
          gitlabUserId: m.id,
          username: m.username,
          name: m.name,
          avatarUrl: m.avatar_url ?? null,
          accessLevel: m.access_level,
          lead: m.access_level >= LEAD_ACCESS_LEVEL,
          // Worked out with the team's settings once fetched.
          roles: [],
          rolesFrom: "gitlab",
          works: true,
        });
      }
      page = res.headers.get("x-next-page") ?? "";
    }
    members.sort((a, b) => a.name.localeCompare(b.name) || a.username.localeCompare(b.username));
    const top = g.full_path.split("/")[0] ?? g.full_path;
    return {
      group: { id: g.id, path: g.full_path, name: g.name },
      scope: top.toLowerCase(),
      topGroupId: top === g.full_path ? g.id : await this.#groupId(session, top),
      members,
    };
  }

  /** A group's ID, or null when the person can't see it. */
  async #groupId(session: Session, path: string): Promise<number | null> {
    try {
      const g = GroupJson.parse(
        await this.gitlab.json(session, `/api/v4/groups/${encodeURIComponent(path)}`),
      );
      return g.id;
    } catch (err) {
      if (err instanceof GitLabError && (err.status === 403 || err.status === 404)) return null;
      throw err;
    }
  }
}

/** A directory's member settings (#132, #298), read from a team settings store. */
export const membersFrom =
  (store: { getSettings(groupId: number): Promise<unknown> }) => async (groupId: number) =>
    readTeamSettings(await store.getSettings(groupId)).settings.members;
