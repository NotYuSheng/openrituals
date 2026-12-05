import { createContext, useContext, useState } from "react";

const AVATARS = ["#0F766E", "#7C3AED", "#3B4350", "#2557D6", "#B45309", "#BE185D"];
/** Their colour: by GitLab user ID, or (where only a username is known) by username. */
const avatarColour = (id: number | string) =>
  AVATARS[
    (typeof id === "number"
      ? id
      : [...id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7)) % AVATARS.length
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

/** Whether a picture may be shown: any, or only from GitLab's own address. */
export function avatarAllowed(url: string, policy: AvatarPolicy): boolean {
  if (policy.outside) return true;
  if (!policy.gitlabUrl) return false;
  try {
    return new URL(url, policy.gitlabUrl).origin === new URL(policy.gitlabUrl).origin;
  } catch {
    return false;
  }
}

/**
 * A person's GitLab picture (#212), or their initial on their colour when they have none, it
 * isn't allowed here, or it can't load (a private GitLab that needs sign-in, offline). Always
 * decorative: their name is beside it.
 */
export function Avatar({
  id,
  name,
  url = null,
  size = 32,
  className,
}: {
  id: number | string;
  name: string;
  url?: string | null;
  size?: number;
  className?: string;
}) {
  const policy = useContext(AvatarPolicyContext);
  // The picture that failed, so a new one (a changed avatar) is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  const src = url && url !== failed && avatarAllowed(url, policy) ? url : null;
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-bold text-white ${className ?? ""}`}
      style={{ width: size, height: size, background: avatarColour(id), fontSize: size * 0.4 }}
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
