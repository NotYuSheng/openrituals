import { DEFAULT_TEAM_SETTINGS, type SprintItem } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { firstLine, notUpToDate } from "./prep-checks.js";

const ticket = (over: Partial<SprintItem> = {}): SprintItem => ({
  ref: "my-team/core#5",
  iid: 5,
  projectPath: "my-team/core",
  title: "Promote the fix",
  type: "Issue",
  state: "open",
  webUrl: "",
  assignees: [{ username: "sam", name: "Sam", avatarUrl: null }],
  labels: [],
  startDate: null,
  dueDate: null,
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: null,
  ...over,
});
const day = "2026-12-07";
const why = (over: Partial<SprintItem>, settings = DEFAULT_TEAM_SETTINGS) =>
  notUpToDate(ticket(over), day, settings);

describe("notUpToDate", () => {
  it("asks about open tickets past their due date or with no status", () => {
    expect(why({ labels: ["doing"], dueDate: "2026-11-03" })).toBe(
      "open past its due date: done, moved or dropped?",
    );
    expect(why({})).toBe("no status label: where does it stand?");
    expect(why({ labels: ["doing"], dueDate: day })).toBeNull();
    // To Do is a status, as on the Roadmap.
    expect(why({ labels: ["status::To Do"] })).toBeNull();
  });

  it("never calls a ticket past due where the due date means finished (#533)", () => {
    const finished = {
      ...DEFAULT_TEAM_SETTINGS,
      planning: { ...DEFAULT_TEAM_SETTINGS.planning, dueDateMeans: "finished" as const },
    };
    expect(why({ labels: ["doing"], dueDate: "2026-11-03" }, finished)).toBeNull();
  });

  it("asks for logged time only once the work has started", () => {
    expect(why({ labels: ["doing"], timeEstimate: 3600 })).toBe("no time logged");
    expect(why({ state: "closed", timeEstimate: 3600 })).toBe("no time logged");
    expect(why({ labels: ["doing"], timeEstimate: 3600, timeSpent: 600 })).toBeNull();
    // Not started: asked for its status, not its time.
    expect(why({ timeEstimate: 3600 })).toBe("no status label: where does it stand?");
  });

  it("counts a waiting ticket as up to date whatever its dates, until it's gone quiet (#273)", () => {
    const waiting = {
      labels: ["status::waiting"],
      dueDate: "2026-11-03",
      timeEstimate: 3600,
    };
    expect(why({ ...waiting, updatedAt: "2026-12-03T10:00:00Z" })).toBeNull();
    expect(why({ ...waiting, updatedAt: "2026-11-07T10:00:00Z" })).toBe(
      "waiting, no change in 30 days: follow up?",
    );
    // Not known (data cached before #273) or turned off: never asks.
    expect(why(waiting)).toBeNull();
    const never = {
      ...DEFAULT_TEAM_SETTINGS,
      rag: { ...DEFAULT_TEAM_SETTINGS.rag, amberWaitingDays: 0 },
    };
    expect(why({ ...waiting, updatedAt: "2026-11-07T10:00:00Z" }, never)).toBeNull();
  });
});

describe("a retro card's title in the checklist (#351)", () => {
  it("keeps the words, dropping only Markdown", () => {
    expect(firstLine("**What:** pairing on the [parser](https://x.dev/p)")).toBe(
      "What: pairing on the parser",
    );
    // Not markup: kept as written.
    expect(firstLine("Fix #123 in parse_args -> retry")).toBe("Fix #123 in parse_args -> retry");
    expect(firstLine("![screenshot](a.png) build broke")).toBe("screenshot build broke");
    expect(firstLine("[wiki](https://en.wikipedia.org/wiki/Foo_(bar)) notes")).toBe("wiki notes");
    expect(firstLine("## Heading\nbody")).toBe("Heading");
    expect(firstLine("- [ ] a *small* `step`")).toBe("a small step");
  });

  it("skips lines that are only markup, and cuts by character", () => {
    expect(firstLine("```ts\nconst x = 1\n```\nReal point")).toBe("Real point");
    expect(firstLine("***\n\nReal point")).toBe("Real point");
    const long = `${"a".repeat(78)}😀😀😀`;
    expect(firstLine(long)).toBe(`${"a".repeat(78)}😀…`);
  });
});
