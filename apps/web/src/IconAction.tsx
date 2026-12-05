import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Edit or Delete on a card (#223): an icon like React's. Its name is read by screen readers
 * and shown as a tooltip on hover and on keyboard focus (the tooltip itself is hidden from
 * screen readers, so the name isn't read twice).
 */
export function IconAction({
  icon: Icon,
  label,
  onClick,
  disabled,
  editFor,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Marks an Edit button, so focus can come back to it when editing ends. */
  editFor?: string;
}) {
  return (
    <span className="group relative inline-flex">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-auto min-h-11 min-w-11 rounded-full px-2.5 text-muted-foreground"
        disabled={disabled}
        onClick={onClick}
        data-edit-for={editFor}
      >
        <Icon aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </Button>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-full left-1/2 z-10 mt-1 hidden -translate-x-1/2 rounded-md bg-foreground px-2 py-1 text-xs whitespace-nowrap text-background group-hover:block group-has-[:focus-visible]:block"
      >
        {label}
      </span>
    </span>
  );
}
