import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type CheckedTicket,
  type SprintItem,
  stageAdvice,
  TicketChecksSchema,
  ticketStage,
} from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import { json, unauthenticated } from "../http.js";
import type { SprintService } from "../sprints/service.js";
import { settingsOf } from "./health.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "./routes.js";

const checksRoute = createRoute({
  method: "get",
  path: "/api/v1/ticket-checks",
  tags: ["sprints"],
  summary:
    "Tickets whose status label doesn't fit where they are, in the sprint and in no sprint, with what to do about each",
  request: {
    query: z.object({
      group: groupParam,
      milestone: z.string().min(1).max(255).meta({
        description: "The sprint's milestone ID",
        example: "gid://gitlab/Milestone/1",
      }),
    }),
  },
  responses: { 200: json(TicketChecksSchema, "The tickets to fix"), ...errors },
});

export function registerTicketCheckRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; sprints: SprintService | null },
) {
  app.openapi(checksRoute, async (c) => {
    const session = c.get("session");
    const { availability, sprints } = deps;
    if (!session || !availability || !sprints) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    try {
      const { team } = await availability.directory.team(session, q.group);
      const rules = await settingsOf(availability, team);
      if (!rules.planning.checkStatuses) {
        return c.json({ checking: false, sprint: [], outside: [], truncated: false }, 200);
      }
      const sprint = await sprints.sprint(session, team.group.path, q.milestone);
      // What's in no sprint now says nothing about one that's over.
      const backlog =
        sprint.data.milestone.state === "active"
          ? await sprints.backlog(session, team.group.path)
          : { items: [], truncated: false };
      // Only when one was closed as not needed: a read of its own. An extra, so the rest of the
      // checks don't wait on it working.
      const dropped =
        rules.planning.closedNeedsComment &&
        sprint.data.items.some(
          (i) => i.state === "closed" && ticketStage(i, rules).stage === "closed",
        );
      const closings = dropped
        ? await sprints
            .unexplainedClosings(session, team.group.path, sprint.data.milestone.title)
            .catch(() => null)
        : null;
      const check = (items: readonly SprintItem[], inSprint: boolean): CheckedTicket[] =>
        items.flatMap((i) => {
          const { stage } = ticketStage(i, rules);
          const unexplained =
            (i.state === "closed" && stage === "closed" && closings?.get(i.ref)) || null;
          const advice = stageAdvice(i, rules, inSprint, unexplained);
          return advice.length ? [{ ...i, stage, advice, unexplained }] : [];
        });
      return c.json(
        {
          checking: true,
          sprint: check(sprint.data.items, true),
          outside: check(backlog.items, false),
          truncated: sprint.data.truncated || backlog.truncated,
        },
        200,
      );
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
