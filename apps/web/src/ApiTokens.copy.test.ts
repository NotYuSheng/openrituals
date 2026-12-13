import { describe, expect, it, vi } from "vitest";
import { copyText } from "./ApiTokens.js";

const field = () => ({ focus: vi.fn(), select: vi.fn() });

describe("copyText (#526)", () => {
  it("uses the clipboard where the browser allows it", async () => {
    const writeText = vi.fn(async () => undefined);
    const doc = { execCommand: vi.fn(() => true) };
    expect(await copyText("or_pat_x", field(), { clipboard: { writeText } }, doc)).toBe(true);
    expect(writeText).toHaveBeenCalledWith("or_pat_x");
    expect(doc.execCommand).not.toHaveBeenCalled();
  });

  it("falls back to selecting the field and copying where there's no clipboard", async () => {
    const f = field();
    const doc = { execCommand: vi.fn(() => true) };
    expect(await copyText("or_pat_x", f, {}, doc)).toBe(true);
    expect(f.select).toHaveBeenCalled();
    expect(doc.execCommand).toHaveBeenCalledWith("copy");
  });

  it("falls back when the clipboard refuses, and says false when nothing works", async () => {
    const refused = { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) };
    expect(await copyText("t", field(), { clipboard: refused }, { execCommand: () => true })).toBe(
      true,
    );
    expect(await copyText("t", field(), {}, { execCommand: () => false })).toBe(false);
    expect(await copyText("t", null, {}, { execCommand: () => true })).toBe(false);
  });
});
