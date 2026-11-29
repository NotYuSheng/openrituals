import { describe, expect, it } from "vitest";
import { syncedAgo } from "./SprintPanel.js";

describe("syncedAgo", () => {
  const now = Date.parse("2026-12-01T09:00:00Z");
  it("reads naturally", () => {
    expect(syncedAgo("2026-12-01T08:59:30Z", now)).toBe("just now");
    expect(syncedAgo("2026-12-01T08:57:00Z", now)).toBe("3 min ago");
    expect(syncedAgo("2026-12-01T07:00:00Z", now)).toBe("2 h ago");
    expect(syncedAgo("2026-11-28T09:00:00Z", now)).toBe("3 days ago");
  });
});
