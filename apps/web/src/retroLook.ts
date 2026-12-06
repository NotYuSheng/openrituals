import type { RetroColumn } from "@openrituals/shared";

/** Each retro column's colour and hint (#27), on the board and in drafts (#279). */
export const COLUMN_LOOK: Record<RetroColumn, { ink: string; hint: string }> = {
  keep: { ink: "text-ok", hint: "worked well" },
  change: { ink: "text-warn-ink", hint: "didn't work" },
  try: { ink: "text-primary", hint: "next sprint" },
};

/**
 * What a card in each column looks like (#291), as the empty box's placeholder: What / So what /
 * Now what, with an example that fits the column.
 */
export const CARD_PLACEHOLDER: Record<RetroColumn, string> = {
  keep: ["What: what went well", "So what: why it mattered", "Now what: how we keep it"].join("\n"),
  change: ["What: what got in the way", "So what: what it cost", "Now what: what to change"].join(
    "\n",
  ),
  try: [
    "What: something new to try",
    "So what: what it would help",
    "Now what: the first step",
  ].join("\n"),
};
