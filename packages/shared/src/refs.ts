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
}

export interface GitLabRef {
  projectPath: string;
  kind: "issue" | "mr";
  iid: number;
  /** Where it is in GitLab. */
  url: string;
}

export type RefSegment = { text: string; ref?: GitLabRef };

// A reference: an optional project path, then # or !, then digits; not inside a word, an
// HTML entity (&#12;) or a path like a/b#c.
const REF = /(?<![\w/&.-])((?:[\w.-]+\/)*[\w.-]+)?([#!])(\d+)(?![\w-])/g;
// Spans left as written: fenced ```code``` blocks, `code` and URLs.
const PROTECTED = /```[\s\S]*?```|`[^`\n]*`|https?:\/\/\S+/g;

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
export function linkRefs(text: string, ctx: RefContext): RefSegment[] {
  if (!ctx.gitlabUrl || !text) return [{ text }];
  const gitlabUrl = ctx.gitlabUrl;
  const out: RefSegment[] = [];
  const push = (t: string) => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && !last.ref) last.text += t;
    else out.push({ text: t });
  };
  const linkPart = (part: string) => {
    let at = 0;
    for (const m of part.matchAll(REF)) {
      const project = resolveProject(m[1], ctx);
      if (!project) continue;
      push(part.slice(at, m.index));
      const kind = m[2] === "!" ? "mr" : "issue";
      const iid = Number(m[3]);
      out.push({
        text: m[0],
        ref: { projectPath: project, kind, iid, url: refUrl(gitlabUrl, project, kind, iid) },
      });
      at = (m.index ?? 0) + m[0].length;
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
