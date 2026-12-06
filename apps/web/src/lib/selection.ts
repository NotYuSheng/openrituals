/** The parts of a DOM Selection and element the rule reads, so it can be tested without a DOM. */
export interface SelectionLike {
  isCollapsed: boolean;
  anchorNode: unknown;
  anchorOffset: number;
  focusNode: unknown;
  focusOffset: number;
  toString(): string;
}
export interface ContainerLike {
  contains(node: never): boolean;
}
/** Where a selection runs: compared by place, so the same text elsewhere is a new selection. */
export interface Range {
  anchorNode: unknown;
  anchorOffset: number;
  focusNode: unknown;
  focusOffset: number;
}
/** Where a press on the label started, and what was selected then (null: nothing). */
export interface Press {
  x: number;
  y: number;
  selected: Range | null;
}

/** The selection's place, or null when nothing is selected. */
export const rangeOf = (sel: SelectionLike | null): Range | null =>
  sel && !sel.isCollapsed
    ? {
        anchorNode: sel.anchorNode,
        anchorOffset: sel.anchorOffset,
        focusNode: sel.focusNode,
        focusOffset: sel.focusOffset,
      }
    : null;

const sameRange = (a: Range | null, b: Range | null) =>
  a !== null &&
  b !== null &&
  a.anchorNode === b.anchorNode &&
  a.anchorOffset === b.anchorOffset &&
  a.focusNode === b.focusNode &&
  a.focusOffset === b.focusOffset;

/** How far the pointer moves before a press is a drag, not a click (CSS px). */
export const DRAG_DISTANCE = 8;

/**
 * A click on a label that ended a drag selecting its text (#271): a selection, not a click, so it
 * mustn't tick the label's box. Only a mouse or pen drag that made a new selection of more than a
 * stray character, starting or ending in the label, counts. Anything else is a click, including a
 * tap, a click on text selected before, and a click with no press (keyboard, screen reader).
 */
export function selectingIn(
  selection: SelectionLike | null,
  el: ContainerLike,
  press: Press | null,
  up: { x: number; y: number },
): boolean {
  if (!press || Math.hypot(up.x - press.x, up.y - press.y) < DRAG_DISTANCE) return false;
  if (!selection || selection.isCollapsed) return false;
  const text = selection.toString();
  if (text.trim().length < 2 || sameRange(rangeOf(selection), press.selected)) return false;
  const inside = (n: unknown) => n != null && el.contains(n as never);
  return inside(selection.anchorNode) || inside(selection.focusNode);
}
