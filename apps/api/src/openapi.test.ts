import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { HttpLlm, jsonIn } from "./assist/llm.js";
import { aliasNames, criterionIn } from "./assist/routes.js";
import { buildTools, MCP_TOOLS } from "./mcp.js";
import { NOT_TOOLS } from "./not-tools.js";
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

  it("every route is a tool, or listed as not one with why (#604)", async () => {
    const app = createApp({ version: "test", gitlabUrl: null });
    const spec = (await (await app.request("/openapi.json")).json()) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const routes = Object.entries(spec.paths)
      .filter(([path]) => path.startsWith("/api/"))
      .flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${path}`));
    const chosen = [
      ...MCP_TOOLS.map((t) => `${t.method.toUpperCase()} ${t.path}`),
      ...Object.values(NOT_TOOLS).flat(),
    ];
    // A new route: make it a tool in mcp.ts, or list it in not-tools.ts under the reason.
    expect(routes.filter((r) => !chosen.includes(r))).toEqual([]);
    expect(chosen.filter((r) => !routes.includes(r))).toEqual([]);
    expect(chosen.filter((r, i) => chosen.indexOf(r) !== i)).toEqual([]);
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

describe("the model client (#145)", () => {
  const reply = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  it("retries the way OpenAI reasoning models take, and finds Anthropic's /v1", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, body });
      if (url.endsWith("/chat/completions") && "max_tokens" in body) {
        return reply(400, { error: { message: "Unsupported parameter: 'max_tokens'" } });
      }
      if (url.endsWith("/chat/completions")) {
        return reply(200, { choices: [{ message: { content: "ok" } }] });
      }
      return reply(200, { content: [{ type: "text", text: "hi" }] });
    }) as unknown as typeof fetch;
    const openai = new HttpLlm(
      {
        provider: "openai",
        baseUrl: "https://api.example/v1",
        apiKey: "k",
        model: "o3",
        timeoutMs: 5000,
      },
      fetchImpl,
    );
    expect(await openai.complete([{ role: "user", content: "x" }])).toBe("ok");
    expect(calls[1]?.body).toMatchObject({ max_completion_tokens: 4000 });
    expect(calls[1]?.body).not.toHaveProperty("temperature");
    const anthropic = new HttpLlm(
      {
        provider: "anthropic",
        baseUrl: "https://api.anthropic.example",
        apiKey: "k",
        model: "m",
        timeoutMs: 5000,
      },
      fetchImpl,
    );
    expect(await anthropic.complete([{ role: "user", content: "x" }])).toBe("hi");
    expect(calls[2]?.url).toBe("https://api.anthropic.example/v1/messages");
  });

  it("swaps names for aliases and back", () => {
    const n = aliasNames([
      { username: "sam", name: "Sam" },
      { username: "alex", name: "Alex" },
    ]);
    const hidden = n.hide("Ask @sam, then Alex reviews");
    expect(hidden).toBe("Ask @person1, then Person 2 reviews");
    expect(n.show(hidden)).toBe("Ask @sam, then Alex reviews");
  });
});

describe("finding the answer in a reply (#145)", () => {
  it("skips an example object written before the answer", () => {
    const reply =
      'Each item looks like {"id":"single_focus","ok":true}. Here it is: {"criteria":[{"id":"outcome","ok":false}],"summary":"s"}';
    expect(jsonIn(reply, "criteria")).toMatchObject({ summary: "s" });
    expect(jsonIn(reply)).toEqual({ id: "single_focus", ok: true });
  });
});
