// Writes the OpenAPI spec generated from code to docs/openapi.json.
// Run after changing any route or schema: pnpm openapi
import { readFile, writeFile } from "node:fs/promises";
import { formatDocument, openApiDocument } from "../src/openapi.js";

const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
  version: string;
};
const target = new URL("../../../docs/openapi.json", import.meta.url);
await writeFile(target, formatDocument(await openApiDocument(pkg.version)));
console.log(`Wrote ${target.pathname}`);
