import type { RetroColumn } from "@openrituals/shared";

/** Each retro column's colour and hint (#27), on the board and in drafts (#279). */
export const COLUMN_LOOK: Record<RetroColumn, { ink: string; hint: string }> = {
  keep: { ink: "text-ok", hint: "worked well" },
  change: { ink: "text-warn-ink", hint: "didn't work" },
  try: { ink: "text-primary", hint: "next sprint" },
};
