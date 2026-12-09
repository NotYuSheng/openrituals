import type { ReviewRequest } from "@openrituals/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewsCard } from "./ReviewsCard.js";

const NOW = new Date("2026-11-23T09:00:00Z");
const r = (iid: number, over: Partial<ReviewRequest> = {}): ReviewRequest => ({
  ref: `my-team/core!${iid}`,
  projectPath: "my-team/core",
  iid,
  title: `Change ${iid}`,
  webUrl: `https://gitlab.example/my-team/core/-/merge_requests/${iid}`,
  draft: false,
  author: { gitlabUserId: 2, username: "alex", name: "Alex" },
  requestedAt: "2026-11-20T08:00:00Z",
  state: "unreviewed",
  waitingOnYou: true,
  unresolvedThreads: false,
  conflicts: false,
  updatedAt: "2026-11-22T10:00:00Z",
  ...over,
});
const html = (items: ReviewRequest[]) =>
  renderToStaticMarkup(
    <ReviewsCard reviews={{ items, truncated: false }} group="my-team" now={NOW} />,
  );

describe("ReviewsCard (#516)", () => {
  it("says how many wait for your review, each linked, with who, how long and what's in the way", () => {
    const out = html([
      r(40, { unresolvedThreads: true, conflicts: true }),
      r(41, { draft: true, state: "review_started", requestedAt: "2026-11-22T08:00:00Z" }),
      r(42, { waitingOnYou: false, state: "approved" }),
    ]);
    expect(out).toContain("2 merge requests wait for your review");
    expect(out).toContain('href="https://gitlab.example/my-team/core/-/merge_requests/40"');
    expect(out).toContain("Alex · asked 3 days ago · unresolved threads · conflicts");
    expect(out).toContain("Alex · asked yesterday · Review started");
    expect(out).toContain(">Draft</span>");
    expect(out).toContain("(opens GitLab in a new tab)");
    // Reviewed, still open: folded underneath, with where you are.
    expect(out).toContain("Reviewed, waiting on the author (1)");
    expect(out).toContain("Alex · Approved");
  });

  it("is one folded line when nothing waits on you", () => {
    const out = html([r(42, { waitingOnYou: false, state: "requested_changes" })]);
    expect(out).not.toContain("wait for your review");
    expect(out).toContain("<details");
    expect(out).toContain("You asked for changes");
  });
});
