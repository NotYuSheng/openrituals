import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

describe("the browser's install offer (#621)", () => {
  it("is kept from when the app opens until it's used or the app is installed", async () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
    vi.resetModules();
    const { installOffer, InstallApp } = await import("./Install.js");
    expect(installOffer()).toBeNull();
    expect(renderToString(<InstallApp />)).toBe("");
    const e = new Event("beforeinstallprompt", { cancelable: true });
    page.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(installOffer()).toBe(e);
    expect(renderToString(<InstallApp />)).toContain("Install the app");
    page.dispatchEvent(new Event("appinstalled"));
    expect(installOffer()).toBeNull();
  });
});
