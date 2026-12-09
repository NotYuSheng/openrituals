import { describe, expect, it } from "vitest";
import { askedText, type ReviewRequest, reviewOrder, waitsOnReviewer } from "./reviews.js";

const r = (ref: string, over: Partial<ReviewRequest>): ReviewRequest => ({
  ref,
  projectPath: "my-team/core",
  iid: 1,
  title: "A change",
  webUrl: "https://gitlab.example/x",
  draft: false,
  author: { gitlabUserId: 2, username: "alex", name: "Alex" },
  requestedAt: null,
  state: "unreviewed",
  waitingOnYou: true,
  unresolvedThreads: false,
  conflicts: false,
  updatedAt: "2026-11-20T10:00:00Z",
  ...over,
});

describe("review requests (#516)", () => {
  it("waits on the reviewer until reviewed, and again when an approval is taken back", () => {
    expect(waitsOnReviewer("unreviewed")).toBe(true);
    expect(waitsOnReviewer("review_started")).toBe(true);
    expect(waitsOnReviewer("unapproved")).toBe(true);
    expect(waitsOnReviewer("reviewed")).toBe(false);
    expect(waitsOnReviewer("requested_changes")).toBe(false);
    expect(waitsOnReviewer("approved")).toBe(false);
  });

  it("puts what waits on you first, longest asked first, then the rest newest first", () => {
    const list = [
      r("a!1", { waitingOnYou: false, updatedAt: "2026-11-19T00:00:00Z" }),
      r("a!2", { requestedAt: null }),
      r("a!3", { requestedAt: "2026-11-21T00:00:00Z" }),
      r("a!4", { requestedAt: "2026-11-18T00:00:00Z" }),
      r("a!5", { waitingOnYou: false, updatedAt: "2026-11-22T00:00:00Z" }),
    ].sort(reviewOrder);
    expect(list.map((x) => x.ref)).toEqual(["a!4", "a!3", "a!2", "a!5", "a!1"]);
  });

  it("says how long ago it was asked", () => {
    const now = new Date("2026-11-23T09:00:00Z");
    expect(askedText("2026-11-23T08:00:00Z", now, "UTC")).toBe("asked today");
    expect(askedText("2026-11-22T08:00:00Z", now, "UTC")).toBe("asked yesterday");
    expect(askedText("2026-11-20T08:00:00Z", now, "UTC")).toBe("asked 3 days ago");
    expect(askedText(null, now, "UTC")).toBeNull();
    // Calendar days, not 24-hour spans: late last night is yesterday; two days back, 2 days.
    expect(askedText("2026-11-22T23:00:00Z", now, "UTC")).toBe("asked yesterday");
    expect(askedText("2026-11-21T10:00:00Z", now, "UTC")).toBe("asked 2 days ago");
    // In the person's zone: 09:00 UTC on the 23rd is already the 24th in Auckland.
    expect(askedText("2026-11-23T08:00:00Z", now, "Pacific/Auckland")).toBe("asked today");
    expect(askedText("2026-11-22T08:00:00Z", now, "Pacific/Auckland")).toBe("asked yesterday");
  });
});
