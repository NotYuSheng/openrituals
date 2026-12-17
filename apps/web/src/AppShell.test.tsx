import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AlertLinks } from "./AppShell.js";
import type { Page } from "./nav.js";

const html = (page: Page, pending: number, unread: number) =>
  renderToStaticMarkup(
    <AlertLinks page={page} group="my-team" go={() => {}} pending={pending} unread={unread} />,
  );
const text = (s: string) => s.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("the sidebar's Notifications and Inbox (#537)", () => {
  it("say how many wait, in words too", () => {
    const t = text(html("today", 1, 4));
    expect(t).toContain("Notifications|4| unread");
    expect(t).toContain("Inbox|1| draft waiting");
  });

  it("show no count when nothing waits, and mark the current page once", () => {
    expect(text(html("today", 0, 0))).toBe("|Notifications|Inbox|");
    expect(html("inbox", 0, 0).match(/aria-current="page"/g)).toHaveLength(1);
  });
});
