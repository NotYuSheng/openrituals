import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, pageOf } from "./paging.js";
import { MemoryDraftStore } from "./team/drafts.js";

describe("paging (#207)", () => {
  it("round-trips a cursor and refuses anything else", () => {
    const c = { at: "2026-12-05T10:00:00.000Z", id: "42" };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(Buffer.from('["nope","1"]').toString("base64url"))).toBeNull();
  });

  it("gives a page and the cursor for the next one only when there's more", () => {
    const items = [1, 2, 3].map((n) => ({ at: `2026-12-0${n}T00:00:00Z`, id: String(n) }));
    const first = pageOf(items, 2, (i) => i);
    expect(first.items).toHaveLength(2);
    expect(decodeCursor(first.next ?? "")).toEqual(items[1]);
    expect(pageOf(items.slice(0, 2), 2, (i) => i).next).toBeNull();
  });

  it("pages decided drafts apart from waiting ones", async () => {
    const store = new MemoryDraftStore();
    const base = {
      gitlabUserId: 3,
      groupId: 5,
      group: "my-team",
      kind: "chat_post" as const,
      title: "Post",
      preview: "Hi",
      editable: true,
      payload: { text: "Hi" } as never,
      agent: "test",
      expiresAt: "2099-01-01T00:00:00.000Z",
    };
    const made = [];
    for (let i = 0; i < 4; i++) {
      made.push(await store.create(base));
      await new Promise((r) => setTimeout(r, 2));
    }
    const now = new Date("2026-12-05T00:00:00Z");
    for (const d of made.slice(0, 3)) await store.decide(d.id, "rejected", null, now);
    const page1 = await store.list(3, now, "decided", { limit: 2 });
    expect(page1).toHaveLength(2);
    const last = page1.at(-1);
    const page2 = await store.list(3, now, "decided", {
      limit: 2,
      ...(last && { before: { at: last.createdAt, id: last.id } }),
    });
    expect(page2).toHaveLength(1);
    expect(new Set([...page1, ...page2].map((d) => d.id)).size).toBe(3);
    expect(await store.list(3, now, "pending", { limit: 10 })).toHaveLength(1);
  });
});
