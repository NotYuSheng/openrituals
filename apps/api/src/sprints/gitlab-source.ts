import {
  goalFromDescription,
  type Milestone,
  type Person,
  parseFullRef,
  type Sprint,
  type SprintItem,
  zonedNow,
} from "@openrituals/shared";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { graphql } from "../gitlab/graphql.js";
import { GitLabError } from "../gitlab/oauth.js";

/**
 * Reads sprints from GitLab with GraphQL work items: one paginated query returns dates,
 * assignees, labels and time tracking for every project in the group, on GitLab Free from
 * 18.x (see docs/gitlab-free-api.md). Only fields that exist on CE are requested.
 */

const MILESTONES = `query Milestones($group: ID!, $after: String) {
  group(fullPath: $group) {
    milestones(includeAncestors: true, first: 100, after: $after, sort: DUE_DATE_DESC) {
      pageInfo { hasNextPage endCursor }
      nodes { id title state startDate dueDate webPath description }
    }
  }
}`;

/** A work item's fields, the same in every query; updatedAt for how long it's been quiet (#273). */
const ITEM = `
  id iid title state webUrl closedAt createdAt updatedAt
  namespace { fullPath }
  workItemType { name }
  widgets {
    type
    ... on WorkItemWidgetStartAndDueDate { startDate dueDate }
    ... on WorkItemWidgetAssignees { assignees { nodes { username name avatarUrl } } }
    ... on WorkItemWidgetLabels { labels { nodes { title } } }
    ... on WorkItemWidgetTimeTracking { timeEstimate totalTimeSpent }
    ... on WorkItemWidgetMilestone { milestone { id title } }
    ... on WorkItemWidgetDescription { taskCompletionStatus { count completedCount } }
  }`;

const SPRINT = `query Sprint($group: ID!, $milestone: [String!], $after: String) {
  group(fullPath: $group) {
    workItems(milestoneTitle: $milestone, includeDescendants: true, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${ITEM} }
    }
  }
}`;

/** Open tickets with no milestone: the backlog to plan from. Same fields as a sprint. */
const BACKLOG = `query Backlog($group: ID!, $after: String) {
  group(fullPath: $group) {
    workItems(state: opened, milestoneWildcardId: NONE, includeDescendants: true, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${ITEM} }
    }
  }
}`;

/** A person's open tickets across the group, in a sprint or not (#273). */
const ASSIGNED = `query Assigned($group: ID!, $assignee: [String!], $after: String) {
  group(fullPath: $group) {
    workItems(state: opened, assigneeUsernames: $assignee, includeDescendants: true, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${ITEM} }
    }
  }
}`;

const UPDATE_WORK_ITEM = `mutation Update($input: WorkItemUpdateInput!) {
  workItemUpdate(input: $input) { errors }
}`;

/** One ticket by project and IID, with the same fields as a sprint. */
const BY_REF = `query ByRef($project: ID!, $iid: String!) {
  project(fullPath: $project) {
    workItems(iids: [$iid], first: 1) {
      nodes { ${ITEM} }
    }
  }
}`;

/** Issues' start dates by IID in one project (#355): REST has no start date for an issue. */
const START_DATES = `query StartDates($project: ID!, $iids: [String!]) {
  project(fullPath: $project) {
    workItems(iids: $iids, first: 100) {
      nodes { iid widgets { type ... on WorkItemWidgetStartAndDueDate { startDate } } }
    }
  }
}`;

/** Tickets looked up one by one at most per request. */
const MAX_BY_REF = 30;

interface RestUser {
  username: string;
  name: string;
  avatar_url: string | null;
}

/** An issue as REST gives it; only what's read here. */
interface RestIssue {
  iid: number;
  title: string;
  web_url: string;
  references: { full: string };
  labels: string[];
  assignees: RestUser[];
  issue_type?: string;
  due_date?: string | null;
  closed_at: string | null;
  closed_by?: RestUser | null;
  user_notes_count: number;
  moved_to_id?: number | null;
  time_stats?: { time_estimate: number; total_time_spent: number };
  task_completion_status?: { count: number; completed_count: number };
  _links?: { closed_as_duplicate_of?: string | null };
}

/** Backlog tickets read at most, for a planning screen. */
const MAX_BACKLOG_PAGES = 3;

/** Upper bound on pages so a misconfigured milestone can't page forever. */
const MAX_PAGES = 50;

interface MilestoneNode {
  id: string;
  title: string;
  state: string;
  startDate: string | null;
  dueDate: string | null;
  webPath: string | null;
  description?: string | null;
}

interface Widget {
  type: string;
  startDate?: string | null;
  dueDate?: string | null;
  assignees?: { nodes: { username: string; name: string; avatarUrl: string | null }[] };
  labels?: { nodes: { title: string }[] };
  timeEstimate?: number | null;
  totalTimeSpent?: number | null;
  milestone?: { id: string; title?: string } | null;
  taskCompletionStatus?: { count: number; completedCount: number } | null;
}

interface WorkItemNode {
  id?: string;
  iid: string;
  title: string;
  state: string;
  webUrl: string;
  closedAt: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  namespace: { fullPath: string } | null;
  workItemType: { name: string } | null;
  widgets: Widget[];
}

export class GroupNotFoundError extends GitLabError {
  constructor(group: string) {
    super(`Group "${group}" not found, or you don't have access to it`, 404);
  }
}

export class GitLabSprintSource {
  constructor(
    private readonly client: GitLabClient,
    /** Browser-facing GitLab URL, for turning relative paths into links. */
    private readonly gitlabPublicUrl: string,
  ) {}

  async milestones(session: Session, group: string): Promise<Milestone[]> {
    const all: Milestone[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data: {
        group: {
          milestones: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: MilestoneNode[];
          };
        } | null;
      } = await graphql(this.client, session, MILESTONES, { group, after });
      if (!data.group) throw new GroupNotFoundError(group);
      all.push(...data.group.milestones.nodes.map((m) => this.#milestone(m)));
      if (!data.group.milestones.pageInfo.hasNextPage) break;
      after = data.group.milestones.pageInfo.endCursor;
    }
    return all;
  }

  /**
   * @param milestoneRef a milestone global ID (gid://gitlab/Milestone/1) or a title. Prefer the
   * ID: a group and its parent can both have a "Sprint 2".
   */
  async sprint(session: Session, group: string, milestoneRef: string): Promise<Sprint> {
    const milestones = await this.milestones(session, group);
    const milestone = milestoneRef.startsWith("gid://")
      ? milestones.find((m) => m.id === milestoneRef)
      : milestones.find((m) => m.title === milestoneRef);
    if (!milestone) {
      throw new GitLabError(`Milestone "${milestoneRef}" not found in "${group}"`, 404);
    }
    const milestoneTitle = milestone.title;

    const items: SprintItem[] = [];
    let after: string | null = null;
    let truncated = false;
    for (let page = 0; ; page++) {
      if (page === MAX_PAGES) {
        truncated = true;
        break;
      }
      const data: {
        group: {
          workItems: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: WorkItemNode[];
          };
        } | null;
      } = await graphql(this.client, session, SPRINT, {
        group,
        milestone: [milestoneTitle],
        after,
      });
      if (!data.group) throw new GroupNotFoundError(group);
      // The title filter can match same-titled milestones in parent groups; keep this one only.
      items.push(
        ...data.group.workItems.nodes
          .filter((n) => {
            const id = n.widgets.find((w) => w.type === "MILESTONE")?.milestone?.id;
            return id === undefined || id === milestone.id;
          })
          .map((n) => this.#item(n)),
      );
      if (!data.group.workItems.pageInfo.hasNextPage) break;
      after = data.group.workItems.pageInfo.endCursor;
    }

    return { group, milestone, items, truncated };
  }

  /**
   * Open tickets with no milestone across the group (at most 300); `truncated` says there
   * were more.
   */
  async backlog(
    session: Session,
    group: string,
  ): Promise<{ items: SprintItem[]; truncated: boolean }> {
    const items: SprintItem[] = [];
    let after: string | null = null;
    let truncated = false;
    for (let page = 0; ; page++) {
      if (page === MAX_BACKLOG_PAGES) {
        truncated = true;
        break;
      }
      const data: {
        group: {
          workItems: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: WorkItemNode[];
          };
        } | null;
      } = await graphql(this.client, session, BACKLOG, { group, after });
      if (!data.group) throw new GroupNotFoundError(group);
      items.push(...data.group.workItems.nodes.map((n) => this.#item(n)));
      if (!data.group.workItems.pageInfo.hasNextPage) break;
      after = data.group.workItems.pageInfo.endCursor;
    }
    return { items, truncated };
  }

  /** The group's labels and its parents', as GitLab spells them; at most a few pages. */
  async groupLabels(session: Session, group: string): Promise<string[]> {
    const names: string[] = [];
    for (let page = 1; page <= 5; page++) {
      const res = await this.client.fetch(
        session,
        `/api/v4/groups/${encodeURIComponent(group)}/labels?include_ancestor_groups=true&per_page=100&page=${page}`,
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) throw new GitLabError(`GitLab answered ${res.status}`, res.status);
      const list = (await res.json()) as { name: string }[];
      names.push(...list.map((l) => l.name));
      if (list.length < 100) break;
    }
    return names;
  }

  /**
   * Tickets closed with nothing on them saying why, and who closed each: a milestone's, or those
   * in no milestone closed since a day. GitLab itself says why for one moved to another project or
   * closed as a duplicate. REST: GraphQL doesn't say who closed it. Read fresh, at most a few pages.
   * The day is the team's, in its time zone.
   */
  async unexplainedClosings(
    session: Session,
    group: string,
    where: { milestoneTitle: string } | { noMilestoneSince: string; timeZone: string },
  ): Promise<{ found: { item: SprintItem; by: Person | null }[]; truncated: boolean }> {
    const outside = "noMilestoneSince" in where ? where : null;
    const closedSince = (at: string | null) =>
      !outside ||
      (at !== null && zonedNow(outside.timeZone, new Date(at)).date >= outside.noMilestoneSince);
    // A day early, for any time zone; each one's own day is checked below.
    const from = outside && new Date(Date.parse(outside.noMilestoneSince) - 86_400_000);
    let truncated = false;
    const found: { item: SprintItem; by: Person | null }[] = [];
    const person = (u: RestUser): Person => ({
      username: u.username,
      name: u.name,
      avatarUrl: u.avatar_url ? this.#absolute(u.avatar_url) : null,
    });
    for (let page = 1; ; page++) {
      if (page > MAX_BACKLOG_PAGES) {
        truncated = true;
        break;
      }
      const q = new URLSearchParams({
        ...("milestoneTitle" in where
          ? { milestone: where.milestoneTitle }
          : { milestone_id: "None", updated_after: from?.toISOString() ?? "" }),
        state: "closed",
        per_page: "100",
        page: String(page),
      });
      const res = await this.client.fetch(
        session,
        `/api/v4/groups/${encodeURIComponent(group)}/issues?${q}`,
        // An extra to the checks that wait for it: not for long.
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) throw new GitLabError(`GitLab answered ${res.status}`, res.status);
      const issues = (await res.json()) as RestIssue[];
      for (const i of issues) {
        if (i.user_notes_count > 0 || i.moved_to_id || i._links?.closed_as_duplicate_of) continue;
        // Imported ones may have no closing date: nobody to ask about those.
        if (!closedSince(i.closed_at)) continue;
        const ref = i.references.full;
        const type = i.issue_type ?? "issue";
        found.push({
          by: i.closed_by ? person(i.closed_by) : null,
          item: {
            ref,
            iid: i.iid,
            projectPath: ref.replace(/#\d+$/, ""),
            title: i.title,
            type: type.charAt(0).toUpperCase() + type.slice(1),
            state: "closed",
            webUrl: i.web_url,
            assignees: i.assignees.map(person),
            labels: i.labels,
            startDate: null,
            dueDate: i.due_date ?? null,
            timeEstimate: i.time_stats?.time_estimate ?? 0,
            timeSpent: i.time_stats?.total_time_spent ?? 0,
            closedAt: i.closed_at,
            ...(i.task_completion_status && {
              tasks: {
                done: i.task_completion_status.completed_count,
                total: i.task_completion_status.count,
              },
            }),
          },
        });
      }
      if (issues.length < 100) break;
    }
    return { found, truncated };
  }

  /**
   * A person's open tickets across the group, in a sprint or not, each with its milestone
   * (#273). Read fresh, at most a few pages.
   */
  async assigned(
    session: Session,
    group: string,
    username: string,
  ): Promise<{
    items: (SprintItem & { milestone: { id: string; title: string } | null })[];
    truncated: boolean;
  }> {
    const items: (SprintItem & { milestone: { id: string; title: string } | null })[] = [];
    let after: string | null = null;
    let truncated = false;
    for (let page = 0; ; page++) {
      if (page === MAX_BACKLOG_PAGES) {
        truncated = true;
        break;
      }
      const data: {
        group: {
          workItems: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: WorkItemNode[];
          };
        } | null;
      } = await graphql(this.client, session, ASSIGNED, { group, assignee: [username], after });
      if (!data.group) throw new GroupNotFoundError(group);
      for (const n of data.group.workItems.nodes) {
        const m = n.widgets.find((w) => w.type === "MILESTONE")?.milestone;
        items.push({ ...this.#item(n), milestone: m ? { id: m.id, title: m.title ?? "" } : null });
      }
      if (!data.group.workItems.pageInfo.hasNextPage) break;
      after = data.group.workItems.pageInfo.endCursor;
    }
    return { items, truncated };
  }

  async workItemsByRef(session: Session, refs: readonly string[]): Promise<SprintItem[]> {
    const out: SprintItem[] = [];
    for (const ref of refs.slice(0, MAX_BY_REF)) {
      const m = /^(.+)#(\d+)$/.exec(ref);
      if (!m) continue;
      try {
        const data = await graphql<{
          project: { workItems: { nodes: WorkItemNode[] } } | null;
        }>(this.client, session, BY_REF, { project: m[1], iid: m[2] });
        const node = data.project?.workItems.nodes[0];
        if (node) out.push(this.#item(node));
      } catch (err) {
        if (!(err instanceof GitLabError)) throw err; // a missing project or ticket is skipped
      }
    }
    return out;
  }

  /**
   * Issues' start dates by ref (#355): one query per project, 100 IIDs at a time, a few
   * queries at once (read as the person, so their rate limit applies). Merge requests have
   * none; they, and issues in a project that can't be read, are left out, so a missing ref
   * means unknown, not unset.
   */
  async startDates(session: Session, refs: readonly string[]): Promise<Map<string, string | null>> {
    const byProject = new Map<string, string[]>();
    for (const ref of refs) {
      const m = /^(.+)#(\d+)$/.exec(ref);
      if (!m?.[1] || !m[2]) continue;
      byProject.set(m[1], [...(byProject.get(m[1]) ?? []), m[2]]);
    }
    const out = new Map<string, string | null>();
    const reads = [...byProject].flatMap(([project, iids]) =>
      Array.from({ length: Math.ceil(iids.length / 100) }, (_, i) => ({
        project,
        iids: iids.slice(i * 100, i * 100 + 100),
      })),
    );
    const read = async ({ project, iids }: { project: string; iids: string[] }) => {
      try {
        const data = await graphql<{
          project: {
            workItems: { nodes: { iid: string; widgets: Widget[] }[] };
          } | null;
        }>(this.client, session, START_DATES, { project, iids });
        for (const n of data.project?.workItems.nodes ?? []) {
          const w = n.widgets.find((x) => x.type === "START_AND_DUE_DATE");
          out.set(`${project}#${n.iid}`, w?.startDate ?? null);
        }
      } catch (err) {
        if (!(err instanceof GitLabError)) throw err;
      }
    };
    for (let i = 0; i < reads.length; i += 8) await Promise.all(reads.slice(i, i + 8).map(read));
    return out;
  }

  /**
   * Sets a ticket's milestone, assignees and dates in one call (fields left out are kept).
   * Needs the api scope. Throws GitLabError with GitLab's own message on failure.
   */
  async updateWorkItem(
    session: Session,
    workItemId: string,
    change: {
      milestoneId?: string | null;
      assigneeIds?: string[];
      dates?: { startDate: string | null; dueDate: string | null };
      close?: boolean;
      reopen?: boolean;
    },
  ): Promise<void> {
    const input: Record<string, unknown> = { id: workItemId };
    if (change.close) input.stateEvent = "CLOSE";
    if (change.reopen) input.stateEvent = "REOPEN";
    if (change.milestoneId !== undefined)
      input.milestoneWidget = { milestoneId: change.milestoneId };
    if (change.assigneeIds) input.assigneesWidget = { assigneeIds: change.assigneeIds };
    if (change.dates) input.startAndDueDateWidget = change.dates;
    const data = await graphql<{ workItemUpdate: { errors: string[] } | null }>(
      this.client,
      session,
      UPDATE_WORK_ITEM,
      { input },
    );
    const errors = data.workItemUpdate?.errors ?? ["GitLab didn't update it"];
    if (errors.length) throw new GitLabError(errors.join("; "), 422);
  }

  /**
   * Adds and takes off an issue's labels by name (#335; REST, as Mark ready does). Names to take
   * off are the issue's own spelling.
   */
  async changeLabels(
    session: Session,
    ref: string,
    change: { add: readonly string[]; remove: readonly string[] },
  ): Promise<void> {
    const p = parseFullRef(ref);
    if (!p || p.kind === "mr") throw new GitLabError(`${ref} isn't an issue`, 422);
    const body: Record<string, string> = {};
    if (change.add.length) body.add_labels = change.add.join(",");
    if (change.remove.length) body.remove_labels = change.remove.join(",");
    if (!Object.keys(body).length) return;
    const res = await this.client.fetch(
      session,
      `/api/v4/projects/${encodeURIComponent(p.projectPath)}/issues/${p.iid}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) throw new GitLabError(`GitLab answered ${res.status}`, res.status);
  }

  /**
   * Sets a milestone's description (REST: GraphQL can't). Its group or project comes from its
   * web path, its numeric ID from its global ID.
   */
  async setMilestoneDescription(
    session: Session,
    milestone: Pick<Milestone, "id" | "webUrl">,
    update: (current: string) => string,
  ): Promise<void> {
    const id = /\/(\d+)$/.exec(milestone.id)?.[1];
    const path = milestone.webUrl ? new URL(milestone.webUrl).pathname : "";
    const group = /^\/groups\/(.+)\/-\/milestones\/\d+$/.exec(path)?.[1];
    const project = /^\/(.+)\/-\/milestones\/\d+$/.exec(path)?.[1];
    const owner = group
      ? `groups/${encodeURIComponent(group)}`
      : project
        ? `projects/${encodeURIComponent(project)}`
        : null;
    if (!id || !owner) throw new GitLabError("Can't tell where that milestone lives", 422);
    const url = `/api/v4/${owner}/milestones/${id}`;
    const current = await this.client.fetch(session, url);
    if (!current.ok) throw new GitLabError(`GitLab answered ${current.status}`, current.status);
    const { description } = (await current.json()) as { description: string | null };
    const res = await this.client.fetch(session, url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description: update(description ?? "") }),
    });
    if (!res.ok) throw new GitLabError(`GitLab answered ${res.status}`, res.status);
  }

  #milestone(m: MilestoneNode): Milestone {
    return {
      id: m.id,
      title: m.title,
      state: m.state === "closed" ? "closed" : "active",
      startDate: m.startDate,
      dueDate: m.dueDate,
      webUrl: m.webPath ? this.#absolute(m.webPath) : null,
      // A sprint goal written in the description (#309).
      ...(m.description !== undefined && { goal: goalFromDescription(m.description) }),
    };
  }

  #item(n: WorkItemNode): SprintItem {
    const widget = (type: string) => n.widgets.find((w) => w.type === type);
    const dates = widget("START_AND_DUE_DATE");
    const time = widget("TIME_TRACKING");
    const tasks = widget("DESCRIPTION")?.taskCompletionStatus;
    const projectPath = n.namespace?.fullPath ?? "";
    return {
      ...(n.id && { workItemId: n.id }),
      ref: `${projectPath}#${n.iid}`,
      iid: Number(n.iid),
      projectPath,
      title: n.title,
      type: n.workItemType?.name ?? "Issue",
      state: n.state === "CLOSED" ? "closed" : "open",
      webUrl: n.webUrl,
      assignees: (widget("ASSIGNEES")?.assignees?.nodes ?? []).map(
        (a): Person => ({
          username: a.username,
          name: a.name,
          avatarUrl: a.avatarUrl ? this.#absolute(a.avatarUrl) : null,
        }),
      ),
      labels: (widget("LABELS")?.labels?.nodes ?? []).map((l) => l.title),
      startDate: dates?.startDate ?? null,
      dueDate: dates?.dueDate ?? null,
      timeEstimate: time?.timeEstimate ?? 0,
      timeSpent: time?.totalTimeSpent ?? 0,
      closedAt: n.closedAt,
      ...(tasks && { tasks: { done: tasks.completedCount, total: tasks.count } }),
      ...(n.createdAt !== undefined && { createdAt: n.createdAt }),
      ...(n.updatedAt !== undefined && { updatedAt: n.updatedAt }),
    };
  }

  /** GitLab returns relative paths for uploads and web paths. */
  #absolute(pathOrUrl: string): string {
    return /^https?:\/\//.test(pathOrUrl)
      ? pathOrUrl
      : new URL(pathOrUrl, this.gitlabPublicUrl).toString();
  }
}
