import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  followUpDue,
  isWaiting,
  quietDays,
  WaitingSchema,
  type WaitingTicket,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { settingsOf } from "./health.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "./routes.js";
import { todayIn } from "./standup.js";

const waitingRoute = createRoute({
  method: "get",
  path: "/api/v1/waiting",
  tags: ["team"],
  summary:
    "Someone's open tickets waiting on others (#273), in a sprint or not, with how long each has been quiet",
  request: {
    query: z.object({
      group: groupParam,
      username: z.string().min(1).max(255).optional().meta({
        description: "One of the team's people; yourself when left out",
      }),
      today: z.iso.date().optional().meta({ description: "Today in the team's time zone" }),
      timeZone: z.string().max(64).optional().meta({
        description: "Your time zone, for a team that hasn't set one (which day a change fell on)",
      }),
    }),
  },
  responses: { 200: json(WaitingSchema, "Their waiting tickets"), ...errors },
});

export function registerWaitingRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
  clock: () => Date = () => new Date(),
) {
  app.openapi(waitingRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      const { team, me } = await availability.directory.team(session, q.group);
      const wanted = (q.username ?? me.username).toLowerCase();
      const person = team.members.find((m) => m.username.toLowerCase() === wanted);
      if (!person) {
        return c.json({ error: "not_found", message: "No such person in this team" }, 404);
      }
      const settings = await settingsOf(availability, team);
      const zone = settings.standup.timeZone ?? q.timeZone ?? null;
      const now = clock();
      const day = q.today ?? (zone ? todayIn(zone, now) : null) ?? now.toISOString().slice(0, 10);
      const { items, truncated } = await sprints.assigned(
        session,
        team.group.path,
        person.username,
      );
      const after = settings.rag.amberWaitingDays;
      const waiting: WaitingTicket[] = items
        .filter((i) => isWaiting(i, settings.statusLabels))
        .map((i) => {
          const quiet = quietDays(i, day, zone);
          return { ...i, quietDays: quiet, followUp: followUpDue(quiet, after) };
        })
        // Quietest first; unknown last.
        .sort((a, b) => (b.quietDays ?? -1) - (a.quietDays ?? -1));
      return c.json(
        { username: person.username, followUpDays: after, items: waiting, truncated },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
