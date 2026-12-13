import { z } from "zod";

/**
 * GitLab references in standup text (#112): `#12` and `!34`, `core#12`, `my-team/core!34`.
 * Resolved against the team's known projects so ordinary words aren't linked: a short
 * `name#12` links only when `name` is one of them, and a bare `#12` only when the person's
 * picked tickets all belong to one project. Code spans and URLs are left alone.
 */

export interface RefContext {
  /** GitLab's address people open, e.g. https://gitlab.example.com; null: nothing links. */
  gitlabUrl: string | null;
  /** Project paths in the team's group (the same list for everyone, so links don't vary). */
  projects: readonly string[];
  /** The team's group: `core#12` means `<group>/core` first, and full paths under it link. */
  groupPath: string | null;
  /** The project a bare `#12` means: the one all picked tickets share, else null. */
  defaultProject: string | null;
  /** Team members' usernames: `@name` links to them when it's one (#134). */
  people?: readonly string[];
}

export interface GitLabRef {
  projectPath: string;
  kind: "issue" | "mr";
  iid: number;
  /** Where it is in GitLab. */
  url: string;
}

/** An @mention of a team member (#134). */
export interface Mention {
  username: string;
  /** Their GitLab profile. */
  url: string;
}

export type RefSegment = { text: string; ref?: GitLabRef; mention?: Mention };

// An @mention: not after a word character, a dot or another @ (so emails stay as written).
const MENTION = /(?<![\w.@/])@([A-Za-z0-9_][\w.-]*[\w-]|[A-Za-z0-9_])/g;

// A reference: an optional project path, then # or !, then digits; not inside a word, an
// HTML entity (&#12;) or a path like a/b#c.
const REF = /(?<![\w/&.-])((?:[\w.-]+\/)*[\w.-]+)?([#!])(\d+)(?![\w-])/g;
// Spans left as written, as Markdown leaves them (#179): fenced ``` and ~~~ code blocks,
// indented code (after a blank line), `code`, a Markdown link (its label is already a link) and
// URLs.
const PROTECTED =
  /```[\s\S]*?```|~~~[\s\S]*?~~~|(?:^|\n\n)(?:(?: {4}|\t)[^\n]*(?:\n|$))+|`[^`\n]*`|\[[^\]\n]*\]\([^)\s]*\)|https?:\/\/\S+/g;

/** The project a picked-ticket list shares, if exactly one. */
export function sharedProject(refs: readonly string[]): string | null {
  const projects = new Set(
    refs.map((r) => /^(.+?)[#!]\d+$/.exec(r)?.[1]).filter((p): p is string => Boolean(p)),
  );
  return projects.size === 1 ? ([...projects][0] as string) : null;
}

/** The project a written path means, or null if it isn't one we know. */
function resolveProject(written: string | undefined, ctx: RefContext): string | null {
  if (!written) return ctx.defaultProject;
  const w = written.toLowerCase();
  if (w.split("/").some((seg) => seg === "." || seg === "..")) return null;
  const known = (path: string) => ctx.projects.find((p) => p.toLowerCase() === path);
  const group = ctx.groupPath?.toLowerCase();
  if (w.includes("/")) {
    // A full path links if it's a known project, or at least under the team's group.
    return known(w) ?? (group && w.startsWith(`${group}/`) ? written : null);
  }
  // Short: the group's own project first (the form shortRef writes), then a unique match.
  const own = group ? known(`${group}/${w}`) : undefined;
  if (own) return own;
  const matches = ctx.projects.filter((p) => p.toLowerCase().endsWith(`/${w}`));
  return matches.length === 1 ? (matches[0] as string) : null;
}

/**
 * The context for one text (#528): a bare `#12` means the project the picked tickets share; else
 * the one project the text itself names (`core!34`, or a GitLab link into it); else the team's
 * only project. Still unclear, it stays null and bare references stay plain text.
 */
export function refContextFor(text: string, ctx: RefContext): RefContext {
  if (ctx.defaultProject) return ctx;
  const named = new Set<string>();
  for (const m of text.matchAll(REF)) {
    const p = m[1] ? resolveProject(m[1], ctx) : null;
    if (p) named.add(p.toLowerCase());
  }
  if (ctx.gitlabUrl) {
    const base = ctx.gitlabUrl.replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const url = new RegExp(
      `${base}/((?:[\\w.-]+/)*[\\w.-]+)/-/(?:issues|merge_requests)/\\d+`,
      "gi",
    );
    for (const m of text.matchAll(url)) {
      const p = resolveProject(m[1], ctx);
      if (p) named.add(p.toLowerCase());
    }
  }
  const only =
    named.size === 1
      ? (ctx.projects.find((p) => p.toLowerCase() === [...named][0]) ?? [...named][0])
      : named.size === 0 && ctx.projects.length === 1
        ? ctx.projects[0]
        : null;
  return only ? { ...ctx, defaultProject: only } : ctx;
}

/** The URL of a reference in GitLab. */
export function refUrl(
  gitlabUrl: string,
  projectPath: string,
  kind: GitLabRef["kind"],
  iid: number,
) {
  const base = gitlabUrl.replace(/\/+$/, "");
  return `${base}/${projectPath}/-/${kind === "mr" ? "merge_requests" : "issues"}/${iid}`;
}

/** The text split into plain parts and resolved references, in order. */
export function linkRefs(text: string, given: RefContext): RefSegment[] {
  if (!given.gitlabUrl || !text) return [{ text }];
  const ctx = refContextFor(text, given);
  const gitlabUrl = given.gitlabUrl;
  const out: RefSegment[] = [];
  const push = (t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && !last.ref && !last.mention) last.text += t;
    else out.push({ text: t });
  };
  const people = new Map((ctx.people ?? []).map((u) => [u.toLowerCase(), u]));
  const base = gitlabUrl.replace(/\/+$/, "");
  const linkPart = (part: string) => {
    // References and mentions, in order of where they are.
    const found = [
      ...[...part.matchAll(REF)].flatMap((m) => {
        const project = resolveProject(m[1], ctx);
        if (!project) return [];
        const kind = m[2] === "!" ? ("mr" as const) : ("issue" as const);
        const iid = Number(m[3]);
        const ref = { projectPath: project, kind, iid, url: refUrl(gitlabUrl, project, kind, iid) };
        return [{ at: m.index ?? 0, text: m[0], ref }];
      }),
      ...[...part.matchAll(MENTION)].flatMap((m) => {
        const username = people.get((m[1] ?? "").toLowerCase());
        if (!username) return [];
        const mention = { username, url: `${base}/${encodeURIComponent(username)}` };
        return [{ at: m.index ?? 0, text: m[0], mention }];
      }),
    ].sort((a, b) => a.at - b.at);
    let at = 0;
    for (const f of found) {
      if (f.at < at) continue;
      push(part.slice(at, f.at));
      const { at: _at, ...segment } = f;
      out.push(segment);
      at = f.at + f.text.length;
    }
    push(part.slice(at));
  };
  let at = 0;
  for (const m of text.matchAll(PROTECTED)) {
    linkPart(text.slice(at, m.index));
    push(m[0]);
    at = (m.index ?? 0) + m[0].length;
  }
  linkPart(text.slice(at));
  return out.length ? out : [{ text }];
}

/** How to write a reference into text: short under the team's group (`core#12`), else full. */
export function shortRef(full: string, groupPath: string): string {
  const prefix = `${groupPath.toLowerCase()}/`;
  return full.toLowerCase().startsWith(prefix) && !full.slice(prefix.length).includes("/")
    ? full.slice(prefix.length)
    : full;
}

/** Team members @mentioned in text (#134), as their usernames; code and URLs don't count. */
export function mentionsIn(text: string, people: readonly string[]): string[] {
  const known = new Map(people.map((u) => [u.toLowerCase(), u]));
  const plain = text.replace(PROTECTED, " ");
  const found = new Set<string>();
  for (const m of plain.matchAll(MENTION)) {
    const u = known.get((m[1] ?? "").toLowerCase());
    if (u) found.add(u);
  }
  return [...found];
}

/**
 * A referenced ticket's title and state (#221), as GitHub shows a reference: the number with
 * what it is. Read from GitLab as the reader, so nobody sees a title they couldn't.
 */
export const RefTitleSchema = z
  .object({
    ref: z
      .string()
      .meta({ description: "As asked: project path, # or !, number", example: "my-team/core#12" }),
    title: z.string(),
    state: z.enum(["opened", "closed", "merged", "locked"]),
  })
  .meta({ id: "RefTitle" });
export type RefTitle = z.infer<typeof RefTitleSchema>;

export const RefTitlesSchema = z
  .object({
    refs: z
      .array(RefTitleSchema)
      .meta({ description: "Those GitLab knows and you can see; others are left out" }),
    unresolved: z.array(z.string()).default([]).meta({
      description:
        "References GitLab couldn't answer for just now (an error, a rate limit): ask again later. Ones it doesn't know, or you can't see, are in neither list",
    }),
  })
  .meta({ id: "RefTitles" });

/** A full reference (`my-team/core#12`, `my-team/core!34`) split up; null if it isn't one. */
export function parseFullRef(
  ref: string,
): { projectPath: string; kind: "issue" | "mr"; iid: number } | null {
  const m = /^((?:[\w.-]+\/)+[\w.-]+|[\w.-]+)([#!])(\d{1,9})$/.exec(ref);
  if (!m?.[1] || m[1].split("/").some((s) => s === "." || s === "..")) return null;
  return { projectPath: m[1], kind: m[2] === "!" ? "mr" : "issue", iid: Number(m[3]) };
}
