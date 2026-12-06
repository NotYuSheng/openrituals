import { describe, expect, it } from "vitest";
import { type Press, selectingIn } from "./selection";

const label = { contains: (n: unknown) => n === "text" || n === "inner" };
const sel = (anchorNode: string, focusNode: string, text = "Check the actions") => ({
  isCollapsed: false,
  anchorNode,
  focusNode,
  toString: () => text,
});
const press: Press = { x: 10, y: 10, selected: "" };
const dragged = { x: 80, y: 12 };

describe("selectingIn", () => {
  it("is a click when nothing is selected", () => {
    expect(selectingIn(null, label, press, dragged)).toBe(false);
    expect(
      selectingIn(
        { isCollapsed: true, anchorNode: "text", focusNode: "text", toString: () => "" },
        label,
        press,
        dragged,
      ),
    ).toBe(false);
  });

  it("is a selection when a drag selected text that starts or ends in the label", () => {
    expect(selectingIn(sel("text", "inner"), label, press, dragged)).toBe(true);
    expect(selectingIn(sel("elsewhere", "text"), label, press, dragged)).toBe(true);
  });

  it("is a click without a drag, or with no press (keyboard, screen reader)", () => {
    expect(selectingIn(sel("text", "inner"), label, press, { x: 10, y: 10 })).toBe(false);
    expect(selectingIn(sel("text", "inner"), label, press, { x: 15, y: 13 })).toBe(false);
    expect(selectingIn(sel("text", "inner"), label, null, dragged)).toBe(false);
  });

  it("is a click when the selection was there before the press", () => {
    const before = { ...press, selected: "Check the actions" };
    expect(selectingIn(sel("text", "inner"), label, before, dragged)).toBe(false);
  });

  it("is a click when the slip selected only a stray character", () => {
    expect(selectingIn(sel("text", "text", "A"), label, press, dragged)).toBe(false);
  });

  it("is a click when the selection is somewhere else on the page", () => {
    expect(selectingIn(sel("elsewhere", "other"), label, press, dragged)).toBe(false);
  });
});
