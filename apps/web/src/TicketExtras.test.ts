import { describe, expect, it } from "vitest";
import { labelScope, mergeLabels } from "./TicketExtras.js";

describe("a draft's labels with those picked (#470)", () => {
  it("keeps what's picked, and a drafted one takes its scoped set's place", () => {
    expect(mergeLabels(["bug", "type::feature"], ["type::bug", "docs"])).toEqual([
      "bug",
      "type::bug",
      "docs",
    ]);
    expect(mergeLabels(["bug"], [])).toEqual(["bug"]);
  });
  it("tells nested scopes apart", () => {
    expect(labelScope("workflow::stage::dev")).toBe("workflow::stage");
    expect(labelScope("workflow::blocked")).toBe("workflow");
    expect(labelScope("bug")).toBeNull();
  });
});
