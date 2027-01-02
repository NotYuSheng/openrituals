import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  type CalendarEvent,
  type CalendarFeed,
  type CalendarResponse,
  CalendarResponseSchema,
  CreatedCalendarFeedSchema,
  patternsOf,
  type RitualKind,
  type TeamEvent,
  type TeamMember,
  type TimeOff,
  type TimeOffType,
} from "@openrituals/shared";
import { CalendarPlus, ChevronLeft, ChevronRight, Palmtree, Plus, Users } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fetchParsed, send } from "./api.js";
import { usualOn, whoIsOut } from "./availabilityLayout.js";
import {
  type DayEntry,
  dateRange,
  FILTER_KINDS,
  type FilterKind,
  KIND_NAME,
  monthGrid,
  monthRange,
  monthTitle,
  type Segment,
  shiftMonth,
  shown,
  VISIBLE_LANES,
  weekSegments,
  withKind,
} from "./calendarLayout.js";
import { copyText } from "./copy.js";
import { HolidaySummary } from "./HolidayCalendars.js";
import { openPage, type Page, pageHref, useUrlRequest } from "./nav.js";
import { localToday } from "./Roadmap.js";
import { TimeOffDialog } from "./Team.js";
import { TeamEventDialog } from "./TeamEvents.js";
import { labelStyle, TypeSwatch, typeStyle } from "./timeOffLook.js";
import { freshIn } from "./useFresh.js";

/**
 * Sprint → Calendar (#22, rebuilt on the kit in #78): the month at a glance, with starts, due
 * dates (open past due marked), time off, holidays and sprint dates, as in the Calendar draft.
 */

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** Weekdays twice as wide as the weekend. */
const COLS = { gridTemplateColumns: "repeat(5, minmax(0, 2fr)) repeat(2, minmax(0, 1fr))" };
const HIDDEN_KEY = "or-calendar-hidden";

/** An event as one day's entry (the list and dialog reuse the entry look). */
const asEntry = (e: CalendarEvent): DayEntry => ({
  id: e.id,
  kind: e.kind,
  label: e.title,
  url: e.url,
  person: e.person,
  ref: e.ref,
  timeOffType: e.timeOffType ?? null,
  ritual: e.ritual ?? null,
  milestone: e.milestone ?? null,
  retro: e.retro ?? null,
});

/** What a ritual's page opens on: the retro opened for that sprint, or else the sprint. */
const ritualParams = (e: DayEntry): Record<string, string> =>
  e.ritual === "retro" && e.retro
    ? { retro: e.retro }
    : e.milestone
      ? { milestone: e.milestone }
      : {};

/** Each ritual's page in the app (#361). */
const RITUAL_PAGE: Record<RitualKind, Page> = {
  retro: "retro",
  session: "session",
  refinement: "refine",
};
// Theme colours (#353): lighter in the dark theme, so each still stands out.
const PEOPLE_COLOURS = [1, 2, 3, 4, 5, 6].map((n) => `var(--person-${n})`);

/** Each kind's look from the draft; each also has its own mark or wording. */
const STYLE = {
  start: "bg-accent text-accent-foreground",
  ticket: "border border-primary-line bg-accent text-accent-foreground",
  due: "border border-primary-line bg-card text-accent-foreground",
  late: "border border-warn-line bg-warn-soft font-semibold text-warn-ink",
  time_off:
    "border border-line-strong bg-[repeating-linear-gradient(135deg,var(--hatch-a)_0_5px,var(--hatch-b)_5px_10px)] text-ink-2",
  holiday: "border border-amber-line bg-amber-soft text-amber-ink",
  event: "border border-teal-line bg-teal-soft font-medium text-teal-ink",
  sprint: "bg-foreground font-semibold text-background",
  // Outlined in the text colour: apart from the filled sprint bar by more than colour.
  ritual: "border border-foreground bg-card font-semibold text-foreground",
} as const;

/** A day's dot on the phone's month grid (#442), by kind; time off takes its person's colour. */
const DOT: Partial<Record<string, string>> = {
  ticket: "bg-primary",
  start: "bg-primary",
  due: "bg-primary",
  // Light and dark apart, not by hue alone (AGENTS.md): a pale holiday, a dark event.
  holiday: "bg-amber-line",
  event: "bg-teal-ink",
  ritual: "border border-foreground bg-card",
};

/** "core#46" from "my-team/core#46". */
const shortRef = (ref: string) => ref.slice(ref.lastIndexOf("/") + 1);

/** An entry's look and its short text, as drafted: "▸ core#46 Harness", "core#46 due · open". */
export function entryView(
  e: Pick<DayEntry, "kind" | "label" | "ref">,
  date: string,
  today: string,
): { style: keyof typeof STYLE; text: string } {
  if (e.kind === "ticket") {
    // A bar from start to due; past due and still open (only open ones are listed): late.
    const late = date < today;
    const ref = e.ref ? `${shortRef(e.ref)} ` : "";
    return {
      style: late ? "late" : "ticket",
      text: `${ref}${e.label}${late ? " · past due" : ""}`,
    };
  }
  if (e.kind === "start") {
    const title = e.label.replace(/^Starts: /, "");
    return { style: "start", text: `▸ ${e.ref ? `${shortRef(e.ref)} ` : ""}${title}` };
  }
  if (e.kind === "due") {
    // Only open tickets are listed, so one past its due date is still open.
    const late = date < today;
    const title = e.label.replace(/^Due: /, "");
    const ref = e.ref ? `${shortRef(e.ref)} ` : "";
    return { style: late ? "late" : "due", text: `${ref}due${late ? " · open" : ""}: ${title}` };
  }
  if (e.kind === "holiday") return { style: "holiday", text: `Holiday: ${e.label}` };
  if (e.kind === "event") return { style: "event", text: e.label };
  return { style: e.kind, text: e.label };
}

/** The Calendar page: the team for the people chips, then the month. */
export function CalendarPage({ group }: { group: string }) {
  const [people, setPeople] = useState<TeamMember[]>([]);
  useEffect(() => {
    let live = true;
    const today = localToday();
    fetchParsed(
      `/api/v1/availability?${new URLSearchParams({ group, from: today, to: today })}`,
      (v) => AvailabilityResponseSchema.parse(v),
    )
      .then((v) => live && setPeople(v.people))
      .catch(() => undefined); // the filter is a help; the calendar works without it
    return () => {
      live = false;
    };
  }, [group]);
  return (
    <>
      <CalendarView group={group} people={people} />
      {/* Holidays count in capacity (#141); they're managed in Settings (#258). */}
      <HolidaySummary group={group} />
    </>
  );
}

export function CalendarView({
  group,
  people,
  refresh = 0,
}: {
  group: string;
  people: TeamMember[];
  /** Changes when something shown (holidays) changed elsewhere on the page. */
  refresh?: number;
}) {
  const today = localToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [person, setPerson] = useState("");
  const [data, setData] = useState<CalendarResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [subscribing, setSubscribing] = useState(false);
  /** The team event being added (null) or opened, with a new one's first day. */
  const [eventDialog, setEventDialog] = useState<{ event: TeamEvent | null; date: string } | null>(
    null,
  );
  /** The time off or holiday whose details are open (#136). */
  const [detail, setDetail] = useState<CalendarEvent | null>(null);
  /** The day whose details are open: "+N more", or its date (#264). */
  const [dayOpen, setDayOpen] = useState<string | null>(null);
  // The day picked on the phone grid (#442); null until one is.
  const [picked, setPicked] = useState<string | null>(null);
  /** Choosing what to add (#264): a team event, or time off for people. */
  const [adding, setAdding] = useState<string | null>(null);
  /** Time off being added (entry null) or changed, from the Calendar (#264). */
  const [offDialog, setOffDialog] = useState<{ entry: TimeOff | null; date: string } | null>(null);
  /** The month's availability (#264): patterns, time off and holidays, for who's out. */
  const [availLoaded, setAvail] = useState<AvailabilityResponse | null>(null);
  const [availFailed, setAvailFailed] = useState(false);
  /** Kinds this viewer hides, remembered in this browser. */
  const [hidden, setHidden] = useState<Set<FilterKind>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]") as FilterKind[]);
    } catch {
      return new Set();
    }
  });
  const toggleKind = (k: FilterKind) => {
    const next = new Set(hidden);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next]));
    } catch {
      // A private window: the choice lasts this visit.
    }
  };
  /** Bumped after an event is saved or removed, to load the month again. */
  const [reload, setReload] = useState(0);
  const seq = useRef(0);
  /** What the shown data is for; a reload of the same view keeps it on screen meanwhile. */
  const shownFor = useRef("");
  /** Where focus goes when an event's button is gone (it was removed). */
  const addButton = useRef<HTMLButtonElement>(null);
  /**
   * After the event dialog closes, focus goes back to the event's button (once the month has
   * reloaded), or to "Add event". The dialog's own restore can't: its Save button was disabled
   * while saving, so focus had moved into the panel that's now gone.
   */
  const [focusAfter, setFocusAfter] = useState<{ eventId: string | null; wait: boolean } | null>(
    null,
  );
  useEffect(() => {
    if (!focusAfter || (focusAfter.wait && !data)) return;
    // A visible copy only: the phone agenda's is hidden on desktop, and the other way round.
    const target = focusAfter.eventId
      ? ([
          ...document.querySelectorAll<HTMLElement>(
            `[data-event-id="${CSS.escape(focusAfter.eventId)}"]`,
          ),
        ].find((el) => el.offsetParent !== null) ?? null)
      : null;
    (target ?? addButton.current)?.focus();
    setFocusAfter(null);
  }, [focusAfter, data]);
  const { from, to } = monthRange(month);

  /** When this view was last read from GitLab. */
  const freshAt = useRef<{ view: string; at: number } | null>(null);
  useEffect(() => {
    const n = ++seq.current;
    setError(null);
    // Today and the time zone here, so rituals are past or planned as on Today (#361).
    const q = new URLSearchParams({
      group,
      from,
      to,
      spans: "true",
      today,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(person && { person }),
    });
    // Never show another group's, person's or month's events while this loads; a reload of
    // the same view keeps them, so the button that opened a dialog keeps its focus.
    if (shownFor.current !== q.toString()) setData(null);
    shownFor.current = q.toString();
    const view = q.toString();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // As GitLab has it now (#577), quietly: after what's known, and on coming back to the tab.
    const fresh = () => {
      clearTimeout(timer);
      if (n !== seq.current) return;
      const last = freshAt.current?.view === view ? freshAt.current.at : undefined;
      const wait = freshIn(last, Date.now());
      if (wait) {
        timer = setTimeout(fresh, wait);
        return;
      }
      fetchParsed(`/api/v1/calendar?${view}&refresh=true`, (v) => CalendarResponseSchema.parse(v), {
        live: true,
      })
        .then((v) => {
          freshAt.current = { view, at: Date.now() };
          if (n !== seq.current) return;
          setData(v);
          setError(null);
        })
        .catch(() => undefined); // what's shown stays
    };
    fetchParsed(`/api/v1/calendar?${view}`, (v) => CalendarResponseSchema.parse(v))
      .then((v) => n === seq.current && setData(v))
      .catch((err: Error) => n === seq.current && setError(err.message))
      .finally(fresh);
    const seen = () => {
      if (document.visibilityState === "visible") fresh();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      seq.current++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [group, from, to, person, reload, refresh, today]);
  // Availability for the month (#264); optional: the calendar works without it.
  useEffect(() => {
    let live = true;
    fetchParsed(`/api/v1/availability?${new URLSearchParams({ group, from, to })}`, (v) =>
      AvailabilityResponseSchema.parse(v),
    )
      .then((v) => {
        if (!live) return;
        setAvail(v);
        setAvailFailed(false);
      })
      .catch(() => live && setAvailFailed(true));
    return () => {
      live = false;
    };
  }, [group, from, to, reload, refresh]);
  // A link to a day (?day=, from Team availability) opens its month and its details; with
  // &add=time-off, the time off form for that day (#264).
  const [wantedDay, dayDone] = useUrlRequest("day", "calendar");
  const [wantedAdd, addDone] = useUrlRequest("add", "calendar");
  useEffect(() => {
    if (!wantedDay || !/^\d{4}-\d{2}-\d{2}$/.test(wantedDay)) return;
    setMonth(wantedDay.slice(0, 7));
    // The phone grid picks it too (#443 review).
    setPicked(wantedDay);
    if (wantedAdd === "time-off") setOffDialog({ entry: null, date: wantedDay });
    else setDayOpen(wantedDay);
    dayDone();
    addDone();
  }, [wantedDay, wantedAdd, dayDone, addDone]);
  // Only the month in view's: never the last month's while the new one loads.
  const avail =
    availLoaded && availLoaded.from === from && availLoaded.to === to ? availLoaded : null;
  const meInTeam = avail?.people.find((p) => p.gitlabUserId === avail.me.gitlabUserId) ?? null;
  // Who you may add time off for: yourself, and anyone if you're a lead (as in Availability).
  const canAddOff = Boolean(avail && (avail.me.lead || meInTeam));
  const canChange = (who: number | undefined) =>
    Boolean(avail && who !== undefined && (avail.me.lead || who === avail.me.gitlabUserId));
  const chosenPerson = person ? (avail?.people.find((p) => p.username === person) ?? null) : null;

  const colour = (username: string | undefined) => {
    const i = people.findIndex((p) => p.username === username);
    return i < 0 ? "var(--person-none)" : (PEOPLE_COLOURS[i % PEOPLE_COLOURS.length] as string);
  };
  const ready = data && data.from === from && data.to === to;
  // Dates only: the bars and the agenda work from the events themselves.
  const weeks = ready ? monthGrid(month, [], today) : [];
  // Sprint days, for the lighter days outside any sprint.
  const sprints = (data?.events ?? []).filter((e) => e.kind === "sprint");
  const inSprint = (d: string) => sprints.some((s) => s.start <= d && s.end >= d);
  const visible = (data?.events ?? []).filter((e) => shown(e, hidden));
  // Phones: each item once, in date order, if it touches the month.
  const monthFrom = `${month}-01`;
  const monthTo = `${month}-31`;
  // The day picked on a phone (#442): today in this month, else the 1st.
  const pickedDay =
    picked && picked >= monthFrom && picked <= monthTo
      ? picked
      : today >= monthFrom && today <= monthTo
        ? today
        : monthFrom;
  // The month's time-off types, for the legend: one item per look (removed types all share
  // the plain fallback), by name so the order holds from month to month.
  const offTypes = [
    ...new Map(
      (data?.events ?? []).flatMap((e) => {
        const t = e.timeOffType;
        return t ? [[`${t.name}|${t.mark}|${t.colour}|${t.pattern}`, t] as const] : [];
      }),
    ).values(),
  ].sort((a, b) => a.name.localeCompare(b.name)) as TimeOffType[];

  // A plain function, not a component: defined here, a component would remount each render.
  const entry = (e: DayEntry, date: string) => {
    const v = entryView(e, date, today);
    const text = (
      <>
        {e.person && (
          <span
            aria-hidden="true"
            className={cn(
              "mt-1 size-2 shrink-0 rounded-full",
              // On a type's colour, a white ring keeps the person's dot visible.
              e.timeOffType && "ring-[1.5px] ring-background",
            )}
            style={{ background: colour(e.person.username) }}
          />
        )}
        {/* The type's swatch (its pattern and mark); the label sits on its plain fill. */}
        {e.timeOffType && <TypeSwatch type={e.timeOffType} className="mt-px" />}
        <span className="line-clamp-2">
          {/* Time off says so in words, not by its colour and pattern alone. */}
          {e.kind === "time_off" && <span className="font-semibold">Off · </span>}
          {/* Events say so in words too, not by their colour alone. */}
          {e.kind === "event" && <span className="font-semibold">Event · </span>}
          {e.kind === "sprint" && <span className="sr-only">{KIND_NAME[e.kind]}: </span>}
          {v.text}
        </span>
      </>
    );
    const cls = cn(
      "flex items-start gap-1.5 rounded-[5px] px-1.5 py-[3px] text-xs leading-tight",
      !e.timeOffType && STYLE[v.style],
    );
    // Time off takes its type's colour, pattern and mark, as on Availability.
    const look = e.timeOffType ? labelStyle(e.timeOffType) : undefined;
    return (
      <li key={e.id} title={withKind(e.kind, e.label)}>
        {body(e, cls, look, text)}
      </li>
    );
  };

  /**
   * An entry's element: a button (team events, time off, holidays), a link to the ritual's page
   * (rituals), a link to GitLab, or plain.
   */
  const body = (e: DayEntry, cls: string, look: CSSProperties | undefined, text: ReactNode) => (
    <>
      {e.ritual ? (
        <a
          href={pageHref(RITUAL_PAGE[e.ritual], group, ritualParams(e))}
          className={cn(cls, "min-h-11 items-center no-underline hover:underline")}
          onClick={(ev) => {
            if (ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
            ev.preventDefault();
            if (e.ritual) openPage(RITUAL_PAGE[e.ritual], group, ritualParams(e));
          }}
        >
          {text}
        </a>
      ) : e.kind === "event" ? (
        <button
          type="button"
          data-event-id={e.id}
          className={cn(cls, "min-h-11 w-full items-center text-left hover:underline")}
          onClick={() => {
            const found = data?.teamEvents.find((t) => `event:${t.id}` === e.id);
            if (found) setEventDialog({ event: found, date: found.startDate });
          }}
        >
          {text}
        </button>
      ) : e.kind === "time_off" || e.kind === "holiday" ? (
        // Nothing to open elsewhere: the details, in a small dialog (#136).
        <button
          type="button"
          data-event-id={e.id}
          className={cn(cls, "min-h-11 w-full items-center text-left hover:underline")}
          style={look}
          onClick={() => setDetail(data?.events.find((x) => x.id === e.id) ?? null)}
        >
          {text}
        </button>
      ) : e.url ? (
        <a
          href={e.url}
          target="_blank"
          rel="noreferrer noopener"
          className={cn(cls, "min-h-11 items-center no-underline hover:underline")}
          style={look}
        >
          {text}
        </a>
      ) : (
        <span className={cls} style={look}>
          {text}
        </span>
      )}
    </>
  );

  /** A bar in a week row: the entry's look across its days, open-ended where it goes on. */
  const bar = (g: Segment) => {
    const e = asEntry(g.event);
    const v = entryView(e, g.event.end, today);
    const cls = cn(
      "flex min-h-11 w-full items-center gap-1.5 truncate px-1.5 text-xs leading-tight",
      g.continuesBefore ? "rounded-l-none" : "rounded-l-[5px]",
      g.continuesAfter ? "rounded-r-none" : "rounded-r-[5px]",
      !e.timeOffType && STYLE[v.style],
    );
    const look = e.timeOffType ? labelStyle(e.timeOffType) : undefined;
    const text = (
      <>
        {g.continuesBefore && <span aria-hidden="true">◂</span>}
        {e.person && (
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              e.timeOffType && "ring-[1.5px] ring-background",
            )}
            style={{ background: colour(e.person.username) }}
          />
        )}
        {e.timeOffType && <TypeSwatch type={e.timeOffType} />}
        <span className="truncate">
          {e.kind === "time_off" && <span className="font-semibold">Off · </span>}
          {e.kind === "event" && <span className="font-semibold">Event · </span>}
          {v.text}
        </span>
        <span className="sr-only">
          , {KIND_NAME[g.event.kind]}, {dateRange(g.event.start, g.event.end)}
        </span>
        {g.continuesAfter && (
          <span aria-hidden="true" className="ml-auto">
            ▸
          </span>
        )}
      </>
    );
    return (
      <div
        title={`${withKind(g.event.kind, g.event.title)} · ${dateRange(g.event.start, g.event.end)}`}
      >
        {body(e, cls, look, text)}
      </div>
    );
  };

  return (
    <section aria-labelledby="cal-h" className="flex flex-col gap-4 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous month"
          onClick={() => setMonth(shiftMonth(month, -1))}
        >
          <ChevronLeft />
        </Button>
        <h2 id="cal-h" className="text-2xl font-bold">
          {monthTitle(month)}
        </h2>
        <Button
          variant="outline"
          size="icon"
          aria-label="Next month"
          onClick={() => setMonth(shiftMonth(month, 1))}
        >
          <ChevronRight />
        </Button>
        {/* Always there (disabled on this month), so pressing it never drops focus. */}
        <Button
          variant="link"
          disabled={month === today.slice(0, 7)}
          onClick={() => setMonth(today.slice(0, 7))}
        >
          This month
        </Button>
        <Button
          ref={addButton}
          variant="outline"
          // Today in this month, else the month's first day.
          onClick={() => setAdding(today.slice(0, 7) === month ? today : `${month}-01`)}
        >
          <Plus aria-hidden="true" />
          Add
        </Button>
        <Button variant="outline" onClick={() => setSubscribing(true)}>
          <CalendarPlus aria-hidden="true" />
          Subscribe (.ics)
        </Button>
        {people.length > 0 && (
          <div role="group" aria-label="People" className="flex flex-wrap gap-1.5 sm:ml-auto">
            {[{ username: "", name: "Everyone" }, ...people].map((p) => {
              const on = person === p.username;
              return (
                <button
                  key={p.username || "everyone"}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPerson(p.username)}
                  className={cn(
                    "flex min-h-11 items-center gap-1.5 rounded-full border px-3",
                    on
                      ? "border-primary bg-accent font-semibold text-accent-foreground"
                      : "border-input bg-card",
                  )}
                >
                  {p.username && (
                    <span
                      aria-hidden="true"
                      className="size-2.5 rounded-full"
                      style={{ background: colour(p.username) }}
                    />
                  )}
                  {p.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div role="group" aria-label="Show" className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-sm text-muted-foreground">Show</span>
        {FILTER_KINDS.map((f) => {
          const on = !hidden.has(f.id);
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={on}
              onClick={() => toggleKind(f.id)}
              className={cn(
                "flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm",
                on
                  ? "border-primary bg-accent font-semibold text-accent-foreground"
                  : "border-input bg-card text-muted-foreground",
              )}
            >
              <span aria-hidden="true">{on ? "✓" : "○"}</span>
              {f.name}
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
      {!ready && !error && <p>Loading the calendar…</p>}
      {ready && (
        <>
          {/* Desktop: each week a grid, events as bars across their days (#136). */}
          <section
            aria-label={`${monthTitle(month)}: sprints, tickets, team events, time off and holidays`}
            className="hidden overflow-x-auto rounded-xl border border-border bg-card sm:block"
          >
            <div className="min-w-[980px]">
              <div aria-hidden="true" className="grid border-b border-border" style={COLS}>
                {WEEKDAYS.map((d) => (
                  <div
                    key={d}
                    className="px-3 py-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                  >
                    {d}
                  </div>
                ))}
              </div>
              {weeks.map((week) => {
                const dates = week.map((d) => d.date);
                const { segments, more } = weekSegments(dates, visible);
                const lanes = Math.min(
                  VISIBLE_LANES,
                  Math.max(0, ...segments.map((g) => g.lane + 1)),
                );
                return (
                  <div
                    key={dates[0]}
                    role="group"
                    aria-label={`Week of ${dateRange(dates[0] ?? "", dates[0] ?? "")}`}
                    className="relative grid border-b border-line-soft"
                    style={{
                      ...COLS,
                      // Row 1 holds the day numbers (drawn in the cells behind), so it needs its own height.
                      gridTemplateRows: `30px ${lanes ? `repeat(${lanes}, 46px) ` : ""}auto`,
                      minHeight: 128,
                    }}
                  >
                    {week.map((d, i) => {
                      const outside = !inSprint(d.date);
                      // The chosen person's usual day (#264): shaded when they don't work it,
                      // marked when only half.
                      const usual = chosenPerson ? usualOn(patternsOf(chosenPerson), d.date) : 1;
                      return (
                        <div
                          key={d.date}
                          {...(d.isToday && { "aria-current": "date" as const })}
                          className={cn(
                            "border-r border-line-soft px-1 pt-1",
                            i >= 5 ? "bg-background" : outside && "bg-surface-faint",
                          )}
                          style={{
                            gridColumn: i + 1,
                            gridRow: "1 / -1",
                            ...(usual === 0 && {
                              backgroundImage:
                                "repeating-linear-gradient(135deg, transparent 0 6px, rgba(100,110,130,0.13) 6px 8px)",
                            }),
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setDayOpen(d.date)}
                            className={cn(
                              // 44px to tap (AGENTS.md) without moving the bars: the hit area reaches past the text.
                              "relative inline-flex min-h-6 flex-wrap items-center gap-x-1 rounded px-1 text-left text-xs font-semibold before:absolute before:-inset-x-2 before:-inset-y-2.5 before:content-[''] hover:bg-muted",
                              d.inMonth && !outside ? "text-foreground" : "text-muted-foreground",
                            )}
                          >
                            {/* The weekday for screen readers (the header row is visual). */}
                            <span className="sr-only">{dateRange(d.date, d.date)}</span>
                            <span
                              className={cn(
                                "whitespace-nowrap",
                                d.isToday &&
                                  "rounded-full bg-primary px-[7px] py-px text-primary-foreground",
                              )}
                            >
                              <span aria-hidden="true">
                                {d.dayOfMonth === 1
                                  ? `1 ${monthTitle(d.date.slice(0, 7)).slice(0, 3)}`
                                  : d.dayOfMonth}
                              </span>
                              {d.isToday && " · Today"}
                            </span>
                            {/* Beside the date, not in today's pill: it keeps its own colour. */}
                            {chosenPerson && usual === 0 && (
                              <span className="font-normal text-ink-2">
                                off
                                <span className="sr-only">
                                  : {chosenPerson.name} doesn't usually work
                                </span>
                              </span>
                            )}
                            {chosenPerson && usual === 0.5 && (
                              <span className="font-normal text-ink-2">
                                ½<span className="sr-only">: {chosenPerson.name} works half</span>
                              </span>
                            )}
                            <span className="sr-only">. Open the day</span>
                          </button>
                        </div>
                      );
                    })}
                    {segments
                      .filter((g) => g.lane < VISIBLE_LANES)
                      .map((g) => (
                        <div
                          key={`${g.event.id}:${g.startCol}`}
                          className="relative z-10 px-0.5 py-px"
                          style={{
                            gridColumn: `${g.startCol} / ${g.endCol + 1}`,
                            gridRow: g.lane + 2,
                          }}
                        >
                          {bar(g)}
                        </div>
                      ))}
                    {more.map((n, i) =>
                      n > 0 ? (
                        <div
                          key={dates[i]}
                          className="relative z-10 px-1"
                          style={{ gridColumn: i + 1, gridRow: lanes + 2 }}
                        >
                          <Button
                            variant="link"
                            size="sm"
                            className="h-auto min-h-11 px-1"
                            onClick={() => setDayOpen(dates[i] ?? null)}
                          >
                            +{n} more
                            <span className="sr-only">
                              {" "}
                              on {dateRange(dates[i] ?? "", dates[i] ?? "")}
                            </span>
                          </Button>
                        </div>
                      ) : null,
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Phones: the month as a grid of days, dots for what's on (#442); the day picked
              lists its items below. */}
          <section
            aria-label={`${monthTitle(month)}, by day`}
            className="flex flex-col gap-3 sm:hidden"
          >
            <div
              aria-hidden="true"
              className="grid grid-cols-7 text-center text-[11px] font-semibold text-muted-foreground uppercase"
            >
              {WEEKDAYS.map((d) => (
                <span key={d}>{d.slice(0, 1)}</span>
              ))}
            </div>
            {/* Edge to edge, so a day stays 44px wide on a 320px screen. */}
            <div className="-mx-4 grid grid-cols-7 gap-px bg-border py-px">
              {weeks.flat().map((d) => {
                const on = visible.filter(
                  (e) => e.kind !== "sprint" && e.start <= d.date && e.end >= d.date,
                );
                const picked = d.date === pickedDay;
                const outside = !d.inMonth || !inSprint(d.date);
                return (
                  <button
                    key={d.date}
                    type="button"
                    aria-pressed={picked}
                    {...(d.isToday && { "aria-current": "date" as const })}
                    onClick={() => {
                      setPicked(d.date);
                      // A day from the month before or after: that month, then (#443 review).
                      if (!d.inMonth) setMonth(d.date.slice(0, 7));
                    }}
                    className={cn(
                      "flex min-h-14 flex-col items-center gap-1 bg-card px-0.5 pt-1 pb-1.5",
                      outside && "bg-surface-faint",
                      picked && "outline-2 -outline-offset-2 outline-primary",
                    )}
                  >
                    <span
                      className={cn(
                        "grid size-6 place-items-center rounded-full text-xs font-semibold",
                        d.isToday
                          ? "bg-primary text-primary-foreground"
                          : d.inMonth
                            ? "text-foreground"
                            : "text-muted-foreground",
                      )}
                    >
                      {d.dayOfMonth}
                    </span>
                    <span aria-hidden="true" className="flex flex-wrap justify-center gap-0.5">
                      {on.slice(0, 3).map((e) => (
                        <span
                          key={e.id}
                          className={cn("size-1.5 rounded-full", DOT[e.kind] ?? "bg-ink-2")}
                          style={
                            e.kind === "time_off"
                              ? { background: colour(e.person?.username) }
                              : undefined
                          }
                        />
                      ))}
                      {on.length > 3 && (
                        <span className="text-[9px] leading-none text-ink-2">+{on.length - 3}</span>
                      )}
                    </span>
                    <span className="sr-only">
                      {dateRange(d.date, d.date)}
                      {d.isToday ? ", today" : ""}:{" "}
                      {on.length === 0
                        ? "nothing on"
                        : on.length === 1
                          ? "1 thing on"
                          : `${on.length} things on`}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="flex flex-col gap-1 rounded-xl border border-border bg-card p-3">
              <h3 className="text-sm font-semibold">
                {dateRange(pickedDay, pickedDay)}
                {pickedDay === today && " · Today"}
              </h3>
              {(() => {
                // As the dots count them: the sprint shows as the lighter days, not an item.
                const items = visible.filter(
                  (e) => e.kind !== "sprint" && e.start <= pickedDay && e.end >= pickedDay,
                );
                return items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Nothing on.</p>
                ) : (
                  <ul className="flex flex-col gap-1.5">
                    {items.map((e) => (
                      <li key={e.id} className="flex flex-col gap-0.5">
                        {/* A ticket is late by its own due date, not the day picked. */}
                        <ul>{entry(asEntry(e), e.kind === "ticket" ? e.end : pickedDay)}</ul>
                        {/* Longer than the day: when it starts and ends (#443 review). */}
                        {e.start !== e.end && (
                          <span className="pl-1 text-xs text-ink-2">
                            {dateRange(e.start, e.end)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                );
              })()}
              <Button
                variant="link"
                className="min-h-11 self-start px-0"
                onClick={() => setDayOpen(pickedDay)}
              >
                Open the day
              </Button>
            </div>
          </section>

          <Dialog open={detail !== null} onOpenChange={(o) => !o && setDetail(null)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>
                  {detail?.kind === "holiday" ? "Public holiday" : "Time off"}
                </DialogTitle>
              </DialogHeader>
              {detail && (
                <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
                  {detail.kind === "time_off" ? (
                    <>
                      <dt className="font-semibold">Who</dt>
                      <dd>{detail.person?.name ?? detail.title.split(":")[0]}</dd>
                      <dt className="font-semibold">What</dt>
                      <dd className="flex items-center gap-1.5">
                        {detail.timeOffType && <TypeSwatch type={detail.timeOffType} />}
                        {detail.timeOffType?.name ?? "Time off"}
                        {detail.portion === "am"
                          ? " (morning)"
                          : detail.portion === "pm"
                            ? " (afternoon)"
                            : ""}
                      </dd>
                    </>
                  ) : (
                    <>
                      <dt className="font-semibold">Holiday</dt>
                      <dd>{detail.title}</dd>
                    </>
                  )}
                  <dt className="font-semibold">When</dt>
                  <dd>{dateRange(detail.start, detail.end)}</dd>
                </dl>
              )}
              <DialogDescription className="text-sm text-muted-foreground [&_a]:text-primary [&_a]:underline">
                {detail?.kind === "holiday"
                  ? "It counts for everyone in capacity: a day off, or half of one. Leads manage holiday calendars in Settings."
                  : "It counts in capacity."}
              </DialogDescription>
              {/* Changed here (#264): your own, or anyone's if you're a lead. */}
              {detail?.kind === "time_off" &&
                (() => {
                  const found = avail?.timeOff.find((t) => `time_off:${t.id}` === detail.id);
                  return found && canChange(found.gitlabUserId) ? (
                    <Button
                      variant="outline"
                      className="self-start"
                      onClick={() => {
                        setOffDialog({ entry: found, date: found.startDate });
                        setDetail(null);
                      }}
                    >
                      Change or remove
                    </Button>
                  ) : null;
                })()}
            </DialogContent>
          </Dialog>

          <Dialog open={dayOpen !== null} onOpenChange={(o) => !o && setDayOpen(null)}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{dayOpen ? dateRange(dayOpen, dayOpen) : ""}</DialogTitle>
              </DialogHeader>
              <ul className="flex flex-col gap-1">
                {dayOpen &&
                  visible
                    .filter((e) => e.start <= dayOpen && e.end >= dayOpen)
                    // A ticket is late by its own due date, not the day opened.
                    .map((e) => entry(asEntry(e), e.kind === "ticket" ? e.end : dayOpen))}
              </ul>
              {dayOpen && avail && (
                // Who isn't working, and why (#264): pattern, holiday or time off.
                <section aria-labelledby="day-out-h" className="flex flex-col gap-1">
                  <h3 id="day-out-h" className="text-sm font-semibold">
                    Not working
                  </h3>
                  {whoIsOut(avail, dayOpen).length === 0 ? (
                    <p className="text-sm text-muted-foreground">Everyone's working.</p>
                  ) : (
                    <ul className="flex flex-col gap-0.5 text-sm">
                      {whoIsOut(avail, dayOpen).map((o) => (
                        <li key={o.person.gitlabUserId}>
                          <strong className="font-semibold">{o.person.name}</strong>
                          <span className="text-ink-2"> · {o.why}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )}
              {dayOpen && (
                <div className="flex flex-wrap gap-2">
                  {canAddOff && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setOffDialog({ entry: null, date: dayOpen });
                        setDayOpen(null);
                      }}
                    >
                      <Palmtree aria-hidden="true" />
                      Add time off
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    onClick={() => {
                      setEventDialog({ event: null, date: dayOpen });
                      setDayOpen(null);
                    }}
                  >
                    <Users aria-hidden="true" />
                    Add a team event
                  </Button>
                </div>
              )}
            </DialogContent>
          </Dialog>

          <div className="flex flex-wrap gap-4 text-xs text-ink-2">
            {/* Only starts where the due date is the day it was finished (#533). */}
            {data?.dueDateMeans === "finished" ? (
              <Legend style="start" sample="▸ starts" text="Ticket's start date" />
            ) : (
              <>
                <Legend style="ticket" sample="core#5 …" text="Ticket, start to due date" />
                <Legend style="start" sample="▸ starts" text="Planned start (no due date)" />
                <Legend style="due" sample="due" text="Due (no start date)" />
                <Legend
                  style="late"
                  sample="due · open"
                  text="Due date passed, ticket still open"
                />
              </>
            )}
            {/* Time off takes its type's look, so only the month's types are listed. */}
            {offTypes.map((t) => (
              <span
                key={`${t.name}|${t.mark}|${t.colour}|${t.pattern}`}
                className="flex items-center gap-1.5"
              >
                <TypeSwatch type={t} />
                Time off: {t.name}
              </span>
            ))}
            <Legend style="event" sample="event" text="Team event" />
            <Legend style="holiday" sample="holiday" text="Public holiday" />
            <Legend style="sprint" sample="milestone" text="Sprint dates" />
            <Legend
              style="ritual"
              sample="Retro"
              text="Retro, sprint session or refinement meeting"
            />
          </div>
        </>
      )}
      {subscribing && <Feeds group={group} onClose={() => setSubscribing(false)} />}
      <Dialog open={adding !== null} onOpenChange={(o) => !o && setAdding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add to the calendar</DialogTitle>
            <DialogDescription>Who is it for?</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              variant="outline"
              className="h-auto min-h-16 flex-col items-start gap-0.5 py-3 text-left whitespace-normal"
              onClick={() => {
                setEventDialog({ event: null, date: adding ?? today });
                setAdding(null);
              }}
            >
              <span className="flex items-center gap-2 font-semibold">
                <Users aria-hidden="true" />
                The whole team
              </span>
              <span className="text-sm font-normal text-ink-2">
                A team event: a demo, an offsite, a release
              </span>
            </Button>
            <Button
              variant="outline"
              disabled={!canAddOff}
              className="h-auto min-h-16 flex-col items-start gap-0.5 py-3 text-left whitespace-normal"
              onClick={() => {
                setOffDialog({ entry: null, date: adding ?? today });
                setAdding(null);
              }}
            >
              <span className="flex items-center gap-2 font-semibold">
                <Palmtree aria-hidden="true" />
                Particular people
              </span>
              <span className="text-sm font-normal text-ink-2">
                {avail?.me.lead
                  ? "Time off: leave, sick days, training… for one or more people"
                  : "Your time off: leave, sick days, training…"}
              </span>
            </Button>
          </div>
          {!avail && (
            <p className="text-sm text-muted-foreground">
              {availFailed
                ? "Who's in the team couldn't be loaded, so time off can't be added just now. Try again in a moment."
                : "Loading who's in the team…"}
            </p>
          )}
          {avail && !canAddOff && (
            <p className="text-sm text-muted-foreground">
              Time off can be added by the team's people for themselves, and by its leads.
            </p>
          )}
        </DialogContent>
      </Dialog>
      {offDialog && avail && (meInTeam || avail.people[0]) && (
        <TimeOffDialog
          data={avail}
          group={group}
          person={
            (offDialog.entry &&
              avail.people.find((p) => p.gitlabUserId === offDialog.entry?.gitlabUserId)) ||
            meInTeam ||
            (avail.people[0] as TeamMember)
          }
          entry={offDialog.entry}
          date={offDialog.date}
          multi={avail.me.lead}
          // A lead who isn't one of the team's people: nobody ticked to start.
          startEmpty={!offDialog.entry && !meInTeam}
          onClose={(changed) => {
            setOffDialog(null);
            if (changed) setReload((n) => n + 1);
            addButton.current?.focus();
          }}
          onSwitch={(entry) => setOffDialog({ ...offDialog, entry })}
        />
      )}
      {eventDialog && (
        <TeamEventDialog
          group={group}
          event={eventDialog.event}
          lead={avail?.me.lead ?? false}
          defaultDate={eventDialog.date}
          onClose={(changed, removed) => {
            const opened = eventDialog.event;
            setEventDialog(null);
            if (changed) setReload((n) => n + 1);
            // Back to the event's button (or "Add event" if it's gone or was new); after a
            // change, once the reloaded month is in.
            setFocusAfter({
              eventId: opened && !removed ? `event:${opened.id}` : null,
              wait: changed,
            });
          }}
        />
      )}
    </section>
  );
}

function Legend({
  style,
  sample,
  text,
}: {
  style: keyof typeof STYLE;
  sample: string;
  text: string;
}) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden="true" className={cn("rounded px-1.5 py-0.5", STYLE[style])}>
        {sample}
      </span>
      {text}
    </span>
  );
}

/** Private .ics feeds: make one (its address is shown once), see when it was used, revoke. */
function Feeds({ group, onClose }: { group: string; onClose: () => void }) {
  const [feeds, setFeeds] = useState<CalendarFeed[] | null>(null);
  const [created, setCreated] = useState<{ url: string; kind: string } | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const q = `group=${encodeURIComponent(group)}`;

  const load = useCallback(() => {
    fetchParsed(`/api/v1/calendar/feeds?${q}`, (v) => (v as { feeds: CalendarFeed[] }).feeds)
      .then(setFeeds)
      .catch((err: Error) => setStatus(err.message));
  }, [q]);
  useEffect(load, [load]);

  const make = async (kind: "me" | "team") => {
    setBusy(true);
    setStatus("");
    try {
      const f = CreatedCalendarFeedSchema.parse(
        await send("POST", `/api/v1/calendar/feeds?${q}`, { kind }),
      );
      setCreated({ url: f.url, kind });
      load();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (f: CalendarFeed) => {
    setStatus("");
    try {
      await send("DELETE", `/api/v1/calendar/feeds/${f.id}?${q}`);
      setStatus("Feed revoked; its address no longer works.");
      load();
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  const copy = async (url: string) => {
    // Over plain HTTP too (#527 review).
    setStatus(
      (await copyText(url))
        ? "Address copied. Add it in your calendar app as a subscription."
        : "Couldn't copy; select the address and copy it yourself.",
    );
  };

  return (
    // While a new address is on screen (shown only once), the dialog closes by its button only.
    <Dialog open onOpenChange={(open) => !open && !created && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Subscribe in your calendar</DialogTitle>
          <DialogDescription>
            A private address for Google Calendar, Outlook or Apple Calendar. Anyone with it can
            read the feed, so keep it to yourself; time-off notes are never included.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => make("me")}>
            New feed: my events
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => make("team")}>
            New feed: the team
          </Button>
        </div>
        {created && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="feed-url">
              Your new {created.kind === "me" ? "personal" : "team"} feed. This address is shown
              only now.
            </Label>
            <div className="flex gap-2">
              <Input
                id="feed-url"
                readOnly
                value={created.url}
                onFocus={(e) => e.target.select()}
              />
              <Button type="button" variant="outline" onClick={() => copy(created.url)}>
                Copy
              </Button>
            </div>
            <Button type="button" className="self-start" onClick={onClose}>
              Done, I've saved it
            </Button>
          </div>
        )}
        {feeds && feeds.length > 0 && (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {feeds.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-3 py-2">
                <div className="flex flex-col">
                  <strong>{f.kind === "me" ? "My events" : "The team"}</strong>
                  <span className="text-xs text-muted-foreground">
                    Made {f.createdAt.slice(0, 10)} ·{" "}
                    {f.lastUsedAt ? `last read ${f.lastUsedAt.slice(0, 10)}` : "not read yet"}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={() => revoke(f)}
                >
                  Revoke<span className="sr-only"> this feed</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <p aria-live="polite" className="text-sm text-muted-foreground">
          {status}
        </p>
      </DialogContent>
    </Dialog>
  );
}
