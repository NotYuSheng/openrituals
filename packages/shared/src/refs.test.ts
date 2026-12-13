import { describe, expect, it } from "vitest";
import {
  linkRefs,
  mentionsIn,
  pickedProjects,
  type RefContext,
  refContextFor,
  sharedProject,
  shortRef,
} from "./refs.js";
import { standupDigest } from "./standup.js";

const ctx: RefContext = {
  gitlabUrl: "https://gitlab.example.com/",
  projects: ["my-team/core", "my-team/app", "my-team/infra"],
  groupPath: "my-team",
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

  it("prefers the group's own project for a short name, as shortRef writes it", () => {
    const sub = { ...ctx, projects: ["my-team/core", "my-team/platform/core"] };
    expect(links("core#12", sub)).toEqual([
      "core#12 → https://gitlab.example.com/my-team/core/-/issues/12",
    ]);
    // Without the group's own, two subgroup projects of that name are ambiguous.
    expect(links("core#12", { ...sub, projects: ["my-team/a/core", "my-team/b/core"] })).toEqual(
      [],
    );
  });

  it("links a full path only if it's known or under the team's group, never with dot segments", () => {
    expect(links("client/server#2 handshake")).toEqual([]);
    expect(links("../../admin#1 and my-team/../x#1")).toEqual([]);
    expect(links("my-team/new-thing#3")).toEqual([
      "my-team/new-thing#3 → https://gitlab.example.com/my-team/new-thing/-/issues/3",
    ]);
  });

  it("leaves fenced code blocks as written", () => {
    expect(links("Before #1\n```\n#12 retry\n```\nafter")).toEqual([
      "#1 → https://gitlab.example.com/my-team/core/-/issues/1",
    ]);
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

describe("@mentions (#134)", () => {
  const withPeople: RefContext = { ...ctx, people: ["sam", "Alex.K"] };
  it("links team members only, any case; never emails, code or URLs", () => {
    const parts = linkRefs(
      "Need @sam and @alex.k (not @nobody, mail me@x.com, `@sam`) for #12",
      withPeople,
    ).filter((p) => p.mention || p.ref);
    expect(parts.map((p) => `${p.text} → ${p.mention?.url ?? p.ref?.url}`)).toEqual([
      "@sam → https://gitlab.example.com/sam",
      "@alex.k → https://gitlab.example.com/Alex.K",
      "#12 → https://gitlab.example.com/my-team/core/-/issues/12",
    ]);
    expect(mentionsIn("Need @sam, @SAM and `@alex.k`, a@sam.io", ["sam", "Alex.K"])).toEqual([
      "sam",
    ]);
  });

  it("puts what would help first in an amber or red chat post, as links", () => {
    const d = standupDigest(
      {
        tickets: [],
        done: "Parser",
        next: "",
        blockers: "Review from @sam by Tue",
        rag: "red",
        notWorking: false,
      },
      "Alex",
      "Mon 23 Nov",
      withPeople,
    );
    expect(d.split("\n")[1]).toBe(
      "*What would help:* Review from <https://gitlab.example.com/sam|@sam> by Tue",
    );
    expect(d).not.toContain("Blockers");
  });
});

describe("bare references from the text (#528)", () => {
  const none = { ...ctx, defaultProject: null };
  it("mean the one project the text names, by a reference or a GitLab link", () => {
    expect(links("On #44: app!59 is yours, !64 is my review of it", none)).toEqual([
      "#44 → https://gitlab.example.com/my-team/app/-/issues/44",
      "app!59 → https://gitlab.example.com/my-team/app/-/merge_requests/59",
      "!64 → https://gitlab.example.com/my-team/app/-/merge_requests/64",
    ]);
    expect(
      links("!59 is your MR: https://gitlab.example.com/my-team/infra/-/merge_requests/59", none),
    ).toEqual(["!59 → https://gitlab.example.com/my-team/infra/-/merge_requests/59"]);
    // http for an https GitLab, and work items, name it too.
    expect(links("#4: http://gitlab.example.com/my-team/app/-/work_items/4", none)).toEqual([
      "#4 → https://gitlab.example.com/my-team/app/-/issues/4",
    ]);
  });

  it("keep the picked tickets first, and aren't guessed when those are in several projects", () => {
    expect(links("!5, and app#1", ctx)[0]).toBe(
      "!5 → https://gitlab.example.com/my-team/core/-/merge_requests/5",
    );
    const many = { ...none, ...pickedProjects(["my-team/core#1", "my-team/app#12"]) };
    expect(many.pickedManyProjects).toBe(true);
    expect(links("Reviewed core!5, then #12", many)).toEqual([
      "core!5 → https://gitlab.example.com/my-team/core/-/merge_requests/5",
    ]);
  });

  it("aren't guessed when two projects are named, or none, or only in code", () => {
    expect(links("app#1 and infra#2; then #3", none)).toEqual([
      "app#1 → https://gitlab.example.com/my-team/app/-/issues/1",
      "infra#2 → https://gitlab.example.com/my-team/infra/-/issues/2",
    ]);
    expect(links("Just #3 and !4", none)).toEqual([]);
    // One project in the team links nothing bare by itself: "step #2" stays a word.
    expect(links("Step #2", { ...none, projects: ["my-team/docs"] })).toEqual([]);
    // A link to some other GitLab names nothing.
    expect(links("!4 https://elsewhere.example.org/my-team/app/-/merge_requests/4", none)).toEqual(
      [],
    );
    // A reference in code names nothing either.
    expect(links("see `core#9` and #3", none)).toEqual([]);
    // Nor in a link's label (with a title, or by reference), nor a GitLab link inside code.
    const bare3 = (text: string) => links(text, none).some((l) => l.startsWith("#3 "));
    expect(bare3('[core#9](https://example.org "doc") and #3')).toBe(false);
    expect(bare3("[core#9][doc] and #3")).toBe(false);
    expect(bare3("`https://gitlab.example.com/my-team/core/-/issues/9` and #3")).toBe(false);
    // A GitLab link as a Markdown link's target still names it.
    expect(
      links("#3 is [the bug](https://gitlab.example.com/my-team/core/-/issues/3)", none),
    ).toEqual(["#3 → https://gitlab.example.com/my-team/core/-/issues/3"]);
  });

  it("is worked out once for the whole text, so a piece of it doesn't guess alone", () => {
    const whole = refContextFor("app#1 is done.\n\ninfra#2, then #3", none);
    expect(whole.defaultProject).toBeNull();
    expect(links("infra#2, then #3", whole)).toEqual([
      "infra#2 → https://gitlab.example.com/my-team/infra/-/issues/2",
    ]);
  });

  it("keeps the project as first written", () => {
    const one = refContextFor("my-team/NewThing!3 and #4", none);
    expect(one.defaultProject).toBe("my-team/NewThing");
  });
});
