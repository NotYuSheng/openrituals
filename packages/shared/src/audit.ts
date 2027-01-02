import { z } from "zod";

/**
 * Audit log (#32): every write through the API, traceable to a person and, if any, the agent
 * (API token) that made it. No request bodies are kept: what was done, where, and the outcome.
 */
export const AUDIT_OUTCOMES = ["done", "drafted", "refused", "failed"] as const;
export const AuditOutcomeSchema = z.enum(AUDIT_OUTCOMES).meta({ id: "AuditOutcome" });
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

export const AUDIT_VIA = ["browser", "token", "gitlab_pat"] as const;
export const AuditViaSchema = z.enum(AUDIT_VIA).meta({ id: "AuditVia" });
export type AuditVia = z.infer<typeof AuditViaSchema>;

export const AuditEntrySchema = z
  .object({
    id: z.string(),
    at: z.iso.datetime({ offset: true }),
    username: z.string().nullable().meta({
      description:
        "Who made it; null on others' retro card writes (#593), so no card can be matched to its writer",
      example: "sam",
    }),
    via: AuditViaSchema.nullable().meta({
      description:
        "A browser sign-in, an OpenRituals token, or a GitLab token; null where the username is",
    }),
    agent: z
      .string()
      .nullable()
      .meta({ description: "The token's name, when an agent made it", example: "claude-code" }),
    group: z.string().nullable().meta({ example: "my-team" }),
    method: z.string().meta({ example: "PUT" }),
    path: z.string().meta({ example: "/api/v1/standups/mine" }),
    action: z.string().meta({ example: "Save your standup for a day" }),
    status: z.number().int().meta({ description: "The HTTP status it was answered with" }),
    outcome: AuditOutcomeSchema.meta({
      description: "done, drafted (waits for approval), refused (4xx) or failed (5xx)",
    }),
    detail: z
      .string()
      .nullable()
      .meta({ description: "More on what it was, e.g. the draft approved" }),
  })
  .meta({ id: "AuditEntry" });
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const AuditResponseSchema = z
  .object({
    entries: z.array(AuditEntrySchema).meta({ description: "Newest first" }),
    lead: z
      .boolean()
      .meta({ description: "Whether you see the whole team's entries (a lead) or only yours" }),
    more: z.boolean().meta({ description: "More match than were returned (see `next`)" }),
    next: z
      .string()
      .nullable()
      .default(null)
      .meta({ description: "Cursor for older entries (#207); null when there are no more" }),
    people: z
      .array(z.object({ username: z.string(), name: z.string() }))
      .default([])
      .meta({
        description:
          "With ?people=true, for leads: who can be filtered by (members, accounts marked as not people, and others with entries here); empty otherwise",
      }),
  })
  .meta({ id: "AuditResponse" });
export type AuditResponse = z.infer<typeof AuditResponseSchema>;

/**
 * Writes about a retro's cards (#593): adding, changing, removing or voting on one, and asking
 * the model about your own. Cards can be anonymous, and come back in the order they were added,
 * so the log never says to anyone else who made one: a name and a time would be enough. Nor who
 * ticked "retro notes written", often a moment after their last card. Both patterns are read by
 * Postgres too.
 */
export const RETRO_CARD_WRITE =
  "^/api/v1/(retros/[^/]+/cards(/[\\s\\S]*)?|assist/retro/(card|notes))$";
export const RETRO_NOTES_TICK = "^prep retro-notes ";

const retroCardWrite = new RegExp(RETRO_CARD_WRITE);
const retroNotesTick = new RegExp(RETRO_NOTES_TICK);
export const isRetroCardWrite = (e: { path: string; detail: string | null }) =>
  retroCardWrite.test(e.path) || retroNotesTick.test(e.detail ?? "");

/** Days entries are kept by default. */
export const AUDIT_RETENTION_DAYS = 365;

/** An entry as a CSV row; the header is AUDIT_CSV_HEADER. */
export const AUDIT_CSV_HEADER = [
  "at",
  "username",
  "via",
  "agent",
  "group",
  "method",
  "path",
  "action",
  "status",
  "outcome",
  "detail",
] as const;

/** A CSV cell: quoted, and never read as a formula by spreadsheets. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r']/.test(s) || s !== String(value) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function auditCsv(entries: AuditEntry[]): string {
  const rows = entries.map((e) => AUDIT_CSV_HEADER.map((k) => csvCell(e[k])).join(","));
  return `${[AUDIT_CSV_HEADER.join(","), ...rows].join("\r\n")}\r\n`;
}
