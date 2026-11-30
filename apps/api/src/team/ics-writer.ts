import { addDays, type CalendarEvent } from "@openrituals/shared";

/** Escapes TEXT values (RFC 5545 §3.3.11). */
const text = (v: string) =>
  v.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line at 75 octets, never splitting a UTF-8 character. */
function fold(line: string): string {
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    // Continuation lines start with a space, which counts towards their 75.
    if (size + bytes > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += bytes;
  }
  out.push(current);
  return out.join("\r\n ");
}

const date = (iso: string) => iso.replaceAll("-", "");

/**
 * An iCalendar file of all-day events. UIDs are stable, so calendar apps update events in
 * place on refresh instead of duplicating them.
 */
export function toIcs(events: readonly CalendarEvent[], name: string, now: Date): string {
  const stamp = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OpenRituals//Calendar feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${text(name)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
  ];
  for (const e of events) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${text(e.id)}@openrituals`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${date(e.start)}`,
      // DTEND is exclusive for all-day events.
      `DTEND;VALUE=DATE:${date(addDays(e.end, 1))}`,
      `SUMMARY:${text(e.title)}`,
      `CATEGORIES:${e.kind.toUpperCase()}`,
      "TRANSP:TRANSPARENT",
    );
    // URL is a URI value, not TEXT: escaping would break links with commas.
    if (e.url) lines.push(`URL:${e.url}`);
    if (e.ref) lines.push(`DESCRIPTION:${text(e.ref)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
