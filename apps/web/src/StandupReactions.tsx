import type { StandupResponse } from "@openrituals/shared";
import { SmilePlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** One emoji on a target: who reacted with it (in the order they did), and yours if any. */
export type ReactionGroup<T = StandupResponse> = {
  emoji: string;
  authors: number[];
  /** Yours, to take back: a standup response, or (#331) whatever the caller removes by. */
  mine: T | null;
};

/**
 * Reactions on one target (#172): the update itself (`on` null) or one reply, grouped by emoji
 * in the order each emoji was first used.
 */
export function reactionGroups(
  responses: readonly StandupResponse[],
  on: string | null,
  me: number,
): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const r of responses) {
    if (r.kind !== "reaction" || (r.on ?? null) !== on) continue;
    const g = groups.get(r.text) ?? { emoji: r.text, authors: [], mine: null };
    g.authors.push(r.author);
    if (r.author === me) g.mine = r;
    groups.set(r.text, g);
  }
  return [...groups.values()];
}

/**
 * The team's quick set from what a lead typed (#172): each emoji once, in order, with or
 * without spaces or commas between them. Anything that isn't an emoji is left in, so the API
 * says what's wrong rather than it vanishing.
 */
export function parseReactionSet(text: string): string[] {
  const parts =
    typeof Intl.Segmenter === "function"
      ? [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].map(
          (p) => p.segment,
        )
      : // Older browsers (Firefox before 125): emoji need spaces between them there.
        text.split(/[\s\p{P}]+/u);
  return [
    ...new Set(
      parts
        // Spaces and punctuation (",", "；", "、"…) only separate.
        .filter((p) => p && !/^[\s\p{P}\p{Z}]+$/u.test(p))
        // A heart or star typed without its emoji form (❤ rather than ❤️).
        .map((p) =>
          /^\p{Extended_Pictographic}$/u.test(p) && !/\p{Emoji_Presentation}/u.test(p)
            ? `${p}\uFE0F`
            : p,
        ),
    ),
  ];
}

/** Names in a short list: "Alex", "Alex and Sam", "Alex, Sam and Jordan". */
export function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The reactions row under an update or a reply, with the team's quick set to add one. */
export function Reactions<T = StandupResponse>({
  groups,
  choices,
  nameOf,
  what,
  busy,
  onAdd,
  onRemove,
  inline = false,
  readOnly = false,
}: {
  groups: ReactionGroup<T>[];
  /** The team's quick set; empty means reactions are off. */
  choices: readonly string[];
  nameOf: (id: number) => string;
  /** What's reacted to, for screen readers: "Sam's update", "Alex's reply". */
  what: string;
  busy: boolean;
  onAdd: (emoji: string) => void;
  onRemove: (r: T) => void;
  /** With no reactions yet, only the add button (no row of its own). */
  inline?: boolean;
  /** Shows who reacted, with nothing to click (accounts that aren't people, #132). */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (choices.length === 0) return null;
  const picker = (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto min-h-11 min-w-11 rounded-full px-2.5 text-muted-foreground"
          disabled={busy}
        >
          <SmilePlus aria-hidden="true" />
          <span className="sr-only">React to {what}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-1.5">
        <ul aria-label="Reactions" className="flex flex-wrap gap-1">
          {choices.map((emoji) => {
            const mine = groups.find((g) => g.emoji === emoji)?.mine ?? null;
            return (
              <li key={emoji}>
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={Boolean(mine)}
                  aria-label={mine ? `Remove your ${emoji}` : `React with ${emoji}`}
                  className={cn("size-11 text-xl", mine && "bg-accent")}
                  onClick={() => {
                    setOpen(false);
                    if (mine) onRemove(mine);
                    else onAdd(emoji);
                  }}
                >
                  <span aria-hidden="true">{emoji}</span>
                </Button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
  // Nothing yet: just the button, to sit at the end of a line (a reply's).
  if (readOnly && groups.length === 0) return null;
  if (inline && groups.length === 0) return picker;
  return (
    <ul aria-label={`Reactions to ${what}`} className="flex flex-wrap items-center gap-1.5">
      {groups.map((g) => {
        const who = nameList(g.authors.map(nameOf));
        if (readOnly) {
          return (
            <li
              key={g.emoji}
              title={who}
              className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-sm"
            >
              <span aria-hidden="true">{g.emoji}</span>
              <span aria-hidden="true" className="tabular-nums">
                {g.authors.length}
              </span>
              <span className="sr-only">
                {g.emoji} {g.authors.length}: {who}
              </span>
            </li>
          );
        }
        return (
          <li key={g.emoji}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              title={who}
              aria-pressed={Boolean(g.mine)}
              aria-label={`${g.emoji} ${g.authors.length}: ${who}. ${
                g.mine ? "Remove yours" : "Add yours"
              }`}
              disabled={busy}
              onClick={() => (g.mine ? onRemove(g.mine) : onAdd(g.emoji))}
              className={cn(
                "h-auto min-h-11 min-w-11 gap-1 rounded-full px-2.5",
                g.mine && "border-primary bg-accent",
              )}
            >
              <span aria-hidden="true">{g.emoji}</span>
              <span aria-hidden="true" className="tabular-nums">
                {g.authors.length}
              </span>
            </Button>
          </li>
        );
      })}
      {!readOnly && <li>{picker}</li>}
    </ul>
  );
}
