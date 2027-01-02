import type { SessionTicket } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { workByPerson, workCounts } from "./ReviewPeople.js";

const person = (username: string, name: string) => ({ username, name, avatarUrl: null });
const alex = person("alex", "Alex");
const sam = person("sam", "Sam");

const t = (
  ref: string,
  outcome: SessionTicket["outcome"],
  assignees: ReturnType<typeof person>[],
  more: Partial<SessionTicket> = {},
): SessionTicket => ({
  ref,
  title: ref,
  webUrl: "",
  assignees,
  state: outcome === "done" ? "closed" : "open",
  planned: true,
  inMilestone: true,
  estimate: 0,
  spent: 0,
  outcome,
  pastDue: false,
  blocked: false,
  blocker: null,
  ...more,
});

describe("each person's work (#456)", () => {
  it("groups tickets by person, by name, with the unassigned last", () => {
    const people = workByPerson([
      t("core#1", "not_started", [sam]),
      t("core#2", "done", [sam]),
      t("core#3", "partly", []),
      t("core#4", "partly", [alex, sam]),
      t("core#5", "done", [alex]),
    ]);
    expect(people.map((p) => p.name)).toEqual(["Alex", "Sam", "No one assigned"]);
    // Done, then partly, then not started; a shared ticket under both.
    expect(people[0]?.tickets.map((x) => x.ref)).toEqual(["core#5", "core#4"]);
    expect(people[1]?.tickets.map((x) => x.ref)).toEqual(["core#2", "core#4", "core#1"]);
    expect(people[2]).toMatchObject({ username: null, tickets: [{ ref: "core#3" }] });
  });

  it("keeps tickets taken out of the sprint last, and drops ones never in it", () => {
    const people = workByPerson([
      t("core#1", "not_started", [alex], { inMilestone: false }),
      t("core#2", "not_started", [alex]),
      t("core#3", "done", [alex], { planned: false, inMilestone: false }),
    ]);
    expect(people[0]?.tickets.map((x) => x.ref)).toEqual(["core#2", "core#1"]);
  });

  it("gives someone with notes to present and no tickets a turn", () => {
    const notes = (username: string, name: string) => ({
      username,
      name,
      avatarUrl: null,
      text: "Hello",
      at: "2026-11-27T09:00:00Z",
    });
    const people = workByPerson([], [notes("sam", "Sam"), notes("alex", "Alex")]);
    expect(people.map((p) => [p.username, p.tickets.length])).toEqual([
      ["alex", 0],
      ["sam", 0],
    ]);
  });

  it("says how far each person's tickets got, leaving out what there's none of", () => {
    expect(
      workCounts([
        t("a", "done", []),
        t("b", "done", []),
        t("c", "not_started", []),
        t("d", "partly", [], { inMilestone: false }),
      ]),
    ).toBe("2 done · 1 not started");
    expect(workCounts([t("a", "partly", [])])).toBe("1 partly done");
    expect(workCounts([])).toBe("No tickets left in the sprint");
  });
});
