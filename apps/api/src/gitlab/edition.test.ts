import type { GitLabEdition } from "@openrituals/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { SessionExpiredError } from "./client.js";
import { detectEdition, EditionCache } from "./edition.js";

const now = new Date("2026-12-04T09:00:00Z");
const io = (version: unknown, iterations?: () => Promise<boolean>) => ({
  version: () => (version instanceof Error ? Promise.reject(version) : Promise.resolve(version)),
  iterations: iterations ?? null,
});

describe("detectEdition", () => {
  it("Community Edition is Free, without trying anything else", async () => {
    const probe = vi.fn();
    const e = await detectEdition(
      io({ version: "19.6.2", enterprise: false, plan: "free" }, probe),
      now,
    );
    expect(e).toMatchObject({ plan: "free", source: "community", enterprise: false, note: null });
    expect(Object.values(e.features).some(Boolean)).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect(e.detectedAt).toBe(now.toISOString());
  });

  it("very old versions without `enterprise` go by the -ee suffix", async () => {
    expect((await detectEdition(io({ version: "15.0.0" }), now)).source).toBe("community");
    const ee = await detectEdition(io({ version: "15.0.0-ee" }), now);
    expect(ee).toMatchObject({ enterprise: true, plan: "free", source: "assumed" });
  });

  it("Enterprise Edition without a licence reports plan free", async () => {
    const e = await detectEdition(
      io({ version: "19.6.2-ee", enterprise: true, plan: "free" }),
      now,
    );
    expect(e).toMatchObject({ plan: "free", source: "plan", enterprise: true });
  });

  it("uses the reported plan, including legacy and trial names", async () => {
    const plan = async (p: string) =>
      (await detectEdition(io({ version: "19.6.2-ee", enterprise: true, plan: p }), now)).plan;
    expect(await plan("premium")).toBe("premium");
    expect(await plan("Ultimate")).toBe("ultimate");
    expect(await plan("silver")).toBe("premium");
    expect(await plan("gold")).toBe("ultimate");
    expect(await plan("ultimate_trial")).toBe("ultimate");
  });

  it("Premium has the Premium features; health status needs Ultimate", async () => {
    const p = await detectEdition(
      io({ version: "19.6.2-ee", enterprise: true, plan: "premium" }),
      now,
    );
    expect(p.features).toMatchObject({ iterations: true, epics: true, healthStatus: false });
    const u = await detectEdition(
      io({ version: "19.6.2-ee", enterprise: true, plan: "ultimate" }),
      now,
    );
    expect(Object.values(u.features).every(Boolean)).toBe(true);
  });

  it("an unknown plan name falls back to Free and says so", async () => {
    const e = await detectEdition(
      io({ version: "19.6.2-ee", enterprise: true, plan: "platinum" }),
      now,
    );
    expect(e).toMatchObject({ plan: "free", source: "assumed" });
    expect(e.note).toContain("platinum");
  });

  it("older Enterprise Edition without a plan tries iterations on the team", async () => {
    const old = { version: "17.0.0-ee", enterprise: true };
    const yes = await detectEdition(
      io(old, async () => true),
      now,
    );
    expect(yes).toMatchObject({ plan: "premium", source: "probe" });
    expect(yes.features.healthStatus).toBe(false);
    expect(
      await detectEdition(
        io(old, async () => false),
        now,
      ),
    ).toMatchObject({
      plan: "free",
      source: "probe",
    });
    // No team chosen: nothing to try on, so Free, with a hint.
    const none = await detectEdition(io(old), now);
    expect(none).toMatchObject({ plan: "free", source: "assumed" });
    expect(none.note).toMatch(/choose a team/);
    // The probe failing: Free.
    const failed = await detectEdition(
      io(old, () => Promise.reject(new Error("timeout"))),
      now,
    );
    expect(failed).toMatchObject({ plan: "free", source: "assumed" });
  });

  it("anything failing or unclear is Free; an expired session is passed on", async () => {
    expect(await detectEdition(io(new Error("down")), now)).toMatchObject({
      plan: "free",
      source: "assumed",
      version: null,
    });
    expect(await detectEdition(io({ unexpected: true }), now)).toMatchObject({ plan: "free" });
    await expect(detectEdition(io(new SessionExpiredError("x")), now)).rejects.toThrow(
      SessionExpiredError,
    );
  });
});

describe("EditionCache", () => {
  const found = (source: GitLabEdition["source"]): GitLabEdition => ({
    version: "19.6.2",
    enterprise: false,
    plan: "free",
    source,
    detectedAt: now.toISOString(),
    features: {} as GitLabEdition["features"],
    note: null,
  });
  const at = (ms: number) => new Date(now.getTime() + ms);

  it("keeps a result for a day, a fallback for 5 minutes, and runs again at most each minute", async () => {
    const cache = new EditionCache();
    const detect = vi.fn(async () => found("community"));
    await cache.get(detect, now);
    await cache.get(detect, at(23 * 3600_000));
    expect(detect).toHaveBeenCalledTimes(1);
    await cache.get(detect, at(25 * 3600_000));
    expect(detect).toHaveBeenCalledTimes(2);
    // "Detect again": at most once a minute.
    await cache.get(detect, at(25 * 3600_000 + 30_000), true);
    expect(detect).toHaveBeenCalledTimes(2);
    await cache.get(detect, at(25 * 3600_000 + 61_000), true);
    expect(detect).toHaveBeenCalledTimes(3);

    const assumed = new EditionCache();
    const fallback = vi.fn(async () => found("assumed"));
    await assumed.get(fallback, now);
    await assumed.get(fallback, at(4 * 60_000));
    expect(fallback).toHaveBeenCalledTimes(1);
    await assumed.get(fallback, at(6 * 60_000));
    expect(fallback).toHaveBeenCalledTimes(2);
  });

  it("shares one detection between parallel requests", async () => {
    const cache = new EditionCache();
    const detect = vi.fn(async () => found("community"));
    await Promise.all([cache.get(detect, now), cache.get(detect, now)]);
    expect(detect).toHaveBeenCalledTimes(1);
  });
});

describe("edition routes", () => {
  it("need a session", async () => {
    const app = createApp({ version: "0.0.0", gitlabUrl: null });
    expect((await app.request("/api/v1/gitlab/edition")).status).toBe(401);
    expect((await app.request("/api/v1/gitlab/edition/detect", { method: "POST" })).status).toBe(
      401,
    );
  });
});
