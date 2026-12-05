import { Pencil } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IconAction } from "./IconAction.js";

describe("IconAction (#223)", () => {
  it("is a button named for screen readers, with a tooltip they don't read twice", () => {
    const html = renderToStaticMarkup(
      <IconAction icon={Pencil} label="Edit your reply" onClick={() => {}} editFor="r1" />,
    );
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toContain('<span class="sr-only">Edit your reply</span>');
    // The visible tooltip is hidden from screen readers and shows on hover and focus.
    expect(html).toMatch(
      /aria-hidden="true" class="[^"]*group-hover:block[^"]*group-has-\[:focus-visible\]:block[^"]*">Edit your reply</,
    );
    expect(html).not.toContain("title=");
    expect(html).toContain("min-h-11 min-w-11");
    expect(html).toContain('data-edit-for="r1"');
  });
});
