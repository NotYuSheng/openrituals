import { z } from "zod";
import type { SprintItem } from "./sprints.js";

/**
 * Ticket status from labels (#23). GitLab Free has no scoped labels, so nothing stops a ticket
 * carrying two status labels at once; teams map their own labels to statuses, and a ticket
 * matching more than one is flagged.
 */

export const TICKET_STATUSES = ["in_progress", "review", "blocked", "done"] as const;
export type MappedStatus = (typeof TICKET_STATUSES)[number];
/** What a ticket is: a mapped status, or not started (open, no status label). */
export type TicketStatus = MappedStatus | "not_started";

export const STATUS_NAMES: Record<TicketStatus, string> = {
  in_progress: "In progress",
  review: "Review",
  blocked: "Blocked",
  done: "Done",
  not_started: "Not started",
};

const labels = (description: string, defaults: string[]) =>
  z.array(z.string().trim().min(1).max(100)).max(20).default(defaults).meta({ description });

export const StatusLabelsSchema = z
  .object({
    in_progress: labels("Labels meaning in progress (any case)", [
      "status::in progress",
      "workflow::in progress",
      "doing",
    ]),
    review: labels("Labels meaning in review", ["status::review", "workflow::review", "review"]),
    blocked: labels("Labels meaning blocked", ["status::blocked", "workflow::blocked", "blocked"]),
    done: labels("Labels meaning done but not yet closed", [
      "status::done",
      "workflow::done",
      "done",
    ]),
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
 * status label is a conflict; it shows as the most urgent of them (blocked, then review, in
 * progress, done) so it isn't lost.
 */
export function ticketStatus(
  item: Pick<SprintItem, "labels" | "state">,
  map: StatusLabels,
): { status: TicketStatus; conflict: MappedStatus[] } {
  if (item.state === "closed") return { status: "done", conflict: [] };
  const found = labelledStatuses(item, map);
  const urgent: MappedStatus[] = ["blocked", "review", "in_progress", "done"];
  const status = urgent.find((s) => found.includes(s)) ?? "not_started";
  return { status, conflict: found.length > 1 ? found : [] };
}
