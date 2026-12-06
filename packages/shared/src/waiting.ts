import { z } from "zod";
import { daysBetween } from "./availability.js";
import { type SprintItem, SprintItemSchema } from "./sprints.js";
import { type StatusLabels, ticketStatus } from "./status.js";

/**
 * Waiting on others (#273): a ticket whose next step is with someone outside the team. It's fine
 * while things move; once nothing has changed on it in GitLab for the team's number of days, it
 * needs a follow-up.
 */

/** The day an instant falls on in a time zone (UTC without one, or with one Intl can't use). */
export function dayOf(at: string, zone: string | null): string {
  const d = new Date(at);
  if (zone) {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(d);
    } catch {
      // An unknown zone: fall back to UTC.
    }
  }
  return d.toISOString().slice(0, 10);
}

/** An open ticket whose status is Waiting (Blocked outranks it when both are labelled). */
export const isWaiting = (item: Pick<SprintItem, "labels" | "state">, map: StatusLabels) =>
  item.state === "open" && ticketStatus(item, map).status === "waiting";

/** Whole days since a ticket last changed in GitLab, on the team's calendar; null if unknown. */
export function quietDays(
  item: Pick<SprintItem, "updatedAt">,
  today: string,
  zone: string | null,
): number | null {
  if (!item.updatedAt) return null;
  return Math.max(0, daysBetween(dayOf(item.updatedAt, zone), today));
}

/** Quiet for `after` days or more (0: never asks). */
export const followUpDue = (quiet: number | null, after: number): boolean =>
  after > 0 && quiet !== null && quiet >= after;

export const followUpText = (quiet: number) =>
  `No change in ${quiet} ${quiet === 1 ? "day" : "days"}: follow up?`;

export const WaitingTicketSchema = SprintItemSchema.extend({
  milestone: z
    .object({ id: z.string(), title: z.string() })
    .nullable()
    .meta({ description: "The sprint it's in, or null when it isn't in one" }),
  quietDays: z.number().int().nullable().meta({
    description: "Whole days since it last changed in GitLab, on the team's calendar",
  }),
  followUp: z.boolean().meta({
    description: "Quiet for the team's follow-up days (rag.amberWaitingDays) or more",
  }),
}).meta({ id: "WaitingTicket" });
export type WaitingTicket = z.infer<typeof WaitingTicketSchema>;

export const WaitingSchema = z
  .object({
    username: z.string(),
    followUpDays: z.number().int().meta({
      description: "Days without a change before a follow-up is asked for; 0 for never",
    }),
    items: z.array(WaitingTicketSchema).meta({
      description: "Open tickets labelled Waiting, quietest first",
    }),
    truncated: z.boolean().meta({ description: "They have more open tickets than were read" }),
  })
  .meta({ id: "Waiting" });
export type Waiting = z.infer<typeof WaitingSchema>;
