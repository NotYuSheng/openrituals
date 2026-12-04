import { z } from "zod";

/**
 * Drafts and approvals (#31): what an agent (an API token) would send to people or GitLab
 * waits here for the person it acts for. They approve it (it's sent as them), edit it first,
 * or reject it. Drafts expire after the team's set time.
 */
export const DRAFT_KINDS = [
  "chat_post",
  "ticket_comment",
  "gitlab_issue",
  "gitlab_change",
] as const;
export const DraftKindSchema = z.enum(DRAFT_KINDS).meta({ id: "DraftKind" });
export type DraftKind = z.infer<typeof DraftKindSchema>;

export const DRAFT_STATUSES = ["pending", "approved", "rejected", "failed", "expired"] as const;
export const DraftStatusSchema = z.enum(DRAFT_STATUSES).meta({ id: "DraftStatus" });
export type DraftStatus = z.infer<typeof DraftStatusSchema>;

export const DraftSchema = z
  .object({
    id: z.string(),
    kind: DraftKindSchema,
    group: z.string().meta({ example: "my-team" }),
    title: z.string().meta({ example: "Standup for the team chat" }),
    preview: z.string().meta({ description: "What will be sent, as text" }),
    editable: z.boolean().meta({ description: "Whether its text can be changed before sending" }),
    agent: z
      .string()
      .meta({ description: "The token that made it", example: "claude-code (laptop)" }),
    createdAt: z.iso.datetime({ offset: true }),
    expiresAt: z.iso.datetime({ offset: true }),
    status: DraftStatusSchema,
    result: z.string().nullable().meta({ description: "What sending did, or why it failed" }),
  })
  .meta({ id: "Draft" });
export type Draft = z.infer<typeof DraftSchema>;

export const DraftsResponseSchema = z
  .object({ drafts: z.array(DraftSchema).meta({ description: "Newest first" }) })
  .meta({ id: "DraftsResponse" });

export const DraftEditSchema = z
  .object({ text: z.string().trim().min(1).max(4000) })
  .meta({ id: "DraftEdit" });

/** Drafts kind by kind, in words for people. */
export const DRAFT_KIND_NAME: Record<DraftKind, string> = {
  chat_post: "Chat post",
  ticket_comment: "Ticket comment",
  gitlab_issue: "GitLab issue",
  gitlab_change: "GitLab change",
};
