/** The parts of a DOM Selection and element the rule reads, so it can be tested without a DOM. */
export interface SelectionLike {
  isCollapsed: boolean;
  anchorNode: unknown;
  focusNode: unknown;
  toString(): string;
}
export interface ContainerLike {
  contains(node: never): boolean;
}
/** Where a press on the label started, and what was selected then. */
export interface Press {
  x: number;
  y: number;
  selected: string;
}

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
  if (text.trim().length < 2 || text === press.selected) return false;
  const inside = (n: unknown) => n != null && el.contains(n as never);
  return inside(selection.anchorNode) || inside(selection.focusNode);
}
