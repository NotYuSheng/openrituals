import { z } from "zod";

/**
 * Availability (#17): each person's usual working days and their time off. Capacity is
 * counted in days; a day is worth 1, a half day 0.5.
 */

/** Usual working days, Monday first. Each day is 1 (works), 0.5 (half day) or 0 (off). */
export const WorkingPatternSchema = z
  // A union of literals, not z.literal([...]): the OpenAPI generator only emits the first value.
  .array(z.union([z.literal(0), z.literal(0.5), z.literal(1)]))
  .length(7)
  .meta({
    id: "WorkingPattern",
    description: "Monday to Sunday; 1 = works, 0.5 = half day, 0 = doesn't work",
    example: [1, 1, 1, 1, 0.5, 0, 0],
  });
export type WorkingPattern = z.infer<typeof WorkingPatternSchema>;

export const DEFAULT_PATTERN: WorkingPattern = [1, 1, 1, 1, 1, 0, 0];

export const TIME_OFF_KINDS = ["leave", "exam", "study", "in_lieu", "training", "other"] as const;
export const TimeOffKindSchema = z.enum(TIME_OFF_KINDS).meta({
  id: "TimeOffKind",
  description: "leave, exam, study day, off in lieu, training or course, other",
});
export type TimeOffKind = z.infer<typeof TimeOffKindSchema>;

export const TIME_OFF_LABELS: Record<TimeOffKind, string> = {
  leave: "Leave",
  exam: "Exam",
  study: "Study day",
  in_lieu: "Off in lieu",
  training: "Training or course",
  other: "Other",
};

/** Whole days, or only the morning or afternoon of each day in the range. */
export const PortionSchema = z.enum(["full", "am", "pm"]).meta({ id: "TimeOffPortion" });
export type Portion = z.infer<typeof PortionSchema>;

/** Longest range one GET /api/v1/availability request can cover, in days. */
export const MAX_RANGE_DAYS = 186;

/** Longest single time-off entry, in days (inclusive). */
export const MAX_TIME_OFF_DAYS = 366;

const isoDate = z.iso.date();

/** Fields a person sends to add or change time off. */
export const TimeOffInputSchema = z
  .object({
    gitlabUserId: z.number().int().positive().meta({ description: "Whose time off this is" }),
    kind: TimeOffKindSchema,
    startDate: isoDate,
    endDate: isoDate.meta({ description: "Inclusive" }),
    portion: PortionSchema.default("full"),
    reachable: z
      .boolean()
      .default(false)
      .meta({ description: "Not doing sprint work, but can be reached (e.g. from home)" }),
    note: z.string().trim().max(500).default(""),
  })
  .refine((t) => t.endDate >= t.startDate, {
    message: "The end date is before the start date",
    path: ["endDate"],
  })
  .refine((t) => daysBetween(t.startDate, t.endDate) < MAX_TIME_OFF_DAYS, {
    message: `Time off can span at most ${MAX_TIME_OFF_DAYS} days; add separate entries`,
    path: ["endDate"],
  })
  .meta({ id: "TimeOffInput" });
export type TimeOffInput = z.input<typeof TimeOffInputSchema>;

export const TimeOffSchema = z
  .object({
    id: z.string(),
    gitlabUserId: z.number().int(),
    kind: TimeOffKindSchema,
    startDate: isoDate,
    endDate: isoDate,
    portion: PortionSchema,
    reachable: z.boolean(),
    note: z.string(),
    createdBy: z.number().int().meta({ description: "GitLab user ID of whoever added it" }),
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .meta({ id: "TimeOff" });
export type TimeOff = z.infer<typeof TimeOffSchema>;

export const TeamMemberSchema = z
  .object({
    gitlabUserId: z.number().int(),
    username: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
    lead: z.boolean().meta({
      description: "Maintainer or Owner of the group: can edit other people's availability",
    }),
    pattern: WorkingPatternSchema,
    patternSet: z.boolean().meta({ description: "False when the default (Mon–Fri) is used" }),
  })
  .meta({ id: "TeamMember" });
export type TeamMember = z.infer<typeof TeamMemberSchema>;

export const AvailabilityResponseSchema = z
  .object({
    group: z.object({ id: z.number().int(), path: z.string(), name: z.string() }),
    from: isoDate,
    to: isoDate,
    me: z.object({ gitlabUserId: z.number().int(), lead: z.boolean() }),
    people: z.array(TeamMemberSchema),
    timeOff: z.array(TimeOffSchema).meta({ description: "Entries overlapping from–to" }),
  })
  .meta({ id: "AvailabilityResponse" });
export type AvailabilityResponse = z.infer<typeof AvailabilityResponseSchema>;

// ---------- Capacity ----------

const DAY_MS = 86_400_000;
const toUtc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** Whole days from `a` to `b` (0 when equal). */
export function daysBetween(a: string, b: string): number {
  return Math.round((toUtc(b) - toUtc(a)) / DAY_MS);
}

export function addDays(iso: string, n: number): string {
  return new Date(toUtc(iso) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Every date from `from` to `to`, inclusive. */
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayIndex(iso: string): number {
  return (new Date(toUtc(iso)).getUTCDay() + 6) % 7;
}

type TimeOffLike = Pick<TimeOff, "startDate" | "endDate" | "portion">;

export interface DayAvailability {
  /** What the working pattern gives that day. */
  usual: number;
  /** Time off taken that day (0, 0.5 or 1), whatever the pattern. */
  off: number;
  /** usual − off, never below 0. */
  available: number;
}

/**
 * One person's availability on one date. Overlapping entries don't double count: a morning
 * and an afternoon make a whole day, two whole days are still one.
 */
export function dayAvailability(
  date: string,
  pattern: WorkingPattern,
  timeOff: readonly TimeOffLike[],
): DayAvailability {
  let am = false;
  let pm = false;
  for (const t of timeOff) {
    if (date < t.startDate || date > t.endDate) continue;
    if (t.portion !== "pm") am = true;
    if (t.portion !== "am") pm = true;
  }
  const usual = pattern[weekdayIndex(date)] ?? 0;
  const off = (am ? 0.5 : 0) + (pm ? 0.5 : 0);
  return { usual, off, available: Math.max(0, usual - off) };
}

/** Days a person can work from `from` to `to` inclusive. */
export function availableDays(
  pattern: WorkingPattern,
  timeOff: readonly TimeOffLike[],
  from: string,
  to: string,
): number {
  let total = 0;
  for (const d of eachDay(from, to)) total += dayAvailability(d, pattern, timeOff).available;
  return total;
}
