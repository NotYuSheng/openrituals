import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Edit or Delete on a card (#223): an icon like React's. Its name is read by screen readers
 * and shown as a tooltip on hover and on keyboard focus (the tooltip itself is hidden from
 * screen readers, so the name isn't read twice).
 */
export function IconAction({
  icon: Icon,
  label,
  hint,
  hintSide = "below",
  onClick,
  disabled,
  editFor,
  type = "button",
  softDisabled = false,
}: {
  icon: LucideIcon;
  label: string;
  /** The tooltip, when shorter than the label read by screen readers. */
  hint?: string;
  /** "left" inside a list that scrolls (#613 review): below, it would be cut off. */
  hintSide?: "below" | "left";
  onClick?: () => void;
  disabled?: boolean;
  /** "submit" for a form's own action (#277), e.g. adding a retro card. */
  type?: "button" | "submit";
  /**
   * Unavailable but still focusable (#305): pressing does nothing, so keyboard focus stays put
   * (a disabled button drops it), e.g. "move up" on the first row.
   */
  softDisabled?: boolean;
  /** Marks an Edit button, so focus can come back to it when editing ends. */
  editFor?: string;
}) {
  return (
    <span className="group relative inline-flex">
      <Button
        type={type}
        variant="ghost"
        size="sm"
        disabled={disabled}
        aria-disabled={softDisabled || undefined}
        className={cn(
          "h-auto min-h-11 min-w-11 rounded-full px-2.5 text-muted-foreground",
          softDisabled && "opacity-50",
        )}
        onClick={softDisabled ? undefined : onClick}
        data-edit-for={editFor}
      >
        <Icon aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </Button>
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute z-10 hidden rounded-md bg-foreground px-2 py-1 text-xs whitespace-nowrap text-background group-hover:block group-has-[:focus-visible]:block",
          hintSide === "left"
            ? "top-1/2 right-full mr-1 -translate-y-1/2"
            : "top-full left-1/2 mt-1 -translate-x-1/2",
        )}
      >
        {hint ?? label}
      </span>
    </span>
  );
}
