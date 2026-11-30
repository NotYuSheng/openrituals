import { addDays, daysBetween, MAX_HOLIDAYS_PER_CALENDAR } from "@openrituals/shared";

/**
 * A small iCalendar (RFC 5545) reader for public-holiday feeds. It reads VEVENTs' dates and
 * summaries only. Repeating events (RRULE) are counted and skipped rather than expanded:
 * holiday feeds list each year's dates, and a half-supported RRULE would give wrong days.
 */

export interface ParsedHoliday {
  date: string;
  name: string;
}

export interface ParsedCalendar {
  holidays: ParsedHoliday[];
  skipped: { recurring: number; invalid: number };
}

export class IcsError extends Error {}

/** Longest single event spread over days; anything longer is not a holiday. */
const MAX_EVENT_DAYS = 31;

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
}

/** Joins folded lines: a line starting with a space or tab continues the previous one. */
function unfold(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length) {
      out[out.length - 1] += line.slice(1);
    } else if (line) {
      out.push(line);
    }
  }
  return out;
}

function parseLine(line: string): Prop | null {
  // The value starts at the first colon outside a quoted parameter value.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ":" && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const [name = "", ...rawParams] = line.slice(0, colon).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

const unescapeText = (v: string) =>
  v.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? " " : c)).trim();

interface When {
  date: string;
  /** "HHMMSS" for a DATE-TIME; null for a DATE. */
  time: string | null;
}

/** A real calendar date, YYYY-MM-DD, between 1970 and 2200; null otherwise. */
function checkDate(y: string, m: string, d: string): string | null {
  const iso = `${y}-${m}-${d}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null;
  return y >= "1970" && y <= "2200" ? iso : null;
}

/**
 * A DATE or DATE-TIME value as a date and local time. Floating and TZID times keep their
 * written date (holiday feeds put them at local midnight). UTC times ("Z") are moved into the
 * calendar's own zone (X-WR-TIMEZONE) when it names one, since a feed written in UTC puts
 * local midnight on the previous UTC day; without a zone they stay in UTC.
 */
function toWhen(value: string, zone: string | null): When | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(value.trim());
  if (!m) return null;
  const [, y = "", mo = "", d = "", hh, mi, rawSs, z] = m;
  // A leap second (60) is read as 59, as RFC 5545 suggests; Date can't represent it.
  const ss = rawSs === "60" ? "59" : rawSs;
  if (!checkDate(y, mo, d)) return null;
  if (hh === undefined) return { date: `${y}-${mo}-${d}`, time: null };
  // 00–23 hours, 00–59 minutes, 00–60 seconds (a leap second); Date.UTC would roll over.
  if (Number(hh) > 23 || Number(mi) > 59 || Number(ss) > 60) return null;
  if (z && zone) {
    const at = new Date(Date.UTC(+y, +mo - 1, +d, +hh, Number(mi), Number(ss)));
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        hourCycle: "h23",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
        .formatToParts(at)
        .map((p) => [p.type, p.value]),
    );
    const date = checkDate(parts.year ?? "", parts.month ?? "", parts.day ?? "");
    return date ? { date, time: `${parts.hour}${parts.minute}${parts.second}` } : null;
  }
  return { date: `${y}-${mo}-${d}`, time: `${hh}${mi}${ss}` };
}

/** The zone named by X-WR-TIMEZONE, if it is one this runtime knows. */
function calendarZone(lines: string[]): string | null {
  const line = lines.find((l) => /^X-WR-TIMEZONE[:;]/i.test(l));
  const zone = line?.slice(line.indexOf(":") + 1).trim();
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** Seconds in a DURATION such as P2D, P1DT12H, PT24H or P1W; null if invalid or negative. */
function durationSeconds(value: string): number | null {
  const m = /^P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(value.trim());
  if (!m || value.trim() === "P" || /T$/.test(value.trim())) return null;
  const [, w, d, h, mi, s] = m.map((x) => Number(x ?? 0));
  return (w ?? 0) * 604_800 + (d ?? 0) * 86_400 + (h ?? 0) * 3_600 + (mi ?? 0) * 60 + (s ?? 0);
}

/** `start` moved on by `seconds`, as a local date and time. */
function after(start: When, seconds: number): When {
  const t = start.time ?? "000000";
  const ms =
    Date.parse(`${start.date}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`) +
    seconds * 1000;
  const iso = new Date(ms).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 19).replaceAll(":", "") };
}

export function parseIcs(text: string): ParsedCalendar {
  const lines = unfold(text.replace(/^\uFEFF/, ""));
  if (!lines[0] || !/^BEGIN:VCALENDAR$/i.test(lines[0].trim())) {
    throw new IcsError("That isn't an iCalendar (.ics) file: it should start with BEGIN:VCALENDAR");
  }
  const holidays: ParsedHoliday[] = [];
  const seen = new Set<string>();
  const skipped = { recurring: 0, invalid: 0 };
  let event: Prop[] | null = null;
  let depth = 0; // nested components inside a VEVENT, such as VALARM
  const zone = calendarZone(lines);

  for (const line of lines) {
    const prop = parseLine(line);
    if (!prop) continue;
    if (prop.name === "BEGIN") {
      if (event) depth++;
      else if (prop.value.toUpperCase() === "VEVENT") event = [];
      continue;
    }
    if (prop.name === "END") {
      if (event && depth) depth--;
      else if (event && prop.value.toUpperCase() === "VEVENT") {
        addEvent(event);
        event = null;
      }
      continue;
    }
    if (event && !depth) event.push(prop);
  }
  return { holidays, skipped };

  function addEvent(props: Prop[]) {
    const get = (n: string) => props.find((p) => p.name === n);
    if (get("STATUS")?.value.toUpperCase() === "CANCELLED") return;
    if (get("RRULE") || get("RDATE")) {
      skipped.recurring++;
      return;
    }
    const start = get("DTSTART");
    const begin = start && toWhen(start.value, zone);
    if (!begin) {
      skipped.invalid++;
      return;
    }
    const from = begin.date;
    const end = get("DTEND");
    const duration = get("DURATION");
    let finish: When | null = null;
    if (end) {
      finish = toWhen(end.value, zone);
    } else if (duration) {
      const seconds = durationSeconds(duration.value);
      // Bounded before any date arithmetic, so a huge duration can't produce an invalid date.
      if (seconds !== null && seconds <= MAX_EVENT_DAYS * 86_400) finish = after(begin, seconds);
    } else {
      finish = begin.time === null ? after(begin, 86_400) : begin;
    }
    if (!finish) {
      skipped.invalid++;
      return;
    }
    // The end is exclusive: an event ending at midnight (or an all-day DTEND) ends the day
    // before; one ending later in a day covers that day.
    let to =
      finish.time === null || (finish.time === "000000" && finish.date > from)
        ? addDays(finish.date, -1)
        : finish.date;
    if (to < from) to = from;
    if (daysBetween(from, to) >= MAX_EVENT_DAYS) {
      skipped.invalid++;
      return;
    }
    const name = unescapeText(get("SUMMARY")?.value ?? "").slice(0, 200) || "Public holiday";
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const key = `${d}\n${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      holidays.push({ date: d, name });
      if (holidays.length > MAX_HOLIDAYS_PER_CALENDAR) {
        throw new IcsError(
          `That calendar has more than ${MAX_HOLIDAYS_PER_CALENDAR} days of events; is it a holiday calendar?`,
        );
      }
    }
  }
}
