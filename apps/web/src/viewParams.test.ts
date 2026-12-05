import { describe, expect, it } from "vitest";
import { readViewParams, writeViewParams } from "./SprintPanel.js";

describe("view params in the URL", () => {
  it("reads valid values and ignores junk", () => {
    expect(readViewParams("?by=project&filter=overdue")).toEqual({
      groupBy: "project",
      filter: "overdue",
      range: { kind: "fit" },
      columns: "auto",
    });
    expect(readViewParams("?from=2026-02-31&to=2026-03-31").range).toEqual({ kind: "fit" });
    expect(readViewParams("?by=bogus&filter=<x>&range=99w&from=nope&to=2026-01-01")).toEqual({
      groupBy: "person",
      filter: "all",
      range: { kind: "fit" },
      columns: "auto",
    });
    // The range (#140).
    expect(readViewParams("?range=4w").range).toEqual({ kind: "weeks", weeks: 4 });
    expect(readViewParams("?range=sprint").range).toEqual({ kind: "sprint" });
    expect(readViewParams("?from=2026-12-01&to=2026-12-31").range).toEqual({
      kind: "custom",
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });

  it("writes only non-default values and keeps other params", () => {
    expect(writeViewParams("?x=1", { groupBy: "status", filter: "not_started" })).toBe(
      "?x=1&by=status&filter=not_started",
    );
    expect(writeViewParams("?by=status&filter=overdue", { groupBy: "person", filter: "all" })).toBe(
      "",
    );
    expect(
      writeViewParams("?range=2w", {
        groupBy: "person",
        filter: "all",
        range: { kind: "custom", from: "2026-12-01", to: "2026-12-31" },
      }),
    ).toBe("?from=2026-12-01&to=2026-12-31");
    expect(
      writeViewParams("", { groupBy: "person", filter: "all", range: { kind: "weeks", weeks: 8 } }),
    ).toBe("?range=8w");
    expect(writeViewParams("", { groupBy: "person", filter: "all", columns: "weeks" })).toBe(
      "?cols=weeks",
    );
  });
});
