/** The parts of a DOM Selection and element the rule reads, so it can be tested without a DOM. */
export interface SelectionLike {
  isCollapsed: boolean;
  anchorNode: unknown;
  focusNode: unknown;
}
export interface ContainerLike {
  contains(node: never): boolean;
}
export interface Point {
  x: number;
  y: number;
}

/** How far the pointer moves before a press is a drag, not a click (CSS px). */
export const DRAG_DISTANCE = 4;

/**
 * A click on a label that ended a drag selecting its text (#271): a selection, not a click, so it
 * mustn't tick the label's box. A click without a drag still ticks, even one on text that was
 * selected before (that click only clears the selection in some browsers).
 */
export function selectingIn(
  selection: SelectionLike | null,
  el: ContainerLike,
  down: Point | null,
  up: Point,
): boolean {
  if (!down || Math.hypot(up.x - down.x, up.y - down.y) < DRAG_DISTANCE) return false;
  if (!selection || selection.isCollapsed) return false;
  const inside = (n: unknown) => n != null && el.contains(n as never);
  return inside(selection.anchorNode) || inside(selection.focusNode);
}
