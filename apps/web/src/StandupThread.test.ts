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
  replyTo: null,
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

describe("seen, and when (#193)", () => {
  it("says the time on the update's day, and the day too otherwise", async () => {
    const { seenWhen } = await import("./StandupThread.js");
    const at = (iso: string) => {
      const d = new Date(iso);
      return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    };
    const local = (iso: string) => {
      const d = new Date(iso);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const iso = "2026-12-07T06:40:00Z";
    expect(seenWhen(iso, local(iso))).toBe(`at ${at(iso)}`);
    expect(seenWhen(iso, "2026-01-01")).toMatch(new RegExp(`^on .+ at ${at(iso)}$`));
  });
});

describe("seen, in the team's time zone (#193)", () => {
  it("judges the day where the team is, so every viewer reads the same", async () => {
    const { seenWhen } = await import("./StandupThread.js");
    // 23:30 UTC on the 7th is the 8th in Singapore.
    const at = "2026-12-07T23:30:00Z";
    expect(seenWhen(at, "2026-12-07", "UTC")).toMatch(/^at /);
    expect(seenWhen(at, "2026-12-07", "Asia/Singapore")).toMatch(/^on /);
  });
});

describe("a reply's quote (#206)", () => {
  it("is the first line with something in it, plain and short", async () => {
    const { quoteLine } = await import("./StandupThread.js");
    expect(quoteLine("\n> **Which** parser?\nThe second line")).toBe("Which parser?");
    expect(quoteLine("x".repeat(200), 10)).toBe(`${"x".repeat(9)}…`);
    // A code fence isn't the first line; underscores inside words stay; emoji aren't cut.
    expect(quoteLine("```\nnpm test\n```")).toBe("npm test");
    expect(quoteLine("Check _user_id_ please")).toBe("Check user_id please");
    expect(quoteLine("🎉🎉🎉", 3)).toBe("🎉🎉🎉");
    expect(quoteLine("🎉🎉🎉🎉", 3)).toBe("🎉🎉…");
  });
});
