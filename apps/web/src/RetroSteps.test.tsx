import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { dayText, earlyMoveQuestion, RetroSteps, StepGuide } from "./RetroSteps.js";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("before the session and in it (#376)", () => {
  it("groups a write-first retro's steps by when they're done", () => {
    const steps = (order: "write_first" | "last_actions_first") =>
      text(
        renderToStaticMarkup(
          <RetroSteps phase="write" lead={false} busy={false} onGo={() => {}} order={order} />,
        ),
      );
    expect(steps("write_first")).toMatch(
      /Before the session · on your own 1 Write In the session · together 2 Last actions/,
    );
    // Written in the session the usual way round: one group.
    expect(steps("last_actions_first")).not.toContain("Before the session");
    expect(steps("last_actions_first")).toContain("In the session · together");
  });

  it("says when the current step is done, and warns before the retro's day", () => {
    const guide = (phase: "write" | "last_actions", today: string, due: string | null) =>
      text(
        renderToStaticMarkup(
          <StepGuide phase={phase} order="write_first" due={due} today={today} />,
        ),
      );
    expect(guide("write", "2026-12-05", "2026-12-08")).toContain(
      "Before the session, on your own: by the retro on Tue 8 Dec.",
    );
    // After its day, no date it's past.
    expect(guide("write", "2026-12-09", "2026-12-08")).toContain(
      "Before the session, on your own.",
    );
    expect(guide("last_actions", "2026-12-05", "2026-12-08")).toContain(
      "this step is for the retro on Tue 8 Dec",
    );
    expect(guide("last_actions", "2026-12-08", "2026-12-08")).toContain(
      "In the session, together.",
    );
    // Not known: no warning.
    expect(guide("last_actions", "2026-12-05", null)).not.toContain("this step is for");
    // The usual order doesn't mark steps for the session, so it doesn't warn.
    const usual = text(
      renderToStaticMarkup(<StepGuide phase="write" due="2026-12-08" today="2026-12-05" />),
    );
    expect(usual).not.toContain("this step is for");
  });

  it("asks a lead once, moving from writing into the session before its day", () => {
    const base = {
      from: "write",
      to: "last_actions",
      order: "write_first",
      voting: "decide",
      due: "2026-12-08",
      today: "2026-12-05",
    } as const;
    expect(earlyMoveQuestion(base)).toBe(
      "Last actions is for the retro on Tue 8 Dec, done together in the session. Move the retro to it now anyway?",
    );
    // Within the session's steps, back to writing, on the day, or the usual order: not asked.
    expect(earlyMoveQuestion({ ...base, from: "last_actions", to: "vote" })).toBeNull();
    expect(earlyMoveQuestion({ ...base, from: "vote", to: "write" })).toBeNull();
    expect(earlyMoveQuestion({ ...base, today: "2026-12-08" })).toBeNull();
    expect(earlyMoveQuestion({ ...base, due: null })).toBeNull();
    // A finished retro, whatever the day or order: a press on a step would reopen it.
    expect(earlyMoveQuestion({ ...base, from: "done", to: "write", due: null })).toMatch(
      /^This retro is finished\. Reopen it at /,
    );
    expect(earlyMoveQuestion({ ...base, from: "done", to: "done" })).toBeNull();
    expect(
      earlyMoveQuestion({
        ...base,
        order: "last_actions_first",
        from: "last_actions",
        to: "write",
      }),
    ).toBeNull();
  });

  it("writes a day with or without its weekday", () => {
    expect(dayText("2026-12-08")).toBe("Tue 8 Dec");
    expect(dayText("2026-12-08", false)).toBe("8 Dec");
  });
});
