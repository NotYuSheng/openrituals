import type { TeamMessage } from "@openrituals/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PinnedStrip } from "./Pinned.js";

const people = [
  { gitlabUserId: 2, username: "alex", name: "Alex", avatarUrl: null },
  { gitlabUserId: 3, username: "sam", name: "Sam", avatarUrl: null },
];
const m = (id: string, text: string): TeamMessage => ({
  id,
  author: 2,
  milestone: null,
  text,
  replyTo: null,
  quotes: null,
  reactions: [],
  createdAt: "2026-11-23T09:00:00Z",
  editedAt: null,
  pinned: { by: 3, at: "2026-11-23T10:00:00Z" },
});
const html = (pinned: TeamMessage[], canPin: boolean) =>
  renderToStaticMarkup(
    <PinnedStrip
      pinned={pinned}
      personOf={(u) => people.find((p) => p.gitlabUserId === u)}
      canPin={canPin}
      onGo={() => undefined}
      onUnpin={() => undefined}
    />,
  );

describe("PinnedStrip (#520)", () => {
  it("lists each pin with its author, its start, who pinned it and a way to it", () => {
    const out = html([m("a", "**Files** to review: `core#12`")], true);
    expect(out).toContain("Pinned (1)");
    expect(out).toContain("Alex:");
    expect(out).toContain("Files to review: core#12");
    expect(out).toContain("pinned by Sam");
    expect(out).toContain("Go to message");
    expect(out).toContain("Unpin");
  });

  it("hides Unpin for those who can't, and is absent with no pins", () => {
    expect(html([m("a", "Demo")], false)).not.toContain("Unpin");
    expect(html([], true)).toBe("");
  });
});
