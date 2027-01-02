import { LEGACY_TIME_OFF_TYPES } from "@openrituals/shared";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgAuditStore } from "../audit.js";
import { Sealer } from "../auth/crypto.js";
import { PgSessionStore } from "../auth/sessions.js";
import { PgTokenStore } from "../auth/tokens.js";
import { runExclusive } from "../jobs.js";
import { PgGitLabCache } from "../sprints/cache.js";
import { PgDraftStore } from "../team/drafts.js";
import { PgRetroBus } from "../team/retro-bus.js";
import { PgRetroStore } from "../team/retro-store.js";
import { MissingReplyError, PgAvailabilityStore, TypesInUseError } from "../team/store.js";
import { migrate } from "./migrate.js";

/** Runs against a real Postgres when TEST_DATABASE_URL is set (CI sets it). */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Postgres", () => {
  const schema = `t_${Date.now()}`;
  // Every pooled connection gets the search path; a `set` would reach only one of them.
  const sql = postgres(url ?? "", {
    max: 2,
    onnotice: () => {},
    connection: { search_path: schema },
  });

  beforeAll(async () => {
    await sql.unsafe(`create schema ${schema}`);
  });
  afterAll(async () => {
    await sql.unsafe(`drop schema ${schema} cascade`);
    await sql.end();
  });

  it("applies migrations once", async () => {
    expect(await migrate(sql)).toContain("0001_sessions.sql");
    expect(await migrate(sql)).toEqual([]);
  });

  it("stores sessions with tokens encrypted at rest", async () => {
    const store = new PgSessionStore(sql, new Sealer("pg-test-secret-that-is-long-enough-1"));
    const expiresAt = new Date(Date.now() + 86_400_000);
    await store.create({
      idHash: "abc",
      gitlabUserId: 3,
      username: "sam",
      name: "Sam",
      avatarUrl: null,
      accessToken: "plain-access",
      refreshToken: "plain-refresh",
      accessExpiresAt: null,
      scopes: "read_api",
      expiresAt,
      lastSeenAt: new Date(),
    });

    const [raw] =
      await sql`select access_token_enc, refresh_token_enc from sessions where id_hash = 'abc'`;
    expect(JSON.stringify(raw)).not.toContain("plain-");

    const got = await store.get("abc");
    expect(got).toMatchObject({
      username: "sam",
      accessToken: "plain-access",
      refreshToken: "plain-refresh",
    });

    await store.updateTokens("abc", {
      accessToken: "new",
      refreshToken: null,
      accessExpiresAt: null,
    });
    expect((await store.get("abc"))?.accessToken).toBe("new");

    expect(await store.get("abc", new Date(expiresAt.getTime() + 1))).toBeNull();
    expect(await store.deleteExpired(new Date(expiresAt.getTime() + 1))).toBe(1);
  });

  it("treats tokens sealed with another secret as no session", async () => {
    const a = new PgSessionStore(sql, new Sealer("secret-a-that-is-long-enough-12345678"));
    const b = new PgSessionStore(sql, new Sealer("secret-b-that-is-long-enough-12345678"));
    await a.create({
      idHash: "rotated",
      gitlabUserId: 2,
      username: "alex",
      name: "Alex",
      avatarUrl: null,
      accessToken: "t",
      refreshToken: null,
      accessExpiresAt: null,
      scopes: "read_api",
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    });
    expect(await b.get("rotated")).toBeNull();
  });

  it("ends the session when only the refresh token can't be decrypted", async () => {
    const store = new PgSessionStore(sql, new Sealer("secret-c-that-is-long-enough-12345678"));
    await store.create({
      idHash: "corrupt",
      gitlabUserId: 2,
      username: "alex",
      name: "Alex",
      avatarUrl: null,
      accessToken: "t",
      refreshToken: "r",
      accessExpiresAt: null,
      scopes: "read_api",
      expiresAt: new Date(Date.now() + 60_000),
      lastSeenAt: new Date(),
    });
    await sql`update sessions set refresh_token_enc = 'v1.bad.bad.bad' where id_hash = 'corrupt'`;
    expect(await store.get("corrupt")).toBeNull();
  });

  it("caches GitLab data per person, finds stale recent views, and drops cleanly", async () => {
    const cache = new PgGitLabCache(sql);
    const t0 = new Date("2026-12-01T09:00:00Z");
    await cache.put(3, "k1", { items: [1, 2] }, t0);
    await cache.put(2, "k1", { items: [1] }, t0);
    expect(await cache.get(3, "k1")).toEqual({ payload: { items: [1, 2] }, fetchedAt: t0 });
    await cache.put(3, "k1", { items: [3] }, new Date("2026-12-01T09:05:00Z"));
    expect((await cache.get<{ items: number[] }>(3, "k1"))?.payload.items).toEqual([3]);

    await cache.markViewed(3, "k1", new Date("2026-12-01T08:00:00Z"));
    await cache.markViewed(2, "k1", new Date("2026-12-01T10:00:00Z"));
    const recent = await cache.recentlyViewed(
      new Date("2026-12-01T09:30:00Z"),
      new Date("2026-12-01T09:10:00Z"),
    );
    expect(recent).toEqual([{ gitlabUserId: 2, key: "k1" }]);

    expect(await cache.drop(3)).toBe(1);
    expect(await cache.get(3, "k1")).toBeNull();
    expect(await cache.drop()).toBe(1);
  });

  it("finds a person's most recently used live session", async () => {
    const store = new PgSessionStore(sql, new Sealer("secret-d-that-is-long-enough-12345678"));
    const base = {
      gitlabUserId: 9,
      username: "jordan",
      name: "Jordan",
      avatarUrl: null,
      accessToken: "t",
      refreshToken: null,
      accessExpiresAt: null,
      scopes: "read_api",
      expiresAt: new Date(Date.now() + 60_000),
    };
    await store.create({ ...base, idHash: "old", lastSeenAt: new Date(Date.now() - 60_000) });
    await store.create({ ...base, idHash: "new", lastSeenAt: new Date() });
    expect((await store.latestForUser(9))?.idHash).toBe("new");
    expect(await store.latestForUser(12345)).toBeNull();
  });

  it("stores working patterns and time off", async () => {
    const store = new PgAvailabilityStore(sql);
    // An organisation from before #95: it has the old fixed kinds.
    await store.replaceTimeOffTypes("my-team", LEGACY_TIME_OFF_TYPES, {});
    await store.replaceTimeOffTypes("elsewhere", LEGACY_TIME_OFF_TYPES, {});
    expect((await store.patterns("my-team", [2, 3])).size).toBe(0);
    await store.setPattern("my-team", 3, [1, 1, 1, 1, 0.5, 0, 0], 3);
    await store.setPattern("my-team", 3, [1, 1, 1, 0.5, 0, 0, 0], 4);
    await store.setPattern("elsewhere", 3, [0, 0, 0, 0, 0, 0, 0], 66);
    expect(await store.patterns("my-team", [2, 3])).toEqual(
      new Map([[3, [1, 1, 1, 0.5, 0, 0, 0]]]),
    );
    // From a date (#315): earlier days keep theirs; a later write in one transaction.
    await store.setPattern("my-team", 3, [0, 0, 0, 0, 0, 0, 0], 4, "2026-12-08");
    expect((await store.patternChanges("my-team", [3])).get(3)).toEqual([
      { from: null, days: [1, 1, 1, 0.5, 0, 0, 0] },
      { from: "2026-12-08", days: [0, 0, 0, 0, 0, 0, 0] },
    ]);
    expect((await store.patterns("my-team", [3], "2026-12-07")).get(3)).toEqual([
      1, 1, 1, 0.5, 0, 0, 0,
    ]);
    expect((await store.patterns("my-team", [3], "2026-12-08")).get(3)).toEqual([
      0, 0, 0, 0, 0, 0, 0,
    ]);
    // More saves at once than the pool has connections: each reads on its own transaction.
    await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        store.setPattern("my-team", 100 + (i % 6), [1, 1, 0, 0, 0, 0, 0], 4, "2026-12-08"),
      ),
    );
    expect((await store.patternChanges("my-team", [100])).get(100)).toEqual([
      { from: null, days: [1, 1, 0, 0, 0, 0, 0] },
    ]);
    // Without a date: from the start, the only one again.
    await store.setPattern("my-team", 3, [1, 1, 1, 0.5, 0, 0, 0], 4);
    expect((await store.patternChanges("my-team", [3])).get(3)).toEqual([
      { from: null, days: [1, 1, 1, 0.5, 0, 0, 0] },
    ]);

    const base = {
      gitlabUserId: 3,
      kind: "exam" as const,
      portion: "am" as const,
      reachable: true,
      note: "Paper 2",
      createdBy: 4,
    };
    const a = await store.createTimeOff("my-team", {
      ...base,
      startDate: "2026-11-30",
      endDate: "2026-12-01",
    });
    await store.createTimeOff("my-team", {
      ...base,
      gitlabUserId: 2,
      startDate: "2026-12-10",
      endDate: "2026-12-10",
    });
    expect(a).toMatchObject({ startDate: "2026-11-30", endDate: "2026-12-01", createdBy: 4 });

    // Overlap is inclusive at both ends.
    expect(await store.timeOff("my-team", [2, 3], "2026-12-01", "2026-12-09")).toHaveLength(1);
    expect(await store.timeOff("my-team", [2, 3], "2026-12-02", "2026-12-09")).toHaveLength(0);
    expect(await store.timeOff("my-team", [3], "2026-11-01", "2026-12-31")).toHaveLength(1);
    expect(await store.timeOff("my-team", [], "2026-11-01", "2026-12-31")).toEqual([]);
    // Another scope sees nothing and can't touch the entry.
    expect(await store.timeOff("elsewhere", [3], "2026-11-01", "2026-12-31")).toEqual([]);
    expect(await store.getTimeOff("elsewhere", a.id)).toBeNull();
    expect(await store.deleteTimeOff("elsewhere", a.id)).toBe(false);

    const changed = await store.updateTimeOff("my-team", a.id, {
      ...base,
      kind: "leave",
      startDate: "2026-11-30",
      endDate: "2026-11-30",
    });
    expect(changed).toMatchObject({ kind: "leave", endDate: "2026-11-30", createdBy: 4 });
    expect(await store.getTimeOff("my-team", "not-a-uuid")).toBeNull();
    expect(await store.deleteTimeOff("my-team", a.id)).toBe(true);
    expect(await store.getTimeOff("my-team", a.id)).toBeNull();
    expect(
      await store.updateTimeOff("my-team", a.id, {
        ...base,
        startDate: "2026-11-30",
        endDate: "2026-11-30",
      }),
    ).toBeNull();

    // The database itself refuses a reversed range.
    await expect(
      store.createTimeOff("my-team", { ...base, startDate: "2026-12-02", endDate: "2026-12-01" }),
    ).rejects.toThrow();
  });

  it("stores holiday calendars per group, and replaces or removes them whole", async () => {
    const store = new PgAvailabilityStore(sql);
    const c = await store.createCalendar(
      { groupId: 5, groupPath: "my-team", name: "Public holidays", url: null, importedBy: 4 },
      [
        { date: "2026-12-25", name: "Winter Day" },
        { date: "2027-01-01", name: "New Year's Day" },
      ],
    );
    expect(c).toMatchObject({
      group: "my-team",
      holidays: 2,
      firstDate: "2026-12-25",
      lastDate: "2027-01-01",
      importedBy: 4,
    });
    await store.createCalendar(
      {
        groupId: 66,
        groupPath: "elsewhere",
        name: "Other",
        url: "https://example.com/a.ics",
        importedBy: 66,
      },
      [{ date: "2026-12-24", name: "Elsewhere Day" }],
    );
    const own = { id: 5, path: "my-team" };
    expect(
      await store.holidays(["my-team", "my-team/core"], own, "2026-12-01", "2026-12-31"),
    ).toEqual([{ date: "2026-12-25", name: "Winter Day", off: "all", calendarId: c.id }]);
    expect(await store.calendars(["my-team"], own)).toHaveLength(1);
    expect(await store.calendars([], own)).toEqual([]);
    // A different group at the same path (after a rename) doesn't see it...
    const squatter = { id: 99, path: "my-team" };
    expect(await store.calendars(["my-team"], squatter)).toEqual([]);
    expect(await store.holidays(["my-team"], squatter, "2026-01-01", "2030-01-01")).toEqual([]);
    // ...and the renamed group takes it along once opened.
    const renamed = { id: 5, path: "my-team-renamed" };
    await store.relinkCalendars(renamed);
    expect(await store.calendars(["my-team-renamed"], renamed)).toHaveLength(1);
    await store.relinkCalendars(own);

    // A thousand-plus holidays go in chunks.
    const many = Array.from({ length: 1500 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
      name: "Day",
    }));
    const replaced = await store.replaceHolidays(c.id, many, 2);
    expect(replaced).toMatchObject({ holidays: 1500, importedBy: 2, firstDate: "2026-01-01" });
    expect(await store.replaceHolidays("not-a-uuid", [], 2)).toBeNull();
    // Added by hand (#599), in a calendar of their own; one a date, whole or half.
    const hand = { groupId: 91, groupPath: "by-hand" };
    const mine = () =>
      store.holidays(["by-hand"], { id: 91, path: "by-hand" }, "2026-12-01", "2027-01-31");
    await Promise.all([
      store.setHoliday(hand, "2026-12-24", { name: "Eve", off: "pm" }, 4),
      store.setHoliday(hand, "2026-12-31", { name: "Year's end", off: "all" }, 4),
    ]);
    await store.setHoliday(hand, "2026-12-31", { name: "Year's end", off: "pm" }, 4);
    expect((await mine()).map((h) => [h.date, h.off])).toEqual([
      ["2026-12-24", "pm"],
      ["2026-12-31", "pm"],
    ]);
    const [cal] = await store.calendars(["by-hand"], { id: 91, path: "by-hand" });
    expect(cal).toMatchObject({ byHand: true, holidays: 2 });
    expect(await store.calendarDays(cal?.id as string)).toHaveLength(2);
    await store.setHoliday(hand, "2026-12-24", null, 4);
    await store.setHoliday(hand, "2026-12-31", null, 4);
    expect(await store.calendars(["by-hand"], { id: 91, path: "by-hand" })).toEqual([]);

    expect(await store.deleteCalendar(c.id)).toBe(true);
    expect(await store.getCalendar(c.id)).toBeNull();
    expect(await store.holidays(["my-team"], own, "2026-01-01", "2030-01-01")).toEqual([]);
    expect(await store.replaceHolidays(c.id, many, 2)).toBeNull();
  });

  it("names scopes by GitLab ID, merging a subgroup's once its organisation is known (#55)", async () => {
    const store = new PgAvailabilityStore(sql);
    const entry = (createdBy: number) => ({
      gitlabUserId: 3,
      kind: "leave" as const,
      startDate: "2027-03-01",
      endDate: "2027-03-01",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy,
    });
    const range = ["2027-01-01", "2027-12-31"] as const;
    // Data stored by path before #55 is adopted by its top-level group.
    await store.createTimeOff("legacy:acme", entry(1));
    const top = await store.resolveScope({ groupId: 500, topGroupId: 500, topPath: "acme" });
    expect(top).toBe("top:500");
    expect(await store.timeOff(top, [3], ...range)).toHaveLength(1);
    // A subgroup member who can't see acme gets the subgroup's own scope.
    const sub = await store.resolveScope({ groupId: 510, topGroupId: null, topPath: "acme" });
    expect(sub).toBe("group:510");
    await store.createTimeOff(sub, entry(2));
    await store.setPattern(sub, 3, [1, 1, 1, 0, 0, 0, 0], 2);
    // Person 4 has a dated history in acme, then a newer pattern in the subgroup (#315).
    await store.setPattern(top, 4, [1, 1, 1, 1, 1, 0, 0], 2);
    await store.setPattern(top, 4, [0, 0, 0, 0, 0, 0, 0], 2, "2026-12-08");
    await store.setPattern(sub, 4, [1, 1, 1, 0, 0, 0, 0], 2);
    // Someone who can see acme opens the subgroup: merged, and shared from then on.
    expect(await store.resolveScope({ groupId: 510, topGroupId: 500, topPath: "acme" })).toBe(top);
    expect(await store.timeOff(top, [3], ...range)).toHaveLength(2);
    expect(await store.patterns(top, [3])).toEqual(new Map([[3, [1, 1, 1, 0, 0, 0, 0]]]));
    // The newer set wins whole: not acme's 8 Dec change on top of the subgroup's.
    expect((await store.patternChanges(top, [4])).get(4)).toEqual([
      { from: null, days: [1, 1, 1, 0, 0, 0, 0] },
    ]);
    expect(await store.resolveScope({ groupId: 510, topGroupId: null, topPath: "acme" })).toBe(top);
    // A new group at the old path (another ID) starts empty: nothing is keyed by path.
    const squat = await store.resolveScope({ groupId: 999, topGroupId: 999, topPath: "acme" });
    expect(await store.timeOff(squat, [3], ...range)).toEqual([]);
  });

  it("stores time-off types per scope, moving time off and merging scopes (#95)", async () => {
    const store = new PgAvailabilityStore(sql);
    const scope = "top:700";
    // A scope seen for the first time starts with the defaults.
    const first = await store.timeOffTypes(scope);
    expect(first.map((x) => x.id)).toEqual(["leave", "sick", "training", "other"]);

    const entry = (kind: string) => ({
      gitlabUserId: 3,
      kind,
      startDate: "2026-11-02",
      endDate: "2026-11-02",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy: 3,
    });
    await store.createTimeOff(scope, entry("sick"));
    const keep = first.filter((x) => x.id !== "sick");
    await expect(store.replaceTimeOffTypes(scope, keep, {})).rejects.toBeInstanceOf(
      TypesInUseError,
    );
    expect(await store.timeOffTypes(scope)).toHaveLength(4); // nothing changed

    // Removing with a target moves the time off; swapping two names never trips the index.
    const swapped = keep.map((x) =>
      x.id === "leave" ? { ...x, name: "Other" } : x.id === "other" ? { ...x, name: "Leave" } : x,
    );
    const saved = await store.replaceTimeOffTypes(scope, swapped, { sick: "leave" });
    expect(saved.map((x) => [x.id, x.name])).toEqual([
      ["leave", "Other"],
      ["training", "Training"],
      ["other", "Leave"],
    ]);
    const all = await store.timeOff(scope, [3], "2026-11-01", "2026-11-30");
    expect(all.map((x) => x.kind)).toEqual(["leave"]);

    // A subgroup's own types join the organisation's; one with a name already there is
    // folded into that type, and its time off follows.
    await store.resolveScope({ groupId: 710, topGroupId: null, topPath: "orgx" });
    const sub = "group:710";
    await store.replaceTimeOffTypes(
      sub,
      [
        { id: "pto", name: "leave", mark: "P", colour: "grey", pattern: "solid" },
        { id: "conf", name: "Conference", mark: "C", colour: "teal", pattern: "solid" },
      ],
      { leave: "pto", sick: "pto", training: "pto", other: "pto" },
    );
    // A clashing id under another name: it's renamed on merge, and keeps its own name.
    await store.replaceTimeOffTypes(
      sub,
      [
        { id: "pto", name: "leave", mark: "P", colour: "grey", pattern: "solid" },
        { id: "conf", name: "Conference", mark: "C", colour: "teal", pattern: "solid" },
        { id: "training", name: "Offsite", mark: "T", colour: "green", pattern: "solid" },
      ],
      {},
    );
    await store.createTimeOff(sub, entry("pto"));
    await store.createTimeOff(sub, entry("conf"));
    await store.createTimeOff(sub, entry("training"));
    await store.resolveScope({ groupId: 710, topGroupId: 700, topPath: "orgx" });
    const merged = await store.timeOffTypes(scope);
    expect(merged.map((x) => [x.id, x.name])).toEqual([
      ["leave", "Other"],
      ["training", "Training"],
      ["other", "Leave"],
      ["conf", "Conference"],
      ["training-2", "Offsite"],
    ]);
    // Marks stay unique: Conference keeps C, nothing else had it.
    expect(new Set(merged.map((x) => x.mark.toLowerCase())).size).toBe(merged.length);
    const kinds = (await store.timeOff(scope, [3], "2026-11-01", "2026-11-30")).map((x) => x.kind);
    expect(kinds.sort()).toEqual(["conf", "leave", "other", "training-2"]);
  });

  it("keeps one standup draft per person and day (#440)", async () => {
    const store = new PgAvailabilityStore(sql);
    const body = {
      tickets: ["my-team/core#2"],
      doneTickets: ["my-team/core#2"],
      nextTickets: null,
      done: "Half",
      next: "",
      blockers: "",
      notes: "",
      rag: "amber" as const,
    };
    expect(await store.standupDraft(5, 3, "2026-12-09")).toBeNull();
    await store.setStandupDraft(5, 3, "2026-12-09", body, "2026-12-09T01:00:00.000Z");
    await store.setStandupDraft(
      5,
      3,
      "2026-12-09",
      { ...body, done: "More" },
      "2026-12-09T02:00:00.000Z",
    );
    expect(await store.standupDraft(5, 3, "2026-12-09")).toEqual({
      body: { ...body, done: "More" },
      savedAt: "2026-12-09T02:00:00.000Z",
    });
    expect(await store.standupDraft(5, 4, "2026-12-09")).toBeNull();
    await store.setStandupDraft(5, 3, "2026-12-09", null, "");
    expect(await store.standupDraft(5, 3, "2026-12-09")).toBeNull();
  });

  it("keeps when someone said they're ready, apart from their ticks (#434)", async () => {
    const store = new PgAvailabilityStore(sql);
    await store.setReady(5, "m/1", "retro", 3, "2026-12-09T06:05:00.000Z");
    await store.setReady(5, "m/1", "retro", 3, "2026-12-09T07:00:00.000Z"); // the first stands
    await store.setPrepTick(5, "m/1", 3, "retro-notes", true);
    expect([...(await store.readyAt(5, "m/1", "retro")).entries()]).toEqual([
      [3, "2026-12-09T06:05:00.000Z"],
    ]);
    // Ready for the retro isn't ready for the session after it.
    expect((await store.readyAt(5, "m/1", "session")).size).toBe(0);
    expect((await store.readyAt(5, "m/2", "retro")).size).toBe(0);
    // Ticks are the checklist's alone.
    expect(await store.prepTicks(5, "m/1", 3)).toEqual(["retro-notes"]);
    await store.setReady(5, "m/1", "retro", 3, null);
    expect((await store.readyAt(5, "m/1", "retro")).size).toBe(0);
  });

  it("keeps an assignee's confirmation of an estimate, one per ticket (#408)", async () => {
    const store = new PgAvailabilityStore(sql);
    expect((await store.estimateConfirmations(5, ["my-team/core#1"])).size).toBe(0);
    const c = { seconds: 3600, gitlabUserId: 3, confirmedAt: "2026-12-08T09:00:00.000Z" };
    await store.confirmEstimate(5, { ...c, ref: "my-team/core#1" });
    await store.confirmEstimate(6, { ...c, ref: "my-team/core#1", seconds: 60 });
    // Confirmed again for a new estimate: the latest one stands.
    await store.confirmEstimate(5, {
      ...c,
      ref: "my-team/core#1",
      seconds: 7200,
      confirmedAt: "2026-12-09T09:00:00.000Z",
    });
    const got = await store.estimateConfirmations(5, ["my-team/core#1", "my-team/core#2"]);
    expect([...got.entries()]).toEqual([
      [
        "my-team/core#1",
        { seconds: 7200, gitlabUserId: 3, confirmedAt: "2026-12-09T09:00:00.000Z" },
      ],
    ]);
    expect((await store.estimateConfirmations(5, [])).size).toBe(0);
  });

  it("stores team events per group, by date range (#111)", async () => {
    const store = new PgAvailabilityStore(sql);
    const demo = { title: "Demo day", startDate: "2026-12-10", endDate: "2026-12-11", note: null };
    const e = await store.createTeamEvent(5, demo, 3);
    expect(e).toMatchObject({ ...demo, createdBy: 3 });
    await store.createTeamEvent(6, { ...demo, title: "Other team" }, 4);
    await store.createTeamEvent(
      5,
      { ...demo, title: "Earlier", startDate: "2026-12-01", endDate: "2026-12-01" },
      4,
    );

    // Only the group's, overlapping the range, by start date; dates as written.
    expect((await store.teamEvents(5, "2026-12-11", "2026-12-31")).map((x) => x.title)).toEqual([
      "Demo day",
    ]);
    expect((await store.teamEvents(5, "2026-11-30", "2026-12-31")).map((x) => x.title)).toEqual([
      "Earlier",
      "Demo day",
    ]);
    expect(await store.getTeamEvent(6, e.id)).toBeNull();
    expect(await store.getTeamEvent(5, "not-a-uuid")).toBeNull();

    const author = { gitlabUserId: 3, lead: false };
    const other = { gitlabUserId: 4, lead: false };
    const lead = { gitlabUserId: 9, lead: true };
    const changed = await store.updateTeamEvent(5, e.id, { ...demo, note: "Room 2" }, author);
    expect(changed).toMatchObject({ note: "Room 2", createdBy: 3 });
    expect(await store.updateTeamEvent(6, e.id, demo, author)).toBeNull();
    // The author-or-lead rule holds in the write itself.
    expect(await store.updateTeamEvent(5, e.id, { ...demo, title: "Mine" }, other)).toBeNull();
    expect(await store.deleteTeamEvent(5, e.id, other)).toBe(false);
    expect(await store.updateTeamEvent(5, e.id, { ...demo, note: "Room 3" }, lead)).toMatchObject({
      note: "Room 3",
      createdBy: 3,
    });
    // The database refuses what the API would: an end before the start.
    await expect(store.createTeamEvent(5, { ...demo, endDate: "2026-12-09" }, 3)).rejects.toThrow();
    expect(await store.deleteTeamEvent(6, e.id, lead)).toBe(false);
    expect(await store.deleteTeamEvent(5, e.id, author)).toBe(true);
    expect(await store.getTeamEvent(5, e.id)).toBeNull();
  });

  it("counts an event nobody works during as days off for its group (#601)", async () => {
    const store = new PgAvailabilityStore(sql);
    const lead = { gitlabUserId: 9, lead: true, daysOff: true };
    const agent = { gitlabUserId: 9, lead: true };
    const author = { gitlabUserId: 3, lead: false };
    const offsite = {
      title: "Offsite",
      startDate: "2027-03-01",
      endDate: "2027-03-03",
      note: null,
    };
    const e = await store.createTeamEvent(71, { ...offsite, portion: "am", nobodyWorks: true }, 3);
    expect(e).toMatchObject({ portion: "am", nobodyWorks: true });
    await store.createTeamEvent(71, { ...offsite, title: "Demo" }, 3);

    const on = (from: string, to: string, id = 71) =>
      store.holidays(["events-team"], { id, path: "events-team" }, from, to);
    const row = (date: string) => ({
      date,
      name: "Offsite",
      off: "am",
      calendarId: `event:${e.id}`,
    });
    // A row for each of its days in the range, for this group only.
    expect(await on("2027-03-02", "2027-03-31")).toEqual([row("2027-03-02"), row("2027-03-03")]);
    expect(await on("2027-02-01", "2027-03-01")).toEqual([row("2027-03-01")]);
    expect(await on("2027-03-02", "2027-03-31", 72)).toEqual([]);

    // Left out, both stay; its author no longer changes it, in the write itself.
    expect(
      await store.updateTeamEvent(71, e.id, { ...offsite, title: "Away" }, lead),
    ).toMatchObject({ title: "Away", portion: "am", nobodyWorks: true });
    expect(await store.updateTeamEvent(71, e.id, offsite, author)).toBeNull();
    expect(await store.deleteTeamEvent(71, e.id, author)).toBe(false);
    // Nor does a lead's token, even if the event became one after it was read.
    expect(await store.updateTeamEvent(71, e.id, offsite, agent)).toBeNull();
    expect(await store.deleteTeamEvent(71, e.id, agent)).toBe(false);
    await store.updateTeamEvent(71, e.id, { ...offsite, nobodyWorks: false }, lead);
    expect(await on("2027-03-01", "2027-03-31")).toEqual([]);
    expect(await store.deleteTeamEvent(71, e.id, author)).toBe(true);
  });

  it("stores API tokens by hash, live until revoked or expired (#30)", async () => {
    const tokens = new PgTokenStore(sql);
    const now = new Date("2026-12-04T09:00:00Z");
    const later = (days: number) => new Date(now.getTime() + days * 86_400_000);
    const a = await tokens.create(
      { gitlabUserId: 3, name: "agent", scopes: ["read", "write:drafts"], expiresAt: later(30) },
      "hash-a",
      20,
    );
    expect(a).toMatchObject({
      gitlabUserId: 3,
      scopes: ["read", "write:drafts"],
      lastUsedAt: null,
    });
    await tokens.create(
      { gitlabUserId: 3, name: "short", scopes: ["read"], expiresAt: later(1) },
      "hash-b",
    );
    await tokens.create(
      { gitlabUserId: 4, name: "other", scopes: ["read"], expiresAt: later(30) },
      "hash-c",
    );

    expect((await tokens.list(3, now)).map((t) => t.name).sort()).toEqual(["agent", "short"]);
    expect((await tokens.find("hash-a", now))?.id).toBe(a.id);
    // Expired tokens neither list nor work.
    expect((await tokens.list(3, later(2))).map((t) => t.name)).toEqual(["agent"]);
    expect(await tokens.find("hash-b", later(2))).toBeNull();

    await tokens.touch(a.id, now);
    expect((await tokens.find("hash-a", now))?.lastUsedAt).toBe(now.toISOString());
    // Only the owner revokes, once.
    expect(await tokens.revoke(4, a.id, now)).toBe(false);
    expect(await tokens.revoke(3, "not-a-uuid", now)).toBe(false);
    expect(await tokens.revoke(3, a.id, now)).toBe(true);
    expect(await tokens.revoke(3, a.id, now)).toBe(false);
    expect(await tokens.find("hash-a", now)).toBeNull();
    // Never expiring (#522): listed and working however far ahead, until revoked.
    const forever = await tokens.create(
      { gitlabUserId: 5, name: "always", scopes: ["read"], expiresAt: null },
      "hash-never",
      20,
    );
    expect(forever?.expiresAt).toBeNull();
    expect((await tokens.list(5, later(3650))).map((t) => t.name)).toEqual(["always"]);
    expect((await tokens.find("hash-never", later(3650)))?.id).toBe(forever?.id);
    expect(await tokens.revoke(5, forever?.id ?? "", now)).toBe(true);
    expect(await tokens.find("hash-never", now)).toBeNull();
    // Never switched off (#523 review): one made without an expiry over a year ago doesn't count
    // toward the cap (it no longer lists or works), so a new one can still be made.
    await tokens.create(
      { gitlabUserId: 6, name: "old", scopes: ["read"], expiresAt: null },
      "hash-old",
      1,
    );
    await sql`update api_tokens set created_at = now() - interval '400 days' where token_hash = 'hash-old'`;
    const fresh = { gitlabUserId: 6, name: "new", scopes: ["read" as const], expiresAt: later(30) };
    expect(await tokens.create(fresh, "hash-new-1", 1, true)).toBeNull();
    expect(await tokens.create(fresh, "hash-new-2", 1, false)).not.toBeNull();
    // The cap holds even for requests at the same moment: person 7 may have 2.
    const mk = (i: number) =>
      tokens.create(
        { gitlabUserId: 7, name: `t${i}`, scopes: ["read"], expiresAt: later(30) },
        `cap-${i}`,
        2,
      );
    const made = await Promise.all([mk(1), mk(2), mk(3), mk(4)]);
    expect(made.filter(Boolean)).toHaveLength(2);
  });

  it("stores drafts per person: expiry, editing, and a decision only once (#31)", async () => {
    const drafts = new PgDraftStore(sql);
    const now = new Date("2026-12-04T09:00:00Z");
    const later = (h: number) => new Date(now.getTime() + h * 3_600_000);
    const base = {
      gitlabUserId: 3,
      groupId: 5,
      group: "my-team",
      kind: "chat_post" as const,
      title: "Standup for the team chat",
      preview: "hello",
      editable: true,
      payload: { kind: "chat_post" as const, groupId: 5, text: "hello" },
      agent: "claude-code",
      expiresAt: later(24).toISOString(),
    };
    const a = await drafts.create(base);
    expect(a).toMatchObject({ status: "pending", payload: { text: "hello" } });
    const short = await drafts.create({
      ...base,
      title: "short",
      expiresAt: later(1).toISOString(),
    });

    const edited = await drafts.edit(3, a.id, "hi there", { ...base.payload, text: "hi there" });
    expect(edited).toMatchObject({ preview: "hi there", payload: { text: "hi there" } });
    expect(await drafts.edit(4, a.id, "x", base.payload)).toBeNull(); // not theirs

    // Being sent: not editable, and released back to pending on a retryable failure.
    const c = await drafts.create({ ...base, title: "retry me" });
    expect(await drafts.claim(3, c.id, now)).not.toBeNull();
    expect(await drafts.edit(3, c.id, "late edit", base.payload)).toBeNull();
    expect(await drafts.claim(3, c.id, now)).toBeNull();
    await drafts.release(c.id, "GitLab answered 502");
    expect((await drafts.get(3, c.id))?.result).toBe("GitLab answered 502");
    expect(await drafts.claim(3, c.id, now)).not.toBeNull();
    // A crashed claim lapses after ten minutes.
    expect(await drafts.claim(3, c.id, new Date(now.getTime() + 11 * 60_000))).not.toBeNull();
    // A newer draft with the same title replaces older waiting ones.
    const old = await drafts.create({ ...base, title: "Standup, Fri 4 Dec" });
    await drafts.supersede(3, 5, "chat_post", "Standup, Fri 4 Dec", now);
    expect((await drafts.get(3, old.id))?.status).toBe("rejected");

    // Two approvals at once: one claim wins.
    const claims = await Promise.all([drafts.claim(3, a.id, now), drafts.claim(3, a.id, now)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await drafts.decide(a.id, "approved", "Posted", now);
    expect(await drafts.edit(3, a.id, "late", base.payload)).toBeNull(); // decided

    // Past its time it expires and can't be claimed.
    expect(await drafts.claim(3, short.id, later(2))).toBeNull();
    const all = await drafts.list(3, later(2));
    expect(all.map((d) => `${d.title} ${d.status}`).sort()).toEqual([
      "Standup for the team chat approved",
      "Standup, Fri 4 Dec rejected",
      "retry me pending",
      "short expired",
    ]);
    expect((await drafts.list(3, later(2), "pending")).map((d) => d.title)).toEqual(["retry me"]);
    expect(await drafts.get(4, a.id)).toBeNull();
  });

  it("keeps the audit log: filters, newest first, and pruning (#32)", async () => {
    const audit = new PgAuditStore(sql);
    const entry = (at: string, over: Record<string, unknown> = {}) => ({
      at,
      gitlabUserId: 3,
      username: "sam",
      via: "browser" as const,
      agent: null,
      tokenId: null,
      group: "My-Team",
      method: "PUT",
      path: "/api/v1/standups/mine",
      action: "Save your standup",
      status: 200,
      outcome: "done" as const,
      detail: null,
      ...over,
    });
    await audit.add(entry("2026-11-01T09:00:00.000Z"));
    await audit.add(
      entry("2026-11-20T09:00:00.000Z", {
        via: "token",
        agent: "claude-code",
        tokenId: "t1",
        status: 202,
        outcome: "drafted",
      }),
    );
    await audit.add(entry("2026-11-21T09:00:00.000Z", { gitlabUserId: 4, username: "jordan" }));
    const all = await audit.list({ group: "my-team", limit: 10 });
    expect(all.map((e) => `${e.username} ${e.outcome}`)).toEqual([
      "jordan done",
      "sam drafted",
      "sam done",
    ]);
    expect(all[1]).toMatchObject({ agent: "claude-code", via: "token", group: "My-Team" });
    expect(await audit.list({ gitlabUserId: 3, made: "agents", limit: 10 })).toHaveLength(1);
    expect(await audit.list({ username: "JORDAN", limit: 10 })).toHaveLength(1);
    expect(
      await audit.list({
        from: new Date("2026-11-20T00:00:00Z"),
        to: new Date("2026-11-21T00:00:00Z"),
        limit: 10,
      }),
    ).toHaveLength(1);
    expect(await audit.list({ outcome: "drafted", limit: 10 })).toHaveLength(1);
    expect(await audit.list({ limit: 1 })).toHaveLength(1);
    // Who has entries for a team, e.g. someone who has since left (#143).
    expect(await audit.usernames("MY-TEAM")).toEqual(["jordan", "sam"]);
    expect(await audit.prune(new Date("2026-11-15T00:00:00Z"))).toBe(1);
    expect(await audit.list({ limit: 10 })).toHaveLength(2);
    // Retro card writes by others, left out when asked (#593).
    const cards = "/api/v1/retros/r1/cards";
    for (const path of [cards, `${cards}/c1/votes`, "/api/v1/retros/r1/actions"])
      await audit.add(entry("2026-11-22T09:00:00.000Z", { group: "cards", path }));
    const paths = async (noCardsBut: number) =>
      (await audit.list({ group: "cards", noCardsBut, limit: 10 })).map((e) => e.path);
    expect(await paths(4)).toEqual(["/api/v1/retros/r1/actions"]);
    expect(await paths(3)).toHaveLength(3);
    await audit.add(
      entry("2026-11-22T10:00:00.000Z", {
        gitlabUserId: 2,
        username: "alex",
        group: "cards",
        path: "/api/v1/prep/ticks",
        detail: "prep retro-notes ticked",
      }),
    );
    expect(await paths(4)).toHaveLength(1);
    expect((await audit.list({ group: "cards", limit: 1 }))[0]?.gitlabUserId).toBe(2);
    expect(await audit.usernames("cards")).toEqual(["sam"]); // only for the action
  });

  it("stores people's own standup days per team (#133)", async () => {
    const store = new PgAvailabilityStore(sql);
    expect(await store.standupDays(5, [3, 4])).toEqual(new Map());
    await store.setStandupDays(5, 3, [true, false, true, false, true, false, false], 4);
    await store.setStandupDays(6, 3, Array(7).fill(false), 4); // another team
    expect(await store.standupDays(5, [3, 4])).toEqual(
      new Map([[3, [true, false, true, false, true, false, false]]]),
    );
    await store.setStandupDays(5, 3, null, 3);
    expect((await store.standupDays(5, [3])).size).toBe(0);
    expect((await store.standupDays(6, [3])).get(3)).toEqual(Array(7).fill(false));
  });

  it("stores every time-off pattern (#150)", async () => {
    const store = new PgAvailabilityStore(sql);
    const types = (["solid", "hatched", "crossed", "dotted", "outline", "dashed"] as const).map(
      (pattern, i) => ({
        id: `t${i}`,
        name: `Type ${i}`,
        mark: `${i}`,
        colour: "grey" as const,
        pattern,
      }),
    );
    await store.replaceTimeOffTypes("patterns-scope", types, {});
    expect((await store.timeOffTypes("patterns-scope")).map((t) => t.pattern)).toEqual(
      types.map((t) => t.pattern),
    );
  });

  it("stores standup replies, help and seen (#146)", async () => {
    const store = new PgAvailabilityStore(sql);
    await posted(store, 5, 3, "2026-11-13");
    const r = { owner: 3, date: "2026-11-13", author: 4, text: "", on: null };
    const help = await store.addStandupResponse(5, { ...r, kind: "help" });
    expect(help).toMatchObject({ kind: "help", owner: 3, date: "2026-11-13" });
    expect(await store.addStandupResponse(5, { ...r, kind: "help" })).toBeNull(); // once
    await store.addStandupResponse(5, { ...r, kind: "reply", text: "On it" });
    await store.addStandupResponse(5, { ...r, kind: "reply", text: "Done" }); // replies repeat
    expect(
      (await store.standupResponses(5, "2026-11-13", "2026-11-13")).map((x) => x.kind),
    ).toEqual(["help", "reply", "reply"]);
    expect(await store.deleteStandupResponse(5, help?.id as string, 9)).toBe(false); // not theirs
    expect(await store.deleteStandupResponse(5, help?.id as string, 4)).toBe(true);
    expect(await store.standupResponses(6, "2026-11-01", "2026-11-30")).toEqual([]);
  });

  it("keeps what a reply answers, even after that comment is deleted (#206)", async () => {
    const store = new PgAvailabilityStore(sql);
    await posted(store, 8, 3, "2026-11-25");
    const base = { owner: 3, date: "2026-11-25", on: null, replyTo: null };
    const asked = await store.addStandupResponse(8, {
      ...base,
      author: 4,
      kind: "reply",
      text: "Which parser?",
    });
    const answer = await store.addStandupResponse(8, {
      ...base,
      author: 5,
      kind: "reply",
      text: "The CSV one",
      replyTo: asked?.id as string,
    });
    expect(answer).toMatchObject({ replyTo: asked?.id });
    expect(await store.deleteStandupResponse(8, asked?.id as string, 4)).toBe(true);
    const left = await store.standupResponses(8, "2026-11-25", "2026-11-25");
    expect(left).toEqual([expect.objectContaining({ text: "The CSV one", replyTo: asked?.id })]);
  });

  it("stores reactions once per emoji per target, and drops them with their reply (#172)", async () => {
    const store = new PgAvailabilityStore(sql);
    await posted(store, 7, 3, "2026-11-24");
    const base = { owner: 3, date: "2026-11-24", author: 4, on: null };
    const reply = await store.addStandupResponse(7, { ...base, kind: "reply", text: "Nice" });
    const thumbs = { ...base, kind: "reaction" as const, text: "👍" };
    expect(await store.addStandupResponse(7, thumbs)).toMatchObject({ text: "👍", on: null });
    expect(await store.addStandupResponse(7, thumbs)).toBeNull(); // once on the update
    expect(await store.addStandupResponse(7, { ...thumbs, text: "🎉" })).not.toBeNull();
    const onReply = { ...thumbs, on: reply?.id as string };
    expect(await store.addStandupResponse(7, onReply)).toMatchObject({ on: reply?.id });
    expect(await store.addStandupResponse(7, onReply)).toBeNull(); // once on the reply
    expect(
      await store.addStandupResponse(7, { ...onReply, author: 5 }), // someone else's
    ).not.toBeNull();
    const all = await store.standupResponses(7, "2026-11-24", "2026-11-24");
    expect(all.filter((x) => x.on === reply?.id)).toHaveLength(2);
    expect(await store.deleteStandupResponse(7, reply?.id as string, 4)).toBe(true);
    const left = await store.standupResponses(7, "2026-11-24", "2026-11-24");
    expect(left.map((x) => x.text)).toEqual(["👍", "🎉"]);
    // Its reply gone before the insert: a plain "not found", not a storage failure.
    await expect(store.addStandupResponse(7, onReply)).rejects.toBeInstanceOf(MissingReplyError);
  });

  it("deletes an update with its conversation, mentions and views; late notes stay (#203)", async () => {
    const store = new PgAvailabilityStore(sql);
    const G = 21;
    const day = "2026-11-25";
    const update = {
      gitlabUserId: 31,
      date: day,
      milestone: "m1",
      tickets: [],
      done: "Work",
      next: "More",
      blockers: "",
      notes: "",
      rag: "green" as const,
      notWorking: false,
    };
    await store.saveStandup(G, update);
    await store.saveStandup(G, { ...update, date: "2026-11-24" }); // another day stays
    // Imported as it was (#322): its own time; left alone, or replaced when asked.
    const old = { ...update, date: "2026-12-30", postedAt: "2026-12-30T01:30:00Z" };
    expect(await store.importStandup(G, old, false)).toBe("imported");
    expect(await store.importStandup(G, { ...old, done: "Again" }, false)).toBe("exists");
    expect(await store.importStandup(G, { ...old, done: "Replaced" }, true)).toBe("replaced");
    const [kept] = await store.standups(G, "2026-12-30", "2026-12-30");
    expect(kept).toMatchObject({ done: "Replaced", editedAt: null });
    expect(new Date(kept?.postedAt ?? "").toISOString()).toBe("2026-12-30T01:30:00.000Z");
    const imported = {
      id: "6f1c2b9a-1d2e-5f00-8a00-000000000001",
      owner: 31,
      date: "2026-12-30",
      author: 41,
      kind: "reply" as const,
      text: "From before",
      on: null,
      replyTo: null,
      createdAt: "2026-12-30T03:00:00Z",
    };
    expect(await store.importResponse(G, imported)).toBe(true);
    expect(await store.importResponse(G, imported)).toBe(false);
    // A batch is all or nothing: a reaction on a reply that isn't there undoes the standup too.
    const batchDay = { ...old, date: "2026-12-29", postedAt: "2026-12-29T01:30:00Z" };
    await expect(
      store.importBatch(
        G,
        [batchDay],
        [
          {
            ...imported,
            id: crypto.randomUUID(),
            date: "2026-12-29",
            kind: "reaction",
            text: "👍",
            on: crypto.randomUUID(),
          },
        ],
        false,
      ),
    ).rejects.toThrow();
    expect(await store.standups(G, "2026-12-29", "2026-12-29")).toEqual([]);
    const ok = await store.importBatch(
      G,
      [batchDay],
      [{ ...imported, id: crypto.randomUUID(), date: "2026-12-29" }],
      false,
    );
    expect(ok).toEqual({ standups: ["imported"], responses: [true], messages: [] });
    // Not onto a standup that isn't there.
    expect(
      await store.importResponse(G, { ...imported, id: crypto.randomUUID(), date: "2026-10-01" }),
    ).toBe(false);
    // Each person's first standup day here (#321).
    expect((await store.firstStandups(G)).get(31)).toBe(day < "2026-11-24" ? day : "2026-11-24");
    const r = { owner: 31, date: day, author: 41, text: "", on: null };
    const reply = await store.addStandupResponse(G, { ...r, kind: "reply", text: "On it" });
    await store.addStandupResponse(G, {
      ...r,
      kind: "reaction",
      text: "👍",
      on: reply?.id as string,
    });
    await store.addStandupResponse(G, { ...r, kind: "seen" });
    const n = {
      groupId: G,
      groupPath: "my-team",
      recipient: 41,
      actor: { gitlabUserId: 31, name: "Sam" },
      owner: { gitlabUserId: 31, username: "sam", name: "Sam" },
      date: day,
      onReply: false,
      text: "",
    };
    await store.addNotifications([
      { ...n, kind: "mention", responseId: null },
      { ...n, recipient: 31, kind: "reply", responseId: reply?.id as string },
      { ...n, recipient: 31, kind: "late", responseId: null },
    ]);
    await store.viewStandup(G, 41, 31, day, "2026-11-25T10:00:00.000Z");

    expect(await store.deleteStandup(G, 41, day)).toBe(false); // not theirs
    expect(await store.deleteStandup(G, 31, day)).toBe(true);
    expect(await store.deleteStandup(G, 31, day)).toBe(false); // gone
    expect((await store.standups(G, "2026-11-01", "2026-11-30")).map((s) => s.date)).toEqual([
      "2026-11-24",
    ]);
    expect(await store.standupResponses(G, day, day)).toEqual([]);
    expect(await store.standupViews(G, 41, day, day)).toEqual([]);
    expect(await store.notifications(41, 10)).toEqual([]);
    expect((await store.notifications(31, 10)).map((x) => x.kind)).toEqual(["late"]);

    // The sprint's report changes with it, in the same transaction: back to another, or cleared.
    await store.setReport(G, "m1", 31, { level: "amber", note: "x" });
    const back = { milestoneId: "m1", to: { level: "red" as const, note: "y" } };
    expect(await store.deleteStandup(G, 31, "2026-11-24", back)).toBe(true);
    expect((await store.reports(G, "m1")).get(31)).toMatchObject({ level: "red", note: "y" });
    await store.saveStandup(G, update);
    expect(await store.deleteStandup(G, 31, day, { milestoneId: "m1", to: null })).toBe(true);
    expect((await store.reports(G, "m1")).size).toBe(0);
    // A response to an update that's gone is refused, not left behind.
    await expect(
      store.addStandupResponse(G, { ...r, kind: "reply", text: "Late" }),
    ).rejects.toBeInstanceOf(MissingReplyError);
  });

  it("keeps one update written ahead per person per team, taken once (#214)", async () => {
    const store = new PgAvailabilityStore(sql);
    const a = {
      groupId: 22,
      groupPath: "my-team",
      gitlabUserId: 32,
      date: "2026-11-24",
      milestone: "m1",
      tickets: ["my-team/core#1"],
      done: "Parser",
      next: "Tests",
      blockers: "",
      notes: "**n**",
      rag: "amber" as const,
      share: { chat: true, comment: false },
      timeZone: "Europe/London",
      agent: "claude-code",
      tokenId: "t1",
    };
    expect(await store.aheadOf(22, 32)).toBeNull();
    await store.saveAhead(a);
    // One per day (#253): another day is its own; the same day again replaces it.
    await store.saveAhead({ ...a, date: "2026-11-25", done: "Wednesday" });
    await store.saveAhead({ ...a, date: "2026-11-25", done: "Again" });
    expect((await store.aheadsOf(22, 32)).map((x) => [x.date, x.done])).toEqual([
      ["2026-11-24", "Parser"],
      ["2026-11-25", "Again"],
    ]);
    expect(await store.aheadOf(22, 32)).toMatchObject({ date: "2026-11-24", notes: "**n**" });
    expect((await store.allAhead()).filter((x) => x.groupId === 22)).toHaveLength(2);
    expect(await store.takeAhead(22, 32, "2026-11-24")).toMatchObject({ done: "Parser" });
    expect(await store.takeAhead(22, 32, "2026-11-26")).toBeNull(); // nothing that day
    expect(await store.takeAhead(22, 32, "2026-11-25")).toMatchObject({
      share: { chat: true },
      agent: "claude-code",
      tokenId: "t1",
    });
    expect(await store.takeAhead(22, 32, "2026-11-25")).toBeNull(); // once
  });

  it("keeps each person's prep ticks per sprint (#204)", async () => {
    const store = new PgAvailabilityStore(sql);
    await store.setPrepTick(23, "m1", 33, "retro-notes", true);
    await store.setPrepTick(23, "m1", 33, "retro-notes", true); // once
    await store.setPrepTick(23, "m1", 33, "time-off", true);
    await store.setPrepTick(23, "m2", 33, "time-off", true); // another sprint
    await store.setPrepTick(23, "m1", 34, "retro-notes", true); // someone else
    expect((await store.prepTicks(23, "m1", 33)).sort()).toEqual(["retro-notes", "time-off"]);
    await store.setPrepTick(23, "m1", 33, "time-off", false);
    expect(await store.prepTicks(23, "m1", 33)).toEqual(["retro-notes"]);
    expect(await store.prepTicks(23, "m2", 33)).toEqual(["time-off"]);
    expect(await store.prepTicks(23, "m1", 34)).toEqual(["retro-notes"]);
  });

  it("keeps a team's own LLM connection, and clears it (#202)", async () => {
    const store = new PgAvailabilityStore(sql);
    expect(await store.teamLlm(24)).toBeNull();
    const c = {
      provider: "anthropic" as const,
      baseUrl: "https://api.anthropic.com",
      apiKeySealed: "v1.sealed",
      model: "claude-x",
      timeoutSeconds: 60,
    };
    await store.setTeamLlm(24, c, 4);
    await store.setTeamLlm(24, { ...c, model: "claude-y", apiKeySealed: null }, 4); // replaced
    expect(await store.teamLlm(24)).toMatchObject({ model: "claude-y", apiKeySealed: null });
    await store.setTeamLlm(24, null, 4);
    expect(await store.teamLlm(24)).toBeNull();
  });

  it("keeps a team's Slack app beside its webhook, each set and cleared alone (#543)", async () => {
    const store = new PgAvailabilityStore(sql);
    expect(await store.slackApp(25)).toBeNull();
    await store.setChatWebhook(25, "https://chat.example/hook", 4);
    const app = { token: "v1.sealed", channel: "C0123ABCD", workspace: "Sample Workspace" };
    await store.setSlackApp(25, app, 4);
    expect(await store.slackApp(25)).toEqual(app);
    expect(await store.chatWebhook(25)).toBe("https://chat.example/hook");
    await store.setChatWebhook(25, null, 4);
    expect(await store.slackApp(25)).toEqual(app);
    await store.setSlackApp(25, null, 4);
    expect(await store.slackApp(25)).toBeNull();
    await store.setSlackApp(26, { ...app, workspace: null }, 4); // a new row
    expect(await store.slackApp(26)).toEqual({ ...app, workspace: null });
  });

  it("keeps a session's ticked steps (#235)", async () => {
    const store = new PgAvailabilityStore(sql);
    await store.saveSession(
      25,
      "m1",
      { stepChanges: { "review-goal": true, "retro-read": true } },
      4,
    );
    await store.saveSession(25, "m1", { stepChanges: { "retro-read": false } }, 4);
    expect((await store.getSession(25, "m1"))?.stepsDone).toEqual(["review-goal"]);
  });

  it("pages notifications without skipping two in one millisecond (#207)", async () => {
    const store = new PgAvailabilityStore(sql);
    const base = {
      groupId: 14,
      groupPath: "my-team",
      recipient: 9,
      actor: { gitlabUserId: 0, name: "OpenRituals" },
      owner: { gitlabUserId: 9, username: "x", name: "X" },
      responseId: null,
      onReply: false,
      text: "",
    };
    await store.addNotifications(
      ["2026-11-20", "2026-11-21", "2026-11-22"].map((date) => ({
        ...base,
        kind: "late" as const,
        date,
      })),
    );
    // Three in the same millisecond, apart only in microseconds.
    await sql`update notifications set created_at = '2026-12-05T10:00:00.000500Z'::timestamptz + (random() * interval '0.0004 seconds') where recipient_id = 9`;
    const seen: string[] = [];
    let before: { at: string; id: string } | undefined;
    for (let i = 0; i < 4; i++) {
      const page = await store.notifications(9, 1, before);
      if (!page.length) break;
      seen.push(page[0]?.id as string);
      before = { at: page[0]?.createdAt as string, id: page[0]?.id as string };
    }
    expect(new Set(seen).size).toBe(3);
  });

  it("finds browsers that take notifications, and says which notifications were new (#173)", async () => {
    const store = new PgAvailabilityStore(sql);
    const base = {
      gitlabUserId: 7,
      groupId: 13,
      groupPath: "my-team",
      scope: "my-team",
      p256dh: "K",
      auth: "A",
      timeZone: "UTC",
    };
    await store.savePush({
      ...base,
      endpoint: "https://push.example.com/a",
      standupTime: null,
      activity: true,
    });
    await store.savePush({
      ...base,
      endpoint: "https://push.example.com/b",
      standupTime: "09:00",
      activity: false,
    });
    expect((await store.activityPush(7, 13)).map((p) => p.endpoint)).toEqual([
      "https://push.example.com/a",
    ]);
    const n = {
      groupId: 13,
      groupPath: "my-team",
      recipient: 7,
      kind: "late" as const,
      actor: { gitlabUserId: 0, name: "OpenRituals" },
      owner: { gitlabUserId: 7, username: "x", name: "X" },
      date: "2026-11-23",
      responseId: null,
      onReply: false,
      text: "Due by 09:30",
    };
    expect(await store.addNotifications([n])).toHaveLength(1);
    expect(await store.addNotifications([n])).toEqual([]); // already there: nothing new to push
    // Leave no subscriptions for the tests after.
    await store.dropEndpoint("https://push.example.com/a");
    await store.dropEndpoint("https://push.example.com/b");
  });

  it("keeps team rosters, claims deadline runs once, and stores late notices (#183)", async () => {
    const store = new PgAvailabilityStore(sql);
    const members = [{ gitlabUserId: 1, username: "alex", name: "Alex", lead: false }];
    await store.saveRoster({ groupId: 12, groupPath: "my-team", scope: "my-team", members });
    await store.saveRoster({
      groupId: 12,
      groupPath: "my-team",
      scope: "my-team",
      members: [...members, { gitlabUserId: 2, username: "jordan", name: "Jordan", lead: true }],
    });
    const [r] = (await store.rosters()).filter((x) => x.groupId === 12);
    expect(r?.members.map((m) => m.username)).toEqual(["alex", "jordan"]);
    expect(await store.claimDeadline(12, "2026-11-23")).toBe(true);
    expect(await store.claimDeadline(12, "2026-11-23")).toBe(false);
    // A late notice and a mention for the same person and day both stay.
    const base = {
      groupId: 12,
      groupPath: "my-team",
      recipient: 1,
      actor: { gitlabUserId: 0, name: "OpenRituals" },
      owner: { gitlabUserId: 1, username: "alex", name: "Alex" },
      date: "2026-11-23",
      responseId: null,
      onReply: false,
      text: "Due by 09:30",
    };
    await store.addNotifications([
      { ...base, kind: "late" },
      { ...base, kind: "mention", owner: { gitlabUserId: 2, username: "jordan", name: "Jordan" } },
    ]);
    await store.dropUpdateMentions(12, 1, "2026-11-23", []);
    expect((await store.notifications(1, 10)).map((n) => n.kind).sort()).toEqual([
      "late",
      "mention",
    ]);
  });

  it("remembers when someone opened an update (#182)", async () => {
    const store = new PgAvailabilityStore(sql);
    const first = await store.viewStandup(11, 4, 3, "2026-11-24", "2026-11-24T10:00:00.123Z");
    expect(first).toBe("2026-11-24T10:00:00.123Z");
    const second = await store.viewStandup(11, 4, 3, "2026-11-24", "2026-11-24T11:00:00.000Z");
    // Never moved back.
    expect(await store.viewStandup(11, 4, 3, "2026-11-24", "2026-11-24T09:00:00.000Z")).toBe(
      second,
    );
    await store.viewStandup(11, 5, 3, "2026-11-24", "2026-11-24T10:00:00.000Z");
    expect(await store.standupViews(11, 4, "2026-11-20", "2026-11-24")).toEqual([
      { owner: 3, date: "2026-11-24", viewedAt: second },
    ]);
    expect(await store.standupViews(11, 4, "2026-11-25", "2026-11-30")).toEqual([]);
  });

  it("edits an update's text and a reply, marking when (#178)", async () => {
    const store = new PgAvailabilityStore(sql);
    const base = {
      gitlabUserId: 3,
      date: "2026-11-26",
      milestone: null,
      tickets: [],
      done: "a",
      next: "b",
      blockers: "",
      rag: "amber" as const,
      notWorking: false,
    };
    await store.saveStandup(9, base);
    const edited = await store.editStandupText(9, 3, "2026-11-26", {
      done: "a, more",
      next: "b",
      blockers: "c",
    });
    expect(edited).toMatchObject({ done: "a, more", blockers: "c", rag: "amber" });
    expect(edited?.editedAt).not.toBeNull();
    expect(await store.editStandupText(9, 4, "2026-11-26", base)).toBeNull();
    // A real post after a "not working" mark is the first post, not an edit.
    await store.saveStandup(9, { ...base, date: "2026-11-27", rag: null, notWorking: true });
    const real = await store.saveStandup(9, { ...base, date: "2026-11-27" });
    expect(real.editedAt).toBeNull();
    const reply = await store.addStandupResponse(9, {
      owner: 3,
      date: "2026-11-26",
      author: 4,
      kind: "reply",
      text: "x",
      on: null,
    });
    expect(await store.editStandupReply(9, reply?.id as string, 5, "not yours")).toBeNull();
    const changed = await store.editStandupReply(9, reply?.id as string, 4, "y");
    expect(changed).toMatchObject({ text: "y", kind: "reply" });
    expect(changed?.editedAt).not.toBeNull();
  });

  it("stores notifications once each, drops them with their response, and reads them (#173)", async () => {
    const store = new PgAvailabilityStore(sql);
    await posted(store, 8, 3, "2026-11-25");
    const reply = await store.addStandupResponse(8, {
      owner: 3,
      date: "2026-11-25",
      author: 4,
      kind: "reply",
      text: "On it",
      on: null,
    });
    const n = {
      groupId: 8,
      groupPath: "my-team",
      recipient: 3,
      kind: "reply" as const,
      actor: { gitlabUserId: 4, name: "Jordan", avatarUrl: "https://gitlab.example.com/j.png" },
      owner: { gitlabUserId: 3, username: "sam", name: "Sam" },
      date: "2026-11-25",
      responseId: reply?.id as string,
      onReply: false,
      text: "On it",
    };
    const mention = { ...n, recipient: 5, kind: "mention" as const, responseId: null };
    await store.addNotifications([n, n, mention, mention]); // once each
    await store.addNotifications([{ ...mention, text: "edited" }]); // a mention once a day
    expect((await store.notifications(3, 10)).map((x) => [x.kind, x.inReply, x.read])).toEqual([
      ["reply", true, false],
    ]);
    // With the actor's picture as it was (#212).
    expect((await store.notifications(3, 10))[0]?.actor.avatarUrl).toBe(
      "https://gitlab.example.com/j.png",
    );
    expect((await store.notifications(5, 10)).map((x) => [x.kind, x.text])).toEqual([
      ["mention", "On it"],
    ]);
    expect(await store.unreadNotifications(3)).toBe(1);
    expect(
      await store.readNotifications(3, {
        update: { groupId: 8, owner: 3, date: "2026-11-25" },
      }),
    ).toBe(1);
    expect(await store.unreadNotifications(3)).toBe(0);
    // Unread again (#549): only the recipient's own, and only read ones.
    const [n3] = await store.notifications(3, 10);
    expect(await store.unreadNotificationsAgain(5, [n3?.id ?? ""])).toBe(0);
    expect(await store.unreadNotificationsAgain(3, [n3?.id ?? "", "not-a-uuid"])).toBe(1);
    expect(await store.unreadNotificationsAgain(3, [n3?.id ?? ""])).toBe(0);
    expect(await store.unreadNotifications(3)).toBe(1);
    // Up to a time (#554): not one made after it.
    expect(await store.readNotifications(3, { upTo: "2000-01-01T00:00:00Z" })).toBe(0);
    // Its own time as given out (milliseconds) reads it, though it's stored in microseconds.
    expect(await store.readNotifications(3, { upTo: n3?.createdAt ?? "" })).toBe(1);
    await store.unreadNotificationsAgain(3, [n3?.id ?? ""]);
    expect(
      await store.readNotifications(3, { upTo: new Date(Date.now() + 60_000).toISOString() }),
    ).toBe(1);
    expect(await store.readNotifications(5, { ids: ["not-a-uuid"] })).toBe(0);
    expect(await store.readNotifications(5, { all: true })).toBe(1);
    // A mention an edit took out is withdrawn; ones kept stay.
    await store.addNotifications([{ ...mention, recipient: 6 }]);
    await store.dropUpdateMentions(8, 3, "2026-11-25", [6]);
    expect(await store.notifications(5, 10)).toEqual([]);
    expect(await store.notifications(6, 10)).toHaveLength(1);
    // The reply goes, and its notification with it; adding for a gone response adds nothing.
    await store.deleteStandupResponse(8, reply?.id as string, 4);
    expect(await store.notifications(3, 10)).toEqual([]);
    await store.addNotifications([n]);
    expect(await store.notifications(3, 10)).toEqual([]);
  });

  it("runs a job in one place at a time (#194)", async () => {
    // A pool of its own, big enough for every run to hold its lock connection at once.
    const db = postgres(url as string, { max: 5, onnotice: () => {} });
    try {
      let release = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let started = 0;
      const held = runExclusive(db, "test-job", async () => {
        started++;
        await gate; // held open until the others have tried
      });
      // Wait until the first holds the lock.
      while (started === 0) await new Promise((r) => setTimeout(r, 5));
      expect(await runExclusive(db, "test-job", async () => {})).toBe(false);
      expect(await runExclusive(db, "other-job", async () => {})).toBe(true);
      release();
      expect(await held).toBe(true);
      // Once it's done, it can run again.
      expect(await runExclusive(db, "test-job", async () => {})).toBe(true);
    } finally {
      await db.end();
    }
  });

  it("stores team settings per group", async () => {
    const store = new PgAvailabilityStore(sql);
    expect(await store.getSettings(5)).toBeNull();
    await store.setSettings(5, { rag: { amberLoad: 1.2 } }, 4);
    await store.setSettings(5, { rag: { amberLoad: 1.4 } }, 4);
    expect(await store.getSettings(5)).toEqual({ rag: { amberLoad: 1.4 } });
    expect(await store.getSettings(6)).toBeNull();
  });

  it("stores reported RAG per team, sprint and person", async () => {
    const store = new PgAvailabilityStore(sql);
    const m = "gid://gitlab/Milestone/1";
    await store.setReport(5, m, 3, { level: "amber", note: "Waiting on review" });
    const r = await store.setReport(5, m, 3, { level: "green", note: "" });
    expect(r.level).toBe("green");
    expect(await store.reports(5, m)).toEqual(new Map([[3, r]]));
    expect((await store.reports(5, "gid://gitlab/Milestone/2")).size).toBe(0);
    // Dropped (#452): only that person's, for that sprint.
    await store.setReport(5, m, 4, { level: "red", note: "" });
    await store.dropReport(5, m, 3);
    expect([...(await store.reports(5, m)).keys()]).toEqual([4]);
  });

  it("stores calendar feeds by token hash, per person", async () => {
    const store = new PgAvailabilityStore(sql);
    const f = await store.createFeed(
      { gitlabUserId: 3, groupId: 5, groupPath: "my-team", kind: "me" },
      "hash-1",
    );
    expect(f).toMatchObject({ kind: "me", lastUsedAt: null });
    expect((await store.useFeed("hash-1"))?.lastUsedAt).not.toBeNull();
    expect(await store.useFeed("hash-2")).toBeNull();
    expect(await store.feeds(3, 5)).toHaveLength(1);
    expect(await store.feeds(4, 5)).toEqual([]);
    expect(await store.deleteFeed(4, f.id)).toBe(false);
    expect(await store.deleteFeed(3, f.id)).toBe(true);
    expect(await store.useFeed("hash-1")).toBeNull();
  });

  it("stores one standup per person, team and day", async () => {
    const store = new PgAvailabilityStore(sql);
    const base = {
      gitlabUserId: 3,
      date: "2026-11-23",
      milestone: null,
      tickets: ["my-team/core#1"],
      done: "a",
      next: "",
      blockers: "",
      rag: "green" as const,
      notWorking: false,
    };
    const first = await store.saveStandup(5, base);
    expect(first.editedAt).toBeNull();
    const second = await store.saveStandup(5, { ...base, done: "b", rag: null, notWorking: true });
    // Posted once; the change is an edit (#178).
    expect(second.postedAt).toBe(first.postedAt);
    expect(second.editedAt).not.toBeNull();
    expect(second).toMatchObject({
      done: "b",
      notWorking: true,
      rag: null,
      tickets: ["my-team/core#1"],
    });
    await store.saveStandup(5, { ...base, date: "2026-11-20" });
    await store.saveStandup(6, base);
    const got = await store.standups(5, "2026-11-20", "2026-11-23");
    expect(got.map((s) => [s.date, s.done])).toEqual([
      ["2026-11-23", "b"],
      ["2026-11-20", "a"],
    ]);
  });

  it("stores one plan per team and milestone, back to draft when changed", async () => {
    const store = new PgAvailabilityStore(sql);
    const m = "gid://gitlab/Milestone/2";
    const item = { ref: "my-team/core#7", assignees: ["alex"], startDate: null, dueDate: null };
    expect(await store.getPlan(5, m)).toBeNull();
    const first = await store.savePlan(5, m, { goal: "Ship it", items: [item] }, 4);
    // A stale version (another save happened) marks nothing.
    expect(await store.markPlanCommitted(5, m, 4, null, "not-the-version")).toBeNull();
    const done = await store.markPlanCommitted(5, m, 4, "Agreed in planning", first.version);
    expect(done).toMatchObject({ status: "committed", overrideReason: "Agreed in planning" });
    const again = await store.savePlan(5, m, { goal: "Ship it", items: [] }, 4);
    expect(again).toMatchObject({
      status: "draft",
      overrideReason: null,
      committedAt: null,
      items: [],
    });
    expect(
      await store.markPlanCommitted(5, "gid://gitlab/Milestone/9", 4, null, again.version),
    ).toBeNull();
  });

  it("stores retros, anonymous cards, votes and actions", async () => {
    const store = new PgRetroStore(sql);
    const m1 = { id: "gid://gitlab/Milestone/1", title: "Sprint 2", dueDate: "2026-11-27" };
    const r = await store.open(5, m1, 4);
    expect((await store.open(5, m1, 4)).id).toBe(r.id);
    const moved = await store.update(r.id, {
      phase: "write",
      timerEndsAt: "2026-11-23T09:05:00.000Z",
    });
    expect(moved).toMatchObject({ phase: "write", timerEndsAt: "2026-11-23T09:05:00.000Z" });
    expect(moved.version).toBeGreaterThan(r.version);
    expect((await store.update(r.id, { timerEndsAt: null })).timerEndsAt).toBeNull();
    const a = await store.addCard(r.id, {
      column: "keep",
      text: "Pairing",
      authorId: 3,
      fact: false,
      named: false,
    });
    const b = await store.addCard(r.id, {
      column: "change",
      text: "Long standups",
      authorId: 2,
      fact: true,
      named: true,
    });
    expect((await store.cards(r.id)).map((c) => c.named)).toEqual([false, true]);
    // What people say of an action before the next retro (#594): one answer each, last wins.
    const said = await store.addAction(
      r.id,
      { text: "Shorter standups", owner: null, cardId: null, dueDate: null },
      4,
    );
    await store.answerAction(said.id, 3, { answer: "done", note: "" });
    await store.answerAction(said.id, 2, { answer: "not_sure", note: "" });
    await store.answerAction(said.id, 3, { answer: "partly", note: "Mostly" });
    expect(await store.answers(r.id)).toEqual([
      { actionId: said.id, userId: 3, answer: "partly", note: "Mostly" },
      { actionId: said.id, userId: 2, answer: "not_sure", note: "" },
    ]);
    await store.answerAction(said.id, 2, null);
    expect(await store.answers(r.id)).toHaveLength(1);
    expect(await store.deleteAction(r.id, said.id)).toBe(true);
    expect(await store.answers(r.id)).toEqual([]);
    // The card an action came from (#597), through two carryings-over; its writer only if shown.
    const onCard = async (cardId: string) => {
      let at = await store.open(8, { ...m1, title: "First" }, 4);
      let action = (await store.addAction(
        r.id,
        { text: "Shorter standups", owner: null, cardId, dueDate: null },
        4,
      )) as { id: string };
      const first = action.id;
      for (const n of [1, 2]) {
        at = await store.open(8, { ...m1, id: `gid://gitlab/Milestone/8${n}` }, 4);
        action = (await store.carryAction(
          at.id,
          {
            text: "Shorter standups",
            owner: null,
            dueDate: null,
            issue: null,
            carriedFrom: action.id,
          },
          4,
        )) as { id: string };
      }
      const got = (await store.actionCards(at.id)).get(action.id);
      await store.deleteAction(at.id, action.id);
      await store.deleteAction(r.id, first);
      return got;
    };
    const was = await store.get(r.id);
    await store.update(r.id, { phase: "done" });
    expect(await onCard(b.id)).toEqual({ column: "change", text: "Long standups", authorId: 2 });
    expect(await onCard(a.id)).toMatchObject({ text: "Pairing", authorId: null });
    await store.update(r.id, { hideAuthors: true });
    expect(await onCard(b.id)).toMatchObject({ text: "Long standups", authorId: null });
    await store.update(r.id, { hideAuthors: false });
    // None while its retro still hides cards from others.
    await store.update(r.id, { phase: "write", cardsWhileWriting: "hidden" });
    expect(await onCard(b.id)).toBeUndefined();
    await store.update(r.id, {
      phase: was?.phase ?? "write",
      cardsWhileWriting: was?.cardsWhileWriting ?? "hidden",
    });
    // Opened without a choice, authors show (#279); a team that hides them opens hidden.
    expect(r.hideAuthors).toBe(false);
    expect((await store.update(r.id, { hideAuthors: true })).hideAuthors).toBe(true);
    expect((await store.update(r.id, { hideAuthors: false })).hideAuthors).toBe(false);
    expect((await store.update(r.id, {})).hideAuthors).toBe(false); // kept when not given
    // A paused timer keeps its time left and length (#281); left out, they're kept.
    const paused = await store.update(r.id, {
      timerEndsAt: null,
      timerPausedLeft: 95,
      timerTotal: 300,
    });
    expect([paused.timerEndsAt, paused.timerPausedLeft, paused.timerTotal]).toEqual([
      null,
      95,
      300,
    ]);
    expect((await store.update(r.id, {})).timerPausedLeft).toBe(95);
    expect(
      (await store.update(r.id, { timerPausedLeft: null, timerTotal: null })).timerTotal,
    ).toBeNull();
    // Only if nobody changed it meanwhile (#281).
    const now = (await store.get(r.id))?.version ?? 0;
    expect(await store.updateIf(r.id, now - 1, { timerTotal: 60 })).toBeNull();
    expect((await store.updateIf(r.id, now, { timerTotal: 60 }))?.timerTotal).toBe(60);
    const hidden = await store.open(5, { ...m1, id: "gid://gitlab/Milestone/9" }, 4, true);
    expect(hidden.hideAuthors).toBe(true);
    // Write first (#374): it opens on Write, and says so.
    const writeFirst = await store.open(
      5,
      { ...m1, id: "gid://gitlab/Milestone/10" },
      4,
      false,
      "decide",
      "write_first",
    );
    expect(writeFirst).toMatchObject({ phase: "write", order: "write_first" });
    expect(writeFirst.cardsWhileWriting).toBe("hidden");
    expect(
      (await store.update(writeFirst.id, { cardsWhileWriting: "shown" })).cardsWhileWriting,
    ).toBe("shown");
    expect(r.order).toBe("last_actions_first");
    expect(await store.updateCard(r.id, b.id, { groupedUnder: a.id })).toBe(true);
    expect(await store.vote(r.id, a.id, 3, 2, 3)).toBe(true);
    expect(await store.vote(r.id, b.id, 3, 2, 3)).toBe(false); // 2 + 2 > 3
    expect(await store.vote(r.id, a.id, 3, 1, 3)).toBe(true);
    expect(await store.vote(r.id, b.id, 2, 3, 3)).toBe(true);
    // Grouping moves Alex's 3 onto A, capped at 3 per person per card.
    await store.moveVotes(r.id, b.id, a.id, 3);
    expect((await store.votes(r.id)).sort((x, y) => x.userId - y.userId)).toEqual([
      { cardId: a.id, userId: 2, votes: 3 },
      { cardId: a.id, userId: 3, votes: 1 },
    ]);
    const act = await store.addAction(
      r.id,
      { text: "Time-box", owner: "alex", cardId: a.id, dueDate: "2026-12-14" },
      4,
    );
    expect(await store.updateAction(r.id, act.id, { dueDate: "2026-12-16", owner: null })).toBe(
      true,
    );
    expect((await store.actions(r.id))[0]).toMatchObject({ dueDate: "2026-12-16", owner: null });
    expect(await store.claimAction(r.id, act.id)).toBe(true);
    expect(await store.claimAction(r.id, act.id)).toBe(false); // already claimed
    expect(
      await store.approveAction(r.id, act.id, {
        ref: "my-team/core#41",
        url: "u",
        projectId: 11,
        iid: 41,
      }),
    ).toBe(true);
    expect((await store.actions(r.id))[0]).toMatchObject({
      status: "approved",
      issue: { iid: 41 },
    });
    expect(await store.deleteAction(r.id, act.id)).toBe(false); // approved ones stay
    // An agreed card's action (#409): one, even when two agrees arrive at once.
    const twice = await Promise.all(
      [1, 2].map(() =>
        store.addCardAction(r.id, { text: "Pair", owner: null, cardId: b.id, dueDate: null }, 4),
      ),
    );
    expect(twice.filter(Boolean)).toHaveLength(1);
    expect((await store.actions(r.id)).filter((x) => x.cardId === b.id)).toHaveLength(1);
    expect(
      await store.addCardAction(
        r.id,
        { text: "Again", owner: null, cardId: a.id, dueDate: null },
        4,
      ),
    ).toBeNull(); // A has one already
    await store.deleteAction(r.id, (twice.find(Boolean) as { id: string }).id);
    // Approved with no issue (#366), as an action brought in from notes is.
    const kept = await store.addAction(r.id, { text: "From notes", owner: null, cardId: null }, 4);
    await store.claimAction(r.id, kept.id);
    expect(await store.approveAction(r.id, kept.id, null)).toBe(true);
    expect((await store.actions(r.id)).find((x) => x.id === kept.id)).toMatchObject({
      status: "approved",
      issue: null,
    });
    expect(await store.updateAction(r.id, act.id, { dueDate: null })).toBe(false); // and stay put
    expect(await store.deleteCard(r.id, a.id)).toBe(true);
    expect((await store.cards(r.id))[0]?.groupedUnder).toBeNull();
    const next = await store.open(
      5,
      { id: "gid://gitlab/Milestone/2", title: "Sprint 3", dueDate: "2026-12-11" },
      4,
    );
    expect((await store.previous(5, next))?.id).toBe(r.id);
    // Reviewed at the next retro (#368), and brought forward into it.
    expect(await store.reviewAction(r.id, act.id, "forward")).toBe(true);
    const carried = { text: "Time-box", owner: "alex", dueDate: null, carriedFrom: act.id };
    const issue = { ref: "my-team/core#41", url: "u", projectId: 11, iid: 41 };
    const copy = await store.carryAction(next.id, { ...carried, issue }, 4);
    // Once only, however many ask.
    expect(await store.carryAction(next.id, { ...carried, issue: null }, 4)).toBeNull();
    expect((await store.actions(r.id)).find((x) => x.id === act.id)?.review).toBe("forward");
    // Decided at the next retro's Decide (#458), kept apart from the review; reviewing clears it.
    expect(await store.reviewAction(r.id, act.id, "dropped", "disagree")).toBe(true);
    expect((await store.actions(r.id)).find((x) => x.id === act.id)).toMatchObject({
      review: "dropped",
      decided: "disagree",
    });
    expect(await store.reviewAction(r.id, act.id, "forward")).toBe(true);
    expect((await store.actions(r.id)).find((x) => x.id === act.id)?.decided).toBeNull();
    expect(await store.actions(next.id)).toEqual([
      expect.objectContaining({ id: copy?.id, carriedFrom: act.id, status: "approved", issue }),
    ]);
    expect(await store.removeCarried(next.id, act.id)).toBe(true);
    expect(await store.actions(next.id)).toEqual([]);
    expect(await store.previous(5, r)).toBeNull();
  });

  it("carries retro changes between listeners with LISTEN/NOTIFY", async () => {
    const bus = new PgRetroBus(sql);
    const got: number[] = [];
    const off = await bus.subscribe("r1", (v) => got.push(v));
    await bus.publish("r1", 7);
    await bus.publish("r2", 8);
    for (let i = 0; i < 50 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
    off();
    expect(got).toEqual([7]);
  });

  it("stores a session per team and milestone, merging changes", async () => {
    const store = new PgAvailabilityStore(sql);
    const m = "gid://gitlab/Milestone/1";
    expect(await store.getSession(5, m)).toBeNull();
    const first = await store.saveSession(5, m, { notes: "Hello" }, 4);
    expect(first).toMatchObject({ notes: "Hello", current: -1, decisions: {} });
    expect(first.agenda.length).toBeGreaterThan(0);
    const second = await store.saveSession(5, m, { decisions: { "my-team/core#1": "close" } }, 4);
    expect(second).toMatchObject({ notes: "Hello", decisions: { "my-team/core#1": "close" } });
    expect(second).toMatchObject({ scheduledAt: null, goalOutcome: null, goalNote: "" });
    const third = await store.saveSession(
      5,
      m,
      { scheduledAt: "2026-12-08T13:30:00.000Z", goalOutcome: "partly", goalNote: "Staging" },
      4,
    );
    expect(third).toMatchObject({
      notes: "Hello",
      scheduledAt: "2026-12-08T13:30:00.000Z",
      goalOutcome: "partly",
      goalNote: "Staging",
      sendBack: [],
    });
    const fourth = await store.saveSession(
      5,
      m,
      {
        decisionChanges: { "my-team/core#2": "move" },
        sendBackChanges: { "my-team/core#2": true },
      },
      4,
    );
    expect(fourth.sendBack).toEqual(["my-team/core#2"]);
    const fifth = await store.saveSession(
      5,
      m,
      { sendBackChanges: { "my-team/core#2": false } },
      4,
    );
    expect(fifth).toMatchObject({ sendBack: [], decisions: { "my-team/core#2": "move" } });
  });

  it("gives only a session saved for the first time the agenda for new ones", async () => {
    const store = new PgAvailabilityStore(sql);
    const agenda = (title: string) => [{ id: "x", title, minutes: 5, steps: [] }] as never;
    const first = await store.saveSession(932, "m1", { agendaIfNew: agenda("First") }, 2);
    expect(first.agenda[0]?.title).toBe("First");
    const second = await store.saveSession(932, "m1", { agendaIfNew: agenda("Second") }, 2);
    expect(second.agenda[0]?.title).toBe("First");
  });

  it("knows a file linked from someone's notes to present is in use", async () => {
    const store = new PgAvailabilityStore(sql);
    const id = crypto.randomUUID();
    await store.addAttachment({
      id,
      groupId: 931,
      uploaderId: 2,
      name: "demo.png",
      contentType: "image/png",
      size: 1,
      objectKey: id,
      createdAt: new Date().toISOString(),
      expiresAt: null,
    });
    const linked = async () => (await store.liveAttachments([id]))[0]?.linked;
    const say = (text: string | null) =>
      store.saveSession(
        931,
        "m1",
        {
          reviewChange: {
            present: {
              userId: 2,
              value: text
                ? {
                    username: "sam",
                    name: "Sam",
                    avatarUrl: null,
                    text,
                    at: "2026-11-27T09:00:00Z",
                  }
                : null,
            },
          },
        },
        2,
      );
    // A session with no notes yet doesn't count, nor fail.
    await say(null);
    expect(await linked()).toBe(false);
    await say(`![demo](/api/v1/attachments/${id}/demo.png)`);
    expect(await linked()).toBe(true);
  });

  it("pins team messages: first pin kept, newest first, at most so many, gone with the message (#520)", async () => {
    const store = new PgAvailabilityStore(sql);
    const G = 924;
    const add = async (text: string) =>
      (await store.addTeamMessage(G, { author: 2, milestone: null, text, replyTo: null }))?.id ??
      "";
    const a = await add("Files to review");
    const b = await add("How to run the demo");
    const c = await add("A third");
    expect((await store.pinTeamMessage(G, a, 3, 2)) as { pinned: unknown }).toMatchObject({
      pinned: { by: 3 },
    });
    // Pinning again keeps the first pin.
    expect(((await store.pinTeamMessage(G, a, 4, 2)) as { pinned: { by: number } }).pinned.by).toBe(
      3,
    );
    await store.pinTeamMessage(G, b, 4, 2);
    expect((await store.pinnedTeamMessages(G)).map((m) => m.id)).toEqual([b, a]);
    expect(await store.pinTeamMessage(G, c, 4, 2)).toBe("full");
    expect(await store.pinTeamMessage(G, "00000000-0000-4000-8000-000000000000", 4, 2)).toBeNull();
    expect(await store.pinTeamMessage(999, a, 4, 2)).toBeNull();
    // Unpinned: room again.
    expect(((await store.pinTeamMessage(G, b, null, 2)) as { pinned: unknown }).pinned).toBeNull();
    expect(((await store.pinTeamMessage(G, c, 4, 2)) as { pinned: unknown }).pinned).not.toBeNull();
    expect(await store.deleteTeamMessage(G, a)).toBeTruthy();
    expect((await store.pinnedTeamMessages(G)).map((m) => m.id)).toEqual([c]);
    // Imported pinned, as it was (#521 review); past the most, left unpinned.
    const imp = (id: string, at: string) => ({
      id,
      author: 2,
      milestone: null,
      text: `Imported ${id.slice(-1)}`,
      replyTo: null,
      createdAt: "2026-11-29T08:00:00Z",
      reactions: [],
      pinned: { by: 4, at },
    });
    await store.importBatch(G, [], [], false, [
      imp("6f1c2b9a-1d2e-5f00-8a00-0000000000a1", "2026-11-29T09:00:00Z"),
    ]);
    expect((await store.pinnedTeamMessages(G)).map((m) => m.pinned)).toContainEqual({
      by: 4,
      at: "2026-11-29T09:00:00.000Z",
    });
    expect((await store.pinnedTeamMessages(G)).length).toBe(2);
  });

  it("keeps a team conversation: messages, answers, reactions, their notifications (#323)", async () => {
    const store = new PgAvailabilityStore(sql);
    const G = 923;
    const m = await store.addTeamMessage(G, {
      author: 4,
      milestone: "m1",
      text: "Retros, @sam",
      replyTo: null,
    });
    expect(m).toMatchObject({
      author: 4,
      milestone: "m1",
      replyTo: null,
      reactions: [],
      editedAt: null,
    });
    const id = m?.id ?? "";
    const answer = await store.addTeamMessage(G, {
      author: 3,
      milestone: "m1",
      text: "On it",
      replyTo: id,
    });
    expect(answer?.replyTo).toBe(id);
    // An import's own ID and time; the same ID again is left.
    const fixed = {
      author: 4,
      milestone: null,
      text: "Old",
      replyTo: null,
      id: "6f1c2b9a-1d2e-5f00-8a00-000000000099",
      createdAt: "2026-11-29T08:05:00Z",
    };
    expect((await store.addTeamMessage(G, fixed))?.createdAt).toBe("2026-11-29T08:05:00.000Z");
    expect(await store.addTeamMessage(G, fixed)).toBeNull();
    expect(await store.reactTeamMessage(G, id, 3, "👍", true)).toBe(true);
    expect(await store.reactTeamMessage(G, id, 3, "👍", true)).toBe(false);
    expect(await store.reactTeamMessage(G, id, 2, "👍", true)).toBe(true);
    expect((await store.teamMessage(G, id))?.reactions).toEqual([{ emoji: "👍", authors: [3, 2] }]);
    expect(await store.reactTeamMessage(G, id, 2, "👍", false)).toBe(true);
    // A sprint's, and those in no sprint ("Old").
    expect((await store.teamMessages(G, { milestone: "m1" })).map((x) => x.text)).toEqual([
      "Old",
      "Retros, @sam",
      "On it",
    ]);
    expect(
      (await store.teamMessages(G, { from: "2026-11-29", to: "2026-11-29" })).map((x) => x.text),
    ).toEqual(["Old"]);
    // Threads, and the messages in some of them (#538).
    expect((await store.teamThreads(G, "m1")).map((t) => t.id)).toEqual([fixed.id, id]);
    expect((await store.teamThreads(G, "m2")).map((t) => t.id)).toEqual([fixed.id]);
    expect((await store.teamThreads(G, null)).map((t) => t.id)).toEqual([fixed.id, id]);
    expect((await store.teamMessages(G, { threads: [id] })).map((x) => x.text)).toEqual([
      "Retros, @sam",
      "On it",
    ]);
    expect(await store.teamMessages(G, { threads: [] })).toEqual([]);
    // Dates in UTC, whatever the session's time zone: 01:00 in Singapore on the 30th is the 29th.
    await store.addTeamMessage(G, {
      author: 4,
      milestone: null,
      text: "Offset",
      replyTo: null,
      createdAt: "2026-11-30T01:00:00+08:00",
    });
    await sql.begin(async (tx) => {
      await tx`set local time zone 'Asia/Singapore'`;
      const local = new PgAvailabilityStore(tx as unknown as typeof sql);
      expect(
        (await local.teamMessages(G, { from: "2026-11-29", to: "2026-11-29" })).map((x) => x.text),
      ).toEqual(["Old", "Offset"]);
    });
    expect((await store.editTeamMessage(G, id, "Retros, @sam @alex"))?.editedAt).not.toBeNull();
    // Not another team's.
    expect(await store.teamMessage(G + 1, id)).toBeNull();
    // A notification about it goes when it does; its answers stay, answering the team.
    const base = {
      groupId: G,
      groupPath: "conv",
      recipient: 3,
      kind: "team_mention" as const,
      actor: { gitlabUserId: 4, name: "Jordan" },
      owner: { gitlabUserId: 4, username: "jordan", name: "Jordan" },
      date: "2026-12-01",
      responseId: null,
      onReply: false,
      text: "Retros",
    };
    expect(await store.addNotifications([{ ...base, messageId: id }])).toHaveLength(1);
    // Twice about one message: once. Another message by them that day: told again.
    expect(await store.addNotifications([{ ...base, messageId: id }])).toHaveLength(0);
    expect(await store.addNotifications([{ ...base, messageId: answer?.id ?? "" }])).toHaveLength(
      1,
    );
    expect((await store.notifications(3, 10)).map((n) => n.message).sort()).toEqual(
      [answer?.id, id].sort(),
    );
    expect(await store.deleteTeamMessage(G, id)).toBe(true);
    expect((await store.notifications(3, 10)).map((n) => n.message)).toEqual([answer?.id]);
    expect((await store.teamMessage(G, answer?.id ?? ""))?.replyTo).toBeNull();
    // A batch import writes messages with their reactions, all or nothing.
    const batch = await store.importBatch(G, [], [], false, [
      {
        id: "6f1c2b9a-1d2e-5f00-8a00-000000000100",
        author: 4,
        milestone: "m1",
        text: "Imported",
        replyTo: null,
        createdAt: "2026-11-30T01:00:00Z",
        reactions: [{ author: 2, emoji: "👍", createdAt: "2026-11-30T02:00:00Z" }],
      },
    ]);
    expect(batch.messages).toEqual([true]);
    expect((await store.teamMessage(G, "6f1c2b9a-1d2e-5f00-8a00-000000000100"))?.reactions).toEqual(
      [{ emoji: "👍", authors: [2] }],
    );
  });

  it("stores push subscriptions per browser and team", async () => {
    const store = new PgAvailabilityStore(sql);
    const base = {
      gitlabUserId: 3,
      groupId: 5,
      groupPath: "my-team",
      scope: "top:5",
      endpoint: "https://push.example.com/a",
      p256dh: "K",
      auth: "A",
      standupTime: "09:00",
      timeZone: "Europe/London",
    };
    const a = await store.savePush(base);
    const again = await store.savePush({ ...base, standupTime: "10:00" });
    expect(again.id).toBe(a.id);
    // Claimed once a day, even by parallel runs.
    const claims = await Promise.all([
      store.claimReminder(a.id, "2026-11-23"),
      store.claimReminder(a.id, "2026-11-23"),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect((await store.getPush(3, 5, base.endpoint))?.lastRemindedOn).toBe("2026-11-23");
    // Saving the same time keeps today's reminder done; a new time starts over.
    await store.savePush({ ...base, standupTime: "10:00" });
    expect((await store.getPush(3, 5, base.endpoint))?.lastRemindedOn).toBe("2026-11-23");
    await store.releaseReminder(a.id, null);
    expect((await store.getPush(3, 5, base.endpoint))?.lastRemindedOn).toBeNull();
    expect(await store.getPush(4, 5, base.endpoint)).toBeNull();
    await store.forgetEndpoint(4, base.endpoint); // someone else's: untouched
    expect(await store.getPush(3, 5, base.endpoint)).not.toBeNull();
    await store.dropEndpoint(base.endpoint);
    expect(await store.allPush()).toEqual([]);
  });
});

/** An update to respond to: responses need one (#203). */
async function posted(store: PgAvailabilityStore, groupId: number, owner: number, date: string) {
  await store.saveStandup(groupId, {
    gitlabUserId: owner,
    date,
    milestone: null,
    tickets: [],
    done: "Work",
    next: "More",
    blockers: "",
    notes: "",
    rag: "green",
    notWorking: false,
  });
}
