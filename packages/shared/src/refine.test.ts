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

describe("refinement hints (#295)", () => {
  it("flags big tickets, spikes over their timebox or without a question, and near-identical ones", async () => {
    const { refineHints } = await import("./refine.js");
    const { isSpike } = await import("./planning.js");
    const H = 3600;
    const t = (
      ref: string,
      title: string,
      days: number,
      description = "",
      labels: string[] = [],
    ) => ({
      ref,
      title,
      labels,
      estimate: days * 8 * H,
      description,
    });
    const hints = refineHints(
      [
        t("my-team/core#1", "[SPIKE] Scale-out direction", 3, "Research options"),
        t("my-team/core#2", "Spike: webhook security", 1, "Which approach should we take?"),
        t("my-team/core#3", "Rewrite the parser", 5, "Why: it's slow"),
        t("my-team/app#4", "[TASK] Onboarding: access and local dev (Sam)", 1.5),
        t("my-team/app#5", "[TASK] Onboarding: access and local dev (Alex)", 1.5),
        t("my-team/app#6", "Small fix", 0.5),
      ],
      { splitDays: 3, spikeCapDays: 2, hoursPerDay: 8 },
      isSpike,
    );
    const kinds = (ref: string) => (hints.get(ref) ?? []).map((h) => h.kind);
    expect(kinds("my-team/core#1")).toEqual(["spike_over", "spike_question"]);
    expect(kinds("my-team/core#2")).toEqual([]);
    expect(kinds("my-team/core#3")).toEqual(["too_big"]);
    expect(hints.get("my-team/app#4")?.[0]).toMatchObject({
      kind: "similar",
      refs: ["my-team/app#5"],
    });
    expect(hints.get("my-team/app#5")?.[0]).toMatchObject({
      kind: "similar",
      refs: ["my-team/app#4"],
    });
    expect(kinds("my-team/app#6")).toEqual([]);
    // A spike with no timebox is judged by size; the time already spent counts against its timebox.
    const nocap = refineHints(
      [t("a#1", "Spike: caching", 10, "Which cache?")],
      { splitDays: 3, spikeCapDays: null, hoursPerDay: 8 },
      isSpike,
    );
    expect(nocap.get("a#1")?.map((h) => h.kind)).toEqual(["too_big"]);
    const spent = refineHints(
      [{ ...t("a#2", "Spike: queue", 3, "Which queue?"), spent: 2 * 8 * H }],
      { splitDays: 3, spikeCapDays: 2, hoursPerDay: 8 },
      isSpike,
    );
    expect(spent.get("a#2")).toEqual([]);
    // Unrounded: just over the cap counts.
    const just = refineHints(
      [t("a#3", "Spike: x", 2.04, "Why?")],
      { splitDays: 9, spikeCapDays: 2, hoursPerDay: 8 },
      isSpike,
    );
    expect(just.get("a#3")?.map((h) => h.kind)).toEqual(["spike_over"]);
    // A link's "?" isn't a question.
    const link = refineHints(
      [t("a#4", "[SPIKE] y", 1, "See https://x.test/a?tab=1")],
      { splitDays: 3, spikeCapDays: null, hoursPerDay: 8 },
      isSpike,
    );
    expect(link.get("a#4")?.map((h) => h.kind)).toEqual(["spike_question"]);
    // Other scripts, and versions, aren't near-identical; names are.
    const titles = refineHints(
      [
        t("b#1", "API 修复登录", 1),
        t("b#2", "API 修复注册", 1),
        t("b#3", "Upgrade Node (v18)", 1),
        t("b#4", "Upgrade Node (v20)", 1),
        t("b#5", "Café menu", 1),
        t("b#6", "Caf menu", 1),
      ],
      { splitDays: 3, spikeCapDays: null, hoursPerDay: 8 },
      isSpike,
    );
    expect([...titles.values()].flat()).toEqual([]);
    // 0 turns the size hint off; no timebox, no spike-over hint.
    const off = refineHints(
      [t("a#1", "Rewrite", 9), t("a#2", "[SPIKE] x", 9, "Decide?")],
      { splitDays: 0, spikeCapDays: null, hoursPerDay: 8 },
      isSpike,
    );
    expect([...off.values()].flat()).toEqual([]);
  });
});
