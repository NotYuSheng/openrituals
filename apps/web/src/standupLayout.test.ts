import { type AvailabilityResponse, LEGACY_TIME_OFF_TYPES } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { currentSprint, MARK, offReason } from "./standupLayout.js";

const data = (over: Partial<AvailabilityResponse> = {}): AvailabilityResponse => ({
  group: { id: 5, path: "my-team", name: "My Team" },
  from: "2026-11-23",
  to: "2026-11-29",
  me: { gitlabUserId: 3, lead: false },
  people: [
    {
      gitlabUserId: 3,
      username: "sam",
      name: "Sam",
      avatarUrl: null,
      lead: false,
      pattern: [1, 1, 1, 1, 0, 0, 0],
      patternSet: true,
    },
  ],
  timeOff: [],
  holidays: [],
  types: LEGACY_TIME_OFF_TYPES,
  ...over,
});

describe("offReason", () => {
  it("says why someone isn't working, or null when they are", () => {
    expect(offReason(data(), 3, "2026-11-23")).toBeNull();
    expect(offReason(data(), 3, "2026-11-27")).toBe("not one of your working days");
    expect(
      offReason(
        data({ holidays: [{ date: "2026-11-24", name: "Founders' Day", calendarId: "c" }] }),
        3,
        "2026-11-24",
      ),
    ).toBe("a public holiday (Founders' Day)");
    const exam = {
      id: "t",
      gitlabUserId: 3,
      kind: "exam" as const,
      startDate: "2026-11-25",
      endDate: "2026-11-25",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy: 3,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    expect(offReason(data({ timeOff: [exam] }), 3, "2026-11-25")).toBe("exam");
    // A morning off still leaves the afternoon to work.
    expect(offReason(data({ timeOff: [{ ...exam, portion: "am" }] }), 3, "2026-11-25")).toBeNull();
  });

  it("gives the pattern as the reason before any time off on that day", () => {
    const leave = {
      id: "t",
      gitlabUserId: 3,
      kind: "leave" as const,
      startDate: "2026-11-23",
      endDate: "2026-11-29",
      portion: "full" as const,
      reachable: false,
      note: "",
      createdBy: 3,
      updatedAt: "2026-11-01T00:00:00Z",
    };
    expect(offReason(data({ timeOff: [leave] }), 3, "2026-11-27")).toBe(
      "not one of your working days",
    );
    expect(offReason(data({ timeOff: [leave] }), 3, "2026-11-24")).toBe("leave");
  });

  it("gives every mark words, not just a colour", () => {
    for (const m of Object.values(MARK)) expect(m.label.length).toBeGreaterThan(0);
  });
});

describe("currentSprint", () => {
  const m = (
    title: string,
    startDate: string | null,
    dueDate: string | null,
    state = "active",
  ) => ({
    title,
    state,
    startDate,
    dueDate,
  });
  it("picks the sprint running today, not the latest one", () => {
    // GitLab's order: latest due first.
    const list = [
      m("Sprint 13", "2026-11-30", "2026-12-11"),
      m("Sprint 12", "2026-11-16", "2026-11-27"),
      m("Sprint 11", "2026-11-02", "2026-11-13", "closed"),
    ];
    expect(currentSprint(list, "2026-11-23")?.title).toBe("Sprint 12");
    // Between sprints: the next one due.
    expect(currentSprint(list, "2026-11-28")?.title).toBe("Sprint 13");
    expect(currentSprint([m("Undated", null, null)], "2026-11-23")?.title).toBe("Undated");
    expect(currentSprint([], "2026-11-23")).toBeNull();
  });
});

describe("postedMessage", () => {
  it("says where the standup went, and what failed", async () => {
    const { postedMessage } = await import("./Today.js");
    const base = {
      gitlabUserId: 3,
      date: "2026-11-23",
      milestone: null,
      tickets: [],
      done: "",
      next: "",
      blockers: "",
      rag: "green" as const,
      notWorking: false,
      updatedAt: "2026-11-23T09:00:00Z",
    };
    expect(postedMessage({ ...base, shared: { chat: null, comments: [] } })).toBe("Posted.");
    expect(
      postedMessage({
        ...base,
        shared: {
          chat: { ok: true, error: null, draftId: null },
          comments: [
            { ref: "my-team/core#1", ok: true, error: null, draftId: null },
            { ref: "my-team/core#2", ok: false, error: "GitLab answered 403", draftId: null },
          ],
        },
      }),
    ).toBe(
      "Posted. Sent to the chat. Commented on my-team/core#1. No comment on my-team/core#2: GitLab answered 403.",
    );
    // An agent's shares became drafts (#31).
    expect(
      postedMessage({
        ...base,
        shared: {
          chat: { ok: false, error: null, draftId: "d1" },
          comments: [{ ref: "my-team/core#1", ok: false, error: null, draftId: "d2" }],
        },
      }),
    ).toBe(
      "Posted. The chat post is waiting for approval in the Inbox. Comments on my-team/core#1 are waiting in the Inbox.",
    );
  });
});

describe("standup page texts", () => {
  it("names the day and counts the sprint's working days", async () => {
    const { longDay, sprintDay } = await import("./Today.js");
    expect(longDay("2026-12-01")).toBe("Tue 1 Dec");
    const sprint = { startDate: "2026-11-09", dueDate: "2026-12-04" };
    expect(sprintDay(sprint, "2026-12-01")).toEqual({ n: 17, total: 20 });
    expect(sprintDay(sprint, "2026-12-05")).toBeNull();
    expect(sprintDay({ startDate: null, dueDate: null }, "2026-12-01")).toBeNull();
  });

  it("tags each person's day: RAG and time, not working, off with a reason, or not posted", async () => {
    const { dayTag } = await import("./Today.js");
    const entry = {
      gitlabUserId: 1,
      date: "2026-12-01",
      milestone: null,
      tickets: [],
      done: "",
      next: "",
      blockers: "",
      rag: "amber" as const,
      notWorking: false,
      updatedAt: "2026-12-01T08:10:00",
    };
    expect(dayTag(entry, "posted", null)).toEqual({ text: "Amber · 08:10", tone: "amber" });
    expect(dayTag({ ...entry, rag: null, notWorking: true }, "posted", null).text).toBe(
      "Not working",
    );
    expect(dayTag(undefined, "off", "exam")).toEqual({ text: "Off: exam", tone: "plain" });
    expect(dayTag(undefined, "due", null)).toEqual({ text: "Not posted", tone: "accent" });
  });
});
