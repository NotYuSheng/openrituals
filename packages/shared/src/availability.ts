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

// ---------- Public holidays (#18) ----------

/** Largest .ics file accepted, in bytes (pasted or fetched). */
export const MAX_ICS_BYTES = 2_000_000;

/** Most holidays one calendar can hold. */
export const MAX_HOLIDAYS_PER_CALENDAR = 5_000;

export const HolidaySchema = z
  .object({
    date: isoDate,
    name: z.string(),
    calendarId: z.string(),
  })
  .meta({ id: "Holiday" });
export type Holiday = z.infer<typeof HolidaySchema>;

export const HolidayCalendarSchema = z
  .object({
    id: z.string(),
    name: z.string().meta({ example: "Public holidays" }),
    group: z.string().meta({
      description: "Group the calendar belongs to; it applies to that group and every group below",
      example: "my-team",
    }),
    groupId: z.number().int().meta({ description: "GitLab ID of that group" }),
    source: z.enum(["url", "file"]).meta({ description: "Imported from an address or a file" }),
    url: z.string().nullable().meta({
      description:
        "The address, shown only to people who can change the calendar: private feed addresses often contain a secret",
    }),
    holidays: z.number().int().meta({ description: "How many dates it covers" }),
    firstDate: isoDate.nullable(),
    lastDate: isoDate.nullable(),
    importedBy: z.number().int().meta({ description: "GitLab user ID" }),
    importedAt: z.iso.datetime({ offset: true }),
    editable: z.boolean().meta({
      description: "True when you may refresh or remove it (a lead of the group it belongs to)",
    }),
  })
  .meta({ id: "HolidayCalendar" });
export type HolidayCalendar = z.infer<typeof HolidayCalendarSchema>;

export const HolidayCalendarsResponseSchema = z
  .object({ calendars: z.array(HolidayCalendarSchema) })
  .meta({ id: "HolidayCalendars" });

export const HolidayImportSchema = z
  .object({
    name: z.string().trim().min(1).max(100).meta({ example: "Public holidays" }),
    url: z
      .url({ protocol: /^https$/ })
      .max(2000)
      .optional()
      .meta({ description: "An https:// .ics feed; give this or `ics`" }),
    ics: z
      .string()
      .max(MAX_ICS_BYTES)
      // The same limit as fetched feeds: UTF-8 bytes, not characters.
      .refine((s) => new TextEncoder().encode(s).length <= MAX_ICS_BYTES, {
        message: `The file is larger than ${MAX_ICS_BYTES / 1_000_000} MB`,
      })
      .optional()
      .meta({ description: "The contents of an .ics file; give this or `url`" }),
  })
  .refine((b) => (b.url === undefined) !== (b.ics === undefined), {
    message: "Give either a url or the contents of an .ics file, not both",
  })
  .meta({ id: "HolidayImport" });
export type HolidayImport = z.infer<typeof HolidayImportSchema>;

export const HolidayImportResultSchema = z
  .object({
    calendar: HolidayCalendarSchema,
    skipped: z.object({
      recurring: z.number().int().meta({
        description: "Repeating events (RRULE), which aren't expanded; list each date instead",
      }),
      invalid: z.number().int().meta({ description: "Events without a usable date" }),
    }),
  })
  .meta({ id: "HolidayImportResult" });
export type HolidayImportResult = z.infer<typeof HolidayImportResultSchema>;

export const AvailabilityResponseSchema = z
  .object({
    group: z.object({ id: z.number().int(), path: z.string(), name: z.string() }),
    from: isoDate,
    to: isoDate,
    me: z.object({ gitlabUserId: z.number().int(), lead: z.boolean() }),
    people: z.array(TeamMemberSchema),
    timeOff: z.array(TimeOffSchema).meta({ description: "Entries overlapping from–to" }),
    holidays: z.array(HolidaySchema).meta({
      description: "Public holidays from–to, from this group's and its parent groups' calendars",
    }),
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
  /** A public holiday: nobody works, whatever their time off. */
  holiday: boolean;
  /** Time off or holiday that day (0, 0.5 or 1), whatever the pattern. */
  off: number;
  /** usual − off, never below 0. */
  available: number;
}

/** Dates of public holidays; anything with `has(date)`. */
export type HolidayDates = { has(date: string): boolean };

const NO_HOLIDAYS: HolidayDates = new Set<string>();

/**
 * One person's availability on one date. Overlapping entries don't double count: a morning
 * and an afternoon make a whole day, two whole days are still one, and leave on a holiday
 * takes nothing extra.
 */
export function dayAvailability(
  date: string,
  pattern: WorkingPattern,
  timeOff: readonly TimeOffLike[],
  holidays: HolidayDates = NO_HOLIDAYS,
): DayAvailability {
  const holiday = holidays.has(date);
  let am = holiday;
  let pm = holiday;
  for (const t of timeOff) {
    if (date < t.startDate || date > t.endDate) continue;
    if (t.portion !== "pm") am = true;
    if (t.portion !== "am") pm = true;
  }
  const usual = pattern[weekdayIndex(date)] ?? 0;
  const off = (am ? 0.5 : 0) + (pm ? 0.5 : 0);
  return { usual, holiday, off, available: Math.max(0, usual - off) };
}

/** Days a person can work from `from` to `to` inclusive. */
export function availableDays(
  pattern: WorkingPattern,
  timeOff: readonly TimeOffLike[],
  from: string,
  to: string,
  holidays: HolidayDates = NO_HOLIDAYS,
): number {
  let total = 0;
  for (const d of eachDay(from, to)) {
    total += dayAvailability(d, pattern, timeOff, holidays).available;
  }
  return total;
}
