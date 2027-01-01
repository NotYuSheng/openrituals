import { PrepSchema } from "@openrituals/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrepBanner } from "./Today.js";

const html = (today: string, done = [true, false, false], lastDay = "2027-01-05") =>
  renderToStaticMarkup(
    <PrepBanner
      group="my-team"
      today={today}
      prep={PrepSchema.parse({
        ritual: {
          kind: "session",
          name: "Sprint session",
          date: "2027-01-06",
          milestone: { id: "m", title: "Sprint 2" },
        },
        from: "2026-12-31",
        shown: true,
        lastDay,
        items: done.map((d, i) => ({
          id: `i${i}`,
          part: "review",
          who: "everyone",
          text: "Do it",
          link: null,
          done: d,
        })),
      })}
    />,
  );

describe("the checklist banner (#581)", () => {
  it("is yellow before the session, red on its day, and links to the checklist", () => {
    const soon = html("2027-01-05");
    expect(soon).toContain("Sprint session is tomorrow");
    expect(soon).toContain("2 of 3 items on your checklist are still to do.");
    expect(soon).toContain("bg-amber-soft");
    expect(soon).toContain("/rituals/prep?group=my-team");
    const day = html("2027-01-06");
    expect(day).toContain("Sprint session is today");
    expect(day).toContain("bg-danger-soft");
  });
  it("says when it's the last working day before time off, and when nothing's started", () => {
    const away = html("2026-12-31", [false], "2026-12-31");
    expect(away).toContain("this is your last working day before it");
    expect(away).toContain("You haven&#x27;t started your checklist: 1 item to do.");
  });
  it("shows nothing earlier, once it's done, or after the day", () => {
    expect(html("2027-01-04")).toBe("");
    expect(html("2027-01-06", [true])).toBe("");
    expect(html("2027-01-07")).toBe("");
  });
});
