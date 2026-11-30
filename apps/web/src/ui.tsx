import { type ReactNode, useEffect, useId, useRef } from "react";

/** Opens a native modal dialog (focus trap, Escape to close) for its lifetime. */
export function useModal(onClose: () => void, busy: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    const cancel = (e: Event) => {
      e.preventDefault();
      // Escape mid-save would hide the result, including an error.
      if (!busy) onClose();
    };
    d?.addEventListener("cancel", cancel);
    return () => d?.removeEventListener("cancel", cancel);
  }, [onClose, busy]);
  return ref;
}

/** A labelled form control; the label points at the control by ID. */
export function Field({
  label,
  children,
}: {
  label: ReactNode;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="av-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}
