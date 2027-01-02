import { PrepSchema } from "@openrituals/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrepCard, prepDeadline } from "./Today.js";

const html = (
  today: string,
  done = [true, false, false],
  lastDay = "2027-01-05",
  more: { readyAt?: string; shown?: boolean } = {},
) =>
  renderToStaticMarkup(
    <PrepCard
      tickPrep={async () => undefined}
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
        ...more,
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

describe("the deadline on the Get ready card (#581, #618)", () => {
  it("is blue until the last working day", () => {
    const early = html("2027-01-02");
    expect(early).toContain("Finish this by");
    expect(early).toContain("Tue 5 Jan, your last working day before it");
    expect(early).toContain("bg-accent text-accent-foreground");
  });
  it("is yellow on the last working day and red on the session's", () => {
    const soon = html("2027-01-05");
    expect(soon).toContain("Today, your last working day before it");
    expect(soon).toContain("bg-amber-soft");
    const day = html("2027-01-06");
    expect(day).toContain("Today, before it starts");
    expect(day).toContain("bg-danger-soft");
  });
  it("is gone once everything's done or you say you're ready", () => {
    expect(html("2027-01-06", [true])).not.toContain("Finish this by");
    const ready = { readyAt: "2027-01-05T02:00:00Z" };
    expect(html("2027-01-06", undefined, undefined, ready)).not.toContain("Finish this by");
  });
  it("is yellow on Get ready even before Today shows the checklist", () => {
    expect(html("2027-01-05", undefined, undefined, { shown: false })).toContain("bg-amber-soft");
  });
});

describe("when to finish the checklist by (#605)", () => {
  const ritual = { name: "Sprint session", date: "2027-01-06", milestone: { id: "m", title: "S" } };
  const by = (lastDay: string | null, today: string) =>
    prepDeadline({ ritual, lastDay } as never, today);

  it("is your last working day before it, then the session itself", () => {
    expect(by("2027-01-05", "2027-01-02")).toBe("Tue 5 Jan, your last working day before it");
    expect(by("2027-01-05", "2027-01-05")).toBe("Today, your last working day before it");
    // Off from now until then: the session is what's left.
    expect(by("2027-01-04", "2027-01-05")).toBe("Wed 6 Jan, before it starts");
    expect(by(null, "2027-01-02")).toBe("Wed 6 Jan, before it starts");
    expect(by("2027-01-05", "2027-01-06")).toBe("Today, before it starts");
    expect(by("2027-01-05", "2027-01-07")).toBeNull();
  });
});
