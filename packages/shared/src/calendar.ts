import { z } from "zod";
import {
  type Holiday,
  holidayDates,
  holidaysNamed,
  holidayTitle,
  isEventDayOff,
  PortionSchema,
  type TeamMember,
  type TimeOff,
  type TimeOffType,
  TimeOffTypeSchema,
  timeOffType,
} from "./availability.js";
import { type DueDateMeans, DueDateMeansSchema, plannedDue, type Sprint } from "./sprints.js";

/**
 * Calendar (#22): sprint dates, rituals (#361), ticket starts and due dates, time off and
 * holidays as one list of events, for the month grid and for .ics feeds. Feeds leave out
 * time-off notes, since a feed address is easily shared.
 */

export const CALENDAR_KINDS = [
  "sprint",
  "ritual",
  "event",
  "ticket",
  "start",
  "due",
  "time_off",
  "holiday",
] as const;
export const CalendarKindSchema = z.enum(CALENDAR_KINDS).meta({ id: "CalendarEventKind" });
export type CalendarKind = z.infer<typeof CalendarKindSchema>;

export const RITUAL_KINDS = ["retro", "session", "refinement"] as const;
export const RitualKindSchema = z.enum(RITUAL_KINDS).meta({ id: "RitualKind" });
export type RitualKind = z.infer<typeof RitualKindSchema>;

/** How a ritual reads on the Calendar and in feeds. */
export const RITUAL_NAME: Record<RitualKind, string> = {
  retro: "Retro",
  session: "Sprint session",
  refinement: "Refinement meeting",
};

/** Longest range one calendar request covers, in days. */
export const MAX_CALENDAR_DAYS = 62;

export const CalendarEventSchema = z
  .object({
    id: z.string().meta({ description: "Stable across requests, e.g. due:my-team/core#5" }),
    kind: CalendarKindSchema,
    start: z.iso.date(),
    end: z.iso.date().meta({ description: "Inclusive" }),
    title: z.string(),
    person: z
      .object({ username: z.string(), name: z.string() })
      .nullable()
      .meta({ description: "Whose time off or ticket; null for sprints, rituals and holidays" }),
    ref: z
      .string()
      .nullable()
      .meta({ description: "Ticket reference, for tickets, starts and dues" }),
    url: z.string().nullable(),
    // Optional, so a newer web still reads an older API's events during a deploy.
    timeOffType: TimeOffTypeSchema.nullable().optional().meta({
      description: "For time off: its type, with the name, mark and look to show; null otherwise",
    }),
    portion: PortionSchema.nullable().optional().meta({
      description: "For time off: full day, morning (am) or afternoon (pm); null otherwise",
    }),
    ritual: RitualKindSchema.nullable().optional().meta({
      description: "For a ritual (#361): which one; null otherwise",
    }),
    milestone: z.string().nullable().optional().meta({
      description: "For a ritual: its sprint's milestone ID; null otherwise",
    }),
    retro: z.string().nullable().optional().meta({
      description: "For a retro: the retro opened for that sprint, if one was; null otherwise",
    }),
  })
  .meta({ id: "CalendarEvent" });
export type CalendarEvent = z.infer<typeof CalendarEventSchema>;

/** "Offsite (afternoon, nobody works)": an event with when it is and what it means (#601). */
export function teamEventTitle(
  e: Pick<TeamEvent, "title"> & Partial<Pick<TeamEvent, "portion" | "nobodyWorks">>,
): string {
  const parts = [
    e.portion === "am" ? "morning" : e.portion === "pm" ? "afternoon" : null,
    e.nobodyWorks ? "nobody works" : null,
  ].filter(Boolean);
  return parts.length ? `${e.title} (${parts.join(", ")})` : e.title;
}

/** Longest a team event may run, in days. */
export const MAX_TEAM_EVENT_DAYS = 31;

/** A team's own date (#111): a release, a demo, an offsite, a planning day. */
export const TeamEventInputSchema = z
  .object({
    title: z.string().trim().min(1).max(80).meta({ example: "Release 2.4" }),
    startDate: z.iso.date(),
    endDate: z.iso.date().meta({ description: "Inclusive; the same as startDate for one day" }),
    note: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .default(null)
      .meta({ description: "Shown in the app only; feeds leave it out" }),
    portion: PortionSchema.optional().meta({
      description:
        "When on each of its days (#601): all day, the morning (am) or the afternoon (pm). Left out: all day for a new event, as it was for a change",
    }),
    nobodyWorks: z.boolean().optional().meta({
      description:
        "Nobody in the team works during it (#601): a day off for everyone, or half of one. Leads only, from a browser. Left out: no for a new event, as it was for a change",
    }),
  })
  // Within years a calendar (and Postgres) can hold, so a stray "0000" is a 400, not a crash.
  .refine((e) => e.startDate >= "1900-01-01" && e.endDate <= "2999-12-31", {
    message: "Dates are between 1900 and 2999",
    path: ["startDate"],
  })
  .refine((e) => e.endDate >= e.startDate, {
    message: "endDate is before startDate",
    path: ["endDate"],
  })
  .refine(
    (e) => (Date.parse(e.endDate) - Date.parse(e.startDate)) / 86_400_000 < MAX_TEAM_EVENT_DAYS,
    { message: `An event runs at most ${MAX_TEAM_EVENT_DAYS} days`, path: ["endDate"] },
  )
  .meta({ id: "TeamEventInput" });
export type TeamEventInput = z.infer<typeof TeamEventInputSchema>;

export const TeamEventSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    note: z.string().nullable(),
    portion: PortionSchema.default("full"),
    nobodyWorks: z.boolean().default(false),
    createdBy: z
      .object({ gitlabUserId: z.number().int(), name: z.string() })
      .meta({ description: "Who added it; a former member shows by ID" }),
    editable: z.boolean().meta({ description: "Whether you may change it: its author or a lead" }),
  })
  .meta({ id: "TeamEvent" });
export type TeamEvent = z.infer<typeof TeamEventSchema>;

export const CalendarResponseSchema = z
  .object({
    group: z.string(),
    from: z.iso.date(),
    to: z.iso.date(),
    events: z.array(CalendarEventSchema).meta({ description: "By start date" }),
    teamEvents: z
      .array(TeamEventSchema)
      .default([])
      .meta({ description: "The team's own events in the range, with notes, for the app" }),
    dueDateMeans: DueDateMeansSchema.default("plan"),
  })
  .meta({ id: "CalendarResponse" });
export type CalendarResponse = z.infer<typeof CalendarResponseSchema>;

export const CalendarFeedKindSchema = z
  .enum(["me", "team"])
  .meta({ id: "CalendarFeedKind", description: "Your own events, or the whole team's" });

export const CalendarFeedSchema = z
  .object({
    id: z.string(),
    kind: CalendarFeedKindSchema,
    group: z.string(),
    createdAt: z.iso.datetime({ offset: true }),
    lastUsedAt: z.iso.datetime({ offset: true }).nullable(),
  })
  .meta({ id: "CalendarFeed" });
export type CalendarFeed = z.infer<typeof CalendarFeedSchema>;

export const CreatedCalendarFeedSchema = CalendarFeedSchema.extend({
  url: z.string().meta({
    description:
      "The private address to subscribe to. Shown once; anyone with it can read the feed",
  }),
}).meta({ id: "CreatedCalendarFeed" });

const PORTION: Record<TimeOff["portion"], string> = {
  full: "",
  am: " (morning)",
  pm: " (afternoon)",
};

export interface CalendarInput {
  sprints: readonly Pick<Sprint, "milestone" | "items">[];
  people: readonly Pick<TeamMember, "gitlabUserId" | "username" | "name">[];
  timeOff: readonly TimeOff[];
  holidays: readonly Holiday[];
  /** The team's time-off types, for their names. */
  types: readonly TimeOffType[];
  from: string;
  to: string;
  /** The team's own events (#111); everyone's, also in a personal feed. */
  teamEvents?: readonly (Pick<TeamEvent, "id" | "title" | "startDate" | "endDate"> &
    Partial<Pick<TeamEvent, "portion" | "nobodyWorks">>)[];
  /** Only this person's tickets and time off (sprints, events and holidays still show). */
  username?: string | null;
  /**
   * A ticket with both dates as one "ticket" event from start to due (#136), for drawing as a
   * bar; otherwise (calendar feeds) a "start" and a "due" event.
   */
  ticketSpans?: boolean;
  /** Where the due date means finished (#533), an open ticket's is no date to show. */
  dueDateMeans?: DueDateMeans;
  /**
   * The team's retros, sprint sessions and refinement meetings (#361), each on its day, for the
   * sprint it belongs to; with a link to its page when there is one.
   */
  rituals?: readonly {
    ritual: RitualKind;
    milestone: { id: string; title: string };
    date: string;
    retroId?: string | null;
    url?: string | null;
  }[];
}

const overlaps = (start: string, end: string, from: string, to: string) =>
  start <= to && end >= from;

/** Every event touching from–to, by start date. Open tickets only: done work has no dates left. */
export function buildCalendar(input: CalendarInput): CalendarEvent[] {
  const { from, to } = input;
  const events: CalendarEvent[] = [];
  const mine = (username: string) => !input.username || username === input.username;

  for (const s of input.sprints) {
    const m = s.milestone;
    if (m.startDate && m.dueDate && overlaps(m.startDate, m.dueDate, from, to)) {
      events.push({
        id: `sprint:${m.id}`,
        kind: "sprint",
        start: m.startDate,
        end: m.dueDate,
        title: m.title,
        person: null,
        ref: null,
        url: m.webUrl,
        timeOffType: null,
      });
    }
    for (const i of s.items) {
      if (i.state !== "open") continue;
      const due = plannedDue(i, input.dueDateMeans);
      const who = i.assignees.filter((a) => mine(a.username));
      if (input.username && !who.length) continue;
      const person =
        who.length === 1 && who[0] ? { username: who[0].username, name: who[0].name } : null;
      const names = i.assignees.map((a) => a.name).join(", ");
      const suffix = names ? ` (${names})` : "";
      if (input.ticketSpans && i.startDate && due && i.startDate <= due) {
        if (overlaps(i.startDate, due, from, to)) {
          events.push({
            id: `ticket:${i.ref}`,
            kind: "ticket",
            start: i.startDate,
            end: due,
            title: `${i.title}${suffix}`,
            person,
            ref: i.ref,
            url: i.webUrl,
            timeOffType: null,
          });
        }
        continue;
      }
      if (i.startDate && i.startDate >= from && i.startDate <= to) {
        events.push({
          id: `start:${i.ref}`,
          kind: "start",
          start: i.startDate,
          end: i.startDate,
          title: `Starts: ${i.title}${suffix}`,
          person,
          ref: i.ref,
          url: i.webUrl,
          timeOffType: null,
        });
      }
      if (due && due >= from && due <= to) {
        events.push({
          id: `due:${i.ref}`,
          kind: "due",
          start: due,
          end: due,
          title: `Due: ${i.title}${suffix}`,
          person,
          ref: i.ref,
          url: i.webUrl,
          timeOffType: null,
        });
      }
    }
  }

  const byId = new Map(input.people.map((p) => [p.gitlabUserId, p]));
  for (const t of input.timeOff) {
    const p = byId.get(t.gitlabUserId);
    if (!p || !mine(p.username) || !overlaps(t.startDate, t.endDate, from, to)) continue;
    const type = timeOffType(input.types, t.kind);
    events.push({
      id: `time_off:${t.id}`,
      kind: "time_off",
      start: t.startDate,
      end: t.endDate,
      // No note: it can be personal, and feeds travel.
      title: `${p.name}: ${type.name}${PORTION[t.portion]}`,
      person: { username: p.username, name: p.name },
      ref: null,
      url: null,
      timeOffType: type,
      portion: t.portion,
    });
  }

  for (const e of input.teamEvents ?? []) {
    if (!overlaps(e.startDate, e.endDate, from, to)) continue;
    events.push({
      id: `event:${e.id}`,
      kind: "event",
      start: e.startDate,
      end: e.endDate,
      // No note: feeds travel, as for time off.
      title: teamEventTitle(e),
      person: null,
      ref: null,
      url: null,
      timeOffType: null,
    });
  }

  for (const r of input.rituals ?? []) {
    if (r.date < from || r.date > to) continue;
    events.push({
      id: `${r.ritual}:${r.milestone.id}`,
      kind: "ritual",
      start: r.date,
      end: r.date,
      title: `${RITUAL_NAME[r.ritual]}: ${r.milestone.title}`,
      person: null,
      ref: null,
      url: r.url ?? null,
      timeOffType: null,
      ritual: r.ritual,
      milestone: r.milestone.id,
      retro: r.retroId ?? null,
    });
  }

  const holidayDays = new Map<string, Set<string>>();
  // An event nobody works during is there as the event, but counts towards what's off that day.
  const off = holidayDates(input.holidays);
  for (const x of holidaysNamed(input.holidays.filter((x) => !isEventDayOff(x)))) {
    const h = { ...x, off: off.half(x.date) ?? ("all" as const) };
    if (h.date < from || h.date > to) continue;
    const names = holidayDays.get(h.date) ?? new Set<string>();
    names.add(holidayTitle(h));
    holidayDays.set(h.date, names);
  }
  for (const [date, names] of holidayDays) {
    events.push({
      id: `holiday:${date}`,
      kind: "holiday",
      start: date,
      end: date,
      title: [...names].join(", "),
      person: null,
      ref: null,
      url: null,
      timeOffType: null,
    });
  }

  const order = (k: CalendarKind) => CALENDAR_KINDS.indexOf(k);
  return events.sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      order(a.kind) - order(b.kind) ||
      a.title.localeCompare(b.title),
  );
}
