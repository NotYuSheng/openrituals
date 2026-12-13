import { describe, expect, it, vi } from "vitest";
import { copyText } from "./copy.js";

const field = () => ({ focus: vi.fn(), select: vi.fn(), setSelectionRange: vi.fn() });
const button = () => ({ focus: vi.fn() });

describe("copyText (#526)", () => {
  it("uses the clipboard where the browser allows it", async () => {
    const writeText = vi.fn(async () => undefined);
    const doc = { execCommand: vi.fn(() => true) };
    expect(await copyText("or_pat_x", field(), { clipboard: { writeText } }, doc)).toBe(true);
    expect(writeText).toHaveBeenCalledWith("or_pat_x");
    expect(doc.execCommand).not.toHaveBeenCalled();
  });

  it("with no clipboard, selects the whole field, copies, and gives focus back", async () => {
    const f = field();
    const b = button();
    const doc = { execCommand: vi.fn(() => true), activeElement: b as unknown as Element };
    expect(await copyText("or_pat_x", f, {}, doc)).toBe(true);
    expect(f.select).toHaveBeenCalled();
    expect(f.setSelectionRange).toHaveBeenCalledWith(0, 8);
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
    // Back on the button (#527 review): a screen reader doesn't read the token out.
    expect(b.focus).toHaveBeenCalled();
  });

  it("with no field, copies through a hidden one and removes it", async () => {
    const temp = {
      ...field(),
      value: "",
      readOnly: false,
      style: { cssText: "" },
      setAttribute: vi.fn(),
      remove: vi.fn(),
    };
    const appendChild = vi.fn();
    const doc = {
      execCommand: vi.fn(() => true),
      body: { appendChild },
      createElement: (() => temp) as unknown as Document["createElement"],
    };
    expect(await copyText("A summary", null, {}, doc)).toBe(true);
    expect(temp.value).toBe("A summary");
    expect(appendChild).toHaveBeenCalledWith(temp);
    expect(temp.remove).toHaveBeenCalled();
  });

  it("falls back when the clipboard refuses, and says false when nothing works", async () => {
    const refused = { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) };
    expect(await copyText("t", field(), { clipboard: refused }, { execCommand: () => true })).toBe(
      true,
    );
    expect(await copyText("t", field(), {}, { execCommand: () => false })).toBe(false);
    // No field and no page to put one in.
    expect(await copyText("t", null, {}, { execCommand: () => true })).toBe(false);
  });
});
