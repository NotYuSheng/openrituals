/** What needs you on Today (#603), counted in one place so the parts add up to the total. */
export interface Needs {
  standup: boolean;
  /** Your standup is past the team's time for it. */
  standupLate: boolean;
  overdue: number;
  asks: number;
  reviews: number;
  checklist: boolean;
  /** What it's for, when that's today and you haven't said you're ready; else null. */
  checklistToday: string | null;
  drafts: number;
  followUps: number;
  noEstimate: number;
  unread: number;
}

const many = (n: number, one: string, more: string) =>
  n > 0 ? [`${n} ${n === 1 ? one : more}`] : [];

/** The total, each part in words (the most pressing first), and whether any of it is late. */
export function needsYou(n: Needs): { count: number; parts: string[]; late: boolean } {
  return {
    count:
      (n.standup ? 1 : 0) +
      n.overdue +
      n.asks +
      n.reviews +
      (n.checklist ? 1 : 0) +
      n.drafts +
      n.followUps +
      n.noEstimate +
      n.unread,
    parts: [
      ...(n.standup ? [n.standupLate ? "Your standup, which is late" : "Your standup"] : []),
      ...many(n.overdue, "overdue ticket", "overdue tickets"),
      ...many(n.asks, "ask for your help", "asks for your help"),
      ...many(n.reviews, "merge request to review", "merge requests to review"),
      ...(n.checklist
        ? [
            n.checklistToday
              ? `Your checklist, for today's ${n.checklistToday.toLowerCase()}`
              : "Your checklist",
          ]
        : []),
      ...many(n.drafts, "draft to approve", "drafts to approve"),
      ...many(n.followUps, "waiting ticket to follow up", "waiting tickets to follow up"),
      ...many(n.noEstimate, "ticket with no estimate", "tickets with no estimate"),
      ...many(n.unread, "unread notification", "unread notifications"),
    ],
    late:
      (n.standup && n.standupLate) || n.overdue > 0 || (n.checklist && n.checklistToday !== null),
  };
}
