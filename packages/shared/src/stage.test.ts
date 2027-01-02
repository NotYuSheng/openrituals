import { describe, expect, it } from "vitest";
import { DEFAULT_TEAM_SETTINGS } from "./rag.js";
import type { SprintItem } from "./sprints.js";
import {
  freeTodoLabels,
  labelAsSpelled,
  type StageRules,
  stageAdvice,
  ticketStage,
  ticketStages,
} from "./stage.js";

const D = DEFAULT_TEAM_SETTINGS;
const rules = (planning: Partial<StageRules["planning"]> = {}): StageRules => ({
  ...D,
  planning: {
    ...D.planning,
    backlogLabel: "status::Backlog",
    unsortedLabels: ["status::Draft"],
    ...planning,
  },
});
const sam = { username: "sam", name: "Sam", avatarUrl: null };
const ticket = (labels: string[], over: Partial<SprintItem> = {}): SprintItem => ({
  ref: "my-team/core#1",
  iid: 1,
  projectPath: "my-team/core",
  title: "A ticket",
  type: "Issue",
  state: "open",
  webUrl: "https://gitlab.example.com/1",
  assignees: [sam],
  labels,
  startDate: null,
  dueDate: null,
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: null,
  ...over,
});
const said = (i: SprintItem, inSprint = true, r = rules()) =>
  stageAdvice(i, r, inSprint).map((a) => a.problem);

describe("labels to write", () => {
  it("are spelled as GitLab has them, and To Do never means two things", () => {
    expect(labelAsSpelled(["bug", "status::To Do"], "status::to do")).toBe("status::To Do");
    expect(labelAsSpelled(["bug"], "status::to do")).toBeNull();
    expect(freeTodoLabels(rules({ todoLabels: ["To Do", "x"], backlogLabel: "to do" }))).toEqual([
      "x",
    ]);
  });
});

describe("ticketStage", () => {
  it("names each stage from the team's labels, in any case", () => {
    const at = (l: string) => ticketStage(ticket([l]), rules()).stage;
    expect(
      ["draft", "backlog", "to do", "in progress", "review", "done", "closed"].map((s) =>
        at(`Status::${s}`),
      ),
    ).toEqual(["draft", "backlog", "todo", "in_progress", "review", "done", "closed"]);
    expect(at("frontend")).toBeNull();
  });

  it("keeps blocked beside the stage, and a closed ticket done unless labelled Closed", () => {
    expect(ticketStage(ticket(["blocked", "status::In Progress"]), rules())).toEqual({
      stage: "in_progress",
      held: ["blocked"],
    });
    const closed = { state: "closed" as const };
    expect(ticketStage(ticket(["status::Review"], closed), rules()).stage).toBe("done");
    expect(ticketStage(ticket(["status::Closed"], closed), rules()).stage).toBe("closed");
  });

  it("leaves a label the team already uses for another stage with that one", () => {
    const r = rules({ unsortedLabels: ["status::To Do"] });
    expect(ticketStages(ticket(["status::To Do"]), r)).toEqual(["draft"]);
  });

  it("counts Ready only alone", () => {
    expect(ticketStages(ticket(["ready"]), rules())).toEqual(["ready"]);
    expect(ticketStages(ticket(["ready", "status::Backlog"]), rules())).toEqual(["backlog"]);
  });
});

describe("stageAdvice", () => {
  it("says nothing about tickets that are where they should be", () => {
    expect(said(ticket(["status::To Do"]))).toEqual([]);
    expect(said(ticket(["status::In Progress", "blocked"]))).toEqual([]);
    expect(said(ticket(["status::Draft"]), false)).toEqual([]);
    expect(said(ticket(["status::Backlog"], { assignees: [] }), false)).toEqual([]);
    const tasks = { done: 3, total: 3 };
    expect(said(ticket(["status::Done"], { state: "closed", tasks }))).toEqual([]);
  });

  it("points out Draft and Backlog in a sprint, with the whole fix", () => {
    expect(stageAdvice(ticket(["status::Draft"], { assignees: [] }), rules(), true)).toEqual([
      {
        problem: "Draft, but planned into a sprint",
        fix: "Refine it, then assign it, then change it to To Do. Or take it out of the sprint",
      },
    ]);
    expect(stageAdvice(ticket(["status::Backlog"], { timeSpent: 60 }), rules(), true)[0]?.fix).toBe(
      "Change it to In progress: time is logged on it. Or take it out of the sprint",
    );
  });

  it("points out work in no sprint or with nobody on it", () => {
    expect(said(ticket(["status::In Progress"], { assignees: [] }), false)).toEqual([
      "In progress, but not in a sprint and nobody assigned",
    ]);
    // One thing to do, that doesn't lead to another warning.
    expect(stageAdvice(ticket(["status::To Do"], { timeSpent: 60 }), rules(), false)).toEqual([
      {
        problem: "To Do in no sprint, but time is logged on it",
        fix: "Add it to the sprint and change it to In progress, or change it to Backlog and take the assignee off",
      },
    ]);
    expect(said(ticket(["status::To Do"], { timeSpent: 60 }))).toEqual([
      "To Do, but time is logged on it",
    ]);
    expect(said(ticket(["status::Backlog"]), false)).toEqual(["Backlog, but already assigned"]);
    expect(said(ticket(["status::Backlog"]), false, rules({ backlogUnassigned: false }))).toEqual(
      [],
    );
    // An account the team says isn't a person doesn't count as someone on it.
    const bot = { ...rules(), members: { notPeople: ["SAM"] } };
    expect(said(ticket(["status::Review"]), true, bot)).toEqual(["Review, with nobody assigned"]);
  });

  it("points out two statuses, none, and one left behind on a closed ticket", () => {
    expect(said(ticket(["status::Draft", "status::To Do"]))).toEqual([
      "Has 2 statuses: Draft, To Do",
    ]);
    expect(said(ticket([]))).toEqual(["No status"]);
    expect(said(ticket(["blocked"]))).toEqual([]);
    // In no sprint, it's only not sorted yet.
    expect(said(ticket([]), false)).toEqual([]);
    expect(said(ticket(["status::Backlog"], { state: "closed" }))).toEqual([
      "Closed in GitLab, but still Backlog",
    ]);
    const all = ["status::Backlog", "status::To Do", "status::Review"];
    expect(said(ticket(all, { state: "closed" }))).toEqual([
      "Closed in GitLab, but still Backlog, To Do and Review",
    ]);
    expect(said(ticket(["status::Done"]))).toEqual(["Done, but still open"]);
  });

  it("speaks of the team's own statuses, and never one it doesn't have", () => {
    const own = rules({ unsortedLabels: ["status::To Do"], backlogLabel: null });
    expect(said(ticket(["status::To Do"]), true, own)).toEqual([]);
    expect(stageAdvice(ticket([]), own, true)[0]?.fix).toBe("Add In progress once it's started");
    expect(stageAdvice(ticket(["doing"]), own, false)[0]?.fix).toBe(
      "Add it to the sprint it's being worked on in",
    );
    const refine = rules({ backlogLabel: "status::In Refinement" });
    expect(said(ticket(["status::In Refinement"]), true, refine)).toEqual([
      "In Refinement, but planned into a sprint",
    ]);
  });

  it("checks a ticket that's only Ready once it's in a sprint", () => {
    const over = { assignees: [], timeSpent: 60 };
    expect(said(ticket(["ready"], over), false)).toEqual([]);
    expect(said(ticket(["ready"], over))).toEqual([
      "Ready, but time is logged on it",
      "Ready, with nobody assigned",
    ]);
  });

  it("counts boxes left open on ended work", () => {
    const over = { state: "closed" as const, tasks: { done: 1, total: 10 } };
    expect(said(ticket(["status::Closed"], over))).toEqual([
      "Closed, with 9 of 10 boxes not ticked",
    ]);
    // A team that doesn't label what's done isn't held to it.
    expect(said(ticket([], over))).toEqual([]);
  });

  it("asks for somebody on an epic in progress, by label or type", () => {
    const nobody = { assignees: [] };
    const epic = ticket(["epic", "status::In Progress"], nobody);
    expect(stageAdvice(epic, rules(), false)).toEqual([
      { problem: "In progress, but nobody assigned", fix: "Assign whoever is leading it" },
    ]);
    expect(said(ticket(["status::In Progress"], { ...nobody, type: "Epic" }), false)).toHaveLength(
      1,
    );
    expect(said({ ...epic, state: "closed" }, false)).toEqual([]);
    expect(said(epic, false, rules({ epicsAssigned: false }))).toEqual([]);
  });

  it("asks whoever closed a ticket as not needed to say why, when nothing does", () => {
    const closed = { state: "closed" as const };
    const dropped = ticket(["status::Closed"], closed);
    const advice = (i: SprintItem, by: typeof sam | null, r = rules()) =>
      stageAdvice(i, r, true, { by });
    expect(advice(dropped, { ...sam, name: "Alex" })).toEqual([
      {
        problem: "Closed, with no comment saying why",
        fix: "For Alex, who closed it: add a comment saying why it isn't needed any more",
      },
    ]);
    expect(advice(dropped, null)[0]?.fix).toBe("Add a comment saying why it isn't needed any more");
    expect(said(dropped)).toEqual([]);
    // Done says it all; and a team can turn this off.
    expect(advice(ticket(["status::Done"], closed), sam)).toEqual([]);
    expect(advice(dropped, sam, rules({ closedNeedsComment: false }))).toEqual([]);
  });

  it("leaves out epics and merge requests, and everything when turned off", () => {
    expect(said(ticket(["epic", "status::In Progress"]), false)).toEqual([]);
    expect(said(ticket(["epic", "status::Draft"], { assignees: [] }), false)).toEqual([]);
    expect(said(ticket([], { type: "MergeRequest" }))).toEqual([]);
    expect(said(ticket([]), true, rules({ checkStatuses: false }))).toEqual([]);
  });
});
