import { patternSecond, TIME_OFF_COLOURS, type TimeOffType } from "@openrituals/shared";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/**
 * A time-off type's cell look (#95), from its palette colour and pattern. The mark always
 * keeps 4.5:1 against what's behind it (tested in shared), and the mark and pattern tell
 * types apart without colour.
 */
export function typeStyle(t: Pick<TimeOffType, "colour" | "pattern">): CSSProperties {
  const c = TIME_OFF_COLOURS[t.colour] ?? TIME_OFF_COLOURS.grey;
  const lightInk = c.ink === "#ffffff";
  if (t.pattern === "outline" || t.pattern === "dashed") {
    // On white, the mark takes the darker of ink and line.
    return {
      background: "#ffffff",
      color: lightInk ? c.line : c.ink,
      border: `2px ${t.pattern === "dashed" ? "dashed" : "solid"} ${c.line}`,
    };
  }
  // Stripes and dots stay behind the mark's contrast: light ink pairs with the dark line colour.
  const other = patternSecond(c);
  if (t.pattern === "hatched" || t.pattern === "reverse") {
    const angle = t.pattern === "hatched" ? 135 : 45;
    return {
      background: `repeating-linear-gradient(${angle}deg, ${c.fill} 0 5px, ${other} 5px 10px)`,
      color: c.ink,
      border: `1px solid ${c.line}`,
    };
  }
  if (t.pattern === "dotted") {
    return {
      background: `radial-gradient(${other} 1.5px, transparent 1.6px) 0 0 / 6px 6px, ${c.fill}`,
      color: c.ink,
      border: `1px solid ${c.line}`,
    };
  }
  return { background: c.fill, color: c.ink, border: `1px solid ${c.line}` };
}

/** A small swatch of a type, with its mark: for the legend, dialogs and Settings. */
export function TypeSwatch({
  type,
  mark = type.mark,
  className,
}: {
  type: Pick<TimeOffType, "colour" | "pattern" | "mark">;
  mark?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      style={typeStyle(type)}
      className={cn(
        "inline-flex h-[18px] w-[26px] flex-none items-center justify-center rounded text-[10px] font-bold",
        className,
      )}
    >
      {mark}
    </span>
  );
}
