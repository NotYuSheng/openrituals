import {
  type CalendarFeed,
  type CalendarResponse,
  CalendarResponseSchema,
  CreatedCalendarFeedSchema,
  type TeamMember,
} from "@openrituals/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import {
  KIND_MARK,
  KIND_NAME,
  monthGrid,
  monthRange,
  monthTitle,
  shiftMonth,
  withKind,
} from "./calendarLayout.js";
import { localToday } from "./Roadmap.js";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Team → Calendar (#22): the month at a glance, and private feeds for calendar apps. */
export function CalendarView({ group, people }: { group: string; people: TeamMember[] }) {
  const today = localToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [person, setPerson] = useState("");
  const [data, setData] = useState<CalendarResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const { from, to } = monthRange(month);

  useEffect(() => {
    const n = ++seq.current;
    setError(null);
    // Never show another group's, person's or month's events while this loads.
    setData(null);
    const q = new URLSearchParams({ group, from, to, ...(person && { person }) });
    fetchParsed(`/api/v1/calendar?${q}`, (v) => CalendarResponseSchema.parse(v))
      .then((v) => n === seq.current && setData(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group, from, to, person]);

  const ready = data && data.from === from && data.to === to;
  const weeks = ready ? monthGrid(month, data.events, today) : [];
  const days = weeks.flat().filter((d) => d.inMonth && d.entries.length);

  return (
    <section aria-labelledby="cal-h" className="cal">
      <h3 id="cal-h" className="sr-only">
        Calendar
      </h3>
      <div className="av-controls">
        <div className="av-range" role="group" aria-label="Month shown">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => setMonth(shiftMonth(month, -1))}
          >
            ← Previous
          </button>
          <button type="button" onClick={() => setMonth(today.slice(0, 7))}>
            This month
          </button>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => setMonth(shiftMonth(month, 1))}
          >
            Next →
          </button>
        </div>
        <span className="av-range-label">{monthTitle(month)}</span>
        <label className="cal-person">
          <span>Show</span>
          <select value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Everyone</option>
            {people.map((p) => (
              <option key={p.username} value={p.username}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      {!ready && !error && <p>Loading the calendar…</p>}
      {ready && (
        <>
          <table className="cal-grid">
            <caption className="sr-only">
              {monthTitle(month)}: sprint dates, ticket starts and due dates, time off and holidays
            </caption>
            <thead>
              <tr>
                {WEEKDAYS.map((d) => (
                  <th key={d} scope="col">
                    {d}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week[0]?.date}>
                  {week.map((d) => (
                    <td
                      key={d.date}
                      className={[!d.inMonth && "is-other", d.isToday && "is-today"]
                        .filter(Boolean)
                        .join(" ")}
                      {...(d.isToday && { "aria-current": "date" as const })}
                    >
                      <span className="cal-day">{d.dayOfMonth}</span>
                      <ul>
                        {d.entries.map((e) => (
                          <li
                            key={e.id}
                            className={`cal-e cal-${e.kind}`}
                            title={withKind(e.kind, e.label)}
                          >
                            <span aria-hidden="true">{KIND_MARK[e.kind]}</span>{" "}
                            {(e.kind === "time_off" || e.kind === "holiday") && (
                              <span className="sr-only">{KIND_NAME[e.kind]}: </span>
                            )}
                            {e.url ? (
                              <a href={e.url} target="_blank" rel="noreferrer noopener">
                                {e.label}
                              </a>
                            ) : (
                              e.label
                            )}
                          </li>
                        ))}
                      </ul>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {/* Phones get the same month as a list of the days that have something on. */}
          <ol className="cal-agenda" aria-label={`${monthTitle(month)}, days with events`}>
            {days.length === 0 && <li>Nothing this month.</li>}
            {days.map((d) => (
              <li key={d.date}>
                <strong>
                  {new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-GB", {
                    weekday: "short",
                    day: "numeric",
                    month: "short",
                    timeZone: "UTC",
                  })}
                </strong>
                <ul>
                  {d.entries.map((e) => (
                    <li key={e.id} className={`cal-e cal-${e.kind}`}>
                      <span aria-hidden="true">{KIND_MARK[e.kind]}</span>{" "}
                      {withKind(e.kind, e.label)}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
          <ul className="av-legend" aria-label="Legend">
            {(Object.keys(KIND_NAME) as (keyof typeof KIND_NAME)[]).map((k) => (
              <li key={k}>
                <span className={`cal-swatch cal-${k}`}>{KIND_MARK[k]}</span>
                {KIND_NAME[k]}
              </li>
            ))}
          </ul>
        </>
      )}
      <Feeds group={group} />
    </section>
  );
}

/** Private .ics feeds: make one (its address is shown once), see when it was used, revoke. */
function Feeds({ group }: { group: string }) {
  const [feeds, setFeeds] = useState<CalendarFeed[] | null>(null);
  const [created, setCreated] = useState<{ url: string; kind: string } | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const q = `group=${encodeURIComponent(group)}`;

  // A new feed's address belongs to the group it was made in.
  useEffect(() => {
    setCreated(null);
    setStatus("");
    setFeeds(null);
  }, [group]);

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
    <section aria-labelledby="feeds-h" className="hc">
      <div className="hc-head">
        <h3 id="feeds-h">Subscribe in your calendar</h3>
        <span className="hc-actions">
          <button type="button" disabled={busy} onClick={() => make("me")}>
            New feed: my events
          </button>
          <button type="button" disabled={busy} onClick={() => make("team")}>
            New feed: the team
          </button>
        </span>
      </div>
      <p className="hc-empty">
        A private address for Google Calendar, Outlook or Apple Calendar. Anyone with it can read
        the feed, so keep it to yourself; time-off notes are never included.
      </p>
      {created && (
        <div className="cal-created">
          <label htmlFor="feed-url">
            Your new {created.kind === "me" ? "personal" : "team"} feed. This address is shown only
            now.
          </label>
          <div className="cal-created-row">
            <input id="feed-url" readOnly value={created.url} onFocus={(e) => e.target.select()} />
            <button type="button" onClick={() => copy(created.url)}>
              Copy
            </button>
          </div>
        </div>
      )}
      {feeds && feeds.length > 0 && (
        <ul className="hc-list">
          {feeds.map((f) => (
            <li key={f.id}>
              <div>
                <strong>{f.kind === "me" ? "My events" : "The team"}</strong>
                <span className="hc-meta">
                  Made {f.createdAt.slice(0, 10)} ·{" "}
                  {f.lastUsedAt ? `last read ${f.lastUsedAt.slice(0, 10)}` : "not read yet"}
                </span>
              </div>
              <div className="hc-actions">
                <button type="button" onClick={() => revoke(f)}>
                  Revoke<span className="sr-only"> this feed</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="hc-status" aria-live="polite">
        {status}
      </p>
    </section>
  );
}
