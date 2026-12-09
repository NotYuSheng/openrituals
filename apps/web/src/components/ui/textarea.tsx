import * as React from "react";
import { CharLimit, describedBy, lengthOf, SMALL_LIMIT } from "@/components/ui/char-limit";
import { cn } from "@/lib/utils";

function Textarea({
  className,
  noCount = false,
  ...props
}: React.ComponentProps<"textarea"> & {
  /** The caller shows the count itself (e.g. below a wrapper the field sits in). */
  noCount?: boolean;
}) {
  const countId = React.useId();
  // A limit with a controlled value: its count shows below, red at the limit (#504).
  const length = lengthOf(props.value);
  const max = props.maxLength;
  const counted = !noCount && max !== undefined && max >= SMALL_LIMIT && length !== null;
  const full = max !== undefined && max >= SMALL_LIMIT && length !== null && length >= max;
  return (
    <>
      <textarea
        data-slot="textarea"
        className={cn(
          "flex field-sizing-content min-h-16 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs transition-[color,box-shadow] placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:outline-destructive md:text-sm dark:bg-input/30",
          className,
          full && "border-destructive focus-visible:outline-destructive",
        )}
        {...props}
        aria-describedby={describedBy(props["aria-describedby"], counted ? countId : null)}
      />
      {counted && <CharLimit id={countId} length={length} max={max} />}
    </>
  );
}

export { Textarea };
