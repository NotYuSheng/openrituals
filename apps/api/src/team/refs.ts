import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { parseFullRef, type RefTitle, RefTitlesSchema } from "@openrituals/shared";
import type { AuthVariables } from "../auth/routes.js";
import type { Session } from "../auth/sessions.js";
import type { GitLabClient } from "../gitlab/client.js";
import { json, unauthenticated } from "../http.js";
import { type AvailabilityDeps, errors, groupParam, plainFail } from "./routes.js";

/** How many references one request resolves; a page rarely shows more. */
const MAX_REFS = 50;
/** How long a title is kept, per person: titles change rarely, and a page asks often. */
const TTL_MS = 60_000;
const MAX_CACHED = 5_000;
/** GitLab requests in flight at once for one call, so a page full of projects isn't a burst. */
const IN_FLIGHT = 4;

const titlesRoute = createRoute({
  method: "get",
  path: "/api/v1/refs/titles",
  tags: ["rituals"],
  summary:
    "Titles and states of referenced issues and merge requests (#221), read from GitLab as you",
  request: {
    query: z.object({
      group: groupParam,
      refs: z
        .string()
        .min(1)
        .meta({
          description: `Full references, comma-separated (up to ${MAX_REFS})`,
          example: "my-team/core#12,my-team/core!34",
        }),
    }),
  },
  responses: { 200: json(RefTitlesSchema, "The ones GitLab knows and you can see"), ...errors },
});

const Item = z.object({
  iid: z.number(),
  title: z.string(),
  state: z.enum(["opened", "closed", "merged", "locked"]),
});

export function registerRefRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  deps: { availability: AvailabilityDeps | null; gitlab: GitLabClient | null },
  clock: () => Date = () => new Date(),
) {
  // Per person, so one person's view of GitLab never answers another's.
  const cache = new Map<string, { at: number; title: RefTitle | null }>();

  /** One project's issues or merge requests by number, in one request; null when it fails. */
  async function fetchKind(
    gitlab: GitLabClient,
    session: Session,
    project: string,
    kind: "issue" | "mr",
    iids: number[],
  ): Promise<Map<number, z.infer<typeof Item>> | null> {
    const q = new URLSearchParams({ per_page: "100" });
    for (const iid of iids) q.append("iids[]", String(iid));
    const path = `/api/v4/projects/${encodeURIComponent(project)}/${kind === "mr" ? "merge_requests" : "issues"}?${q}`;
    // An expired sign-in throws (SessionExpiredError): the whole answer is then a 401.
    const res = await gitlab.fetch(session, path);
    // Not there, or not yours to see: none of them, said plainly as none.
    if (res.status === 404 || res.status === 403) return new Map();
    // A rate limit or a GitLab error: unknown for now, not "none".
    if (!res.ok) return null;
    const parsed = z.array(Item).safeParse(await res.json());
    return parsed.success ? new Map(parsed.data.map((i) => [i.iid, i])) : null;
  }

  app.openapi(titlesRoute, async (c) => {
    const session = c.get("session");
    const { availability, gitlab } = deps;
    if (!session || !availability || !gitlab) return c.json(unauthenticated, 401);
    const q = c.req.valid("query");
    const asked = [
      ...new Set(
        q.refs
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean),
      ),
    ];
    if (asked.length > MAX_REFS) {
      return c.json(
        { error: "invalid_request", message: `Up to ${MAX_REFS} references at a time` },
        400,
      );
    }
    try {
      // In the team, as for everything else; titles are then read as you.
      await availability.directory.team(session, q.group);
      const now = clock().getTime();
      const key = (ref: string) => `${session.gitlabUserId}\n${ref}`;
      const out: RefTitle[] = [];
      const wanted = new Map<string, { ref: string; iid: number }[]>();
      for (const ref of asked) {
        const hit = cache.get(key(ref));
        if (hit && now - hit.at < TTL_MS) {
          if (hit.title) out.push(hit.title);
          continue;
        }
        const p = parseFullRef(ref);
        if (!p) continue;
        const k = `${p.kind}\n${p.projectPath}`;
        wanted.set(k, [...(wanted.get(k) ?? []), { ref, iid: p.iid }]);
      }
      const unresolved: string[] = [];
      const groups = [...wanted];
      // A few at a time, not all at once.
      const worker = async () => {
        for (let next = groups.shift(); next; next = groups.shift()) {
          const [k, refs] = next;
          const [kind, project] = k.split("\n") as ["issue" | "mr", string];
          const found = await fetchKind(
            gitlab,
            session,
            project,
            kind,
            refs.map((r) => r.iid),
          );
          if (!found) {
            // Not remembered: the page asks again later.
            unresolved.push(...refs.map((r) => r.ref));
            continue;
          }
          for (const { ref, iid } of refs) {
            const i = found.get(iid);
            const title = i ? { ref, title: i.title, state: i.state } : null;
            cache.set(key(ref), { at: now, title });
            if (title) out.push(title);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, groups.length) }, worker));
      if (cache.size > MAX_CACHED) {
        for (const [k, v] of cache) if (now - v.at >= TTL_MS) cache.delete(k);
        if (cache.size > MAX_CACHED) cache.clear();
      }
      return c.json({ refs: out, unresolved }, 200);
    } catch (err) {
      const f = plainFail(err);
      return c.json(f.body, f.status);
    }
  });
}
