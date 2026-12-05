import { describe, expect, it } from "vitest";
import { isOneEmoji, ONE_EMOJI_FALLBACK } from "./rag.js";

describe("one emoji (#172)", () => {
  const ones = ["👍", "❤️", "👍🏽", "🧑‍💻", "👨‍👩‍👧", "🇸🇬", "1️⃣"];
  const notOnes = ["", "ok", "👍👍", "👍 ", "；", "a👍"];

  it("accepts one emoji and nothing else", () => {
    for (const e of ones) expect(isOneEmoji(e), e).toBe(true);
    for (const e of notOnes) expect(isOneEmoji(e), e).toBe(false);
  });

  it("has a fallback for engines without the v flag that agrees on these", () => {
    for (const e of ones) expect(ONE_EMOJI_FALLBACK.test(e), e).toBe(true);
    for (const e of notOnes) expect(ONE_EMOJI_FALLBACK.test(e), e).toBe(false);
  });
});
