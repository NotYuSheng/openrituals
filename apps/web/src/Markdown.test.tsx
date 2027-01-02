import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, WritePreview } from "./Markdown.js";
import { decodeFile, withoutFrontMatter } from "./MarkdownFile.js";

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

describe("attached Markdown files", () => {
  const ID = "11111111-2222-4333-8444-555555555555";
  const file = (text: string) => renderToStaticMarkup(<Markdown file text={text} ctx={ctx} />);

  it("open in the app, while other files download", () => {
    const md = html(`[plan.md (2 KB)](/api/v1/attachments/${ID}/plan.md)`);
    expect(md).toContain("<button");
    expect(md).not.toContain("<a ");
    expect(html(`[plan.pdf](/api/v1/attachments/${ID}/plan.pdf)`)).toContain(
      `<a href="/api/v1/attachments/${ID}/plan.pdf"`,
    );
    // Another site's .md is an ordinary link.
    expect(html("[x](https://example.com/plan.md)")).toContain(
      'href="https://example.com/plan.md"',
    );
  });

  it("show as a page: real headings, and lines joined as the file means them", () => {
    const out = file(
      "# Title\n\nOne line\nwrapped.\n\n## Part\n\n| A | B |\n| - | - |\n| 1<br>2 | 3 |",
    );
    expect(out).toMatch(/<h3[^>]*>Title<\/h3>/);
    expect(out).toMatch(/<h4[^>]*>Part<\/h4>/);
    expect(out).toContain("<table");
    expect(out.match(/<br\/>/g)).toHaveLength(1);
  });

  it("never run or load anything, and leave out links that only work elsewhere", () => {
    const out = file(
      "<script>alert(1)</script>\n\n<!-- note to self -->\n\n[other](planning.md) ![pic](shot.png) ![far](https://example.com/a.png) [ok](https://example.com) [up](#part)",
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("note to self");
    expect(out).not.toContain("<img");
    expect(out).not.toContain('href="planning.md"');
    expect(out).not.toContain('href="#part"');
    expect(out).toContain("[Image: pic]");
    expect(out).toContain('href="https://example.com/a.png"');
    expect(out).toContain('href="https://example.com"');
  });

  it("keep their footnotes working", () => {
    expect(file("Friday[^1]\n\n[^1]: after QA")).toMatch(/<a href="#[^"]*fn-1"/);
  });

  it("drop the settings block at the top, but not a rule", () => {
    expect(withoutFrontMatter("---\ntitle: Plan\ntags:\n  - a\n---\n# Plan\n")).toBe("# Plan\n");
    expect(withoutFrontMatter("---\nJust text\n---\nMore")).toBe("---\nJust text\n---\nMore");
    // Only to the first ---: a slide deck keeps its slides.
    expect(withoutFrontMatter("---\nmarp: true\n---\n# One\n\n---\n\n# Two")).toBe(
      "# One\n\n---\n\n# Two",
    );
    const list = "---\n# Plan\n\n- one\n\n---\nRest";
    expect(withoutFrontMatter(list)).toBe(list);
    const unclosed = `---\na: b\n${"--flag: meaning\n".repeat(5000)}`;
    expect(withoutFrontMatter(unclosed)).toBe(unclosed);
  });

  it("read UTF-16 as Windows writes it, and number a list from where it starts", () => {
    expect(decodeFile(new Uint8Array([0xff, 0xfe, 0x48, 0, 0x69, 0]))).toBe("Hi");
    expect(decodeFile(new TextEncoder().encode("Café"))).toBe("Café");
    expect(file("5. Five\n6. Six")).toContain('<ol start="5"');
  });

  it("link a bare #12 by the project the file names, whatever was picked beside it", () => {
    const out = renderToStaticMarkup(
      <Markdown file text="See core#3, then #12" ctx={{ ...ctx, defaultProject: null }} />,
    );
    expect(out).toContain("/my-team/core/-/issues/12");
  });
});
