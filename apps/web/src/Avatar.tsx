import { createContext, useContext, useState } from "react";

const AVATARS = ["#0F766E", "#7C3AED", "#3B4350", "#2557D6", "#B45309", "#BE185D"];

/** Their colour, by name: the one thing every page knows of a person, so it's the same everywhere. */
const avatarColour = (name: string) =>
  AVATARS[
    [...name].reduce((n, ch) => (n * 31 + (ch.codePointAt(0) ?? 0)) >>> 0, 7) % AVATARS.length
  ];

/**
 * Which pictures this instance shows (#212), from /api/v1/meta: all, or (with outside pictures
 * turned off) only ones GitLab itself serves.
 */
export interface AvatarPolicy {
  gitlabUrl: string | null;
  outside: boolean;
}
export const AvatarPolicyContext = createContext<AvatarPolicy>({ gitlabUrl: null, outside: true });

/**
 * Where to load a picture from, or null when it mustn't be: any (a path resolved against
 * GitLab, which served it), or with outside pictures off only GitLab's own.
 */
export function avatarSrc(url: string, policy: AvatarPolicy): string | null {
  let full: URL;
  try {
    full = policy.gitlabUrl ? new URL(url, policy.gitlabUrl) : new URL(url);
  } catch {
    return null;
  }
  if (policy.outside) return full.href;
  if (!policy.gitlabUrl) return null;
  return full.origin === new URL(policy.gitlabUrl).origin ? full.href : null;
}

/**
 * A person's GitLab picture (#212), or their initial on their colour when they have none, it
 * isn't allowed here, or it can't load (a private GitLab that needs sign-in, offline). Always
 * decorative: their name is beside it.
 */
export function Avatar({
  name,
  url = null,
  size = 32,
  className,
}: {
  name: string;
  url?: string | null;
  size?: number;
  className?: string;
}) {
  const policy = useContext(AvatarPolicyContext);
  // The picture that failed, so a new one (a changed avatar) is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  const allowed = url ? avatarSrc(url, policy) : null;
  const src = allowed && allowed !== failed ? allowed : null;
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold text-white ${className ?? ""}`}
      style={{ width: size, height: size, background: avatarColour(name), fontSize: size * 0.4 }}
    >
      {src ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="size-full object-cover"
          onError={() => setFailed(src)}
        />
      ) : (
        (name.trim()[0] ?? "?").toUpperCase()
      )}
    </span>
  );
}
