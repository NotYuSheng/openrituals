import type { GitLabEdition } from "@openrituals/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { SessionExpiredError } from "./client.js";
import { type Detected, detectEdition, EditionCache, iterationsAnswer } from "./edition.js";

const now = new Date("2026-12-04T09:00:00Z");
const io = (version: unknown, iterations?: () => Promise<boolean>) => ({
  version: () => (version instanceof Error ? Promise.reject(version) : Promise.resolve(version)),
  iterations: iterations ?? null,
});

/** The edition alone, for the tests that don't look at how widely it holds. */
const detect = async (...a: Parameters<typeof detectEdition>) =>
  (await detectEdition(...a)).edition;

describe("detectEdition", () => {
  it("Community Edition is Free, without trying anything else", async () => {
    const probe = vi.fn();
    const e = await detect(io({ version: "19.6.2", enterprise: false, plan: "free" }, probe), now);
    expect(e).toMatchObject({ plan: "free", source: "community", enterprise: false, note: null });
    expect(Object.values(e.features).some(Boolean)).toBe(false);
    expect(probe).not.toHaveBeenCalled();
    expect(e.detectedAt).toBe(now.toISOString());
  });

  it("very old versions without `enterprise` go by the -ee suffix", async () => {
    expect((await detect(io({ version: "15.0.0" }), now)).source).toBe("community");
    const ee = await detect(io({ version: "15.0.0-ee" }), now);
    expect(ee).toMatchObject({ enterprise: true, plan: "free", source: "assumed" });
  });

  it("Enterprise Edition without a licence reports plan free", async () => {
    const e = await detect(io({ version: "19.6.2-ee", enterprise: true, plan: "free" }), now);
    expect(e).toMatchObject({ plan: "free", source: "plan", enterprise: true });
  });

  it("uses the reported plan, including legacy and trial names", async () => {
    const plan = async (p: string) =>
      (await detect(io({ version: "19.6.2-ee", enterprise: true, plan: p }), now)).plan;
    expect(await plan("premium")).toBe("premium");
    expect(await plan("Ultimate")).toBe("ultimate");
    expect(await plan("silver")).toBe("premium");
    expect(await plan("gold")).toBe("ultimate");
    expect(await plan("ultimate_trial")).toBe("ultimate");
  });

  it("Premium has the Premium features; health status needs Ultimate", async () => {
    const p = await detect(io({ version: "19.6.2-ee", enterprise: true, plan: "premium" }), now);
    expect(p.features).toMatchObject({ iterations: true, epics: true, healthStatus: false });
    const u = await detect(io({ version: "19.6.2-ee", enterprise: true, plan: "ultimate" }), now);
    expect(Object.values(u.features).every(Boolean)).toBe(true);
  });

  it("an unknown plan name falls back to Free and says so", async () => {
    const e = await detect(io({ version: "19.6.2-ee", enterprise: true, plan: "platinum" }), now);
    expect(e).toMatchObject({ plan: "free", source: "assumed" });
    expect(e.note).toContain("platinum");
  });

  it("older Enterprise Edition without a plan tries iterations on the team", async () => {
    const old = { version: "17.0.0-ee", enterprise: true };
    const yes = await detect(
      io(old, async () => true),
      now,
    );
    expect(yes).toMatchObject({ plan: "premium", source: "probe" });
    expect(yes.features.healthStatus).toBe(false);
    expect(
      await detect(
        io(old, async () => false),
        now,
      ),
    ).toMatchObject({
      plan: "free",
      source: "probe",
    });
    // No team chosen: nothing to try on, so Free, with a hint.
    const none = await detect(io(old), now);
    expect(none).toMatchObject({ plan: "free", source: "assumed" });
    expect(none.note).toMatch(/choose a team/);
    // The probe failing: Free.
    const failed = await detect(
      io(old, () => Promise.reject(new Error("timeout"))),
      now,
    );
    expect(failed).toMatchObject({ plan: "free", source: "assumed" });
  });

  it("anything failing or unclear is Free; an expired session is passed on", async () => {
    expect(await detect(io(new Error("down")), now)).toMatchObject({
      plan: "free",
      source: "assumed",
      version: null,
    });
    expect(await detect(io({ unexpected: true }), now)).toMatchObject({ plan: "free" });
    await expect(detect(io(new SessionExpiredError("x")), now)).rejects.toThrow(
      SessionExpiredError,
    );
  });
});

describe("iterationsAnswer", () => {
  it("reads missing fields and permissions as no, and anything else as a failed try", () => {
    expect(iterationsAnswer({ data: { group: { iterations: { nodes: [] } } } })).toBe(true);
    expect(
      iterationsAnswer({
        errors: [{ message: "Field 'iterations' doesn't exist on type 'Group'" }],
      }),
    ).toBe(false);
    expect(
      iterationsAnswer({
        errors: [
          {
            message:
              "The resource that you are attempting to access does not exist or you don't have permission to perform this action",
          },
        ],
      }),
    ).toBe(false);
    expect(() => iterationsAnswer({ errors: [{ message: "Internal server error" }] })).toThrow();
    expect(() => iterationsAnswer({ data: { group: null } })).toThrow(/Group not found/);
  });
});

describe("EditionCache", () => {
  const found = (
    source: GitLabEdition["source"],
    scope: Detected["scope"] = "instance",
    plan: GitLabEdition["plan"] = "free",
  ): Detected => ({
    edition: {
      version: "19.6.2",
      enterprise: false,
      plan,
      source,
      detectedAt: now.toISOString(),
      features: {} as GitLabEdition["features"],
      note: null,
    },
    scope,
  });
  const at = (ms: number) => new Date(now.getTime() + ms);

  it("keeps a result for a day, a fallback for 5 minutes, and runs again at most each minute", async () => {
    const cache = new EditionCache();
    const detect = vi.fn(async () => found("community"));
    await cache.get(undefined, detect, now);
    await cache.get("core", detect, at(23 * 3600_000));
    expect(detect).toHaveBeenCalledTimes(1);
    await cache.get(undefined, detect, at(25 * 3600_000));
    expect(detect).toHaveBeenCalledTimes(2);
    // "Detect again": at most once a minute.
    await cache.get(undefined, detect, at(25 * 3600_000 + 30_000), true);
    expect(detect).toHaveBeenCalledTimes(2);
    await cache.get(undefined, detect, at(25 * 3600_000 + 61_000), true);
    expect(detect).toHaveBeenCalledTimes(3);

    const assumed = new EditionCache();
    const fallback = vi.fn(async () => found("assumed"));
    await assumed.get(undefined, fallback, now);
    await assumed.get(undefined, fallback, at(4 * 60_000));
    expect(fallback).toHaveBeenCalledTimes(1);
    await assumed.get(undefined, fallback, at(6 * 60_000));
    expect(fallback).toHaveBeenCalledTimes(2);
  });

  it("keeps a result found by trying a group for that group only", async () => {
    const cache = new EditionCache();
    // No team yet: the "choose a team" result doesn't stand in for a team's.
    await cache.get(undefined, async () => found("assumed", "group"), now);
    const core = vi.fn(async () => found("probe", "group", "premium"));
    expect((await cache.get("core", core, now)).plan).toBe("premium");
    expect((await cache.get("core", core, at(1000))).plan).toBe("premium");
    expect(core).toHaveBeenCalledTimes(1);
    const app = vi.fn(async () => found("probe", "group"));
    await cache.get("app", app, now);
    expect(app).toHaveBeenCalledTimes(1);
  });

  it("doesn't keep a failed try, which may be one person's access", async () => {
    const cache = new EditionCache();
    const failed = vi.fn(async () => found("assumed", "none"));
    await cache.get("core", failed, now);
    await cache.get("core", failed, at(1000));
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it("shares one detection between parallel requests", async () => {
    const cache = new EditionCache();
    const detect = vi.fn(async () => found("community"));
    await Promise.all([cache.get(undefined, detect, now), cache.get(undefined, detect, now)]);
    expect(detect).toHaveBeenCalledTimes(1);
  });

  it("one person's expired session doesn't fail another's request", async () => {
    const cache = new EditionCache();
    const expired = cache.get(undefined, () => Promise.reject(new SessionExpiredError("x")), now);
    const other = cache.get(undefined, async () => found("community"), now);
    await expect(expired).rejects.toThrow(SessionExpiredError);
    expect((await other).source).toBe("community");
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
