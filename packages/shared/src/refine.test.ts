import { describe, expect, it } from "vitest";
import { DEFAULT_TEAM_SETTINGS } from "./rag.js";
import { DEFAULT_READY, readiness } from "./refine.js";

const ticket = (description: string, labels: string[] = [], estimate = 0) => ({
  description,
  labels,
  estimate,
});

describe("readiness (#238)", () => {
  it("says plainly what a ticket lacks", () => {
    const r = readiness(ticket("## Acceptance criteria\n- [ ] Exports CSV"), DEFAULT_READY);
    expect(r.ready).toBe(false);
    // A heading and the task list alone don't say why.
    expect(r.missing).toEqual(["why", "estimate", "priority"]);
  });

  it("passes a ticket that has it all, and reads Ready from the team's labels", () => {
    const r = readiness(
      ticket(
        "Stakeholders need the numbers offline, for the board pack.\n\n- [ ] Exports CSV",
        ["Priority::High", "Ready"],
        3600,
      ),
      DEFAULT_READY,
    );
    expect(r).toMatchObject({ ready: true, missing: [] });
    expect(r.checks.map((c) => c.check)).toEqual(["why", "criteria", "estimate", "priority"]);
  });

  it("checks only what the team asks for", () => {
    const r = readiness(ticket(""), { ...DEFAULT_READY, needs: ["estimate"] });
    expect(r.checks).toEqual([{ check: "estimate", ok: false }]);
  });

  it("has defaults in the team settings", () => {
    expect(DEFAULT_TEAM_SETTINGS.session.ready.labels[0]).toBe("status::ready");
  });
});
