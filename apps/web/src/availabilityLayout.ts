import {
  type AvailabilityResponse,
  addDays,
  availableDays,
  type DatedPattern,
  dayAvailability,
  daysBetween,
  eachDay,
  type Holiday,
  type HolidayDates,
  holidayDates,
  holidaysNamed,
  holidayTitle,
  MAX_RANGE_DAYS,
  type Patterns,
  type Portion,
  patternOn,
  patternsOf,
  type TeamMember,
  type TimeOff,
  type TimeOffKind,
  type TimeOffType,
  timeOffType,
  type WorkingPattern,
  weekdayIndex,
} from "@openrituals/shared";

/** Code for a public holiday cell. */
export const HOLIDAY_CODE = "H";

const PORTION_LABEL: Record<Portion, string> = {
  full: "all day",
  am: "morning",
  pm: "afternoon",
};

const WEEKDAY = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export interface Cell {
  date: string;
  usual: number;
  available: number;
  /** Entries covering this day, first added first. */
  entries: TimeOff[];
  /** What the cell shows: "E", "L½", "–" (not a working day), "" (working). */
  code: string;
  /** Kind of the first entry, for styling; null when there's no time off. */
  kind: TimeOffKind | null;
  /** Names of public holidays that day; empty on ordinary days. */
  holidays: string[];
  /** Spelled out for screen readers and tooltips. */
  label: string;
}

export interface Row {
  person: TeamMember;
  cells: Cell[];
  /** Days available in the range, after time off. */
  available: number;
  /** Days the working pattern gives in the range. */
  usual: number;
  canEdit: boolean;
}

export interface Day {
  date: string;
  weekday: string;
  dayOfMonth: number;
  isToday: boolean;
  /** Saturday or Sunday; shaded in the header only. */
  isWeekend: boolean;
  /** Public holiday names that day, joined; null on ordinary days. */
  holiday: string | null;
}

export interface Grid {
  days: Day[];
  rows: Row[];
}

/** Monday on or before `iso`. */
export function startOfWeek(iso: string): string {
  return addDays(iso, -weekdayIndex(iso));
}

const fmtDays = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

function describeCell(
  person: TeamMember,
  date: string,
  usual: number,
  entries: TimeOff[],
  holidays: string[],
  types: readonly TimeOffType[],
) {
  const when = new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  const parts = entries.map(
    (t) =>
      `${timeOffType(types, t.kind).name}, ${PORTION_LABEL[t.portion]}${t.reachable ? ", reachable" : ""}${t.note ? ` (${t.note})` : ""}`,
  );
  if (holidays.length) parts.unshift(`Off for everyone (${holidays.join(", ")})`);
  const base = usual === 0 ? "not a working day" : usual === 0.5 ? "half working day" : "working";
  return `${person.name}, ${when}: ${parts.length ? parts.join("; ") : base}`;
}

/** Holiday names by date. */
export function holidayNames(holidays: readonly Holiday[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const h of holidaysNamed(holidays)) {
    const names = out.get(h.date) ?? [];
    // A half day says which half is worked (#599).
    const name = holidayTitle(h);
    if (!names.includes(name)) names.push(name);
    out.set(h.date, names);
  }
  return out;
}

/** The people × days grid for an availability response. */
export function buildGrid(data: AvailabilityResponse, today: string): Grid {
  const dates = eachDay(data.from, data.to);
  const named = holidayNames(data.holidays);
  const off = holidayDates(data.holidays);
  const days = dates.map((date) => {
    const wd = weekdayIndex(date);
    return {
      date,
      weekday: WEEKDAY[wd] as string,
      dayOfMonth: Number(date.slice(8)),
      isToday: date === today,
      isWeekend: wd >= 5,
      holiday: named.get(date)?.join(", ") ?? null,
    };
  });
  const rows = data.people.map((person) => {
    const mine = data.timeOff.filter((t) => t.gitlabUserId === person.gitlabUserId);
    let available = 0;
    let usual = 0;
    const cells = dates.map((date) => {
      const entries = mine.filter((t) => t.startDate <= date && t.endDate >= date);
      const holidays = named.get(date) ?? [];
      const d = dayAvailability(date, patternsOf(person), entries, off);
      available += d.available;
      usual += d.usual;
      const first = entries[0];
      let code = d.usual === 0 ? "–" : "";
      if (d.holiday) {
        // The holiday wins: time off on it takes nothing, but "+" says there's an entry too.
        code = HOLIDAY_CODE + (first ? "+" : "");
      } else if (d.halfHoliday && d.usual > 0) {
        code = `${HOLIDAY_CODE}½${first ? "+" : ""}`;
      } else if (first) {
        code =
          timeOffType(data.types, first.kind).mark +
          (d.off < 1 ? "½" : "") +
          (entries.length > 1 ? "+" : "");
      }
      return {
        date,
        usual: d.usual,
        available: d.available,
        entries,
        code,
        kind: first?.kind ?? null,
        holidays,
        label: describeCell(person, date, d.usual, entries, holidays, data.types),
      };
    });
    return {
      person,
      cells,
      available,
      usual,
      canEdit: data.me.lead || person.gitlabUserId === data.me.gitlabUserId,
    };
  });
  return { days, rows };
}

/** The fields of a time-off form that affect capacity. */
export interface Draft {
  startDate: string;
  endDate: string;
  portion: Portion;
}

export interface Impact {
  /** Working days this entry takes off, on top of time off already booked. */
  takes: number;
  /** Availability in the shown range before and after saving. */
  before: number;
  after: number;
}

/**
 * What saving a time-off form would do to someone's capacity, shown before saving. `others`
 * is their existing time off; the entry being edited (if any) is left out of it by the caller.
 */
export function previewImpact(
  person: TeamMember,
  others: readonly TimeOff[],
  draft: Draft,
  range: { from: string; to: string },
  holidays: HolidayDates = new Set<string>(),
): Impact | null {
  if (!draft.startDate || !draft.endDate || draft.endDate < draft.startDate) return null;
  const withDraft = [...others, draft];
  const days = (list: readonly Draft[], from: string, to: string) =>
    availableDays(patternsOf(person), list, from, to, holidays);
  return {
    takes:
      days(others, draft.startDate, draft.endDate) -
      days(withDraft, draft.startDate, draft.endDate),
    before: days(others, range.from, range.to),
    after: days(withDraft, range.from, range.to),
  };
}

/** One sentence for the form, e.g. "Takes 2 working days off. 16 Nov – 13 Dec: 20 → 18 days." */
export function impactText(impact: Impact, range: { from: string; to: string }): string {
  const short = (iso: string) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const takes =
    impact.takes === 0
      ? "Takes no working days off (already off, a holiday, or not working then)."
      : `Takes ${impact.takes === 1 ? "1 working day" : `${impact.takes} working days`} off.`;
  return `${takes} ${short(range.from)} – ${short(range.to)}: ${impact.before} → ${fmtDays(impact.after)} available.`;
}

/** "Mon–Thu, Fri half day" style summary of a working pattern. */
export function patternSummary(pattern: readonly number[]): string {
  const total = pattern.reduce((a, b) => a + b, 0);
  if (pattern.join() === "1,1,1,1,1,0,0") return "5 days a week (Mon–Fri)";
  const days = pattern
    .map((v, i) => (v === 1 ? WEEKDAY[i] : v === 0.5 ? `${WEEKDAY[i]} ½` : null))
    .filter(Boolean)
    .join(", ");
  return `${fmtDays(total)} a week${days ? ` (${days})` : ""}`;
}

/**
 * Who isn't working on a day, and why (#264): their pattern (a day they don't work, or only
 * half), a public holiday, or time off (its type, and morning or afternoon). Everyone working
 * their full day is left out.
 */
export function whoIsOut(
  data: AvailabilityResponse,
  date: string,
): { person: TeamMember; why: string }[] {
  // Every holiday that day, and every time off entry: as the grid shows them.
  const holidays = holidayNames(data.holidays).get(date) ?? [];
  const holidaySet = holidayDates(data.holidays);
  return data.people.flatMap((p) => {
    const offs = data.timeOff.filter(
      (t) => t.gitlabUserId === p.gitlabUserId && t.startDate <= date && t.endDate >= date,
    );
    const d = dayAvailability(date, patternsOf(p), offs, holidaySet);
    if (d.usual === 0) return [{ person: p, why: "Doesn't work this day" }];
    const holiday = `Off for everyone: ${holidays.join(", ")}`;
    if (d.holiday) return [{ person: p, why: holiday }];
    if (offs.length && d.available < d.usual) {
      const kinds = [...new Set(offs.map((t) => timeOffType(data.types, t.kind).name))];
      // Which half, from all the day's entries together: both halves is the whole day.
      const am = offs.some((t) => t.portion !== "pm");
      const pm = offs.some((t) => t.portion !== "am");
      const half = am && pm ? "" : am ? " (morning)" : " (afternoon)";
      return [
        { person: p, why: `${kinds.join(" and ")}${half}${d.halfHoliday ? `; ${holiday}` : ""}` },
      ];
    }
    if (d.halfHoliday) return [{ person: p, why: holiday }];
    if (d.usual < 1) return [{ person: p, why: "Works half this day" }];
    return [];
  });
}

/** How much someone usually works on a day, from their pattern then (#264, #315): 1, 0.5 or 0. */
export const usualOn = (pattern: Patterns, date: string) =>
  patternOn(pattern, date)[weekdayIndex(date)] ?? 0;

/**
 * Someone's pattern today, and the next one set to start after today, if any (#315): what the
 * Availability page shows and the pattern editor starts from.
 */
export function patternNow(
  person: Pick<TeamMember, "pattern" | "changes">,
  today: string,
): { days: WorkingPattern; next: DatedPattern | null } {
  const all = patternsOf(person);
  return {
    days: patternOn(all, today),
    next: person.changes?.find((c) => c.from !== null && c.from > today) ?? null,
  };
}

/**
 * The day whose working pattern the page shows, and where a change starts by default (#421):
 * today while it's among the days shown, else the first of them, so another sprint shows the
 * pattern it had, or will have.
 */
export const shownPatternDay = (today: string, from: string, to: string) =>
  today >= from && today <= to ? today : from;

type Dated = { startDate: string | null; dueDate: string | null };

/**
 * Milestones the page can show as a sprint (#347): both dates set, in order and within the
 * range one request may ask for; sorted by start, so "previous" and "next" mean something.
 */
export function datedSprints<M extends Dated>(milestones: readonly M[]) {
  return milestones
    .filter(
      (m): m is M & { startDate: string; dueDate: string } =>
        !!m.startDate &&
        !!m.dueDate &&
        m.startDate <= m.dueDate &&
        daysBetween(m.startDate, m.dueDate) < MAX_RANGE_DAYS,
    )
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.dueDate.localeCompare(b.dueDate));
}

/**
 * The sprint a day falls in (#347). Of overlapping ones, the shortest, so a sprint wins over a
 * quarter or release milestone that also covers the day.
 */
export function sprintOn<M extends { startDate: string; dueDate: string }>(
  sprints: readonly M[],
  date: string,
): M | null {
  const covering = sprints.filter((m) => m.startDate <= date && date <= m.dueDate);
  const length = (m: M) => daysBetween(m.startDate, m.dueDate);
  return covering.sort((a, b) => length(a) - length(b))[0] ?? null;
}

/** "23 declared, 5.5 off": where a person's working days come from (#610), under the count. */
export function declaredText(row: { usual: number; available: number }): string {
  if (row.usual === 0) return "none declared";
  const off = row.usual - row.available;
  return `${row.usual} declared, ${off === 0 ? "none" : off} off`;
}
