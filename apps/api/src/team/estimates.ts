import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import type { EstimateConfirmation } from "./store.js";

/** Who last set a ticket's estimate, and when (#408), from its history in GitLab. */
export interface EstimateSetter {
  username: string;
  name: string;
  at: string;
}

/**
 * Who last set a ticket's estimate (#408): the newest note GitLab wrote about its time
 * estimate. Null when it was removed since, when there's none, or when it can't be read.
 */
export async function estimateSetter(
  gitlab: GitLabClient,
  session: Session,
  ref: string,
): Promise<EstimateSetter | null> {
  const m = /^(.+?)([#!])(\d+)$/.exec(ref);
  if (!m) return null;
  const kind = m[2] === "!" ? "merge_requests" : "issues";
  try {
    const res = await gitlab.fetch(
      session,
      `/api/v4/projects/${encodeURIComponent(m[1] as string)}/${kind}/${m[3]}/notes?sort=desc&order_by=created_at&per_page=100`,
    );
    if (!res.ok) return null;
    const notes = (await res.json()) as {
      system?: boolean;
      body?: string;
      created_at?: string;
      author?: { username?: string; name?: string };
    }[];
    const last = notes.find((n) => n.system && /time estimate/i.test(n.body ?? ""));
    if (!last || /removed time estimate/i.test(last.body ?? "") || !last.author?.username) {
      return null;
    }
    return {
      username: last.author.username,
      name: last.author.name ?? last.author.username,
      at: last.created_at ?? "",
    };
  } catch {
    return null;
  }
}

/**
 * Whether a ticket's estimate waits on its assignee (#408): set by someone who isn't one of
 * them, and not confirmed by one of them since, for this estimate.
 */
export function estimateToConfirm(
  t: { estimate: number; assignees: readonly { username: string }[] },
  setter: EstimateSetter | null,
  confirmation: EstimateConfirmation | undefined,
  /** An assignee's GitLab user ID, by username. */
  idOf: (username: string) => number | undefined,
): boolean {
  if (t.estimate <= 0 || !t.assignees.length || !setter) return false;
  const assignee = (u: string) =>
    t.assignees.some((a) => a.username.toLowerCase() === u.toLowerCase());
  if (assignee(setter.username)) return false;
  const confirmedByAssignee =
    confirmation &&
    confirmation.seconds === t.estimate &&
    t.assignees.some((a) => idOf(a.username) === confirmation.gitlabUserId) &&
    confirmation.confirmedAt >= setter.at;
  return !confirmedByAssignee;
}
