import type { RefineTicket } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { editBody, editProblem, estimateDays } from "./RefineEdit.js";

const t: RefineTicket = {
  ref: "my-team/core#5",
  title: "Export rows",
  webUrl: "",
  state: "open",
  assignees: [{ username: "sam", name: "Sam", avatarUrl: null }],
  labels: ["Priority::1"],
  description: "## Why\nPeople ask.",
  descriptionCut: false,
  estimate: 12 * 3600,
  estimateBy: null,
  estimateToConfirm: false,
  priority: "Priority::1",
  startDate: "2026-12-01",
  dueDate: null,
  proposed: true,
  flagged: false,
  inBacklog: false,
  ready: false,
  checks: [],
  missing: [],
  hints: [],
};

const same = {
  title: "Export rows",
  description: "## Why\nPeople ask.",
  estimate: "1.5",
  priority: "Priority::1",
  assignee: "sam",
  startDate: "2026-12-01",
  dueDate: "",
};

describe("refinement edits (#349)", () => {
  it("reads an estimate as days", () => {
    expect(estimateDays(12 * 3600)).toBe(1.5);
    expect(estimateDays(3600)).toBe(0.25);
  });

  it("sends only what changed, clearing with null", () => {
    expect(editBody(t, same)).toEqual({});
    expect(
      editBody(t, { ...same, title: " Export CSV ", estimate: "", priority: "", assignee: "" }),
    ).toEqual({ title: "Export CSV", estimateDays: 0, priority: null, assignee: null });
    expect(editBody(t, { ...same, dueDate: "2026-12-10" })).toEqual({ dueDate: "2026-12-10" });
  });

  it("sends a changed start date, and null to clear it (#355)", () => {
    expect(editBody(t, { ...same, startDate: "2026-12-03" })).toEqual({ startDate: "2026-12-03" });
    expect(editBody(t, { ...same, startDate: "" })).toEqual({ startDate: null });
    expect(editBody({ ...t, startDate: null }, { ...same, startDate: "" })).toEqual({});
  });

  it("checks the dates' order only when a date changes (#355)", () => {
    const wrong = { ...same, startDate: "2026-12-10", dueDate: "2026-12-05" };
    expect(editProblem({ startDate: "2026-12-10" }, wrong)).toBe(
      "The start date is after the due date.",
    );
    expect(editProblem({ dueDate: "2026-12-05" }, wrong)).not.toBeNull();
    // Already out of order in GitLab, and only the title changes: sent.
    expect(editProblem({ title: "Export CSV" }, wrong)).toBeNull();
    expect(editProblem({ title: "" }, same)).toBe("The title can't be empty.");
    // A date only partly typed reads as empty: never sent as clearing it.
    expect(editProblem({ dueDate: null }, same, ["dueDate"])).toBe(
      "The due date isn't complete: finish it, or clear it.",
    );
  });

  it("never sends a description it only saw part of", () => {
    expect(editBody({ ...t, descriptionCut: true }, { ...same, description: "cut" })).toEqual({});
  });
});
