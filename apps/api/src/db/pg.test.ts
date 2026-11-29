import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Sealer } from "../auth/crypto.js";
import { PgSessionStore } from "../auth/sessions.js";
import { migrate } from "./migrate.js";

/** Runs against a real Postgres when TEST_DATABASE_URL is set (CI sets it). */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("Postgres", () => {
  const sql = postgres(url ?? "", { max: 2, onnotice: () => {} });
  const schema = `t_${Date.now()}`;

  beforeAll(async () => {
    await sql.unsafe(`create schema ${schema}`);
    await sql.unsafe(`set search_path to ${schema}`);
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
});
