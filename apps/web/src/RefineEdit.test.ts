import type { RefineTicket } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { editBody, estimateDays } from "./RefineEdit.js";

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

  it("never sends a description it only saw part of", () => {
    expect(editBody({ ...t, descriptionCut: true }, { ...same, description: "cut" })).toEqual({});
  });
});
