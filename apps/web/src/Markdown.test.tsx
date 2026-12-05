import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.js";

const ctx = {
  gitlabUrl: "https://gitlab.example.com",
  projects: ["my-team/core"],
  groupPath: "my-team",
  defaultProject: "my-team/core",
  people: ["alex"],
};
const html = (text: string) => renderToStaticMarkup(<Markdown text={text} ctx={ctx} />);

describe("Markdown in standups (#179)", () => {
  it("formats lists, emphasis and code", () => {
    const out = html("- **Parser** merged\n- _tests_ next\n\n`npm test`");
    expect(out).toContain("<ul");
    expect(out).toContain("<strong>Parser</strong>");
    expect(out).toContain("<em>tests</em>");
    expect(out).toContain("<code");
  });

  it("links tickets and people, but not inside code or links", () => {
    const out = html("Fixed #12 with @alex; `#13` stays; [see #14](https://example.com)");
    expect(out).toContain('href="https://gitlab.example.com/my-team/core/-/issues/12"');
    expect(out).toContain('href="https://gitlab.example.com/alex"');
    expect(out).not.toContain("issues/13");
    expect(out).not.toContain("issues/14");
  });

  it("never renders raw HTML, and links open safely", () => {
    const out = html('<img src=x onerror="alert(1)"> <b>bold</b> [x](https://example.com)');
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<b>");
    expect(out).toContain('rel="noreferrer noopener"');
    expect(out).toContain('target="_blank"');
    expect(html("[x](javascript:alert(1))")).not.toContain("javascript:");
  });

  it("keeps headings as bold lines, images as links, and single line breaks", () => {
    expect(html("# Big")).toBe(
      '<div class="flex flex-col gap-1.5 break-words"><p class="font-semibold">Big</p></div>',
    );
    expect(html("![chart](https://example.com/c.png)")).toContain(
      '<a href="https://example.com/c.png"',
    );
    expect(html("one\ntwo")).toContain("<br/>");
  });
});
