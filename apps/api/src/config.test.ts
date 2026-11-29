import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("config", () => {
  it("turns sign-in on only when everything it needs is set", () => {
    const base = {
      GITLAB_URL: "http://gitlab:8929/",
      GITLAB_CLIENT_ID: "id",
      GITLAB_CLIENT_SECRET: "secret",
      SESSION_SECRET: "x".repeat(32),
    };
    expect(loadConfig(base).oauthReady).toBe(true);
    expect(loadConfig({ ...base, SESSION_SECRET: "" }).oauthReady).toBe(false);
    expect(loadConfig({ ...base, GITLAB_CLIENT_ID: "" }).oauthReady).toBe(false);
  });

  it("trims trailing slashes and defaults the browser GitLab URL to the server one", () => {
    const c = loadConfig({
      GITLAB_URL: "https://gitlab.example.com/",
      PUBLIC_URL: "https://rituals.example.com/",
    });
    expect(c.gitlab.url).toBe("https://gitlab.example.com");
    expect(c.gitlab.publicUrl).toBe("https://gitlab.example.com");
    expect(c.publicUrl).toBe("https://rituals.example.com");
  });

  it("uses secure cookies on https unless told otherwise", () => {
    expect(loadConfig({ PUBLIC_URL: "https://rituals.example.com" }).cookieSecure).toBe(true);
    expect(loadConfig({ PUBLIC_URL: "http://127.0.0.1:8080" }).cookieSecure).toBe(false);
    expect(
      loadConfig({ PUBLIC_URL: "https://x.example", COOKIE_SECURE: "false" }).cookieSecure,
    ).toBe(false);
  });

  it("rejects a short session secret", () => {
    expect(() => loadConfig({ SESSION_SECRET: "too-short" })).toThrow();
  });
});
