import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Avatar, AvatarPolicyContext, avatarAllowed } from "./Avatar.js";

const GITLAB = "https://gitlab.example.com";

describe("Avatar (#212)", () => {
  it("shows the GitLab picture, decorative", () => {
    const html = renderToStaticMarkup(
      <Avatar id={3} name="Sam" url={`${GITLAB}/uploads/sam.png`} size={36} />,
    );
    expect(html).toContain(`src="${GITLAB}/uploads/sam.png"`);
    expect(html).toContain('alt=""');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("width:36px");
    expect(html).toContain("rounded-full");
  });

  it("shows the initial without a picture", () => {
    const html = renderToStaticMarkup(<Avatar id="sam" name="sam" />);
    expect(html).not.toContain("<img");
    expect(html).toContain(">S<");
  });

  it("keeps to GitLab's own pictures when outside ones are off", () => {
    const policy = { gitlabUrl: GITLAB, outside: false };
    expect(avatarAllowed(`${GITLAB}/uploads/a.png`, policy)).toBe(true);
    expect(avatarAllowed("/uploads/a.png", policy)).toBe(true);
    expect(avatarAllowed("https://www.gravatar.com/avatar/abc", policy)).toBe(false);
    expect(avatarAllowed("https://www.gravatar.com/avatar/abc", { ...policy, outside: true })).toBe(
      true,
    );
    const html = renderToStaticMarkup(
      <AvatarPolicyContext.Provider value={policy}>
        <Avatar id={1} name="Alex" url="https://www.gravatar.com/avatar/abc" />
      </AvatarPolicyContext.Provider>,
    );
    expect(html).not.toContain("<img");
    expect(html).toContain(">A<");
  });
});
