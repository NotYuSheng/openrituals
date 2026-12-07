/** Reading a retro card's words, on the page and in the API alike. */

/** A card as plain words (#343), for labels read aloud and short option text. */
export function cardPlain(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A card's title and the rest (#382): its first line, or what follows "What:" on a
 * What / So what / Now what card. No title when the first line says nothing as one (a code
 * block, a rule): then the whole card is its body.
 */
export function cardTitle(text: string): { title: string | null; rest: string } {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => l.trim() !== "");
  if (at < 0) return { title: null, rest: text };
  const first = lines[at] as string;
  const next = lines[at + 1] ?? "";
  const none = { title: null, rest: text };
  // A line that starts a block of its own isn't a title: a code block (fenced or indented), a
  // rule, a table, a list, or a heading underlined on the next line.
  if (
    /^(\s{0,3}(```|~~~)| {4}|\t)/.test(first) ||
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(first) ||
    /^\s*\|/.test(first) ||
    /^\s*([-*+]|\d+[.)])\s/.test(first) ||
    /^\s*(=+|-+)\s*$/.test(next)
  ) {
    return none;
  }
  // "What: …", however its label is bolded (What:, **What:**, **What**:), or the line itself.
  const what = /^\s*(?:\*\*|__)?What(?:\*\*|__)?:(?:\*\*|__)?\s*(.*)$/i.exec(first);
  let title = (what ? (what[1] ?? "") : first.replace(/^\s*(#{1,6}\s+|>\s*)/, "")).trim();
  // One bold run around it all goes (the title is bold already); a mark left alone by the
  // label's ("**What: Reviews waited**") goes too. Bold runs inside it stay as they are.
  title = title.replace(/^(\*\*|__)((?:(?!\1).)*)\1$/, "$2");
  for (const mark of ["**", "__"]) {
    if (title.split(mark).length % 2 === 0) {
      if (title.endsWith(mark)) title = title.slice(0, -mark.length);
      else if (title.startsWith(mark)) title = title.slice(mark.length);
    }
  }
  title = title.trim();
  if (!cardPlain(title)) return none;
  // The rest as written: only blank lines at its start go.
  const rest = lines.slice(at + 1);
  while (rest.length && (rest[0] as string).trim() === "") rest.shift();
  return { title, rest: rest.join("\n").trimEnd() };
}

/** What a card's action says (#398): its Now what, else its title, else its words. */
export function actionFrom(text: string): string {
  // After a list mark or a quote mark too, as cardMarkdown reads the labels.
  const now =
    /^\s{0,3}(?:[-*+]\s+|\d+[.)]\s+|>\s*)?(?:\*\*|__)?Now what(?:\*\*|__)?:(?:\*\*|__)?\s*(.*)$/im.exec(
      text,
    );
  const said =
    cardPlain(now?.[1] ?? "") || cardPlain(cardTitle(text).title ?? "") || cardPlain(text);
  // By UTF-16 units, as the API counts, never splitting a character in two.
  const cut = said.slice(0, 250);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
