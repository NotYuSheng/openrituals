const AVATARS = ["#0F766E", "#7C3AED", "#3B4350", "#2557D6", "#B45309", "#BE185D"];
const avatarColour = (id: number) => AVATARS[id % AVATARS.length];

/** A person's initial on their colour; decorative (their name is always beside it). */
export function Avatar({ id, name, size = 32 }: { id: number; name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white"
      style={{ width: size, height: size, background: avatarColour(id), fontSize: size * 0.4 }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
