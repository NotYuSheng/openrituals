import { useEffect } from "react";
import { type Page, sayStepWhen } from "./nav.js";

/**
 * Renders nothing: tells the sidebar which group the open step belongs to (#426), whenever it
 * changes, so the link marked current is the one for that step.
 */
export function SayStepWhen({ page, when }: { page: Page; when: "before" | "session" }) {
  useEffect(() => {
    sayStepWhen(page, when);
    // Closed: nothing left to say, so a later look at the page starts afresh.
    return () => sayStepWhen(page, undefined);
  }, [page, when]);
  return null;
}
