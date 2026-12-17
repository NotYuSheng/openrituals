import { z } from "zod";
import type { SprintItem } from "./sprints.js";

/**
 * Ticket status from labels (#23). GitLab Free has no scoped labels, so nothing stops a ticket
 * carrying two status labels at once; teams map their own labels to statuses, and a ticket
 * matching more than one is flagged.
 */

/** Waiting (#273): the next step is with someone outside the team (a review, a reply, an approval). */
export const TICKET_STATUSES = ["in_progress", "review", "blocked", "waiting", "done"] as const;
export type MappedStatus = (typeof TICKET_STATUSES)[number];
/** What a ticket is: a mapped status, or not started (open, no status label). */
export type TicketStatus = MappedStatus | "not_started";

export const STATUS_NAMES: Record<TicketStatus, string> = {
  in_progress: "In progress",
  review: "Review",
  blocked: "Blocked",
  waiting: "Waiting",
  done: "Done",
  not_started: "Not started",
};

const labels = (description: string) =>
  z.array(z.string().trim().min(1).max(100)).max(20).meta({ description });

/** Each list without its default, for changes that name only some statuses. */
export const statusLabelField = {
  in_progress: labels("Labels meaning in progress (any case)"),
  review: labels("Labels meaning in review"),
  blocked: labels("Labels meaning blocked"),
  waiting: labels("Labels meaning waiting on someone outside the team (#273)"),
  done: labels("Labels meaning done but not yet closed"),
};

export const StatusLabelsSchema = z
  .object({
    in_progress: statusLabelField.in_progress.default([
      "status::in progress",
      "workflow::in progress",
      "doing",
    ]),
    review: statusLabelField.review.default(["status::review", "workflow::review", "review"]),
    blocked: statusLabelField.blocked.default(["status::blocked", "workflow::blocked", "blocked"]),
    waiting: statusLabelField.waiting.default(["status::waiting", "workflow::waiting", "waiting"]),
    done: statusLabelField.done.default(["status::done", "workflow::done", "done"]),
  })
  // A label under two statuses would make every ticket with it a conflict nobody can fix.
  .superRefine((map, ctx) => {
    const seen = new Map<string, string>();
    for (const status of TICKET_STATUSES) {
      for (const label of map[status]) {
        const key = label.toLowerCase();
        const other = seen.get(key);
        if (other && other !== status) {
          ctx.addIssue({
            code: "custom",
            path: [status],
            message: `"${label}" is already a ${STATUS_NAMES[other as MappedStatus]} label`,
          });
        }
        seen.set(key, status);
      }
    }
  })
  .meta({ id: "StatusLabels" });
export type StatusLabels = z.infer<typeof StatusLabelsSchema>;

export const DEFAULT_STATUS_LABELS: StatusLabels = StatusLabelsSchema.parse({});

/** Which statuses a ticket's labels say, in TICKET_STATUSES order. */
export function labelledStatuses(item: Pick<SprintItem, "labels">, map: StatusLabels) {
  const mine = new Set(item.labels.map((l) => l.toLowerCase()));
  return TICKET_STATUSES.filter((s) => map[s].some((l) => mine.has(l.toLowerCase())));
}

/**
 * A ticket's status. Closed is done whatever its labels. An open ticket with more than one
 * status label is a conflict; it shows as the most urgent of them (blocked, then waiting, review,
 * in progress, done) so it isn't lost.
 */
export function ticketStatus(
  item: Pick<SprintItem, "labels" | "state">,
  map: StatusLabels,
): { status: TicketStatus; conflict: MappedStatus[] } {
  if (item.state === "closed") return { status: "done", conflict: [] };
  const found = labelledStatuses(item, map);
  const urgent: MappedStatus[] = ["blocked", "waiting", "review", "in_progress", "done"];
  const status = urgent.find((s) => found.includes(s)) ?? "not_started";
  return { status, conflict: found.length > 1 ? found : [] };
}

/**
 * Being worked on, or past it (#533): time logged, or any label for in progress, in review, waiting
 * on someone or done, whatever else it carries. Blocked alone doesn't say it was started.
 */
export const isStarted = (
  item: Pick<SprintItem, "labels" | "state" | "timeSpent">,
  map: StatusLabels,
): boolean =>
  item.state === "closed" ||
  item.timeSpent > 0 ||
  labelledStatuses(item, map).some((s) => s !== "blocked");
