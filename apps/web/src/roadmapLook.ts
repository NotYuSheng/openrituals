import type { Status } from "./roadmapLayout.js";

/** A status's tag; each also differs in lightness or line, not only hue. */
export const CHIP: Record<Status, string> = {
  review: "bg-primary-soft text-accent-foreground",
  in_progress: "bg-primary text-primary-foreground",
  not_started: "border border-dashed border-line-stronger bg-muted text-ink-2",
  blocked: "bg-warn-soft text-warn-ink",
  waiting: "bg-amber-soft text-amber-ink",
  done: "bg-ok-soft text-ok-ink",
};
