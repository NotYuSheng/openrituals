import { z } from "zod";
import { addDays, weekdayIndex } from "./availability.js";
import type { RitualDay } from "./rag.js";

/**
 * When the next retro or sprint session is due (#133): every N sprints, counting on from the
 * last sprint that had one, on its last day or a weekday of its last week.
 */
export interface DatedSprint {
  id: string;
  title: string;
  startDate: string | null;
  dueDate: string;
}

export const NextRitualSchema = z
  .object({
    milestone: z.object({ id: z.string(), title: z.string() }),
    date: z.iso.date(),
    every: z.number().int(),
  })
  .meta({ id: "NextRitual" });
export type NextRitual = z.infer<typeof NextRitualSchema>;

export const NextRitualsSchema = z
  .object({
    retro: NextRitualSchema.nullable().meta({ description: "Null when no sprint is planned" }),
    session: NextRitualSchema.nullable(),
  })
  .meta({ id: "NextRituals" });
export type NextRituals = z.infer<typeof NextRitualsSchema>;

/** The day a ritual falls on in a sprint: its last day, or that weekday in its last week. */
export function ritualDate(sprint: Pick<DatedSprint, "startDate" | "dueDate">, day: RitualDay) {
  if (day === "last") return sprint.dueDate;
  for (let d = sprint.dueDate, i = 0; i < 7; i++, d = addDays(d, -1)) {
    if (sprint.startDate && d < sprint.startDate) break;
    if (weekdayIndex(d) === day) return d;
  }
  return sprint.dueDate;
}

export function nextRitual(input: {
  sprints: readonly DatedSprint[];
  /** Sprints that had one (a retro opened, a session run). */
  held: ReadonlySet<string>;
  every: number;
  day: RitualDay;
  today: string;
}): NextRitual | null {
  const sprints = [...input.sprints].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  let last = -1;
  sprints.forEach((s, i) => {
    if (input.held.has(s.id)) last = i;
  });
  // From the sprint after the last one held, every N; with none held yet, the current one.
  for (
    let i = last >= 0 ? last + input.every : 0;
    i < sprints.length;
    i += last >= 0 ? input.every : 1
  ) {
    const s = sprints[i];
    if (!s) break;
    const date = ritualDate(s, input.day);
    if (date >= input.today) {
      return { milestone: { id: s.id, title: s.title }, date, every: input.every };
    }
  }
  return null;
}
