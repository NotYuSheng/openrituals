import { PrepSchema } from "@openrituals/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PrepBanner, prepDeadline } from "./Today.js";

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
    expect(soon).toContain("Finish your checklist today");
    expect(soon).toContain("last working day before the sprint session on Wed 6 Jan (tomorrow)");
    expect(soon).toContain("2 of 3 items still to do.");
    expect(soon).toContain("bg-amber-soft");
    expect(soon).toContain("/rituals/prep?group=my-team");
    const day = html("2027-01-06");
    expect(day).toContain("Sprint session is today: finish your checklist before it starts");
    expect(day).toContain("bg-danger-soft");
  });
  it("says when it's the last working day before time off, and when nothing's started", () => {
    const away = html("2026-12-31", [false], "2026-12-31");
    expect(away).toContain("your last working day before the sprint session");
    expect(away).toContain("You haven&#x27;t started: 1 item to do.");
  });
  it("says by when from the day the checklist shows (#614)", () => {
    const early = html("2027-01-02");
    expect(early).toContain("Finish your checklist by Tue 5 Jan");
    expect(early).toContain(
      "Your last working day before the sprint session on Wed 6 Jan (in 4 days).",
    );
    expect(early).toContain("bg-accent");
    // Off until the session: it's the session's day.
    expect(html("2027-01-04", [false], "2027-01-01")).toContain("by Wed 6 Jan");
  });
  it("shows nothing once it's done, or after the day", () => {
    expect(html("2027-01-06", [true])).toBe("");
    expect(html("2027-01-07")).toBe("");
  });
});

describe("when to finish the checklist by (#605)", () => {
  const ritual = { name: "Sprint session", date: "2027-01-06", milestone: { id: "m", title: "S" } };
  const by = (lastDay: string | null, today: string) =>
    prepDeadline({ ritual, lastDay } as never, today);

  it("is your last working day before it, then the session itself", () => {
    expect(by("2027-01-05", "2027-01-02")).toMatchObject({
      text: "Tue 5 Jan, your last working day before it",
      now: false,
    });
    expect(by("2027-01-05", "2027-01-05")).toMatchObject({
      text: "Today, your last working day before it",
      now: true,
    });
    // Off from now until then: the session is what's left.
    expect(by("2027-01-04", "2027-01-05")?.text).toBe("Wed 6 Jan, before it starts");
    expect(by(null, "2027-01-02")?.text).toBe("Wed 6 Jan, before it starts");
    expect(by("2027-01-05", "2027-01-06")).toMatchObject({
      text: "Today, before it starts",
      now: true,
    });
    expect(by("2027-01-05", "2027-01-07")).toBeNull();
  });
});
