import { z } from "zod";

/** Basic facts about this OpenRituals instance, served at GET /api/v1/meta. */
export const MetaSchema = z
  .object({
    name: z.literal("OpenRituals"),
    version: z.string().meta({ example: "0.0.0" }),
    gitlabUrl: z.url().nullable().meta({ example: "https://gitlab.example.com" }),
  })
  .meta({ id: "Meta" });
export type Meta = z.infer<typeof MetaSchema>;

/** Liveness and dependency status, served at GET /healthz. */
export const HealthSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    database: z.enum(["ok", "unreachable", "not_configured"]),
  })
  .meta({ id: "Health" });
export type Health = z.infer<typeof HealthSchema>;
