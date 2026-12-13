import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, WritePreview } from "./Markdown.js";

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
    expect(html("# Big")).toContain('<p class="-mb-1.5 font-semibold">Big</p>');
    // Paragraphs in a quote are spaced as the top level's (#509 review).
    expect(html("> First\n>\n> Second")).toContain(
      '<blockquote class="flex flex-col gap-3 border-l-4',
    );
    expect(html("![chart](https://example.com/c.png)")).toContain(
      '<a href="https://example.com/c.png"',
    );
    expect(html("one\ntwo")).toContain("<br/>");
  });

  it("leaves ~ alone, shows checklists in words, keeps footnotes on the page", () => {
    expect(html("~2h review, ~1h tests")).not.toContain("<del>");
    expect(html("~~gone~~")).toContain("<del>");
    const list = html("- [ ] book room\n- [x] send agenda");
    expect(list).not.toContain("<input");
    expect(list).toContain("To do: ");
    expect(list).toContain("Done: ");
    const fn = html("Ship Friday[^1]\n\n[^1]: after QA");
    expect(fn).toMatch(/<a href="#[^"]*fn-1"[^>]*>/);
    expect(fn).not.toMatch(/<a href="#[^"]*"[^>]*target="_blank"/);
  });

  it("has both tab panels, so each tab names one that exists", () => {
    const out = renderToStaticMarkup(
      <WritePreview value="x" ctx={ctx} label="Notes">
        <textarea />
      </WritePreview>,
    );
    for (const m of out.matchAll(/aria-controls="([^"]+)"/g)) {
      expect(out).toContain(`id="${m[1]}"`);
    }
  });
});

describe("bare references named by the message (#528)", () => {
  it("link to the project a GitLab link elsewhere in the message names", () => {
    const team = {
      ...ctx,
      projects: ["my-team/core", "my-team/app"],
      defaultProject: null,
    };
    const out = renderToStaticMarkup(
      <Markdown
        text={
          "@alex on #44, two MRs:\n\n- !59 is your MR: https://gitlab.example.com/my-team/app/-/merge_requests/59\n- !64 is my review"
        }
        ctx={team}
      />,
    );
    expect(out).toContain('href="https://gitlab.example.com/my-team/app/-/issues/44"');
    expect(out).toContain('href="https://gitlab.example.com/my-team/app/-/merge_requests/64"');
  });

  it("don't guess when the message names two projects, in different paragraphs", () => {
    const team = { ...ctx, projects: ["my-team/core", "my-team/app"], defaultProject: null };
    const out = renderToStaticMarkup(
      <Markdown text={"core#1 is done.\n\n- app#2, then #3"} ctx={team} />,
    );
    expect(out).not.toContain("/issues/3");
  });
});
