import { type ReactNode, useId } from "react";
import { Label } from "@/components/ui/label";

/** A label tied to its control by id, so a select's options never leak into its name. */
export function Field({
  label,
  children,
}: {
  label: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="leading-snug font-semibold">
        {label}
      </Label>
      {children(id)}
    </div>
  );
}
