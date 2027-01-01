import { describe, expect, it } from "vitest";
import { readViewParams, viewOnReturn, writeViewParams } from "./SprintPanel.js";

describe("view params in the URL", () => {
  it("reads valid values and ignores junk", () => {
    expect(readViewParams("?by=project&filter=overdue")).toEqual({
      groupBy: "project",
      filter: "overdue",
      range: { kind: "fit" },
      columns: "auto",
      state: "all",
      who: "",
    });
    expect(readViewParams("?from=2026-02-31&to=2026-03-31").range).toEqual({ kind: "fit" });
    expect(readViewParams("?by=bogus&filter=<x>&range=99w&from=nope&to=2026-01-01")).toEqual({
      groupBy: "person",
      filter: "all",
      range: { kind: "fit" },
      columns: "auto",
      state: "all",
      who: "",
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

  it("keeps which tickets show (#573); a filter for action isn't about completed ones", () => {
    expect(readViewParams("?tickets=closed").state).toBe("closed");
    expect(readViewParams("?tickets=open&filter=overdue").state).toBe("open");
    expect(readViewParams("?tickets=closed&filter=overdue").state).toBe("all");
    expect(readViewParams("?tickets=x").state).toBe("all");
    const view = { groupBy: "person", filter: "all" } as const;
    expect(writeViewParams("", { ...view, state: "closed" })).toBe("?tickets=closed");
    expect(writeViewParams("?tickets=open", { ...view, state: "all" })).toBe("");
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

  it("keeps whose roadmap it is (#585), apart from the roster's own who", () => {
    const view = { groupBy: "person", filter: "all", who: "sam" } as const;
    expect(writeViewParams("?who=alex", view)).toBe("?who=alex&only=sam");
    expect(readViewParams("?only=sam").who).toBe("sam");
    expect(readViewParams("?who=alex").who).toBe("");
    expect(writeViewParams("?only=sam", { ...view, who: "" })).not.toContain("only");
  });

  it("goes back in the address on return, unless the address asks for a view (#587)", () => {
    const view = readViewParams("?by=project&only=sam&range=4w");
    const back = viewOnReturn("?group=my-team", view);
    expect(back.view).toEqual(view);
    expect(readViewParams(back.search)).toEqual(view);
    expect(back.search).toContain("group=my-team");
    expect(viewOnReturn("?group=my-team&filter=overdue", view)).toEqual({
      view: readViewParams("?filter=overdue"),
      search: "?group=my-team&filter=overdue",
    });
  });

  it("doesn't take one team's person to another (#588 review)", () => {
    const view = readViewParams("?by=project&only=sam");
    const back = viewOnReturn("?group=other", view, false);
    expect(back.view).toEqual({ ...view, who: "" });
    expect(back.search).toBe("?group=other&by=project");
  });
});
