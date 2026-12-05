import { describe, expect, it } from "vitest";
import { peopleMatching, typedRef } from "./StandupRefs.js";

describe("what's being typed (#112, #186)", () => {
  it("sees #, ! and @ at a word's start", () => {
    expect(typedRef("Fixed #1", 8)).toMatchObject({ kind: "issue", query: "1", start: 6 });
    expect(typedRef("see !", 5)).toMatchObject({ kind: "mr", query: "" });
    expect(typedRef("ask @al", 7)).toMatchObject({ kind: "person", query: "al", start: 4 });
    expect(typedRef("(@jo.d", 6)).toMatchObject({ kind: "person", query: "jo.d" });
    // Not inside a word or an address.
    expect(typedRef("me@example", 10)).toBeNull();
    expect(typedRef("a#1", 3)).toBeNull();
  });
});

describe("people for @ (#186)", () => {
  const people = [
    { username: "sam", name: "Sam Lee" },
    { username: "alex", name: "Alex Tan" },
    { username: "jordan", name: "Jordan Sam" },
  ];
  it("puts names and usernames starting with it first, then ones containing it", () => {
    expect(peopleMatching(people, "sa").map((p) => p.username)).toEqual(["sam", "jordan"]);
    expect(peopleMatching(people, "TAN").map((p) => p.username)).toEqual(["alex"]);
    expect(peopleMatching(people, "").map((p) => p.username)).toEqual(["alex", "jordan", "sam"]);
    expect(peopleMatching(people, "zz")).toEqual([]);
  });
});

describe("ticket choices (#186)", () => {
  it("marks your issues and merge requests, from one mapping", async () => {
    const { ticketRefChoices } = await import("./useTicketChoices.js");
    const item = (iid: number, who: string) => ({
      ref: `my-team/core#${iid}`,
      projectPath: "my-team/core",
      title: `Issue ${iid}`,
      webUrl: `https://gitlab.example.com/my-team/core/-/issues/${iid}`,
      assignees: [{ username: who }],
    });
    const mr = {
      ref: "my-team/core!3",
      projectPath: "my-team/core",
      title: "MR",
      webUrl: "https://gitlab.example.com/my-team/core/-/merge_requests/3",
    };
    const out = ticketRefChoices([item(1, "alex"), item(2, "sam")], [mr], "sam");
    expect(out.map((c) => `${c.kind} ${c.ref} ${c.mine}`)).toEqual([
      "issue my-team/core#1 false",
      "issue my-team/core#2 true",
      "mr my-team/core!3 true",
    ]);
  });
});
