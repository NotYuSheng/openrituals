import { z } from "zod";

/**
 * Where a reviewer is with a merge request, as GitLab (Free) says: asked and not started,
 * started, reviewed (commented), asked for changes, approved, or took an approval back.
 */
export const REVIEW_STATES = [
  "unreviewed",
  "review_started",
  "reviewed",
  "requested_changes",
  "approved",
  "unapproved",
] as const;
/** A reviewer's state, as GitLab names it. */
export const ReviewStateSchema = z.enum(REVIEW_STATES);
export type ReviewState = z.infer<typeof ReviewStateSchema>;

/**
 * Whether the merge request waits on the reviewer (#516): not reviewed yet, a review started,
 * or an approval taken back. Once reviewed, it waits on the author until they ask again (which
 * GitLab marks as unreviewed).
 */
export const waitsOnReviewer = (state: ReviewState) =>
  state === "unreviewed" || state === "review_started" || state === "unapproved";

/** What each state is called, for a person. */
export const REVIEW_STATE_NAMES: Record<ReviewState, string> = {
  unreviewed: "Not reviewed yet",
  review_started: "Review started",
  reviewed: "Reviewed",
  requested_changes: "You asked for changes",
  approved: "Approved",
  unapproved: "Approval taken back",
};

/** A merge request someone is asked to review (#516). */
export const ReviewRequestSchema = z
  .object({
    ref: z.string().meta({ description: "Full reference, e.g. my-team/core!34" }),
    projectPath: z.string(),
    iid: z.number().int(),
    title: z.string(),
    webUrl: z.string(),
    draft: z.boolean(),
    author: z.object({
      gitlabUserId: z.number().int(),
      username: z.string(),
      name: z.string(),
    }),
    requestedAt: z.iso.datetime({ offset: true }).nullable().meta({
      description:
        "When your review was last asked for (asking again counts); null when GitLab didn't say",
    }),
    state: ReviewStateSchema.meta({ description: "Where you are with it" }),
    waitingOnYou: z.boolean().meta({
      description: "Not reviewed yet, started, or an approval taken back",
    }),
    unresolvedThreads: z.boolean().meta({ description: "Threads that must be resolved are open" }),
    conflicts: z.boolean(),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "ReviewRequest" });
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

/** Someone's review requests in a team's group (#516). */
export const ReviewRequestsSchema = z
  .object({
    items: z.array(ReviewRequestSchema).meta({
      description: "Waiting on you first, the longest-asked first; then the rest, newest first",
    }),
    truncated: z.boolean().meta({ description: "There were more than were read" }),
  })
  .meta({ id: "ReviewRequests" });
export type ReviewRequests = z.infer<typeof ReviewRequestsSchema>;

/** Waiting on you first, longest asked first (unknown last); then the rest, newest change first. */
export function reviewOrder(a: ReviewRequest, b: ReviewRequest): number {
  if (a.waitingOnYou !== b.waitingOnYou) return a.waitingOnYou ? -1 : 1;
  if (a.waitingOnYou) {
    if (a.requestedAt === b.requestedAt) return a.ref.localeCompare(b.ref);
    if (!a.requestedAt) return 1;
    if (!b.requestedAt) return -1;
    return a.requestedAt.localeCompare(b.requestedAt);
  }
  return b.updatedAt.localeCompare(a.updatedAt);
}

/** The calendar day of a moment in a time zone, as days since 1970. */
function dayNumber(at: Date, timeZone?: string): number {
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
  return Date.parse(`${ymd}T00:00:00Z`) / 86_400_000;
}

/**
 * "asked today", "asked yesterday", "asked 3 days ago": calendar days in the person's time
 * zone (#517 review), as the rest of Today counts them.
 */
export function askedText(requestedAt: string | null, now: Date, timeZone?: string): string | null {
  if (!requestedAt) return null;
  const days = dayNumber(now, timeZone) - dayNumber(new Date(requestedAt), timeZone);
  if (days <= 0) return "asked today";
  if (days === 1) return "asked yesterday";
  return `asked ${days} days ago`;
}
