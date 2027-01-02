import { reminderExcerpt, type TeamConversation, type TeamMessage } from "@openrituals/shared";
import { Pin, PinOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconAction } from "./IconAction.js";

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
    // One line (#612): the room goes to the messages. Several show two at a time, and scroll.
    <section
      aria-label="Pinned messages"
      className="flex min-w-0 flex-[1_1_9rem] sm:flex-[1_1_18rem] items-start gap-2 rounded-lg border border-border bg-muted/40 pl-3"
    >
      <h4 className="flex min-h-11 items-center gap-1.5 text-sm font-semibold">
        <Pin aria-hidden="true" className="size-4" />
        <span className="sr-only sm:not-sr-only">Pinned ({pinned.length})</span>
        {/* On a phone too, when there are more than show at once (#613 review). */}
        {pinned.length > 1 && (
          <span aria-hidden="true" className="sm:hidden">
            {pinned.length}
          </span>
        )}
      </h4>
      <ul
        className={cn(
          "relative min-w-0 flex-1 [&_button]:focus-visible:-outline-offset-3",
          pinned.length > 2 && "max-h-22 overflow-y-auto",
        )}
      >
        {pinned.map((m) => {
          const author = personOf(m.author)?.name ?? "Someone who's left";
          const by = m.pinned ? (personOf(m.pinned.by)?.name ?? "someone who's left") : null;
          return (
            <li key={m.id} className="flex items-center text-sm">
              <button
                type="button"
                title="Go to message"
                className="min-h-11 min-w-0 flex-1 cursor-pointer truncate rounded-md px-1 text-left hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                onClick={() => onGo(m)}
              >
                <span className="sr-only">Go to message from </span>
                <span className="font-semibold">{author}:</span>{" "}
                <span className="text-ink-2">{reminderExcerpt(m.text) || "(no text)"}</span>
                {by && <span className="text-muted-foreground"> · pinned by {by}</span>}
              </button>
              {canPin && (
                // On a phone the words need the room: Unpin is in the message's own menu there.
                <span className="max-sm:hidden">
                  <IconAction
                    icon={PinOff}
                    label={`Unpin ${author}'s message`}
                    hint="Unpin"
                    hintSide="left"
                    disabled={Boolean(busy)}
                    onClick={() => onUnpin(m)}
                  />
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
