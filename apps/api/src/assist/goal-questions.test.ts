import type { PlanningResponse } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { goalQuestions } from "./routes.js";

const planWith = (labels: string[][]) =>
  ({
    items: [],
    candidates: labels.map((l, i) => ({
      ref: `my-team/core#${i + 1}`,
      title: `Ticket ${i + 1}`,
      labels: l,
      inSprint: true,
      carryOver: false,
    })),
  }) as unknown as PlanningResponse;

const ids = (p: PlanningResponse) => goalQuestions(p, "A product goal", []).map((q) => q.id);

describe("goal coach questions (#225)", () => {
  it("counts only real priority labels as priorities", () => {
    for (const label of ["priority::P1", "P2", "prio-high", "priority-high"]) {
      expect(ids(planWith([[label]]))).not.toContain("focus");
    }
    // Words that only look like priorities: it still asks what matters most.
    for (const label of ["low-hanging-fruit", "high-availability", "critical-path-docs"]) {
      expect(ids(planWith([[label]]))).toContain("focus");
    }
  });

  it("asks nothing when only a fixed date is unknown", () => {
    expect(goalQuestions(planWith([["priority::P1"]]), "A product goal", [])).toEqual([]);
  });

  it("asks once: an answer settles a question", () => {
    const p = planWith([["frontend"]]);
    expect(goalQuestions(p, "", []).map((q) => q.id)).toEqual(["product", "focus", "fixed"]);
    expect(goalQuestions(p, "", [{ id: "product" }, { id: "focus" }, { id: "fixed" }])).toEqual([]);
  });
});
