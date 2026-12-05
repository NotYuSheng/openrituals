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
  if (t.pattern === "outline") {
    // On white, the mark takes the darker of ink and line.
    return {
      background: "#ffffff",
      color: lightInk ? c.line : c.ink,
      border: `2px solid ${c.line}`,
    };
  }
  if (t.pattern === "dashed") {
    // On the fill, so it never looks like an empty (non-working) day.
    return { background: c.fill, color: c.ink, border: `2px dashed ${c.ink}` };
  }
  // Thin stripes and dots in the ink stand out from the fill; the mark sits on a small patch
  // of the fill (markPatch), so it keeps its fill contrast.
  const ink = patternSecond(c);
  const stripes = (angle: number) =>
    `repeating-linear-gradient(${angle}deg, transparent 0 5px, ${ink} 5px 6.5px)`;
  const patterned = (background: string): CSSProperties => ({
    background,
    color: c.ink,
    border: `1px solid ${c.line}`,
  });
  if (t.pattern === "hatched") return patterned(`${stripes(135)}, ${c.fill}`);
  if (t.pattern === "crossed") return patterned(`${stripes(135)}, ${stripes(45)}, ${c.fill}`);
  if (t.pattern === "dotted") {
    return patterned(`radial-gradient(${ink} 1.2px, transparent 1.4px) 0 0 / 6px 6px, ${c.fill}`);
  }
  return { background: c.fill, color: c.ink, border: `1px solid ${c.line}` };
}

const PATTERNED = new Set(["hatched", "crossed", "dotted"]);

/** Behind a patterned type's mark: a patch of its fill, so stripes never cross the letters. */
export function markPatch(t: Pick<TimeOffType, "colour" | "pattern">): CSSProperties | undefined {
  if (!PATTERNED.has(t.pattern)) return undefined;
  const c = TIME_OFF_COLOURS[t.colour] ?? TIME_OFF_COLOURS.grey;
  return { background: c.fill, borderRadius: 3, padding: "0 2px", lineHeight: 1.25 };
}

/** A type's look behind a line of text (Calendar): its fill, never stripes under words. */
export function labelStyle(t: Pick<TimeOffType, "colour" | "pattern">): CSSProperties {
  if (!PATTERNED.has(t.pattern)) return typeStyle(t);
  const c = TIME_OFF_COLOURS[t.colour] ?? TIME_OFF_COLOURS.grey;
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
      <span style={markPatch(type)}>{mark}</span>
    </span>
  );
}
