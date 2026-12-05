import type { StandupResponse } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { threadItems } from "./StandupThread.js";

const r = (id: string, kind: StandupResponse["kind"], at: string): StandupResponse => ({
  id,
  owner: 3,
  date: "2026-11-24",
  author: 1,
  kind,
  text: kind === "reply" ? "ok" : kind === "reaction" ? "👍" : "",
  on: null,
  editedAt: null,
  createdAt: `2026-11-24T${at}:00Z`,
});

describe("the thread (#178)", () => {
  it("is replies and offers of help, in the order they came", () => {
    const items = threadItems([
      r("b", "reply", "10:05"),
      r("s", "seen", "10:01"),
      r("a", "help", "10:02"),
      r("x", "reaction", "10:03"),
      r("c", "reply", "10:10"),
    ]);
    expect(items.map((i) => i.id)).toEqual(["a", "b", "c"]);
  });
});
