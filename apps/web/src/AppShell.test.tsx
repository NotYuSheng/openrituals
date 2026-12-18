import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertLinks } from "./AppShell.js";
import type { Page } from "./nav.js";

const html = (page: Page, pending: number, unread: number) =>
  renderToStaticMarkup(
    <AlertLinks page={page} group="my-team" go={() => {}} pending={pending} unread={unread} />,
  );
const text = (s: string) => s.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("the sidebar's Inbox (#537, #554)", () => {
  it("counts unread notifications and drafts waiting together, in words too", () => {
    expect(text(html("today", 1, 4))).toBe("|Inbox|5| 4 unread, 1 draft waiting|");
    expect(text(html("today", 2, 0))).toBe("|Inbox|2| 2 drafts waiting|");
    expect(text(html("today", 0, 1))).toBe("|Inbox|1| 1 unread|");
  });

  it("shows no count when nothing waits, and marks the current page once", () => {
    expect(text(html("today", 0, 0))).toBe("|Inbox|");
    expect(html("inbox", 0, 0).match(/aria-current="page"/g)).toHaveLength(1);
  });
});
