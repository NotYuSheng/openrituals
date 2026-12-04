import { describe, expect, it } from "vitest";
import { linkRefs, type RefContext, sharedProject, shortRef } from "./refs.js";
import { standupDigest } from "./standup.js";

const ctx: RefContext = {
  gitlabUrl: "https://gitlab.example.com/",
  projects: ["my-team/core", "my-team/app", "my-team/infra"],
  defaultProject: "my-team/core",
};
const links = (text: string, c: RefContext = ctx) =>
  linkRefs(text, c)
    .filter((p) => p.ref)
    .map((p) => `${p.text} → ${p.ref?.url}`);

describe("standup references (#112)", () => {
  it("links issues and merge requests in every written form", () => {
    expect(links("Merged !34, then #12; app#3 and my-team/infra!7 next")).toEqual([
      "!34 → https://gitlab.example.com/my-team/core/-/merge_requests/34",
      "#12 → https://gitlab.example.com/my-team/core/-/issues/12",
      "app#3 → https://gitlab.example.com/my-team/app/-/issues/3",
      "my-team/infra!7 → https://gitlab.example.com/my-team/infra/-/merge_requests/7",
    ]);
  });

  it("keeps the text whole, plain parts and links in order", () => {
    const parts = linkRefs("Fixed #12.", ctx);
    expect(parts.map((p) => p.text).join("")).toBe("Fixed #12.");
    expect(parts.map((p) => Boolean(p.ref))).toEqual([false, true, false]);
  });

  it("leaves alone what isn't a reference", () => {
    expect(
      links("issue#12, colour #fff, &#12; `#12 in code` https://x.io/a#12 docs#4 a/b#c"),
    ).toEqual([]);
    // Unknown or ambiguous short projects don't link.
    expect(links("web#5")).toEqual([]);
    expect(links("core#5", { ...ctx, projects: ["a/core", "b/core"] })).toEqual([]);
  });

  it("links a bare #12 only when the picked tickets share one project", () => {
    expect(links("#12", { ...ctx, defaultProject: null })).toEqual([]);
    expect(sharedProject(["my-team/core#1", "my-team/core!2"])).toBe("my-team/core");
    expect(sharedProject(["my-team/core#1", "my-team/app#2"])).toBeNull();
    expect(sharedProject([])).toBeNull();
  });

  it("links nothing without GitLab's address", () => {
    expect(linkRefs("#12", { ...ctx, gitlabUrl: null })).toEqual([{ text: "#12" }]);
  });

  it("writes references short under the team's group", () => {
    expect(shortRef("my-team/core#12", "my-team")).toBe("core#12");
    expect(shortRef("my-team/sub/core#12", "my-team")).toBe("my-team/sub/core#12");
    expect(shortRef("other/core!3", "my-team")).toBe("other/core!3");
  });

  it("links references in chat posts, Slack style, and keeps the rest safe", () => {
    const text = standupDigest(
      {
        tickets: ["my-team/core#12"],
        done: "Merged !34 <b>",
        next: "",
        blockers: "",
        rag: "green",
        notWorking: false,
      },
      "Sam",
      "Fri 4 Dec",
      ctx,
    );
    expect(text).toContain(
      "Tickets: <https://gitlab.example.com/my-team/core/-/issues/12|my-team/core#12>",
    );
    expect(text).toContain(
      "Done: Merged <https://gitlab.example.com/my-team/core/-/merge_requests/34|!34> &lt;b&gt;",
    );
  });
});
