import { BookOpen } from "lucide-react";

/** The documentation site's ritual guides (#197). */
export const GUIDES_URL = "https://notyusheng.github.io/openrituals/rituals/";

const GUIDES = {
  standup: { page: "standup.html", name: "a standup" },
  health: { page: "health.html", name: "a sprint health check" },
  planning: { page: "planning.html", name: "sprint planning" },
  session: { page: "session.html", name: "a sprint session" },
  retro: { page: "retro.html", name: "a retro" },
} as const;

/**
 * "How to run a standup": each ritual's page links to its guide (#197), for teams new to it.
 * Opens in a new tab, so the ritual stays where it was.
 */
export function GuideLink({ ritual }: { ritual: keyof typeof GUIDES }) {
  const g = GUIDES[ritual];
  return (
    <a
      href={`${GUIDES_URL}${g.page}`}
      target="_blank"
      rel="noreferrer noopener"
      className="inline-flex min-h-11 items-center gap-1.5 text-sm text-primary underline underline-offset-2"
    >
      <BookOpen className="size-4" aria-hidden="true" />
      How to run {g.name}
      <span className="sr-only"> (opens the guide in a new tab)</span>
    </a>
  );
}
