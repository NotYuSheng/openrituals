import { z } from "zod";
import { addDays, weekdayIndex } from "./availability.js";

/**
 * Creating the next sprint (#175): a GitLab group milestone, made with the person's own
 * access. The form starts from a suggestion: the working day after the latest sprint ends,
 * the same length, and the next number in its title.
 */
export const NewSprintSchema = z
  .object({
    title: z.string().trim().min(1).max(255).meta({ example: "Sprint 14" }),
    startDate: z.iso.date(),
    dueDate: z.iso.date(),
    description: z.string().trim().max(10_000).default(""),
  })
  .refine((s) => s.startDate <= s.dueDate, {
    message: "The sprint ends before it starts",
    path: ["dueDate"],
  })
  .meta({ id: "NewSprint" });
export type NewSprint = z.input<typeof NewSprintSchema>;

type Dated = { title: string; startDate: string | null; dueDate: string | null };

/** Days from one ISO date to another. */
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The next number in a title: "Sprint 13" → "Sprint 14"; no number: the title and " 2". */
export function nextTitle(title: string): string {
  const m = /^(.*?)(\d+)(\D*)$/.exec(title);
  if (!m) return `${title} 2`;
  const [, before = "", n = "0", after = ""] = m;
  // Keep any leading zeros' width: "Sprint 09" → "Sprint 10".
  return `${before}${String(Number(n) + 1).padStart(n.length, "0")}${after}`;
}

/** The first Monday-to-Friday day after a date. */
export function nextWorkingDay(date: string): string {
  let d = addDays(date, 1);
  while (weekdayIndex(d) > 4) d = addDays(d, 1);
  return d;
}

/**
 * The suggested next sprint: after the sprint that ends last (with both dates), as long as
 * it was. None to go on: two weeks from today's next working day, "Sprint 1".
 */
export function suggestNextSprint(
  sprints: readonly Dated[],
  today: string,
): { title: string; startDate: string; dueDate: string } {
  const last = sprints
    .filter((s): s is Dated & { startDate: string; dueDate: string } =>
      Boolean(s.startDate && s.dueDate),
    )
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .at(-1);
  if (!last) {
    const start = weekdayIndex(today) > 4 ? nextWorkingDay(today) : today;
    return { title: "Sprint 1", startDate: start, dueDate: addDays(start, 11) };
  }
  const start = nextWorkingDay(last.dueDate);
  // As long as the last one; an end on a weekend comes back to the Friday before it.
  let due = addDays(start, daysBetween(last.startDate, last.dueDate));
  while (weekdayIndex(due) > 4 && due > start) due = addDays(due, -1);
  return { title: nextTitle(last.title), startDate: start, dueDate: due };
}

/** Sprints whose dates overlap the given ones (GitLab allows it; the form warns). */
export function overlappingSprints<T extends Dated>(
  sprints: readonly T[],
  startDate: string,
  dueDate: string,
): T[] {
  return sprints.filter(
    (s) => s.startDate && s.dueDate && s.startDate <= dueDate && startDate <= s.dueDate,
  );
}
