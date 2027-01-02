import { z } from "zod";

/** Basic facts about this OpenRituals instance, served at GET /api/v1/meta. */
export const MetaSchema = z
  .object({
    name: z.literal("OpenRituals"),
    version: z.string().meta({ example: "0.0.0" }),
    gitlabUrl: z.url().nullable().meta({ example: "https://gitlab.example.com" }),
    signIn: z.object({
      gitlab: z.boolean().meta({ description: "Whether GitLab sign-in is configured" }),
      // A default, so a newer web app still reads an older API's meta during a deploy.
      scopes: z
        .array(z.string())
        .default([])
        .meta({
          description:
            "OAuth scopes asked of GitLab at sign-in, to tell people what access they give; empty when sign-in isn't configured",
          example: ["openid", "profile", "email", "read_api"],
        }),
    }),
    defaultGroup: z
      .string()
      .nullable()
      .meta({ description: "Group opened by default", example: "my-team" }),
    docsUrl: z.url().default("https://notyusheng.github.io/openrituals/").meta({
      description: "Where this instance's documentation is (the ritual guides link there, #197)",
    }),
    outsideAvatars: z.boolean().default(true).meta({
      description:
        "Whether people's pictures from outside GitLab (e.g. Gravatar) are shown (#212); when false, only ones GitLab serves, else their initial",
    }),
  })
  .meta({ id: "Meta" });
export type Meta = z.infer<typeof MetaSchema>;

/** Whether OAuth scopes let OpenRituals change GitLab: only `api` does (`read_api` reads). */
export function scopesCanWrite(scopes: string | readonly string[]): boolean {
  return (typeof scopes === "string" ? scopes.split(/\s+/) : scopes).includes("api");
}

/** Liveness and dependency status, served at GET /healthz. */
export const HealthSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    database: z.enum(["ok", "unreachable", "not_configured"]),
  })
  .meta({ id: "Health" });
export type Health = z.infer<typeof HealthSchema>;

/** The signed-in person, as GitLab reports them right now. GET /api/v1/me. */
export const MeSchema = z
  .object({
    gitlabUserId: z.number().int(),
    username: z.string().meta({ example: "sam" }),
    name: z.string().meta({ example: "Sam" }),
    avatarUrl: z.string().nullable(),
    webUrl: z.string().nullable(),
  })
  .meta({ id: "Me" });
export type Me = z.infer<typeof MeSchema>;

/** Groups the signed-in person belongs to, for the team switcher. */
export const GroupsResponseSchema = z
  .object({
    groups: z.array(
      z.object({
        path: z.string().meta({ example: "my-team" }),
        name: z.string().meta({ example: "My team" }),
      }),
    ),
  })
  .meta({ id: "GroupsResponse" });
export type GroupsResponse = z.infer<typeof GroupsResponseSchema>;

/** Error body for every non-2xx JSON response. */
export const ErrorSchema = z
  .object({
    error: z.string().meta({ example: "unauthenticated" }),
    message: z.string(),
  })
  .meta({ id: "Error" });
export type ApiError = z.infer<typeof ErrorSchema>;

export * from "./assist.js";
export * from "./attachments.js";
export * from "./audit.js";
export * from "./availability.js";
export * from "./cadence.js";
export * from "./calendar.js";
export * from "./capacity.js";
export * from "./conversation.js";
export * from "./drafts.js";
export * from "./edition.js";
export * from "./newsprint.js";
export * from "./notifications.js";
export * from "./planning.js";
export * from "./prep.js";
export * from "./push.js";
export * from "./rag.js";
export * from "./refine.js";
export * from "./refs.js";
export * from "./reminders.js";
export * from "./retro.js";
export * from "./retroCard.js";
export * from "./reviews.js";
export * from "./session.js";
export * from "./sprints.js";
export * from "./stage.js";
export * from "./standup.js";
export * from "./status.js";
export * from "./tokens.js";
export * from "./waiting.js";
export * from "./whats-new.js";
