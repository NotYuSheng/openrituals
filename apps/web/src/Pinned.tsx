import { reminderExcerpt, type TeamConversation, type TeamMessage } from "@openrituals/shared";
import { Pin } from "lucide-react";
import { Button } from "@/components/ui/button";

type Person = TeamConversation["people"][number];

/**
 * The team's pinned messages (#520), at the top of the team conversation: who wrote each, its
 * start, who pinned it, and a way to it (whatever its sprint). Leads, or everyone, can unpin.
 */
export function PinnedStrip({
  pinned,
  personOf,
  canPin,
  busy,
  onGo,
  onUnpin,
}: {
  pinned: readonly TeamMessage[];
  personOf: (uid: number) => Person | undefined;
  canPin: boolean;
  busy?: boolean;
  onGo: (m: TeamMessage) => void;
  onUnpin: (m: TeamMessage) => void;
}) {
  if (pinned.length === 0) return null;
  return (
    <section
      aria-label="Pinned messages"
      className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 p-3"
    >
      <h4 className="flex items-center gap-1.5 text-sm font-semibold">
        <Pin aria-hidden="true" className="size-4" />
        Pinned ({pinned.length})
      </h4>
      <ul className="flex flex-col gap-1">
        {pinned.map((m) => {
          const author = personOf(m.author)?.name ?? "Someone who's left";
          const by = m.pinned ? (personOf(m.pinned.by)?.name ?? "someone who's left") : null;
          return (
            <li key={m.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{author}:</span>{" "}
                <span className="text-ink-2">{reminderExcerpt(m.text) || "(no text)"}</span>
                {by && <span className="text-muted-foreground"> · pinned by {by}</span>}
              </span>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => onGo(m)}>
                Go to message<span className="sr-only"> from {author}</span>
              </Button>
              {canPin && (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => onUnpin(m)}
                >
                  Unpin<span className="sr-only"> {author}'s message</span>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
