import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TeamConversationPanel } from "./TeamConversation.js";

const refTeam = {
  choices: [],
  projects: ["my-team/core"],
  groupPath: "my-team",
  people: ["alex", "sam"],
  peopleChoices: [],
  myChoices: [],
};
const html = (note: string | null) =>
  renderToStaticMarkup(
    <TeamConversationPanel
      group="my-team"
      milestone="gid://gitlab/Milestone/1"
      me={2}
      lead={false}
      refTeam={refTeam}
      note={note}
    />,
  );

describe("TeamConversationPanel on a later day (#530)", () => {
  // It reads a linked ?message= from the address as it renders.
  beforeAll(() => {
    vi.stubGlobal("window", {
      location: { search: "", href: "http://localhost/today?group=my-team" },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
  });

  it("says when the day shown is in another sprint than the conversation's", () => {
    const out = html(
      "Tue 22 Dec is in Sprint 4; this is the current sprint's conversation (Sprint 3).",
    );
    expect(out).toContain("Team conversation");
    expect(out).toContain(
      "Tue 22 Dec is in Sprint 4; this is the current sprint&#x27;s conversation",
    );
  });

  it("says nothing extra otherwise", () => {
    expect(html(null)).not.toContain("this is the current sprint");
  });
});
