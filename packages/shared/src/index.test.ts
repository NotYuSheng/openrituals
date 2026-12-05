import { describe, expect, it } from "vitest";
import { csvCell, HealthSchema, MetaSchema } from "./index.js";

describe("shared schemas", () => {
  it("accepts a valid meta document", () => {
    expect(
      MetaSchema.parse({
        name: "OpenRituals",
        version: "0.0.0",
        gitlabUrl: null,
        signIn: { gitlab: false },
        defaultGroup: null,
      }),
    ).toMatchObject({ name: "OpenRituals", signIn: { scopes: [] } });
  });

  it("rejects an unknown health status", () => {
    expect(HealthSchema.safeParse({ status: "fine", database: "ok" }).success).toBe(false);
  });
});

describe("audit CSV", () => {
  it("quotes cells and never lets a spreadsheet run one as a formula", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(200)).toBe("200");
    expect(csvCell('say "hi", then')).toBe('"say ""hi"", then"');
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell("-1")).toBe(`"'-1"`);
  });
});
