import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { criterionIn } from "./assist/routes.js";
import { buildTools, MCP_TOOLS } from "./mcp.js";
import { formatDocument, openApiDocument } from "./openapi.js";

describe("committed OpenAPI spec", () => {
  it("matches the routes in code (run `pnpm openapi` to update docs/openapi.json)", async () => {
    const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
    const committed = await readFile(
      new URL("../../../docs/openapi.json", import.meta.url),
      "utf8",
    );
    expect(committed).toBe(formatDocument(await openApiDocument(pkg.version)));
  });
});

describe("/llms.txt (#34)", () => {
  it("describes the API in plain words, with every endpoint in the spec", async () => {
    const app = createApp({ version: "test", gitlabUrl: null });
    const res = await app.request("/llms.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    const text = await res.text();
    expect(text).toContain("Authorization: Bearer");
    expect(text).toContain("### Mid-sprint check");
    expect(text).toContain("### Standup digest for a lead");
    // Public, even with a bad token: that's when an agent needs it most.
    const bad = await app.request("/llms.txt", {
      headers: { authorization: "Bearer or_pat_nope" },
    });
    expect(bad.status).toBe(200);
    const spec = (await (await app.request("/openapi.json")).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    for (const [path, ops] of Object.entries(spec.paths)) {
      if (!path.startsWith("/api/")) continue;
      for (const method of Object.keys(ops)) {
        expect(text, `${method} ${path}`).toContain(`- ${method.toUpperCase()} ${path}:`);
      }
    }
  });
});

describe("MCP tools (#33)", () => {
  it("each tool is a route in the spec", async () => {
    const app = createApp({ version: "test", gitlabUrl: null });
    const spec = (await (await app.request("/openapi.json")).json()) as Record<string, unknown>;
    const tools = buildTools(spec);
    expect(tools.map((t) => t.def.name)).toEqual(MCP_TOOLS.map((t) => t.name));
  });
});

describe("goal check replies (#145)", () => {
  it("reads a criterion however the model shaped it", () => {
    expect(
      criterionIn({ criteria: [{ id: "single_focus", ok: true, note: "One." }] }, "single_focus"),
    ).toEqual({ ok: true, note: "One." });
    expect(
      criterionIn(
        { criteria: [{ criterion: "Single focus", pass: "yes", reason: "R" }] },
        "single_focus",
      ),
    ).toEqual({ ok: true, note: "R" });
    expect(
      criterionIn({ criteria: { outcome: { met: false, explanation: "E" } } }, "outcome"),
    ).toEqual({ ok: false, note: "E" });
    expect(criterionIn({ verifiable: true }, "verifiable")).toEqual({ ok: true, note: null });
    expect(criterionIn({}, "aligned")).toEqual({ ok: false, note: null });
  });
});
