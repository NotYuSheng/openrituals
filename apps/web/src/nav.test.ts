import type { Draft } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { auditQuery } from "./Audit.js";
import { changeLink } from "./Inbox.js";
import { conversationAddress, pageHref, pageOf, readGroup, SECTIONS, sectionOf } from "./nav.js";

describe("navigation", () => {
  it("maps paths to pages", () => {
    expect(pageOf("/")).toBe("roadmap");
    expect(pageOf("/team")).toBe("availability");
    // Notifications are part of the Inbox (#554).
    expect(pageOf("/notifications")).toBe("inbox");
    // The team conversation has its own page (#557); links to a message on Today or Standup go there.
    expect(pageOf("/conversation")).toBe("conversation");
    expect(pageOf("/rituals/standup", "?group=g&message=m1")).toBe("conversation");
    expect(pageOf("/today", "?message=m1")).toBe("conversation");
    expect(pageOf("/rituals/standup", "?group=g")).toBe("standup");
    expect(conversationAddress("/rituals/standup", "?group=g&message=m1")).toBe(
      "/conversation?group=g&message=m1",
    );
    expect(conversationAddress("/conversation", "?group=g&message=m1")).toBeNull();
    expect(conversationAddress("/today", "?group=g")).toBeNull();
    expect(pageOf("/team/")).toBe("availability");
    expect(pageOf("/team/settings")).toBe("settings");
    expect(pageOf("/health")).toBe("health");
    expect(pageOf("/calendar")).toBe("calendar");
    expect(pageOf("/today/")).toBe("today");
    expect(pageOf("/rituals")).toBe("session");
    expect(pageOf("/rituals/standup")).toBe("standup");
    expect(pageOf("/rituals/planning")).toBe("planning");
    expect(pageOf("/rituals/retro")).toBe("retro");
    expect(pageOf("/anything-else")).toBe("roadmap");
  });

  it("still opens links from before the sections existed", () => {
    expect(pageOf("/sprint")).toBe("roadmap");
    expect(pageOf("/", "?group=x&view=plan")).toBe("planning");
    expect(pageOf("/sprint", "?view=plan")).toBe("planning");
    expect(pageOf("/rituals", "?view=retro")).toBe("retro");
    expect(pageOf("/team", "?view=calendar")).toBe("calendar");
  });

  it("puts each page in one section, Today in none", () => {
    expect(sectionOf("today")).toBeNull();
    expect(sectionOf("planning")).toBe("rituals");
    expect(sectionOf("calendar")).toBe("sprint");
    expect(sectionOf("settings")).toBe("team");
    expect(sectionOf("audit")).toBe("team");
    expect(pageOf("/team/audit")).toBe("audit");
    // One update's page (#162) sits with the standups.
    expect(pageOf("/rituals/standup/update")).toBe("update");
    expect(sectionOf("update")).toBe("rituals");
    expect(pageHref("update", "my-team", { person: "sam", date: "2026-12-05" })).toBe(
      "/rituals/standup/update?group=my-team&person=sam&date=2026-12-05",
    );
    const all = SECTIONS.flatMap((s) => s.pages);
    expect(new Set(all).size).toBe(all.length);
  });

  it("reads the group from the URL, falling back to the default", () => {
    expect(readGroup("?group=my-org%2Fapp&by=status", "my-team")).toBe("my-org/app");
    expect(readGroup("?group=", "my-team")).toBe("my-team");
    expect(readGroup("", null)).toBe("");
  });

  it("builds page links that carry only the group", () => {
    expect(pageHref("availability", "my-org/app")).toBe("/rituals/availability?group=my-org%2Fapp");
    // Its old home still opens it (#415).
    expect(pageOf("/rituals/availability")).toBe("availability");
    expect(pageHref("roadmap", "")).toBe("/");
    expect(pageHref("planning", "g")).toBe("/rituals/planning?group=g");
    expect(pageHref("planning", "g", { milestone: "gid://gitlab/Milestone/3" })).toBe(
      "/rituals/planning?group=g&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F3",
    );
  });
});

describe("draft change links", () => {
  const draft = (changeIn: Draft["changeIn"]): Draft => ({
    id: "d1",
    kind: "gitlab_change",
    group: "my-team",
    title: "Commit the sprint plan",
    preview: "",
    editable: false,
    agent: "bot",
    createdAt: "2026-12-01T09:00:00Z",
    expiresAt: "2026-12-08T09:00:00Z",
    status: "pending",
    result: null,
    changeIn,
  });
  it("opens the page, sprint or retro a GitLab change is read from", () => {
    expect(changeLink(draft(null))).toBeNull();
    expect(
      changeLink(draft({ page: "session", milestone: "gid://gitlab/Milestone/2", retro: null })),
    ).toMatchObject({
      name: "Sprint session",
      href: "/rituals?group=my-team&milestone=gid%3A%2F%2Fgitlab%2FMilestone%2F2",
    });
    expect(changeLink(draft({ page: "retro", milestone: null, retro: "r1" }))?.href).toBe(
      "/rituals/retro?group=my-team&retro=r1",
    );
  });
});

describe("audit filters", () => {
  it("asks for whole days in the viewer's time zone", () => {
    const q = auditQuery("my-team", {
      made: "agents",
      person: " sam ",
      outcome: "",
      from: "2026-12-05",
      to: "2026-12-05",
    });
    expect(q.get("made")).toBe("agents");
    expect(q.get("person")).toBe("sam");
    expect(q.has("outcome")).toBe(false);
    expect(new Date(q.get("from") ?? "").getTime()).toBe(new Date(2026, 11, 5).getTime());
    expect(new Date(q.get("to") ?? "").getTime()).toBe(new Date(2026, 11, 6).getTime());
  });
});

describe("ritual groups (#293)", () => {
  it("says what each page is for, and lists the retro before the session too (#378)", async () => {
    const { ritualGroups } = await import("./nav.js");
    const [, before, session] = ritualGroups(null, { order: "write_first", voting: "decide" });
    expect(before?.pages).toEqual(["prep", "availability", "review", "retro"]);
    expect(before?.hints.retro).toBe("Write your retro cards");
    // Refinement is the Review's step (#428).
    expect(before?.hints.review).toBe("Your tickets, and the next sprint's");
    expect(session?.pages).toEqual(["session", "review", "retro", "planning"]);
    expect(session?.hints.retro).toBe("Last actions, Decide");
    // Every page listed has a line saying what it's for.
    for (const g of ritualGroups(null, { order: "write_first", voting: "decide" })) {
      for (const p of g.pages) expect(g.hints[p], `${g.id}:${p}`).toBeTruthy();
    }
    // Written in the session the usual way round: the retro once, in the session.
    const usual = ritualGroups(null);
    expect(usual[1]?.pages).not.toContain("retro");
    // The usual way round, with dot votes: the steps as the retro page names them.
    expect(usual[2]?.hints.retro).toBe("Last actions, Write, Vote, Actions");
    // A retro held before the session (not in the agenda): once, before it.
    const apart = ritualGroups(["review", "plan"], { order: "write_first", voting: "decide" });
    expect(apart[1]?.pages.filter((p) => p === "retro")).toHaveLength(1);
    expect(apart[2]?.pages).not.toContain("retro");
    expect(apart[1]?.hints.retro).toBe("The retro, held before the session");
  });

  it("follows the team's agenda: what's in the session, and what comes before it", async () => {
    const { ritualGroups } = await import("./nav.js");
    const pages = (agenda: string[] | null) => ritualGroups(agenda).map((g) => [g.name, g.pages]);
    // The default agenda (#357): refinement before the session, as the Review's step (#428).
    expect(pages(null)).toEqual([
      ["Every day", ["standup"]],
      ["Before the session", ["prep", "availability", "review"]],
      ["In the session", ["session", "review", "retro", "planning"]],
    ]);
    // A team that refines in the session: that's the Review's too (#428).
    expect(pages(["review", "retro", "refine", "plan"])[2]).toEqual([
      "In the session",
      ["session", "review", "retro", "planning"],
    ]);
    // The retro the day before, refinement ahead: review and planning in the session.
    expect(pages(["review", "plan"])).toEqual([
      ["Every day", ["standup"]],
      ["Before the session", ["prep", "availability", "review", "retro"]],
      ["In the session", ["session", "review", "planning"]],
    ]);
    // Names like built-in object keys are parts like any other.
    expect(pages(["constructor", "toString", "__proto__", "plan"])[2]).toEqual([
      "In the session",
      ["session", "planning", "review"],
    ]);
    // A team's own parts have no page; review and planning are always listed.
    expect(pages(["demo", "retro"])).toEqual([
      ["Every day", ["standup"]],
      ["Before the session", ["prep", "availability", "review"]],
      ["In the session", ["session", "retro", "review", "planning"]],
    ]);
  });

  it("opens the new pages by their addresses", async () => {
    const { pageOf } = await import("./nav.js");
    expect(pageOf("/rituals/prep")).toBe("prep");
    expect(pageOf("/rituals/review")).toBe("review");
    expect(pageOf("/rituals/refinement")).toBe("refine");
    expect(pageOf("/rituals")).toBe("session");
  });
});

describe("the sidebar link marked for a page listed twice (#426)", () => {
  it("is the open step's group's, when the page is listed there; else the first", async () => {
    const { marksCurrent } = await import("./nav.js");
    const both = ["before", "session"];
    // Listed twice, the step in the session: the session's link, not the first.
    expect(marksCurrent({ said: "session", listedIn: both, group: "before", first: true })).toBe(
      false,
    );
    expect(marksCurrent({ said: "session", listedIn: both, group: "session", first: false })).toBe(
      true,
    );
    // Listed once, in the other group: its only link stays marked.
    expect(
      marksCurrent({ said: "session", listedIn: ["before"], group: "before", first: true }),
    ).toBe(true);
    // Nothing said yet: the first link.
    expect(marksCurrent({ said: undefined, listedIn: both, group: "before", first: true })).toBe(
      true,
    );
    expect(marksCurrent({ said: undefined, listedIn: both, group: "session", first: false })).toBe(
      false,
    );
  });

  it("keeps what was said for a sidebar drawn later, until the page closes", async () => {
    const { sayStepWhen, stepWhenStore } = await import("./nav.js");
    let calls = 0;
    const stop = stepWhenStore.subscribe(() => calls++);
    sayStepWhen("retro", "session");
    expect(stepWhenStore.get().retro).toBe("session");
    sayStepWhen("retro", "session"); // the same again: no news
    expect(calls).toBe(1);
    sayStepWhen("retro", undefined);
    expect(stepWhenStore.get().retro).toBeUndefined();
    stop();
  });
});

describe("old Refinement addresses (#428)", () => {
  it("go to the Review's Refine step, keeping the team and sprint", async () => {
    const { refineAddress } = await import("./nav.js");
    const to = refineAddress("/rituals/refinement", "?group=my-team&milestone=m%2F2") ?? "";
    const url = new URL(to, "http://x");
    expect(url.pathname).toBe("/rituals/review");
    expect([...url.searchParams.entries()]).toEqual([
      ["group", "my-team"],
      ["step", "refine"],
      ["milestone", "m/2"],
    ]);
    // Any other address stays as it is.
    expect(refineAddress("/rituals/retro", "?group=my-team")).toBeNull();
  });
});
