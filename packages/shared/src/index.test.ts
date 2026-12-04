import { describe, expect, it } from "vitest";
import { HealthSchema, MetaSchema } from "./index.js";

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
