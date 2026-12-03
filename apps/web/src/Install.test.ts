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

describe("sync status", () => {
  it("says how long ago GitLab was read", async () => {
    const { agoText } = await import("./Shell.js");
    const now = Date.parse("2026-12-03T10:00:00Z");
    expect(agoText("2026-12-03T09:59:40Z", now)).toBe("just now");
    expect(agoText("2026-12-03T09:58:00Z", now)).toBe("2 min ago");
    expect(agoText("2026-12-03T07:00:00Z", now)).toBe("3 h ago");
    expect(agoText("2026-11-30T10:00:00Z", now)).toBe("3 days ago");
  });
});
