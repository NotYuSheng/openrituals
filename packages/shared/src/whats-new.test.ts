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
  it("shows someone new only the 14 days before the newest entry, however late", () => {
    expect([...unseenEntries(list, new Set())]).toEqual(["c", "b"]);
  });
  it("shows what isn't seen, wherever it sits in the list (#512 review)", () => {
    expect([...unseenEntries(list, new Set(["c"]))]).toEqual(["b", "a"]);
    expect([...unseenEntries(list, new Set(["c", "b", "a"]))]).toEqual([]);
  });
  it("has unique ids, newest first", () => {
    expect(new Set(WHATS_NEW.map((x) => x.id)).size).toBe(WHATS_NEW.length);
    const dates = WHATS_NEW.map((x) => x.date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});
