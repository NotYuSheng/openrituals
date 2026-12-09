import { describe, expect, it } from "vitest";
import { unseenEntries, WHATS_NEW, type WhatsNewEntry } from "./whats-new.js";

const e = (id: string, date: string): WhatsNewEntry => ({
  id,
  date,
  title: id,
  text: "",
  area: "",
});
const list = [e("c", "2026-12-09"), e("b", "2026-11-30"), e("a", "2026-10-01")];

describe("What's new (#511)", () => {
  it("shows someone new only the last 14 days", () => {
    expect([...unseenEntries(list, null, "2026-12-10")]).toEqual(["c", "b"]);
  });
  it("shows only what's newer than the last seen, by date if that one is gone", () => {
    expect([...unseenEntries(list, { id: "b", date: "2026-11-30" }, "2026-12-10")]).toEqual(["c"]);
    expect([...unseenEntries(list, { id: "c", date: "2026-12-09" }, "2026-12-10")]).toEqual([]);
    expect([...unseenEntries(list, { id: "gone", date: "2026-11-01" }, "2026-12-10")]).toEqual([
      "c",
      "b",
    ]);
  });
  it("has unique ids, newest first", () => {
    expect(new Set(WHATS_NEW.map((x) => x.id)).size).toBe(WHATS_NEW.length);
    const dates = WHATS_NEW.map((x) => x.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});
