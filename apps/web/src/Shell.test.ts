import { DEFAULT_TEAM_SETTINGS } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { ruleRows } from "./Shell.js";

describe("team rules on Settings", () => {
  it("reads the defaults in plain words", () => {
    expect(ruleRows(DEFAULT_TEAM_SETTINGS)).toEqual([
      { name: "Planning load limit", value: "80%" },
      { name: "Spike timebox", value: "none" },
      { name: "Product goal", value: "not set" },
      { name: "Amber when past due", value: "1 or more tickets" },
      { name: "Amber when work left is over", value: "1 × days left" },
      { name: "Red when work left is over", value: "1.5 × days left" },
      { name: "Red when a ticket can't fit", value: "on" },
      { name: "Red when a ticket is blocked", value: "on" },
      { name: "Standups", value: "Mon–Fri, async" },
      { name: "Assistance (LLM)", value: "off" },
      { name: "Retros", value: "every sprint, on its last day" },
      { name: "Sprint sessions", value: "every sprint, on its last day" },
      { name: "Standups on tickets", value: "allowed" },
      { name: "Standup deadline", value: "none" },
      { name: "Read receipts on updates", value: "automatic" },
      { name: "Reactions", value: "👍 🎉 👀 🙏 ❤️ 😄" },
      { name: "Done and Doing next required", value: "yes" },
      { name: "Red standups must say what would help", value: "no, asked" },
      { name: "Accounts that aren't people", value: "none" },
      { name: "Agents: chat posts", value: "wait for approval" },
      { name: "Agents: ticket comments", value: "wait for approval" },
      { name: "Agents: GitLab issues", value: "wait for approval" },
      { name: "Agents: GitLab changes", value: "wait for approval" },
      { name: "Agents: new sprints", value: "wait for approval" },
      { name: "Drafts expire after", value: "7 days" },
    ]);
  });

  it("says one day, and keeps the load limit's decimal", () => {
    const rows = ruleRows({
      ...DEFAULT_TEAM_SETTINGS,
      planning: { loadLimit: 0.855, spikeCapDays: 1, productGoal: "" },
    });
    expect(rows[0]?.value).toBe("85.5%");
    expect(rows[1]?.value).toBe("1 day");
  });
});
