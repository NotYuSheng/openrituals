import { createApp } from "./app.js";

/**
 * The OpenAPI 3.1 document, built from the route definitions in code. Every documented route
 * is registered whether or not sign-in is configured; nothing here talks to GitLab or a database.
 * The browser-only /auth/* redirects are deliberately not part of the API spec.
 */
export async function openApiDocument(version: string) {
  const app = createApp({ version, gitlabUrl: null });
  const res = await app.request("/openapi.json");
  return (await res.json()) as Record<string, unknown>;
}

/** Stable formatting so the committed file only changes when the API does. */
export const formatDocument = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;
