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

/**
 * A card's text as Markdown (#343): bold, lists, links, #tickets and @people, line breaks kept.
 * The What / So what / Now what labels show bold whether or not they were written so.
 */
export function cardMarkdown(text: string): string {
  let fenced = false;
  return text
    .split("\n")
    .map((line) => {
      // Inside a fenced block, or indented as code: as written.
      if (/^\s{0,3}(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced || /^( {4}|\t)/.test(line)) return line;
      // At the start, after a list mark or a quote mark too.
      return line.replace(
        /^(\s{0,3}(?:[-*+]\s+|\d+[.)]\s+|>\s*)?)(What|So what|Now what):/i,
        (_m, lead: string, label: string) => `${lead}**${label}:**`,
      );
    })
    .join("\n");
}
