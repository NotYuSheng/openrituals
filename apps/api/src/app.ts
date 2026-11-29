import { swaggerUI } from "@hono/swagger-ui";
import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { type Health, HealthSchema, MetaSchema } from "@openrituals/shared";

export interface AppDeps {
  version: string;
  gitlabUrl: string | null;
  /** Returns true when the database answers; undefined when no database is configured. */
  pingDatabase?: () => Promise<boolean>;
}

const healthRoute = createRoute({
  method: "get",
  path: "/healthz",
  tags: ["system"],
  summary: "Liveness and dependency status",
  responses: {
    200: { description: "Healthy", content: { "application/json": { schema: HealthSchema } } },
    503: {
      description: "A dependency is down",
      content: { "application/json": { schema: HealthSchema } },
    },
  },
});

const metaRoute = createRoute({
  method: "get",
  path: "/api/v1/meta",
  tags: ["system"],
  summary: "Facts about this OpenRituals instance",
  responses: {
    200: { description: "Instance facts", content: { "application/json": { schema: MetaSchema } } },
  },
});

export function createApp(deps: AppDeps) {
  const app = new OpenAPIHono();

  app.openapi(healthRoute, async (c) => {
    let database: Health["database"] = "not_configured";
    if (deps.pingDatabase) {
      database = (await deps.pingDatabase().catch(() => false)) ? "ok" : "unreachable";
    }
    const body: Health = { status: database === "unreachable" ? "degraded" : "ok", database };
    return c.json(body, body.status === "ok" ? 200 : 503);
  });

  app.openapi(metaRoute, (c) =>
    c.json({ name: "OpenRituals" as const, version: deps.version, gitlabUrl: deps.gitlabUrl }, 200),
  );

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: "OpenRituals API", version: deps.version, license: { name: "AGPL-3.0-only" } },
  });
  app.get("/docs", swaggerUI({ url: "/openapi.json" }));

  return app;
}
