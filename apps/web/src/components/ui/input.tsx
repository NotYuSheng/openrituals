import * as React from "react";
import {
  CharLimit,
  describedBy,
  lengthOf,
  NEAR_LIMIT,
  SMALL_LIMIT,
} from "@/components/ui/char-limit";
import { cn } from "@/lib/utils";

/** Inputs whose value is text a person types: only these count characters (#504). */
const TEXT_TYPES = new Set([undefined, "text", "search", "url", "email", "tel"]);

function Input({
  className,
  type,
  noCount = false,
  ...props
}: React.ComponentProps<"input"> & {
  /** In a row of controls: no count below it, only the red border at the limit (#504). */
  noCount?: boolean;
}) {
  const countId = React.useId();
  // A limit with a controlled value: the count shows once near it, red at it (#504).
  const length = lengthOf(props.value);
  const max = props.maxLength;
  const limited =
    TEXT_TYPES.has(type) && max !== undefined && max >= SMALL_LIMIT && length !== null;
  const counted = limited && !noCount && length >= max * NEAR_LIMIT;
  const full = limited && length >= max;
  return (
    <>
      <input
        type={type}
        data-slot="input"
        className={cn(
          "h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
          "aria-invalid:border-destructive aria-invalid:outline-destructive",
          className,
          full && "border-destructive focus-visible:outline-destructive",
        )}
        {...props}
        aria-describedby={describedBy(props["aria-describedby"], counted ? countId : null)}
      />
      {counted && <CharLimit id={countId} length={length ?? 0} max={max ?? 0} />}
    </>
  );
}

export { Input };
