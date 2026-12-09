import { cn } from "@/lib/utils";

/** From this share of the limit, a single-line field starts showing its count (#504). */
export const NEAR_LIMIT = 0.8;

/**
 * A field's character count against its limit (#504): "120 / 2000", and red with words at
 * the limit, so it isn't only colour. Announced politely only once the limit is reached.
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
    <p
      id={id}
      aria-live={full ? "polite" : "off"}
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
  );
}

/** The length of a field's value, when it's a controlled string. */
export const lengthOf = (value: unknown): number | null =>
  typeof value === "string" ? value.length : null;

/** Adds the count's id to a field's own aria-describedby. */
export const describedBy = (own: string | undefined, count: string | null) =>
  [own, count].filter(Boolean).join(" ") || undefined;
