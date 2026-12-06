import { Label as LabelPrimitive } from "radix-ui";
import * as React from "react";
import { type Point, selectingIn } from "@/lib/selection";
import { cn } from "@/lib/utils";

function Label({
  className,
  onClick,
  onPointerDown,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  // Where the press started, to tell a drag that selects text from a click (#271).
  const down = React.useRef<Point | null>(null);
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        // Selectable (#271): a label's text can be copied like any other.
        "flex items-center gap-2 text-sm leading-none font-medium group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      onPointerDown={(e) => {
        onPointerDown?.(e);
        down.current = { x: e.clientX, y: e.clientY };
      }}
      onClick={(e) => {
        onClick?.(e);
        const from = down.current;
        down.current = null;
        // Ending a drag that selected the label's text isn't a click on its control.
        if (
          !e.defaultPrevented &&
          selectingIn(window.getSelection(), e.currentTarget, from, { x: e.clientX, y: e.clientY })
        ) {
          e.preventDefault();
        }
      }}
      {...props}
    />
  );
}

export { Label };
