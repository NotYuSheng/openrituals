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

/**
 * A working pattern and the date it applies from (#315), until the next one; `from` null is from
 * the start (someone's first pattern, or one set without a date).
 */
export const DatedPatternSchema = z
  .object({
    from: z.iso.date().nullable().meta({
      description: "First day it applies; null for from the start",
      example: "2026-12-08",
    }),
    days: WorkingPatternSchema,
  })
  .meta({ id: "DatedPattern" });
export type DatedPattern = z.infer<typeof DatedPatternSchema>;

/** One pattern for every day, or someone's patterns over time, oldest first (#315). */
export type Patterns = WorkingPattern | readonly DatedPattern[];

const isDated = (p: Patterns): p is readonly DatedPattern[] =>
  p.length === 0 || typeof p[0] === "object";

/** The pattern in effect on `date` (#315): the latest one from on or before it; else the default. */
export function patternOn(p: Patterns, date: string): WorkingPattern {
  if (!isDated(p)) return p;
  let out: WorkingPattern | null = null;
  for (const c of p) if (c.from === null || c.from <= date) out = c.days;
  return out ?? p[0]?.days ?? DEFAULT_PATTERN;
}

/**
 * Someone's patterns once a new one is set (#315). From a date: it applies from then, replacing
 * any set for later, and earlier days keep theirs. Without a date, or someone's first: from the
 * start, the only one.
 */
export function withPattern(
  changes: readonly DatedPattern[],
  days: WorkingPattern,
  from: string | null,
): DatedPattern[] {
  if (from === null || !changes.length) return [{ from: null, days: [...days] }];
  const kept = changes.filter((c) => c.from === null || c.from < from);
  // The same as already in effect then: nothing new to keep.
  if (kept.length && patternOn(kept, from).every((d, i) => d === days[i])) return kept;
  return [...kept, { from, days: [...days] }];
}

/**
 * Days a week someone works from `from` to `to` (#315): each weekday's pattern averaged over its
 * occurrences there, so a change part-way through counts for the part it covers. Without dates,
 * or for one pattern, it's that pattern's week.
 */
export function daysPerWeekIn(p: Patterns, from: string | null, to: string | null): number {
  if (!from || !to || from > to)
    return patternOn(p, to ?? from ?? "9999-12-31").reduce<number>((a, d) => a + d, 0);
  const sums = [0, 0, 0, 0, 0, 0, 0];
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const d of eachDay(from, to)) {
    const w = weekdayIndex(d);
    sums[w] = (sums[w] ?? 0) + (patternOn(p, d)[w] ?? 0);
    counts[w] = (counts[w] ?? 0) + 1;
  }
  // A weekday the range doesn't reach counts as in the pattern on its last day.
  const last = patternOn(p, to);
  const week = sums.reduce((t, s, w) => t + (counts[w] ? s / (counts[w] ?? 1) : (last[w] ?? 0)), 0);
  return Math.round(week * 10) / 10;
}

/** Someone's patterns over time if known (#315), else the one they have. */
export const patternsOf = (m: {
  pattern: WorkingPattern;
  changes?: readonly DatedPattern[] | undefined;
}) => (m.changes?.length ? m.changes : m.pattern);

// ---------- Time-off types (#95) ----------

/**
 * Colours a team can give a time-off type. Each keeps its mark (ink on fill) at 4.5:1 or
 * more; types are also told apart by their mark and pattern, never by colour alone.
 */
export const TIME_OFF_COLOURS = {
  grey: { fill: "#d5dae1", ink: "#16191d", line: "#8a94a3" },
  steel: { fill: "#9aa1ab", ink: "#16191d", line: "#59606b" },
  slate: { fill: "#3b4350", ink: "#ffffff", line: "#16191d" },
  purple: { fill: "#6d28d9", ink: "#ffffff", line: "#4c1d95" },
  lilac: { fill: "#d6c6f8", ink: "#3b1680", line: "#8b6fd6" },
  blue: { fill: "#dce6fc", ink: "#173a8f", line: "#2557d6" },
  teal: { fill: "#0f766e", ink: "#ffffff", line: "#115e59" },
  green: { fill: "#e3f3ea", ink: "#1f5f3a", line: "#4f9d72" },
  amber: { fill: "#fff1d6", ink: "#6b4a00", line: "#e0b44c" },
  rose: { fill: "#fde2e4", ink: "#9f1239", line: "#e88a97" },
} as const;
export type TimeOffColour = keyof typeof TIME_OFF_COLOURS;
const COLOUR_KEYS = Object.keys(TIME_OFF_COLOURS) as [TimeOffColour, ...TimeOffColour[]];

/**
 * Solid fill, diagonal hatching, crossed hatching, dots, an outline on white, or a dashed
 * edge on the fill (e.g. for tentative time off).
 */
export const TIME_OFF_PATTERNS = [
  "solid",
  "hatched",
  "crossed",
  "dotted",
  "outline",
  "dashed",
] as const;

/**
 * The colour stripes and dots are drawn in: the ink, so they always stand out from the fill
 * (4.5:1, tested). The mark keeps its contrast by a halo of the fill around its letters.
 */
export const patternSecond = (c: { ink: string }) => c.ink;
export type TimeOffPattern = (typeof TIME_OFF_PATTERNS)[number];

/** Most types a team adds itself (the editor's limit). */
export const MAX_TIME_OFF_TYPES = 20;
/** Hard ceiling, above the editor's limit so a list grown by a scope merge can still be saved. */
export const MAX_TIME_OFF_TYPES_STORED = 40;

const typeId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "Lowercase letters, digits, - and _ (up to 40)");

export const TimeOffTypeSchema = z
  .object({
    id: typeId.meta({ description: "Stable id that time off refers to", example: "leave" }),
    name: z.string().trim().min(1).max(40).meta({ example: "Leave" }),
    mark: z
      .string()
      .trim()
      .min(1)
      .max(2)
      .meta({ description: "One or two characters shown in each day cell", example: "L" }),
    colour: z.enum(COLOUR_KEYS).meta({ description: "One of the palette's colours" }),
    pattern: z.enum(TIME_OFF_PATTERNS),
  })
  .meta({ id: "TimeOffType" });
export type TimeOffType = z.infer<typeof TimeOffTypeSchema>;

/** Types a new team starts with; it can rename, restyle, add and remove them. */
export const DEFAULT_TIME_OFF_TYPES: TimeOffType[] = [
  { id: "leave", name: "Leave", mark: "L", colour: "grey", pattern: "hatched" },
  { id: "sick", name: "Sick leave", mark: "S", colour: "rose", pattern: "solid" },
  { id: "training", name: "Training", mark: "T", colour: "amber", pattern: "solid" },
  { id: "other", name: "Other", mark: "O", colour: "steel", pattern: "solid" },
];

/**
 * The fixed kinds before #95, with their old look: teams that already had availability keep
 * them (migration 0017), so nothing changes for them until they edit their types.
 */
export const LEGACY_TIME_OFF_TYPES: TimeOffType[] = [
  { id: "leave", name: "Leave", mark: "L", colour: "grey", pattern: "hatched" },
  { id: "exam", name: "Exam", mark: "E", colour: "purple", pattern: "solid" },
  { id: "study", name: "Study day", mark: "S", colour: "lilac", pattern: "solid" },
  { id: "in_lieu", name: "Off in lieu", mark: "IL", colour: "steel", pattern: "solid" },
  { id: "training", name: "Training or course", mark: "T", colour: "amber", pattern: "solid" },
  { id: "other", name: "Other", mark: "O", colour: "grey", pattern: "solid" },
];

/** A type by id; an unknown id (removed elsewhere meanwhile) reads as plain time off. */
export function timeOffType(types: readonly TimeOffType[], id: string): TimeOffType {
  return (
    types.find((t) => t.id === id) ?? {
      id,
      name: "Time off",
      mark: "?",
      colour: "grey",
      pattern: "solid",
    }
  );
}

/** A mark not in `used`: the name's first two letters, else its first letter and a digit. */
export function freeMark(name: string, used: ReadonlySet<string>): string {
  const letters = name.replace(/[^\p{L}\p{N}]/gu, "");
  const first = (letters[0] ?? "X").toUpperCase();
  const candidates = [first, `${first}${(letters[1] ?? "").toLowerCase()}`];
  for (let n = 2; n <= 9; n++) candidates.push(`${first}${n}`);
  for (let n = 10; n <= 99; n++) candidates.push(String(n));
  return candidates.find((c) => c.length <= 2 && !used.has(c.toLowerCase())) ?? "?";
}

/**
 * How one scope's types join another's when scopes merge (#55, #95):
 * - a type with a name the target has is folded into that type (its time off moves);
 * - a type whose id the target uses for a different name gets a new id (its time off moves);
 * - a mark the target already uses is replaced, so marks stay unique;
 * - past the stored ceiling, the rest fold into the target's first type.
 */
export function planTypeMerge(
  into: readonly TimeOffType[],
  incoming: readonly TimeOffType[],
): { moves: [from: string, to: string][]; adds: TimeOffType[] } {
  const moves: [string, string][] = [];
  const adds: TimeOffType[] = [];
  const all = () => [...into, ...adds];
  for (const g of incoming) {
    const sameName = all().find((e) => e.name.toLowerCase() === g.name.toLowerCase());
    if (sameName) {
      if (sameName.id !== g.id) moves.push([g.id, sameName.id]);
      continue;
    }
    if (all().length >= MAX_TIME_OFF_TYPES_STORED && into[0]) {
      moves.push([g.id, into[0].id]);
      continue;
    }
    const ids = new Set(all().map((e) => e.id));
    let id = g.id;
    for (let n = 2; ids.has(id); n++) id = `${g.id.slice(0, 36)}-${n}`;
    if (id !== g.id) moves.push([g.id, id]);
    const marks = new Set(all().map((e) => e.mark.toLowerCase()));
    const mark = marks.has(g.mark.toLowerCase()) ? freeMark(g.name, marks) : g.mark;
    adds.push({ ...g, id, mark });
  }
  return { moves, adds };
}

/** What a team sends to replace its types: new ones may leave out the id. */
export const TimeOffTypesChangeSchema = z
  .object({
    types: z
      .array(TimeOffTypeSchema.extend({ id: typeId.optional() }))
      .min(1, "Keep at least one type")
      .max(MAX_TIME_OFF_TYPES_STORED),
    reassign: z.record(typeId, typeId).default({}).meta({
      description:
        "For each removed type that time off still uses: the type to move that time off to",
    }),
  })
  .superRefine((c, ctx) => {
    const names = new Set<string>();
    const marks = new Set<string>();
    const ids = new Set<string>();
    c.types.forEach((t, i) => {
      const name = t.name.trim().toLowerCase();
      if (names.has(name)) {
        ctx.addIssue({
          code: "custom",
          message: `"${t.name}" is used twice`,
          path: ["types", i, "name"],
        });
      }
      names.add(name);
      // Marks are what tell types apart without colour, so each is used once.
      const mark = t.mark.trim().toLowerCase();
      if (marks.has(mark)) {
        ctx.addIssue({
          code: "custom",
          message: `Mark "${t.mark}" is used twice: give each type its own`,
          path: ["types", i, "mark"],
        });
      }
      marks.add(mark);
      if (t.id) {
        if (ids.has(t.id)) {
          ctx.addIssue({
            code: "custom",
            message: `Id "${t.id}" is used twice`,
            path: ["types", i, "id"],
          });
        }
        ids.add(t.id);
      }
    });
  })
  .meta({ id: "TimeOffTypesChange" });
export type TimeOffTypesChange = z.input<typeof TimeOffTypesChangeSchema>;

export const TimeOffTypesResponseSchema = z
  .object({
    types: z.array(TimeOffTypeSchema),
    editable: z.boolean().meta({
      description: "Whether you can change them (Maintainer or Owner of the top-level group)",
    }),
  })
  .meta({ id: "TimeOffTypesResponse" });
export type TimeOffTypesResponse = z.infer<typeof TimeOffTypesResponseSchema>;

/** A time-off entry's type: one of the team's type ids. */
export const TimeOffKindSchema = typeId.meta({
  id: "TimeOffKind",
  description: "Id of one of the team's time-off types (GET /api/v1/availability/time-off-types)",
});
export type TimeOffKind = z.infer<typeof TimeOffKindSchema>;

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
    // A $ref to WorkingPattern: what `pattern` is here is said on `changes`.
    pattern: WorkingPatternSchema,
    patternSet: z.boolean().meta({ description: "False when the default (Mon–Fri) is used" }),
    changes: z.array(DatedPatternSchema).optional().meta({
      description:
        "Every pattern set, oldest first, each from its date until the next (#315); absent or empty when none is set. Count a day with the one in effect that day; `pattern` is the one in effect on the range's first day (Availability) or the sprint's (capacity)",
    }),
  })
  .meta({ id: "TeamMember" });
export type TeamMember = z.infer<typeof TeamMemberSchema>;

// ---------- Public holidays (#18) ----------

/** Largest .ics file accepted, in bytes (pasted or fetched). */
export const MAX_ICS_BYTES = 2_000_000;

/** Most holidays one calendar can hold. */
export const MAX_HOLIDAYS_PER_CALENDAR = 5_000;

/** Which part of the day is off (#599): all of it, the morning, or the afternoon. */
export const HOLIDAY_OFF = ["all", "am", "pm"] as const;
export type HolidayOff = (typeof HOLIDAY_OFF)[number];
const holidayOff = z.enum(HOLIDAY_OFF).meta({
  description: "What's off: the whole day, the morning (am) or the afternoon (pm)",
});

export const HolidaySchema = z
  .object({
    date: isoDate,
    name: z.string(),
    off: holidayOff.default("all"),
    calendarId: z.string().meta({
      description: "Its calendar; `event:` and an ID for a team event nobody works during (#601)",
    }),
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
    source: z.enum(["url", "file", "hand"]).meta({
      description: "Imported from an address or a file, or its days added by hand (#599)",
    }),
    days: z
      .array(HolidaySchema.omit({ calendarId: true }))
      .default([])
      .meta({ description: "The days added by hand, by date; empty for an imported calendar" }),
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

/** A holiday a lead adds by hand (#599); one a date. */
export const HolidayInputSchema = z
  .object({
    name: z.string().trim().min(1).max(200).meta({ example: "New Year's Eve" }),
    off: holidayOff,
  })
  .meta({ id: "HolidayInput" });
export type HolidayInput = z.infer<typeof HolidayInputSchema>;

/** A team event nobody works during counts as a holiday (#601), under this in `calendarId`. */
export const EVENT_DAY_OFF = "event:";
export const isEventDayOff = (h: { calendarId: string }) => h.calendarId.startsWith(EVENT_DAY_OFF);

/** A holiday's name, saying which half is worked when it's a half day (#599). */
export const holidayTitle = (h: { name: string; off?: HolidayOff }) =>
  h.off === "pm"
    ? `${h.name} (afternoon off)`
    : h.off === "am"
      ? `${h.name} (morning off)`
      : h.name;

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
      description:
        "Days off for everyone from–to: public holidays from this group's and its parent groups' calendars, and the group's own events nobody works during (#601; `calendarId` starts `event:`)",
    }),
    types: z.array(TimeOffTypeSchema).meta({ description: "The team's time-off types" }),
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

export type TimeOffLike = Pick<TimeOff, "startDate" | "endDate" | "portion">;

export interface DayAvailability {
  /** What the working pattern gives that day. */
  usual: number;
  /** A whole public holiday: nobody works, whatever their time off. */
  holiday: boolean;
  /** The half a half-day holiday takes off (#599). */
  halfHoliday: "am" | "pm" | null;
  /** Time off or holiday that day (0, 0.5 or 1), whatever the pattern. */
  off: number;
  /** usual − off, never below 0. */
  available: number;
}

/** Dates of whole public holidays, with `has(date)`; and, from `holidayDates`, the half days. */
export type HolidayDates = {
  has(date: string): boolean;
  /** The half that's off on a half day (#599). */
  half?(date: string): "am" | "pm" | null;
};

/**
 * Holidays as the counts take them (#599): on a date in more than one calendar, a whole day wins,
 * and a morning and an afternoon make one.
 */
export function holidayDates(
  holidays: readonly { date: string; off?: HolidayOff }[],
): Required<HolidayDates> {
  const by = new Map<string, HolidayOff>();
  for (const h of holidays) {
    const off = h.off ?? "all";
    const had = by.get(h.date);
    by.set(h.date, had && had !== off ? "all" : off);
  }
  return {
    has: (date) => by.get(date) === "all",
    half: (date) => {
      const off = by.get(date);
      return off === "am" || off === "pm" ? off : null;
    },
  };
}

/**
 * Holidays as they're named: each name once a date, with the half that one takes off. What else is
 * off that day is its own line (#601), so each stays true whatever it's beside; the same name in
 * two calendars is one holiday, a whole day if either says so (#600 review).
 */
export function holidaysNamed<T extends { date: string; name: string; off?: HolidayOff }>(
  holidays: readonly T[],
): (T & { off: HolidayOff })[] {
  const by = new Map<string, T & { off: HolidayOff }>();
  for (const h of holidays) {
    const key = `${h.date}:${h.name}`;
    const off = h.off ?? "all";
    const had = by.get(key);
    by.set(key, { ...h, off: had && had.off !== off ? "all" : off });
  }
  return [...by.values()];
}

/** Named days off in a row as one (#602 review): a week's shutdown is a line, not seven. */
export function holidayRuns<T extends { date: string; name: string; off: HolidayOff }>(
  named: readonly T[],
): (T & { to: string })[] {
  const out: (T & { to: string })[] = [];
  for (const h of [...named].sort((a, b) => a.date.localeCompare(b.date))) {
    const run = out.find(
      (r) =>
        r.name === h.name &&
        r.off === h.off &&
        Date.parse(h.date) - Date.parse(r.to) === 86_400_000,
    );
    if (run) run.to = h.date;
    else out.push({ ...h, to: h.date });
  }
  return out;
}

const NO_HOLIDAYS: HolidayDates = new Set<string>();

/**
 * One person's availability on one date. Overlapping entries don't double count: a morning
 * and an afternoon make a whole day, two whole days are still one, and leave on a holiday
 * takes nothing extra.
 */
export function dayAvailability(
  date: string,
  pattern: Patterns,
  timeOff: readonly TimeOffLike[],
  holidays: HolidayDates = NO_HOLIDAYS,
): DayAvailability {
  const holiday = holidays.has(date);
  const halfHoliday = holiday ? null : (holidays.half?.(date) ?? null);
  const usual = patternOn(pattern, date)[weekdayIndex(date)] ?? 0;
  // Someone who works half that day anyway keeps it (#600 review): which half isn't recorded,
  // and half a day is what everyone works.
  let am = holiday || (halfHoliday === "am" && usual === 1);
  let pm = holiday || (halfHoliday === "pm" && usual === 1);
  for (const t of timeOff) {
    if (date < t.startDate || date > t.endDate) continue;
    if (t.portion !== "pm") am = true;
    if (t.portion !== "am") pm = true;
  }
  const off = (am ? 0.5 : 0) + (pm ? 0.5 : 0);
  return { usual, holiday, halfHoliday, off, available: Math.max(0, usual - off) };
}

/** Days a person can work from `from` to `to` inclusive. */
export function availableDays(
  pattern: Patterns,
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
