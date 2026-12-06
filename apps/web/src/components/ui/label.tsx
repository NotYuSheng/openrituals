import { Label as LabelPrimitive } from "radix-ui";
import * as React from "react";
import { type Press, rangeOf, selectingIn } from "@/lib/selection";
import { cn } from "@/lib/utils";

function Label({
  className,
  onClick,
  onPointerDown,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  // The mouse or pen press that may become a drag selecting the text (#271); not touch, where
  // text is selected by a long press that doesn't click.
  const press = React.useRef<Press | null>(null);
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
        press.current =
          e.pointerType === "touch"
            ? null
            : { x: e.clientX, y: e.clientY, selected: rangeOf(window.getSelection()) };
      }}
      onClick={(e) => {
        // A click with no press of its own (keyboard, screen reader: detail 0) never reads an
        // old one left by a drag that ended outside the label.
        const from = e.detail === 0 ? null : press.current;
        press.current = null;
        // Ending a drag that selected the text, or the second click of a double-click (which
        // would flip the box back), isn't a click on the label's control: nor for onClick.
        if (
          e.detail > 1 ||
          selectingIn(window.getSelection(), e.currentTarget, from, { x: e.clientX, y: e.clientY })
        ) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...props}
    />
  );
}

export { Label };
