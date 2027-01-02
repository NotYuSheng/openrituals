import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CharsLeft } from "./char-limit.js";

const html = (length: number) =>
  renderToStaticMarkup(<CharsLeft id="c" length={length} max={10_000} className="ml-auto" />);

describe("the brief character count", () => {
  it("is for screen readers only until 2,000 are left", () => {
    expect(html(0)).toMatch(/<p id="c" class="sr-only/);
    expect(html(7_999)).toMatch(/<p id="c" class="sr-only/);
    expect(html(8_000)).not.toMatch(/<p id="c" class="sr-only/);
    expect(html(8_000)).toContain("2,000 ");
  });
  it("says when the limit is reached", () => {
    expect(html(9_999)).not.toContain("Limit reached");
    expect(html(10_000)).toContain("Limit reached: 10,000 characters");
  });
});
