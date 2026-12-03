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
    const { agoText } = await import("./AppShell.js");
    const now = Date.parse("2026-12-03T10:00:00Z");
    expect(agoText("2026-12-03T09:59:40Z", now)).toBe("just now");
    expect(agoText("2026-12-03T09:58:00Z", now)).toBe("2 min ago");
    expect(agoText("2026-12-03T07:00:00Z", now)).toBe("3 h ago");
    expect(agoText("2026-11-30T10:00:00Z", now)).toBe("3 days ago");
  });
});

describe("sync time from responses", () => {
  it("is noted from bodies that carry it, and reset for another team", async () => {
    const { noteSync, onSync, resetSync } = await import("./sync.js");
    const seen: (string | null)[] = [];
    const stop = onSync((at) => seen.push(at));
    noteSync({ milestones: [], sync: { syncedAt: "2026-12-03T09:58:00Z" } });
    noteSync({ nothing: true });
    noteSync(null);
    noteSync({ sync: { syncedAt: "2026-12-03T09:58:00Z" } }); // same time: no news
    resetSync();
    stop();
    noteSync({ sync: { syncedAt: "2026-12-03T10:05:00Z" } }); // after stopping: not heard
    expect(seen).toEqual([null, "2026-12-03T09:58:00Z", null]);
  });

  it("is kept when another status mounts for the same team, and reset for a new team", async () => {
    const { noteSync, onSync, syncGroup } = await import("./sync.js");
    syncGroup("my-team");
    noteSync({ sync: { syncedAt: "2026-12-03T11:00:00Z" } });
    syncGroup("my-team"); // the phone drawer's status mounting
    const seen: (string | null)[] = [];
    const stop = onSync((at) => seen.push(at));
    syncGroup("other-team");
    stop();
    expect(seen).toEqual(["2026-12-03T11:00:00Z", null]);
  });

  it("ignores a late answer for the team that was switched away from", async () => {
    const { noteSync, onSync, syncGroup } = await import("./sync.js");
    syncGroup("core");
    syncGroup("infra");
    const seen: (string | null)[] = [];
    const stop = onSync((at) => seen.push(at));
    noteSync({ sync: { syncedAt: "2026-12-03T12:00:00Z" } }, "/api/v1/milestones?group=core");
    noteSync({ sync: { syncedAt: "2026-12-03T12:01:00Z" } }, "/api/v1/milestones?group=infra");
    stop();
    expect(seen).toEqual([null, "2026-12-03T12:01:00Z"]);
  });
});
