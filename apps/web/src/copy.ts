type Field = Pick<HTMLInputElement, "focus" | "select" | "setSelectionRange">;
type Doc = {
  execCommand(command: string): boolean;
  activeElement?: Element | null;
  body?: { appendChild(n: Node): unknown } | null;
  createElement?: Document["createElement"];
};

/**
 * Copies text (#526): with the clipboard where the browser allows it, else by selecting it and
 * copying, since plain HTTP on a hostname has no clipboard API. Without a field to select, a
 * hidden one is used for the moment. Focus goes back where it was, so a screen reader doesn't
 * read the copied text aloud. False when nothing works.
 */
export async function copyText(
  text: string,
  field: Field | null = null,
  nav: { clipboard?: Pick<Clipboard, "writeText"> } = navigator,
  doc: Doc = document,
): Promise<boolean> {
  try {
    if (nav.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused (no permission, not focused): copy by selecting instead.
  }
  const back = doc.activeElement as HTMLElement | null | undefined;
  let temp: HTMLTextAreaElement | null = null;
  let target: Field | null = field;
  if (!target) {
    if (!doc.body || !doc.createElement) return false;
    temp = doc.createElement("textarea");
    temp.value = text;
    temp.readOnly = true;
    temp.setAttribute("aria-hidden", "true");
    temp.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    doc.body.appendChild(temp);
    target = temp;
  }
  try {
    target.focus({ preventScroll: true });
    target.select();
    // iOS selects nothing in a read-only field with select() alone.
    target.setSelectionRange(0, text.length);
    return doc.execCommand("copy");
  } catch {
    return false;
  } finally {
    temp?.remove();
    back?.focus?.({ preventScroll: true });
  }
}
