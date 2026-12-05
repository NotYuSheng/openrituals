import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";

const base = { version: "1.2.3", gitlabUrl: "https://gitlab.example.com" };

describe("api", () => {
  it("serves instance facts", async () => {
    const res = await createApp(base).request("/api/v1/meta");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      name: "OpenRituals",
      version: "1.2.3",
      gitlabUrl: "https://gitlab.example.com",
      signIn: { gitlab: false, scopes: [] },
      defaultGroup: null,
      outsideAvatars: true,
      docsUrl: "https://notyusheng.github.io/openrituals/",
    });
    // An instance can keep to GitLab's own pictures (#212).
    const off = await createApp({ ...base, outsideAvatars: false }).request("/api/v1/meta");
    expect((await off.json()).outsideAvatars).toBe(false);
  });

  it("reports health without a database", async () => {
    const res = await createApp(base).request("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "not_configured" });
  });

  it("returns 503 when the database is unreachable", async () => {
    const app = createApp({ ...base, pingDatabase: () => Promise.reject(new Error("down")) });
    const res = await app.request("/healthz");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "degraded", database: "unreachable" });
  });

  it("publishes an OpenAPI 3.1 document with the routes", async () => {
    const res = await createApp(base).request("/openapi.json");
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths)).toEqual(expect.arrayContaining(["/healthz", "/api/v1/meta"]));
  });
});
