import { z } from "zod";
import { addDays, weekdayIndex } from "./availability.js";
import { type RefinementDay, RefinementDaySchema, type RitualDay } from "./rag.js";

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
    refinement: NextRitualSchema.nullable().default(null).meta({
      description:
        "The next refinement meeting (#358); null when the team holds none or no sprint is planned",
    }),
    refinementDay: RefinementDaySchema.default("none").meta({
      description: "When the team holds it (#358); none when it doesn't",
    }),
  })
  .meta({ id: "NextRituals" });
export type NextRituals = z.infer<typeof NextRitualsSchema>;

/**
 * The day a ritual falls on in a sprint: its last day, or that weekday in the calendar week
 * (Mon–Sun) holding its last day; its last day when that weekday is after it or before the
 * sprint starts.
 */
export function ritualDate(
  sprint: Pick<DatedSprint, "startDate" | "dueDate">,
  day: RitualDay,
  /** The sprint after it, for "first": its first day (#242). */
  next?: Pick<DatedSprint, "startDate"> | null,
  /** Whether a day is worked (not a weekend or holiday), for "first" without a next sprint. */
  workday: (date: string) => boolean = (d) => weekdayIndex(d) < 5,
) {
  if (day === "last") return sprint.dueDate;
  if (day === "first") {
    if (next?.startDate && next.startDate > sprint.dueDate) return next.startDate;
    // No next sprint yet (or no start date): the first working day after this one ends.
    let d = addDays(sprint.dueDate, 1);
    for (let i = 0; i < 31 && !workday(d); i++) d = addDays(d, 1);
    return d;
  }
  const monday = addDays(sprint.dueDate, -weekdayIndex(sprint.dueDate));
  const d = addDays(monday, day);
  if (d > sprint.dueDate || (sprint.startDate && d < sprint.startDate)) return sprint.dueDate;
  return d;
}

export function nextRitual(input: {
  sprints: readonly DatedSprint[];
  /** Sprints that had one (a retro opened, a session run). */
  held: ReadonlySet<string>;
  every: number;
  day: RitualDay;
  today: string;
  /** Dates a lead set for particular sprints' rituals (#242), which win over the cadence. */
  dates?: ReadonlyMap<string, string>;
  /** Whether a day is worked, for "first" without a next sprint (holidays skipped). */
  workday?: (date: string) => boolean;
  /**
   * The day each sprint's session was first started (#488): one started on its day (or later)
   * counts as held at once, not only once its day has passed. For getting ready, which is
   * over then; the Session page keeps to the day.
   */
  begunOn?: ReadonlyMap<string, string>;
}): NextRitual | null {
  const byCadence = cadenceRitual(input);
  // A session a lead scheduled is held then, even in a sprint the cadence would skip: the
  // earliest one still to come wins.
  const scheduled = [...(input.dates ?? [])]
    .filter(([id, date]) => date >= input.today && !((input.begunOn?.get(id) ?? "") >= date))
    .flatMap(([id, date]) => {
      const s = input.sprints.find((x) => x.id === id);
      return s ? [{ milestone: { id: s.id, title: s.title }, date, every: input.every }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (scheduled && (!byCadence || scheduled.date <= byCadence.date)) return scheduled;
  return byCadence;
}

/** Every retro or session from today on by the cadence, in date order (the first is next). */
function cadenceRituals(input: Parameters<typeof nextRitual>[0]): NextRitual[] {
  const sprints = [...input.sprints].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const dateOf = ritualDateOf(sprints, input);
  // The last sprint that had one, once its day has passed: a retro opened early this week
  // doesn't move this sprint's on to the next.
  let last = -1;
  sprints.forEach((s, i) => {
    const date = dateOf(i);
    // Begun on its day (#488): held now, though its day hasn't passed.
    const begun = (input.begunOn?.get(s.id) ?? "") >= date && date <= input.today;
    if ((input.held.has(s.id) && date < input.today) || begun) last = i;
  });
  // From the sprint after the last one held, every N; with none held yet, from the current one.
  let i = last >= 0 ? last + input.every : 0;
  if (last < 0) while (i < sprints.length && dateOf(i) < input.today) i++;
  const out: NextRitual[] = [];
  for (; i < sprints.length; i += input.every) {
    const s = sprints[i] as DatedSprint;
    const date = dateOf(i);
    if (date >= input.today) {
      out.push({ milestone: { id: s.id, title: s.title }, date, every: input.every });
    }
  }
  return out;
}

function cadenceRitual(input: Parameters<typeof nextRitual>[0]): NextRitual | null {
  return cadenceRituals(input)[0] ?? null;
}

/** A sorted sprint's ritual day: the day a lead set, or the cadence's day. */
function ritualDateOf(
  sprints: readonly DatedSprint[],
  input: Pick<Parameters<typeof nextRitual>[0], "dates" | "day" | "workday">,
) {
  return (i: number) => {
    const s = sprints[i] as DatedSprint;
    return input.dates?.get(s.id) ?? ritualDate(s, input.day, sprints[i + 1], input.workday);
  };
}

export interface RitualOccurrence {
  milestone: { id: string; title: string };
  date: string;
}

/**
 * Every retro or sprint session in from–to, for the Calendar (#361): each one held (on the day
 * it was, when known; otherwise its day), and from today the ones the cadence plans and the
 * ones a lead scheduled. One per sprint, by date.
 */
export function ritualSchedule(
  input: Parameters<typeof nextRitual>[0] & {
    from: string;
    to: string;
    /**
     * The day each held one took place, when known (a session run): a setting changed since
     * doesn't move it. Others show on their day.
     */
    heldOn?: ReadonlyMap<string, string>;
  },
): RitualOccurrence[] {
  const sprints = [...input.sprints].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const dateOf = ritualDateOf(sprints, input);
  const out = new Map<string, RitualOccurrence>();
  sprints.forEach((s, i) => {
    if (!input.held.has(s.id)) return;
    out.set(s.id, {
      milestone: { id: s.id, title: s.title },
      date: input.heldOn?.get(s.id) ?? dateOf(i),
    });
  });
  for (const r of cadenceRituals(input)) {
    // A held one keeps its day; the cadence adds the ones still to come.
    if (!out.has(r.milestone.id)) out.set(r.milestone.id, r);
  }
  // Scheduled in a sprint the cadence skips: held then all the same.
  for (const [id, date] of input.dates ?? []) {
    const s = sprints.find((x) => x.id === id);
    if (s && date >= input.today && !out.has(id)) {
      out.set(id, { milestone: { id: s.id, title: s.title }, date });
    }
  }
  return [...out.values()]
    .filter((r) => r.date >= input.from && r.date <= input.to)
    .map(({ milestone, date }) => ({ milestone, date }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.milestone.id.localeCompare(b.milestone.id));
}

/**
 * The day of a sprint's refinement meeting (#358): its middle day, or the last of that weekday
 * on or before its last day (never the last day's fallback a session has: the meeting is meant
 * to come before planning). A day off moves it earlier, never before the sprint starts (or,
 * without a start date, before the week ending on its last day); with no earlier working day,
 * later, never after it ends. Null when there's none.
 */
export function refinementDate(
  sprint: Pick<DatedSprint, "startDate" | "dueDate">,
  day: RefinementDay,
  workday: (date: string) => boolean = (d) => weekdayIndex(d) < 5,
): string | null {
  if (day === "none") return null;
  const start = sprint.startDate && sprint.startDate <= sprint.dueDate ? sprint.startDate : null;
  const first = start ?? addDays(sprint.dueDate, -6);
  let d: string;
  if (day === "mid") {
    // The middle needs both ends.
    if (!start) return null;
    const length = Math.round(
      (Date.parse(`${sprint.dueDate}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000,
    );
    d = addDays(start, Math.floor(length / 2));
  } else {
    d = addDays(sprint.dueDate, -((weekdayIndex(sprint.dueDate) - day + 7) % 7));
    if (d < first) d = first;
  }
  for (let e = d; e >= first; e = addDays(e, -1)) if (workday(e)) return e;
  for (let e = addDays(d, 1); e <= sprint.dueDate; e = addDays(e, 1)) if (workday(e)) return e;
  return null;
}

/** The next refinement meeting from today (#358): in each sprint, as the team set it. */
export function nextRefinement(input: {
  sprints: readonly DatedSprint[];
  day: RefinementDay;
  today: string;
  workday?: (date: string) => boolean;
}): NextRitual | null {
  if (input.day === "none") return null;
  const sprints = [...input.sprints].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  for (const s of sprints) {
    if (s.dueDate < input.today) continue;
    const date = refinementDate(s, input.day, input.workday);
    if (date && date >= input.today) {
      return { milestone: { id: s.id, title: s.title }, date, every: 1 };
    }
  }
  return null;
}

/**
 * Each sprint's refinement meeting in from–to (#361), from today on, by date; none when the team
 * holds none. Not before today: nothing records which past ones took place, and the setting may
 * be newer than they are.
 */
export function refinementSchedule(input: {
  sprints: readonly DatedSprint[];
  day: RefinementDay;
  from: string;
  to: string;
  today: string;
  workday?: (date: string) => boolean;
}): RitualOccurrence[] {
  if (input.day === "none") return [];
  const from = input.from > input.today ? input.from : input.today;
  return input.sprints
    .flatMap((s) => {
      const date = refinementDate(s, input.day, input.workday);
      return date && date >= from && date <= input.to
        ? [{ milestone: { id: s.id, title: s.title }, date }]
        : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.milestone.id.localeCompare(b.milestone.id));
}
