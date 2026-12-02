import { describe, expect, it } from "vitest";
import { isIosBrowser } from "./Install.js";
import { keyBytes } from "./Reminders.js";

describe("install and push helpers", () => {
  it("spots iPhone Safari that hasn't installed the app", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
    expect(isIosBrowser(iphone, false)).toBe(true);
    expect(isIosBrowser(iphone, true)).toBe(false);
    expect(isIosBrowser("Mozilla/5.0 (Linux; Android 15)", false)).toBe(false);
  });

  it("turns a base64url VAPID key into bytes", () => {
    expect([...keyBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });
});

describe("push key changes", () => {
  it("tells a subscription made with another server key apart", async () => {
    const { sameKey } = await import("./Reminders.js");
    const key = new Uint8Array([1, 2, 3]);
    expect(sameKey(new Uint8Array([1, 2, 3]).buffer, key)).toBe(true);
    expect(sameKey(new Uint8Array([1, 2, 4]).buffer, key)).toBe(false);
    expect(sameKey(null, key)).toBe(false);
  });
});
