import { cn } from "@/lib/utils";

/** From this share of the limit, a single-line field starts showing its count (#504). */
export const NEAR_LIMIT = 0.8;
/** Limits below this (a two-letter mark) are a format, not a length to watch: no count. */
export const SMALL_LIMIT = 20;

/**
 * A field's character count against its limit (#504): "120 / 2000", and red with words at
 * the limit, so it isn't only colour. The visible count isn't live (it would talk on every
 * key); a hidden region, live from the start, says once that the limit is reached.
 */
export function CharLimit({
  id,
  length,
  max,
  className,
}: {
  id?: string;
  length: number;
  max: number;
  className?: string;
}) {
  const full = length >= max;
  return (
    <>
      <p
        id={id}
        className={cn(
          "mt-1 text-right text-xs tabular-nums",
          full ? "font-semibold text-destructive" : "text-muted-foreground",
          className,
        )}
      >
        {full
          ? `Limit reached: ${max.toLocaleString()} characters`
          : `${length.toLocaleString()} / ${max.toLocaleString()}`}
      </p>
      <span aria-live="polite" className="sr-only">
        {full ? `Limit reached: ${max.toLocaleString()} characters` : ""}
      </span>
    </>
  );
}

/** Characters left when a brief count starts to show (#616). */
export const LEFT_SHOWN = 2000;

/**
 * The count where room is short (#616), to sit in a row with other things: "500 left", and only
 * once that matters. Screen readers can read it from the field all along.
 */
export function CharsLeft({
  id,
  length,
  max,
  className,
}: {
  id: string;
  length: number;
  max: number;
  className?: string;
}) {
  const left = Math.max(0, max - length);
  const shown = left <= LEFT_SHOWN;
  return (
    <>
      <p
        id={id}
        className={cn(
          shown ? "text-xs whitespace-nowrap tabular-nums" : "sr-only",
          left === 0 ? "font-semibold text-destructive" : "text-muted-foreground",
          shown && className,
        )}
      >
        {left.toLocaleString()} <span className="sr-only">characters </span>left
      </p>
      <span aria-live="polite" className="sr-only">
        {left === 0 ? `Limit reached: ${max.toLocaleString()} characters` : ""}
      </span>
    </>
  );
}

/** The length of a field's value, when it's a controlled string. */
export const lengthOf = (value: unknown): number | null =>
  typeof value === "string" ? value.length : null;

/** Adds the count's id to a field's own aria-describedby. */
export const describedBy = (own: string | undefined, count: string | null) =>
  [own, count].filter(Boolean).join(" ") || undefined;
