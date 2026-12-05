import { z } from "zod";
import { addDays, weekdayIndex } from "./availability.js";

/**
 * Creating the next sprint (#175): a GitLab group milestone, made with the person's own
 * access. The form starts from a suggestion: the weekday after the latest sprint ends, the
 * same length, and the next number in its title. Weekdays, not the team's working pattern or
 * holidays: it's only a starting point, and every field can be changed.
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

/** A run of digits plus one, as text (no precision lost), keeping its width: 09 → 10. */
const plusOne = (digits: string) => {
  const out = digits.split("");
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i] !== "9") {
      out[i] = String(Number(out[i]) + 1);
      return out.join("");
    }
    out[i] = "0";
  }
  return `1${out.join("")}`;
};

/**
 * The next sprint's title: the number after "Sprint" (or "S") goes up, else the first number:
 * "Sprint 13 (2026)" → "Sprint 14 (2026)"; no number: the title and " 2".
 */
export function nextTitle(title: string): string {
  const m = /(sprint\s*#?\s*|\bs)(\d+)/i.exec(title) ?? /()(\d+)/.exec(title);
  if (!m || m.index === undefined) return `${title} 2`;
  const [whole, lead = "", n = "0"] = m;
  const at = m.index + lead.length;
  return `${title.slice(0, at)}${plusOne(n)}${title.slice(m.index + whole.length)}`;
}

/** Back to the Friday before, if a date falls on a weekend (never before `floor`). */
const offWeekend = (date: string, floor: string) => {
  let d = date;
  while (weekdayIndex(d) > 4 && d > floor) d = addDays(d, -1);
  return d;
};

/** The first weekday (Monday to Friday) after a date. */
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
  milestones: readonly Dated[],
  today: string,
): { title: string; startDate: string; dueDate: string } {
  // Sprints, not releases or quarters: both dates, at most six weeks long; and when some are
  // called sprints, only those.
  const dated = milestones.filter(
    (s): s is Dated & { startDate: string; dueDate: string } =>
      Boolean(s.startDate && s.dueDate) &&
      daysBetween(s.startDate as string, s.dueDate as string) <= 42,
  );
  const named = dated.filter((s) => /sprint|^s\d/i.test(s.title));
  const last = (named.length ? named : dated)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .at(-1);
  if (!last) {
    const start = weekdayIndex(today) > 4 ? nextWorkingDay(today) : today;
    return { title: "Sprint 1", startDate: start, dueDate: offWeekend(addDays(start, 13), start) };
  }
  const start = nextWorkingDay(last.dueDate);
  // As long as the last one; an end on a weekend comes back to the Friday before it.
  const due = offWeekend(addDays(start, daysBetween(last.startDate, last.dueDate)), start);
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
