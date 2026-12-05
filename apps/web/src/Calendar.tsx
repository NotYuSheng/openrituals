import {
  AvailabilityResponseSchema,
  type CalendarFeed,
  type CalendarResponse,
  CalendarResponseSchema,
  CreatedCalendarFeedSchema,
  type TeamEvent,
  type TeamMember,
  type TimeOffType,
} from "@openrituals/shared";
import { CalendarPlus, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import {
  type DayEntry,
  KIND_NAME,
  monthGrid,
  monthRange,
  monthTitle,
  shiftMonth,
  withKind,
} from "./calendarLayout.js";
import { HolidayCalendars } from "./HolidayCalendars.js";
import { localToday } from "./Roadmap.js";
import { TeamEventDialog } from "./TeamEvents.js";
import { labelStyle, TypeSwatch, typeStyle } from "./timeOffLook.js";

/**
 * Sprint → Calendar (#22, rebuilt on the kit in #78): the month at a glance, with starts, due
 * dates (open past due marked), time off, holidays and sprint dates, as in the Calendar draft.
 */

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PEOPLE_COLOURS = ["#0F766E", "#7C3AED", "#B45309", "#2557D6", "#BE185D", "#3B4350"];

/** Each kind's look from the draft; each also has its own mark or wording. */
const STYLE = {
  start: "bg-accent text-accent-foreground",
  due: "border border-[#9db6f2] bg-card text-accent-foreground",
  late: "border border-[#e7a57f] bg-warn-soft font-semibold text-warn-ink",
  time_off:
    "border border-[#b9c0ca] bg-[repeating-linear-gradient(135deg,#e6e9ee_0_5px,#f4f5f7_5px_10px)] text-ink-2",
  holiday: "border border-[#e0b44c] bg-amber-soft text-amber-ink",
  event: "border border-[#5fb3a3] bg-[#e6f4f1] font-medium text-[#0b5c4f]",
  sprint: "bg-foreground font-semibold text-white",
} as const;

/** "core#46" from "my-team/core#46". */
const shortRef = (ref: string) => ref.slice(ref.lastIndexOf("/") + 1);

/** An entry's look and its short text, as drafted: "▸ core#46 Harness", "core#46 due · open". */
export function entryView(
  e: Pick<DayEntry, "kind" | "label" | "ref">,
  date: string,
  today: string,
): { style: keyof typeof STYLE; text: string } {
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
  /** Whether you can change the team's holidays; null until known. */
  const [lead, setLead] = useState<boolean | null>(null);
  /** Bumped when holiday calendars change, so the month shows them. */
  const [holidaysChanged, setHolidaysChanged] = useState(0);
  useEffect(() => {
    let live = true;
    const today = localToday();
    fetchParsed(
      `/api/v1/availability?${new URLSearchParams({ group, from: today, to: today })}`,
      (v) => AvailabilityResponseSchema.parse(v),
    )
      .then((v) => live && setPeople(v.people))
      .catch(() => undefined); // the filter is a help; the calendar works without it
    // Leads (as on every page): from team settings, which say whether you can change them.
    setLead(null);
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) =>
      Boolean((v as { editable?: boolean }).editable),
    )
      .then((e) => live && setLead(e))
      .catch(() => live && setLead(false)); // the list still shows; changes need a lead
    return () => {
      live = false;
    };
  }, [group]);
  return (
    <>
      <CalendarView group={group} people={people} refresh={holidaysChanged} />
      {/* Holidays are dates, so they're managed here (#141); they also count in capacity. */}
      {lead !== null && (
        <HolidayCalendars
          group={group}
          lead={lead}
          onChange={() => setHolidaysChanged((n) => n + 1)}
        />
      )}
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
    const target = focusAfter.eventId
      ? document.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(focusAfter.eventId)}"]`)
      : null;
    (target ?? addButton.current)?.focus();
    setFocusAfter(null);
  }, [focusAfter, data]);
  const { from, to } = monthRange(month);

  useEffect(() => {
    const n = ++seq.current;
    setError(null);
    const q = new URLSearchParams({ group, from, to, ...(person && { person }) });
    // Never show another group's, person's or month's events while this loads; a reload of
    // the same view keeps them, so the button that opened a dialog keeps its focus.
    if (shownFor.current !== q.toString()) setData(null);
    shownFor.current = q.toString();
    fetchParsed(`/api/v1/calendar?${q}`, (v) => CalendarResponseSchema.parse(v))
      .then((v) => n === seq.current && setData(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group, from, to, person, reload, refresh]);

  const colour = (username: string | undefined) => {
    const i = people.findIndex((p) => p.username === username);
    return i < 0 ? "#8a94a3" : (PEOPLE_COLOURS[i % PEOPLE_COLOURS.length] as string);
  };
  const ready = data && data.from === from && data.to === to;
  const weeks = ready ? monthGrid(month, data.events, today) : [];
  // Sprint days, for the lighter days outside any sprint.
  const sprints = (data?.events ?? []).filter((e) => e.kind === "sprint");
  const inSprint = (d: string) => sprints.some((s) => s.start <= d && s.end >= d);
  const days = weeks.flat().filter((d) => d.inMonth && d.entries.length);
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
              e.timeOffType && "ring-[1.5px] ring-white",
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
        {e.kind === "event" ? (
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
      </li>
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
          onClick={() =>
            setEventDialog({
              event: null,
              // Today in this month, else the month's first day.
              date: today.slice(0, 7) === month ? today : `${month}-01`,
            })
          }
        >
          <Plus aria-hidden="true" />
          Add event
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

      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
      {!ready && !error && <p>Loading the calendar…</p>}
      {ready && (
        <>
          <section
            aria-label="Calendar"
            className="hidden overflow-x-auto rounded-xl border border-border bg-card sm:block"
          >
            <table className="w-full min-w-[980px] table-fixed border-collapse">
              <caption className="sr-only">
                {monthTitle(month)}: sprint dates, team events, ticket starts and due dates, time
                off and holidays
              </caption>
              <colgroup>
                {WEEKDAYS.map((d, i) => (
                  <col key={d} style={{ width: i < 5 ? "16.66%" : "8.33%" }} />
                ))}
              </colgroup>
              <thead>
                <tr className="border-b border-border">
                  {WEEKDAYS.map((d) => (
                    <th
                      key={d}
                      scope="col"
                      className="px-3 py-2.5 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase"
                    >
                      {d}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weeks.map((week) => (
                  <tr key={week[0]?.date} className="border-b border-[#eef0f3]">
                    {week.map((d, i) => {
                      const weekend = i >= 5;
                      const outside = !inSprint(d.date);
                      return (
                        <td
                          key={d.date}
                          {...(d.isToday && { "aria-current": "date" as const })}
                          className={cn(
                            "h-32 border-r border-[#eef0f3] p-2 align-top",
                            weekend ? "bg-[#f6f7f9]" : outside && "bg-[#fbfbfc]",
                          )}
                        >
                          <span
                            className={cn(
                              "mb-1 inline-block text-xs font-semibold",
                              d.isToday
                                ? "rounded-full bg-primary px-[7px] py-px text-white"
                                : d.inMonth && !outside
                                  ? "text-foreground"
                                  : "text-muted-foreground",
                            )}
                          >
                            {d.dayOfMonth === 1
                              ? `1 ${monthTitle(d.date.slice(0, 7)).slice(0, 3)}`
                              : d.dayOfMonth}
                            {d.isToday && " · Today"}
                          </span>
                          <ul className="flex flex-col gap-1">
                            {d.entries.map((e) => entry(e, d.date))}
                          </ul>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Phones get the same month as a list of the days that have something on. */}
          <ol
            aria-label={`${monthTitle(month)}, days with events`}
            className="flex flex-col gap-3 sm:hidden"
          >
            {days.length === 0 && <li className="text-muted-foreground">Nothing this month.</li>}
            {days.map((d) => (
              <li key={d.date} className="rounded-xl border border-border bg-card p-3">
                <strong className={cn(d.isToday && "text-primary")}>
                  {new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-GB", {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    timeZone: "UTC",
                  })}
                  {d.isToday && " · Today"}
                </strong>
                <ul className="mt-2 flex flex-col gap-1">
                  {d.entries.map((e) => entry(e, d.date))}
                </ul>
              </li>
            ))}
          </ol>

          <div className="flex flex-wrap gap-4 text-xs text-ink-2">
            <Legend style="start" sample="▸ starts" text="Planned start" />
            <Legend style="due" sample="due" text="Due, still on time" />
            <Legend style="late" sample="due · open" text="Due date passed, ticket still open" />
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
          </div>
        </>
      )}
      {subscribing && <Feeds group={group} onClose={() => setSubscribing(false)} />}
      {eventDialog && (
        <TeamEventDialog
          group={group}
          event={eventDialog.event}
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
    try {
      await navigator.clipboard.writeText(url);
      setStatus("Address copied. Add it in your calendar app as a subscription.");
    } catch {
      setStatus("Couldn't copy; select the address and copy it yourself.");
    }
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
