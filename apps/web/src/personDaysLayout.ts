import {
  type AvailabilityResponse,
  addDays,
  DEFAULT_STATUS_LABELS,
  dayAvailability,
  holidayDates,
  isStarted,
  type Person,
  patternsOf,
  type SprintItem,
  type Standup,
  type StatusLabels,
  timeOffType,
} from "@openrituals/shared";
import { holidayNames } from "./availabilityLayout.js";
import { hiddenSet, personOf } from "./roadmapLayout.js";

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
 * Someone's sprint day by day, latest first: what they posted, the standups they missed, and
 * their time off, ahead too. Days nobody asked them to post (not a standup day, before the team
 * used OpenRituals) are left out, as the server counts them. Someone who posted nothing all
 * sprint has only their days off: a list of "No standup" says no more than one line does.
 */
export function personDays(
  person: AvailabilityResponse["people"][number],
  data: Pick<AvailabilityResponse, "timeOff" | "holidays" | "types">,
  entries: readonly Standup[],
  /** The days the standup history counts as missed (today never is). */
  missed: readonly string[],
  range: { from: string; to: string },
): PersonDay[] {
  const mine = new Map(
    entries.filter((e) => e.gitlabUserId === person.gitlabUserId).map((e) => [e.date, e]),
  );
  const timeOff = data.timeOff.filter((t) => t.gitlabUserId === person.gitlabUserId);
  const holidays = holidayDates(data.holidays);
  const patterns = patternsOf(person);
  const out: PersonDay[] = [];
  for (let date = range.from; date <= range.to; date = addDays(date, 1)) {
    const posted = mine.get(date);
    const entry = posted && !posted.notWorking ? posted : null;
    const day = dayAvailability(date, patterns, timeOff, holidays);
    if (!posted && day.usual === 0) continue;
    const holiday = holidayNames(data.holidays).get(date)?.join(", ");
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
    // On a half day both can be why (#599).
    const why = [holiday && `Off for everyone: ${holiday}`, !day.holiday && leave]
      .filter(Boolean)
      .join(" · ");
    if (entry) out.push({ date, entry, note: why || null, off: false });
    else if (posted) out.push({ date, entry: null, note: why || "Not working", off: true });
    else if (day.usual > 0 && day.available <= 0)
      out.push({ date, entry: null, note: why, off: true });
    else if (missed.includes(date) && mine.size > 0)
      out.push({ date, entry: null, note: why ? `No standup · ${why}` : "No standup", off: false });
  }
  return out.reverse();
}

/** A person's open tickets that nobody has started. */
export interface ToCome {
  person: Person | null;
  items: SprintItem[];
}

/** Open, and not started: time logged on it counts as started, a blocked label alone doesn't. */
const isToCome = (i: SprintItem, map: StatusLabels) => i.state === "open" && !isStarted(i, map);

const soonest = (a: SprintItem, b: SprintItem) =>
  (a.startDate ?? "9999-12-31").localeCompare(b.startDate ?? "9999-12-31") ||
  a.ref.localeCompare(b.ref);

/** One person's, whoever else has the ticket too (#576 review). */
export const toComeFor = (
  items: readonly SprintItem[],
  username: string,
  map: StatusLabels = DEFAULT_STATUS_LABELS,
) =>
  items
    .filter((i) => isToCome(i, map) && i.assignees.some((a) => a.username === username))
    .sort(soonest);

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
    if (!isToCome(item, map)) continue;
    const person = personOf(item, hidden);
    const key = person?.username ?? "";
    const group = by.get(key) ?? { person, items: [] };
    group.items.push(item);
    by.set(key, group);
  }
  for (const g of by.values()) g.items.sort(soonest);
  return [...by.values()].sort(
    (a, b) =>
      Number(a.person === null) - Number(b.person === null) ||
      (a.person?.name ?? "").localeCompare(b.person?.name ?? ""),
  );
}
