import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ThreadCard } from "./StandupThread.js";

const card = (mine: boolean) =>
  renderToStaticMarkup(
    <ThreadCard
      mine={mine}
      person={{ gitlabUserId: 2, name: "Sam", avatarUrl: null }}
      label={mine ? "Your message" : "Sam's message"}
      meta="09:00"
    >
      Hello
    </ThreadCard>,
  );

describe("ThreadCard, yours set apart (#548)", () => {
  it("names yours You, on the other side, without your picture", () => {
    const out = card(true);
    expect(out).toContain('<strong class="font-semibold">You</strong>');
    expect(out).not.toContain(">Sam<");
    expect(out).toContain("ml-8");
    expect(out).not.toContain("rounded-full");
  });

  it("keeps others' name and picture", () => {
    const out = card(false);
    expect(out).toContain(">Sam<");
    expect(out).toContain("rounded-full");
    expect(out).not.toContain("ml-8");
  });
});
