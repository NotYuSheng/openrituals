import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CATCH_UP_MS, subscribeCatchUp } from "./sync.js";

describe("catching up with GitLab (#486)", () => {
  let visible = "visible";
  const handlers = new Set<() => void>();
  beforeEach(() => {
    visible = "visible";
    vi.useFakeTimers();
    vi.stubGlobal("document", {
      get visibilityState() {
        return visible;
      },
      addEventListener: (_: string, h: () => void) => handlers.add(h),
      removeEventListener: (_: string, h: () => void) => handlers.delete(h),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    handlers.clear();
  });
  const show = (state: string) => {
    visible = state;
    for (const h of handlers) h();
  };

  it("reads again every few minutes while in view, not while hidden", () => {
    const read = vi.fn();
    const stop = subscribeCatchUp(read);
    expect(read).not.toHaveBeenCalled(); // not on mount: the page has just read
    show("hidden");
    show("visible"); // back at once after opening it: it has just read
    expect(read).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CATCH_UP_MS);
    expect(read).toHaveBeenCalledTimes(1);
    show("hidden");
    vi.advanceTimersByTime(CATCH_UP_MS * 2);
    expect(read).toHaveBeenCalledTimes(1);
    stop();
  });

  it("reads when you come back to the tab, unless it just did", () => {
    const read = vi.fn();
    const stop = subscribeCatchUp(read);
    vi.advanceTimersByTime(CATCH_UP_MS);
    expect(read).toHaveBeenCalledTimes(1);
    show("hidden");
    vi.advanceTimersByTime(10_000);
    show("visible"); // back within a minute: nothing new yet
    expect(read).toHaveBeenCalledTimes(1);
    show("hidden");
    vi.advanceTimersByTime(60_000);
    show("visible");
    expect(read).toHaveBeenCalledTimes(2);
    stop();
    // Nobody listening: the timer and the listener are gone.
    expect(handlers.size).toBe(0);
    vi.advanceTimersByTime(CATCH_UP_MS);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
