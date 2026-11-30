import { describe, expect, it } from "vitest";
import { move, nextSprint } from "./Plan.js";

describe("planning helpers", () => {
  it("picks the next sprint to start, else the one running now", () => {
    const m = (title: string, startDate: string, dueDate: string, state = "active") => ({
      title,
      state,
      startDate,
      dueDate,
    });
    const list = [m("S13", "2026-11-30", "2026-12-11"), m("S12", "2026-11-16", "2026-11-27")];
    expect(nextSprint(list, "2026-11-23")?.title).toBe("S13");
    expect(nextSprint(list, "2026-12-01")?.title).toBe("S13");
    expect(nextSprint([m("S12", "2026-11-16", "2026-11-27")], "2026-11-23")?.title).toBe("S12");
  });

  it("moves an item up or down, and not past the ends", () => {
    expect(move(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(move(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });
});
