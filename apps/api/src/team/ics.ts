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

/**
 * The calendar date of a DATE or DATE-TIME value. A date-time keeps its written date: holiday
 * feeds that use times put them at local midnight, and shifting zones would move the day.
 */
function toDate(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(T\d{6}Z?)?$/.exec(value.trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null;
  return m[1] && m[1] >= "1970" && m[1] <= "2200" ? iso : null;
}

/** Whole days in a DURATION such as P1D or P2W; null for anything else. */
function durationDays(value: string): number | null {
  const m = /^P(?:(\d+)W|(\d+)D(?:T.*)?)$/.exec(value.trim());
  if (!m) return null;
  return m[1] ? Number(m[1]) * 7 : Number(m[2]);
}

export function parseIcs(text: string): ParsedCalendar {
  const lines = unfold(text.replace(/^﻿/, ""));
  if (!lines[0] || !/^BEGIN:VCALENDAR$/i.test(lines[0].trim())) {
    throw new IcsError("That isn't an iCalendar (.ics) file: it should start with BEGIN:VCALENDAR");
  }
  const holidays: ParsedHoliday[] = [];
  const seen = new Set<string>();
  const skipped = { recurring: 0, invalid: 0 };
  let event: Prop[] | null = null;
  let depth = 0; // nested components inside a VEVENT, such as VALARM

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
    const from = start && toDate(start.value);
    if (!start || !from) {
      skipped.invalid++;
      return;
    }
    const allDay = start.params.VALUE?.toUpperCase() === "DATE" || /^\d{8}$/.test(start.value);
    // DTEND is exclusive for all-day events; a timed event covers the day it ends on.
    let to = from;
    const end = get("DTEND");
    const duration = get("DURATION");
    if (end) {
      const e = toDate(end.value);
      if (!e) {
        skipped.invalid++;
        return;
      }
      to = allDay ? addDays(e, -1) : e;
    } else if (duration) {
      const n = durationDays(duration.value);
      if (n === null) {
        skipped.invalid++;
        return;
      }
      to = addDays(from, Math.max(0, n - 1));
    }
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
