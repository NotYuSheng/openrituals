import { ErrorSchema } from "@openrituals/shared";
import { noteResponse } from "./offline.js";
import { noteSync } from "./sync.js";

/**
 * GET a JSON endpoint and parse it; throws with the API's own message on failure. With `live`,
 * also when the answer is only the copy kept for offline use.
 */
export async function fetchParsed<T>(
  url: string,
  parse: (v: unknown) => T,
  { live = false } = {},
): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin" });
  noteResponse(res);
  if (live && res.headers.get("X-OpenRituals-Offline")) throw new Error("You're offline");
  const body = await bodyOrThrow(res);
  noteSync(body, url);
  return parse(body);
}

/** Send JSON (or nothing) with a write method; returns the parsed body, or null for 204. */
export async function send(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return res.status === 204 ? null : bodyOrThrow(res);
}

async function bodyOrThrow(res: Response): Promise<unknown> {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = ErrorSchema.safeParse(body);
    throw new Error(err.success ? err.data.message : `The API returned ${res.status}`);
  }
  return body;
}
