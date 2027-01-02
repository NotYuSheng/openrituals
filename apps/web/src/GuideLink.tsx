import { BookOpen } from "lucide-react";
import { createContext, useContext } from "react";

/**
 * Where the documentation lives (#197), from /api/v1/meta: the project's site by default, or an
 * instance's own (DOCS_URL), e.g. docs matching the version it runs.
 */
export const DOCS_URL = "https://notyusheng.github.io/openrituals/";
export const DocsUrlContext = createContext<string>(DOCS_URL);
/** GitLab's address people open (#343), from /api/v1/meta: for links where no ticket gives it. */
export const GitLabUrlContext = createContext<string | null>(null);

const GUIDES = {
  standup: { page: "standup.html", text: "How to run a standup" },
  health: { page: "health.html", text: "How to run a sprint health check" },
  planning: { page: "planning.html", text: "How to run sprint planning" },
  session: { page: "session.html", text: "How to run a sprint session" },
  retro: { page: "retro.html", text: "How to run a retro" },
  issues: { page: "issues.html", text: "What each issue status means" },
} as const;

/**
 * "How to run a standup": each ritual's page links to its guide (#197), for teams new to it.
 * Opens in a new tab, so the ritual stays where it was.
 */
export function GuideLink({ ritual }: { ritual: keyof typeof GUIDES }) {
  const g = GUIDES[ritual];
  const docs = useContext(DocsUrlContext).replace(/\/*$/, "/");
  return (
    <a
      href={`${docs}rituals/${g.page}`}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex min-h-11 items-center gap-1.5 self-start text-sm text-primary underline underline-offset-2"
    >
      <BookOpen className="size-4" aria-hidden="true" />
      {g.text}
      <span className="sr-only"> (opens the guide in a new tab)</span>
    </a>
  );
}
