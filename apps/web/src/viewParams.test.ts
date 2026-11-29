import { describe, expect, it } from "vitest";
import { readViewParams, writeViewParams } from "./SprintPanel.js";

describe("view params in the URL", () => {
  it("reads valid values and ignores junk", () => {
    expect(readViewParams("?by=project&filter=overdue")).toEqual({
      groupBy: "project",
      filter: "overdue",
    });
    expect(readViewParams("?by=bogus&filter=<x>")).toEqual({ groupBy: "person", filter: "all" });
  });

  it("writes only non-default values and keeps other params", () => {
    expect(writeViewParams("?x=1", { groupBy: "status", filter: "not_started" })).toBe(
      "?x=1&by=status&filter=not_started",
    );
    expect(writeViewParams("?by=status&filter=overdue", { groupBy: "person", filter: "all" })).toBe(
      "",
    );
  });
});
