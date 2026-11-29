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
}

export interface Team {
  group: { id: number; path: string; name: string };
  /**
   * Where this team's availability lives: the top-level group's lowercase path. Teams in the
   * same organisation share it; a group someone creates elsewhere can't reach it.
   */
  scope: string;
  members: Member[];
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
  readonly #cache = new Map<string, { at: number; team: Team }>();

  constructor(
    private readonly gitlab: GitLabClient,
    private readonly now: () => number = Date.now,
  ) {}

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
    let team = hit && this.now() - hit.at < TTL_MS ? hit.team : null;
    if (!team) {
      team = await this.#fetch(session, groupPath);
      if (this.#cache.size > 1000) this.#cache.clear();
      this.#cache.set(key, { at: this.now(), team });
    }
    const me = team.members.find((m) => m.gitlabUserId === session.gitlabUserId);
    if (!me) throw new NotAMemberError(`You're not a member of ${team.group.path}`);
    return { team, me };
  }

  async #fetch(session: Session, groupPath: string): Promise<Team> {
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
        });
      }
      page = res.headers.get("x-next-page") ?? "";
    }
    members.sort((a, b) => a.name.localeCompare(b.name) || a.username.localeCompare(b.username));
    return {
      group: { id: g.id, path: g.full_path, name: g.name },
      scope: (g.full_path.split("/")[0] ?? g.full_path).toLowerCase(),
      members,
    };
  }
}
