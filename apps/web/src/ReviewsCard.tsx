import {
  askedText,
  REVIEW_STATE_NAMES,
  type ReviewRequest,
  type ReviewRequests,
  shortRef,
} from "@openrituals/shared";
import { ChevronRight, ExternalLink, GitPullRequest } from "lucide-react";
import { useId } from "react";

/**
 * Merge requests waiting for your review (#516): those waiting on you, longest asked first,
 * each linked to GitLab; those you've reviewed that are still open, folded underneath.
 */
export function ReviewsCard({
  reviews,
  group,
  now = new Date(),
}: {
  reviews: ReviewRequests;
  group: string;
  /** For tests. */
  now?: Date;
}) {
  const id = useId();
  const waiting = reviews.items.filter((r) => r.waitingOnYou);
  const done = reviews.items.filter((r) => !r.waitingOnYou);
  const list = (rows: ReviewRequest[]) => (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
      {rows.map((r) => {
        const notes = [
          r.author.name,
          r.waitingOnYou ? askedText(r.requestedAt, now) : REVIEW_STATE_NAMES[r.state],
          r.waitingOnYou && r.state !== "unreviewed" ? REVIEW_STATE_NAMES[r.state] : null,
          r.unresolvedThreads ? "unresolved threads" : null,
          r.conflicts ? "conflicts" : null,
        ].filter(Boolean);
        return (
          <li key={r.ref}>
            <a
              href={r.webUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-foreground no-underline hover:bg-muted"
            >
              <span className="font-mono text-xs text-ink-2">{shortRef(r.ref, group)}</span>
              <span className="min-w-0 flex-1 basis-40">
                {r.draft && (
                  <span className="mr-1.5 rounded bg-muted px-1.5 py-0.5 text-xs font-semibold text-ink-2">
                    Draft
                  </span>
                )}
                {r.title}
                <span className="block text-xs text-muted-foreground">{notes.join(" · ")}</span>
              </span>
              <span className="sr-only"> (opens GitLab in a new tab)</span>
              <ExternalLink aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </a>
          </li>
        );
      })}
    </ul>
  );
  const cut = reviews.truncated && (
    <p className="text-xs text-muted-foreground">
      More merge requests ask for your review than were read; open GitLab for the rest.
    </p>
  );
  const folded = done.length > 0 && (
    <details className="group rounded-lg">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm text-ink-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
        />
        Reviewed, waiting on the author ({done.length})
      </summary>
      <div className="pb-1">{list(done)}</div>
    </details>
  );
  // Nothing waits on you: one folded line, so it doesn't read as something to do.
  if (waiting.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card px-4 py-1">
        {folded}
        {cut}
      </div>
    );
  }
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-primary"
        >
          <GitPullRequest className="size-4" />
        </span>
        <div className="flex min-w-0 flex-col">
          <h3 id={id} className="font-bold">
            {waiting.length === 1
              ? "1 merge request waits for your review"
              : `${waiting.length} merge requests wait for your review`}
          </h3>
          {waiting.length > 1 && (
            <p className="text-sm text-muted-foreground">Longest asked first.</p>
          )}
        </div>
      </div>
      {list(waiting)}
      {folded}
      {cut}
    </section>
  );
}
