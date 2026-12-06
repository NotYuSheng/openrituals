import { describe, expect, it } from "vitest";
import { selectingIn } from "./selection";

const label = { contains: (n: unknown) => n === "text" || n === "inner" };
const sel = (anchorNode: string, focusNode: string) => ({
  isCollapsed: false,
  anchorNode,
  focusNode,
});
const at = { x: 10, y: 10 };
const dragged = { x: 80, y: 12 };

describe("selectingIn", () => {
  it("is a click when nothing is selected", () => {
    expect(selectingIn(null, label, at, dragged)).toBe(false);
    expect(
      selectingIn({ isCollapsed: true, anchorNode: "text", focusNode: "text" }, label, at, dragged),
    ).toBe(false);
  });

  it("is a selection when a drag selected text that starts or ends in the label", () => {
    expect(selectingIn(sel("text", "inner"), label, at, dragged)).toBe(true);
    expect(selectingIn(sel("elsewhere", "text"), label, at, dragged)).toBe(true);
  });

  it("is a click without a drag, even on text already selected", () => {
    expect(selectingIn(sel("text", "inner"), label, at, at)).toBe(false);
    expect(selectingIn(sel("text", "inner"), label, at, { x: 12, y: 11 })).toBe(false);
    expect(selectingIn(sel("text", "inner"), label, null, dragged)).toBe(false);
  });

  it("is a click when the selection is somewhere else on the page", () => {
    expect(selectingIn(sel("elsewhere", "other"), label, at, dragged)).toBe(false);
  });
});
