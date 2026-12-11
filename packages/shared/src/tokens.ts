import { z } from "zod";

/**
 * Personal API tokens (#30): how agents and scripts use OpenRituals as a person, never with
 * more access than that person has in GitLab.
 * - read: read anything the person can see.
 * - write:drafts: change things inside OpenRituals (standups, time off, plans...). Writes that
 *   reach people or GitLab (chat posts, ticket comments, issues, plan and session changes)
 *   become drafts for the person to approve (#31).
 * - write:direct: also those outward writes, done at once as the person, for each kind the
 *   team lets agents do at once (#128).
 */
export const TOKEN_SCOPES = ["read", "write:drafts", "write:direct"] as const;
export const TokenScopeSchema = z.enum(TOKEN_SCOPES).meta({ id: "TokenScope" });
export type TokenScope = z.infer<typeof TokenScopeSchema>;

/** Longest a token may live, in days. */
export const MAX_TOKEN_DAYS = 365;
/** Tokens one person may have at once. */
export const MAX_TOKENS = 20;

export const ApiTokenSchema = z
  .object({
    id: z.string(),
    name: z.string().meta({ example: "Claude Code on my laptop" }),
    scopes: z.array(TokenScopeSchema),
    createdAt: z.iso.datetime({ offset: true }),
    expiresAt: z.iso
      .datetime({ offset: true })
      .nullable()
      .meta({ description: "null: never expires (#522), where the instance allows it" }),
    lastUsedAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: "ApiToken" });
export type ApiToken = z.infer<typeof ApiTokenSchema>;

export const ApiTokensResponseSchema = z
  .object({
    tokens: z.array(ApiTokenSchema).meta({ description: "Live tokens, newest first" }),
    neverExpireAllowed: z.boolean().default(false).meta({
      description: "Whether this instance lets a token never expire (#522): expiresInDays null",
    }),
  })
  .meta({ id: "ApiTokensResponse" });

export const ApiTokenCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    scopes: z
      .array(TokenScopeSchema)
      .min(1)
      .refine((s) => new Set(s).size === s.length, "Each scope once")
      .meta({ description: "read is always included" }),
    expiresInDays: z.number().int().min(1).max(MAX_TOKEN_DAYS).nullable().default(90).meta({
      description: "Days until it expires; null for never, where the instance allows it (#522)",
    }),
  })
  .meta({ id: "ApiTokenCreate" });
export type ApiTokenCreate = z.input<typeof ApiTokenCreateSchema>;

export const CreatedApiTokenSchema = ApiTokenSchema.extend({
  token: z.string().meta({
    description:
      "The token, shown once. Send it as `Authorization: Bearer <token>`; anyone with it acts as you",
  }),
}).meta({ id: "CreatedApiToken" });

/** The scopes a token really has: read always, and write:direct implies write:drafts. */
export function effectiveScopes(scopes: readonly TokenScope[]): TokenScope[] {
  const s = new Set<TokenScope>(["read", ...scopes]);
  if (s.has("write:direct")) s.add("write:drafts");
  return TOKEN_SCOPES.filter((x) => s.has(x));
}
