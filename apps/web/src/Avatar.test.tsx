import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Avatar, AvatarPolicyContext, avatarSrc } from "./Avatar.js";

const GITLAB = "https://gitlab.example.com";

describe("Avatar (#212)", () => {
  it("shows the GitLab picture, decorative", () => {
    const html = renderToStaticMarkup(
      <Avatar name="Sam" url={`${GITLAB}/uploads/sam.png`} size={36} />,
    );
    expect(html).toContain(`src="${GITLAB}/uploads/sam.png"`);
    expect(html).toContain('alt=""');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("width:36px");
    expect(html).toContain("rounded-full");
  });

  it("shows the initial without a picture", () => {
    const html = renderToStaticMarkup(<Avatar name="sam" />);
    expect(html).not.toContain("<img");
    expect(html).toContain(">S<");
  });

  it("keeps to GitLab's own pictures when outside ones are off", () => {
    const policy = { gitlabUrl: GITLAB, outside: false };
    expect(avatarSrc(`${GITLAB}/uploads/a.png`, policy)).toBe(`${GITLAB}/uploads/a.png`);
    // A path is GitLab's: loaded from GitLab, not from OpenRituals.
    expect(avatarSrc("/uploads/a.png", policy)).toBe(`${GITLAB}/uploads/a.png`);
    expect(avatarSrc("https://www.gravatar.com/avatar/abc", policy)).toBeNull();
    expect(avatarSrc("https://www.gravatar.com/avatar/abc", { ...policy, outside: true })).toBe(
      "https://www.gravatar.com/avatar/abc",
    );
    const html = renderToStaticMarkup(
      <AvatarPolicyContext.Provider value={policy}>
        <Avatar name="Alex" url="https://www.gravatar.com/avatar/abc" />
      </AvatarPolicyContext.Provider>,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain(">A<");
  });
});
