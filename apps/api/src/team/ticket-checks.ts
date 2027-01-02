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
      const { milestone } = sprint.data;
      const active = milestone.state === "active";
      const dropped = (i: SprintItem) =>
        i.state === "closed" && ticketStage(i, rules).stage === "closed";
      // Closed with nothing saying why: reads of their own, and an extra, so the other checks
      // don't need them to work.
      const closings = async (where: Parameters<SprintService["unexplainedClosings"]>[2]) =>
        rules.planning.closedNeedsComment
          ? sprints.unexplainedClosings(session, team.group.path, where).catch(() => [])
          : [];
      const [backlog, here, elsewhere] = await Promise.all([
        // What's in no sprint now says nothing about one that's over.
        active
          ? sprints.backlog(session, team.group.path)
          : { items: [] as SprintItem[], truncated: false },
        // Only when one in the sprint was closed as not needed.
        sprint.data.items.some(dropped) ? closings({ milestoneTitle: milestone.title }) : [],
        // Dropped from the backlog during this sprint.
        active && milestone.startDate ? closings({ noMilestoneSince: milestone.startDate }) : [],
      ]);
      const by = new Map([...here, ...elsewhere].map((c) => [c.item.ref, { by: c.by }]));
      const check = (items: readonly SprintItem[], inSprint: boolean): CheckedTicket[] =>
        items.flatMap((i) => {
          const unexplained = (dropped(i) && by.get(i.ref)) || null;
          const advice = stageAdvice(i, rules, inSprint, unexplained);
          return advice.length
            ? [{ ...i, stage: ticketStage(i, rules).stage, advice, unexplained }]
            : [];
        });
      return c.json(
        {
          checking: true,
          sprint: check(sprint.data.items, true),
          outside: check(
            [...backlog.items, ...elsewhere.map((c) => c.item).filter(dropped)],
            false,
          ),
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
