import { HOURS_PER_DAY } from "@openrituals/shared";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import type { EstimateConfirmation } from "./store.js";

/** Who last set a ticket's estimate, and when (#408), from its history in GitLab. */
export interface EstimateSetter {
  username: string;
  name: string;
  at: string;
}

/** What a ticket's history says of its estimate (#408): who set it, none, or couldn't tell. */
export type SetterRead = EstimateSetter | null | "unknown";

/**
 * Notes read per ticket, newest first: one request each. An estimate set further back than
 * this is said to be unknown, never taken as confirmed.
 */
const NOTES = 50;

/**
 * Who last set a ticket's estimate (#408): the newest note GitLab wrote about its time
 * estimate. Null when it was removed since, or when no note says (it came with the ticket);
 * "unknown" when the history can't be read, or is too long to tell.
 */
export async function estimateSetter(
  gitlab: GitLabClient,
  session: Session,
  ref: string,
): Promise<SetterRead> {
  const m = /^(.+?)([#!])(\d+)$/.exec(ref);
  if (!m) return "unknown";
  const kind = m[2] === "!" ? "merge_requests" : "issues";
  let value: SetterRead = "unknown";
  try {
    const res = await gitlab.fetch(
      session,
      `/api/v4/projects/${encodeURIComponent(m[1] as string)}/${kind}/${m[3]}/notes?sort=desc&order_by=created_at&per_page=${NOTES}`,
    );
    if (res.ok) {
      const notes = (await res.json()) as {
        system?: boolean;
        body?: string;
        created_at?: string;
        author?: { username?: string; name?: string };
      }[];
      const last = notes.find((n) => n.system && /time estimate/i.test(n.body ?? ""));
      if (!last) value = notes.length >= NOTES ? "unknown" : null;
      else if (/removed time estimate/i.test(last.body ?? "")) value = null;
      else if (!last.author?.username || !Number.isFinite(Date.parse(last.created_at ?? ""))) {
        value = "unknown";
      } else {
        value = {
          username: last.author.username,
          name: last.author.name ?? last.author.username,
          at: last.created_at as string,
        };
      }
    }
  } catch {
    value = "unknown";
  }
  return value;
}

/**
 * Whether a ticket's estimate waits on its assignee (#408): set by someone who isn't one of
 * them, and not confirmed by one of them since, for this estimate.
 */
export function estimateToConfirm(
  t: { estimate: number; assignees: readonly { username: string }[] },
  setter: SetterRead,
  confirmation: EstimateConfirmation | undefined,
  /** An assignee's GitLab user ID, by username. */
  idOf: (username: string) => number | undefined,
): boolean {
  if (t.estimate <= 0 || !t.assignees.length || !setter || setter === "unknown") return false;
  const assignee = (u: string) =>
    t.assignees.some((a) => a.username.toLowerCase() === u.toLowerCase());
  if (assignee(setter.username)) return false;
  // As times, not text: GitLab may give another offset or precision than ours.
  const setAt = Date.parse(setter.at);
  const confirmedAt = confirmation ? Date.parse(confirmation.confirmedAt) : Number.NaN;
  const confirmedByAssignee =
    confirmation !== undefined &&
    confirmation.seconds === t.estimate &&
    t.assignees.some((a) => idOf(a.username) === confirmation.gitlabUserId) &&
    Number.isFinite(setAt) &&
    Number.isFinite(confirmedAt) &&
    confirmedAt >= setAt;
  return !confirmedByAssignee;
}

/** "2 days", as estimates are said everywhere else (HOURS_PER_DAY). */
export function estimateDays(seconds: number): string {
  const d = Math.round((seconds / (HOURS_PER_DAY * 3600)) * 100) / 100;
  return `${d} ${d === 1 ? "day" : "days"}`;
}
