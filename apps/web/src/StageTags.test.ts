import { type CheckedTicket, DEFAULT_TEAM_SETTINGS, type SprintItem } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { sprintFixes } from "./StageTags.js";

const person = (username: string) => ({ username, name: username, avatarUrl: null });
const [alex, sam, jordan] = [person("alex"), person("sam"), person("jordan")];
const dropped: SprintItem = {
  ref: "my-team/core#1",
  iid: 1,
  projectPath: "my-team/core",
  title: "A ticket",
  type: "Issue",
  state: "closed",
  webUrl: "https://gitlab.example.com/1",
  assignees: [sam],
  labels: ["status::Closed"],
  startDate: null,
  dueDate: null,
  timeEstimate: 0,
  timeSpent: 0,
  closedAt: "2026-11-28T10:00:00.000Z",
};
const found = (by: typeof alex | null): CheckedTicket[] => [
  { ...dropped, stage: "closed", advice: [], unexplained: { by } },
];
const refs = (items: SprintItem[], by: typeof alex | null, only: typeof alex | null) =>
  sprintFixes(items, found(by), DEFAULT_TEAM_SETTINGS, only).map((i) => i.ref);

describe("sprintFixes", () => {
  it("asks for the missing comment of whoever closed the ticket", () => {
    expect(refs([dropped], alex, null)).toEqual(["my-team/core#1"]);
    // Sam was assigned, Alex closed it: on Alex's roadmap, not Sam's nor Jordan's.
    expect(refs([], alex, alex)).toEqual(["my-team/core#1"]);
    expect(refs([dropped], alex, sam)).toEqual([]);
    expect(refs([], alex, jordan)).toEqual([]);
  });

  it("asks whoever was assigned when GitLab doesn't say who closed it", () => {
    expect(refs([dropped], null, sam)).toEqual(["my-team/core#1"]);
    expect(refs([], null, jordan)).toEqual([]);
  });
});
