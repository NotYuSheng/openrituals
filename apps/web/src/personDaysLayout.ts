import {
  type AvailabilityResponse,
  addDays,
  DEFAULT_STATUS_LABELS,
  dayAvailability,
  type Person,
  patternsOf,
  type SprintItem,
  type Standup,
  type StatusLabels,
  timeOffType,
} from "@openrituals/shared";
import { hiddenSet, personOf, statusOf } from "./roadmapLayout.js";

/** One of someone's days in a sprint (#575): what they posted, or why there's nothing. */
export interface PersonDay {
  date: string;
  /** Their standup that day, unless it only says they weren't working. */
  entry: Standup | null;
  /** Leave, a holiday, not working, or no standup; beside a standup, any time off that day. */
  note: string | null;
  off: boolean;
}

/**
 * Someone's sprint day by day, latest first: each working day up to today, and the time off still
 * ahead. Days they don't work are left out, unless they posted. Someone who posted nothing all
 * sprint has only their days off: a list of "No standup" says no more than one line does.
 */
export function personDays(
  person: AvailabilityResponse["people"][number],
  data: Pick<AvailabilityResponse, "timeOff" | "holidays" | "types">,
  entries: readonly Standup[],
  range: { from: string; to: string; today: string },
): PersonDay[] {
  const mine = new Map(
    entries.filter((e) => e.gitlabUserId === person.gitlabUserId).map((e) => [e.date, e]),
  );
  const timeOff = data.timeOff.filter((t) => t.gitlabUserId === person.gitlabUserId);
  const holidays = new Set(data.holidays.map((h) => h.date));
  const patterns = patternsOf(person);
  const out: PersonDay[] = [];
  for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
    const posted = mine.get(date);
    const entry = posted && !posted.notWorking ? posted : null;
    const day = dayAvailability(date, patterns, timeOff, holidays);
    if (!posted && day.usual === 0) continue;
    const holiday = data.holidays.find((h) => h.date === date);
    const leave = [
      ...new Set(
        timeOff
          .filter((t) => t.startDate <= date && date <= t.endDate)
          .map(
            (t) =>
              `${timeOffType(data.types, t.kind).name}${t.portion === "am" ? " (morning)" : t.portion === "pm" ? " (afternoon)" : ""}`,
          ),
      ),
    ].join(", ");
    const why = holiday ? `Public holiday: ${holiday.name}` : leave;
    if (entry) out.push({ date, entry, note: why || null, off: false });
    else if (posted) out.push({ date, entry: null, note: why || "Not working", off: true });
    else if (day.usual > 0 && day.available <= 0)
      out.push({ date, entry: null, note: why, off: true });
    else if (date <= range.today && mine.size > 0) {
      const none = date === range.today ? "No standup yet today" : "No standup";
      out.push({ date, entry: null, note: why ? `${none} · ${why}` : none, off: false });
    }
  }
  return out.reverse();
}

/** A person's open tickets that nobody has started. */
export interface ToCome {
  person: Person | null;
  items: SprintItem[];
}

/**
 * What the sprint still holds (#575): open tickets not started, by person (Unassigned last),
 * those with a start date first, soonest first.
 */
export function stillToCome(
  items: readonly SprintItem[],
  map: StatusLabels = DEFAULT_STATUS_LABELS,
  notPeople: readonly string[] = [],
): ToCome[] {
  const hidden = hiddenSet(notPeople);
  const by = new Map<string, ToCome>();
  for (const item of items) {
    if (item.state !== "open" || statusOf(item, map) !== "not_started") continue;
    const person = personOf(item, hidden);
    const key = person?.username ?? "";
    const group = by.get(key) ?? { person, items: [] };
    group.items.push(item);
    by.set(key, group);
  }
  const start = (i: SprintItem) => i.startDate ?? "9999-12-31";
  for (const g of by.values()) {
    g.items.sort((a, b) => start(a).localeCompare(start(b)) || a.ref.localeCompare(b.ref));
  }
  return [...by.values()].sort(
    (a, b) =>
      Number(a.person === null) - Number(b.person === null) ||
      (a.person?.name ?? "").localeCompare(b.person?.name ?? ""),
  );
}
