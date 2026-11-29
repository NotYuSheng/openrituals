import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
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
