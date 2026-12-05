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

  it("turns push on only with a mailto: or https: subject", () => {
    const keys = { VAPID_PUBLIC_KEY: "p".repeat(40), VAPID_PRIVATE_KEY: "k".repeat(40) };
    const https = loadConfig({ ...keys, PUBLIC_URL: "https://rituals.example.com" });
    expect(https.vapid?.subject).toBe("https://rituals.example.com");
    const http = loadConfig({ ...keys, PUBLIC_URL: "http://100.64.0.1:8080" });
    expect(http.vapid).toBeNull();
    expect(http.vapidKeysWithoutSubject).toBe(true);
    const mail = loadConfig({ ...keys, PUBLIC_URL: "http://x", VAPID_SUBJECT: "mailto:a@b.c" });
    expect(mail.vapid?.subject).toBe("mailto:a@b.c");
    expect(() => loadConfig({ ...keys, VAPID_SUBJECT: "admin@example.com" })).toThrow();
  });

  it("rejects a short session secret", () => {
    expect(() => loadConfig({ SESSION_SECRET: "too-short" })).toThrow();
  });

  it("runs background jobs in the API unless the worker takes them (#194)", () => {
    expect(loadConfig({}).backgroundJobs).toBe("api");
    expect(loadConfig({ BACKGROUND_JOBS: "worker" }).backgroundJobs).toBe("worker");
    expect(() => loadConfig({ BACKGROUND_JOBS: "elsewhere" })).toThrow();
  });

  it("shows outside pictures unless told not to, on/off or true/false (#212)", () => {
    expect(loadConfig({}).outsideAvatars).toBe(true);
    for (const v of ["off", "OFF", "false", " False "]) {
      expect(loadConfig({ OUTSIDE_AVATARS: v }).outsideAvatars).toBe(false);
    }
    for (const v of ["on", "true", "True"]) {
      expect(loadConfig({ OUTSIDE_AVATARS: v }).outsideAvatars).toBe(true);
    }
    expect(() => loadConfig({ OUTSIDE_AVATARS: "maybe" })).toThrow();
  });
});
