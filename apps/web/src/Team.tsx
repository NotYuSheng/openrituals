import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  addDays,
  daysBetween,
  type Holiday,
  MAX_RANGE_DAYS,
  type Portion,
  type TeamMember,
  TIME_OFF_KINDS,
  TIME_OFF_LABELS,
  type TimeOff,
  type TimeOffKind,
  type WorkingPattern,
} from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import {
  buildGrid,
  type Cell,
  HOLIDAY_CODE,
  impactText,
  KIND_CODE,
  patternSummary,
  previewImpact,
  type Row,
  startOfWeek,
} from "./availabilityLayout.js";
import { CalendarView } from "./Calendar.js";
import { HolidayCalendars } from "./HolidayCalendars.js";
import { localToday } from "./Roadmap.js";
import { Field, useModal } from "./ui.js";

type Load<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; value: T }
  | { kind: "error"; message: string };

/** How many weeks the grid shows at once. */
const WEEKS = 4;

type Editing =
  | { kind: "time-off"; person: TeamMember; entry: TimeOff | null; date: string }
  | { kind: "pattern"; person: TeamMember };

/** Team → Availability (#17): who is around, day by day. */
export function TeamPage({
  group,
  view: fixed,
}: {
  group: string;
  /** A page in the shell fixes the view; standalone it can still be switched. */
  view?: "availability" | "calendar";
}) {
  const today = localToday();
  const [from, setFrom] = useState(() => startOfWeek(today));
  const to = addDays(from, WEEKS * 7 - 1);
  const [data, setData] = useState<Load<AvailabilityResponse>>({ kind: "idle" });
  const [editing, setEditing] = useState<Editing | null>(null);
  // Weeks of availability, or the month calendar (#22); kept in ?view= so links carry it.
  const [view, setView] = useState<"availability" | "calendar">(
    () =>
      fixed ??
      (new URLSearchParams(window.location.search).get("view") === "calendar"
        ? "calendar"
        : "availability"),
  );
  const chooseView = (v: "availability" | "calendar") => {
    setView(v);
    const q = new URLSearchParams(window.location.search);
    if (v === "calendar") q.set("view", "calendar");
    else q.delete("view");
    window.history.replaceState(null, "", `${window.location.pathname}?${q}`);
  };
  // The shell switches between Availability and Calendar on one copy of this page.
  useEffect(() => {
    if (fixed) setView(fixed);
  }, [fixed]);
  const seq = useRef(0);

  const load = useCallback(() => {
    if (!group) return;
    const n = ++seq.current;
    // Keep showing the grid while reloading the same weeks (after a save), not other weeks.
    setData((d) =>
      d.kind === "ok" && d.value.from === from && d.value.to === to ? d : { kind: "loading" },
    );
    const q = new URLSearchParams({ group, from, to });
    fetchParsed(`/api/v1/availability?${q}`, (v) => AvailabilityResponseSchema.parse(v))
      .then((value) => n === seq.current && setData({ kind: "ok", value }))
      .catch((err: Error) => n === seq.current && setData({ kind: "error", message: err.message }));
  }, [group, from, to]);

  useEffect(() => {
    setData({ kind: "idle" });
  }, [group]);
  useEffect(load, [load]);
  // Children finishing a save after the weeks changed must reload the weeks shown now.
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const reloadCurrent = useCallback(() => latestLoad.current(), []);

  const me =
    data.kind === "ok"
      ? data.value.people.find((p) => p.gitlabUserId === data.value.me.gitlabUserId)
      : undefined;

  return (
    <section aria-labelledby="team-h" style={{ marginTop: 32 }}>
      <h2 id="team-h" style={{ fontSize: 20 }}>
        {fixed ? (fixed === "calendar" ? "Calendar" : "Availability") : "Team"}
      </h2>
      {!group && <p>Choose a GitLab group above.</p>}
      {group && !fixed && (
        <div className="rm-segmented" role="radiogroup" aria-label="View">
          {(["availability", "calendar"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={view === v}
              className={view === v ? "is-on" : ""}
              onClick={() => chooseView(v)}
            >
              {v === "availability" ? "Availability" : "Calendar"}
            </button>
          ))}
        </div>
      )}
      {group && view === "calendar" && (
        <CalendarView group={group} people={data.kind === "ok" ? data.value.people : []} />
      )}

      {group && view === "availability" && (
        <div className="av-controls">
          <div className="av-range" role="group" aria-label="Weeks shown">
            <button
              type="button"
              aria-label="Previous week"
              onClick={() => setFrom(addDays(from, -7))}
            >
              ← Previous
            </button>
            <button type="button" onClick={() => setFrom(startOfWeek(today))}>
              This week
            </button>
            <button type="button" aria-label="Next week" onClick={() => setFrom(addDays(from, 7))}>
              Next →
            </button>
          </div>
          <span className="av-range-label">
            {longDate(from)} – {longDate(to)}
          </span>
          {me && (
            <button
              type="button"
              className="av-primary"
              onClick={() =>
                setEditing({
                  kind: "time-off",
                  person: me,
                  entry: null,
                  date: today < from ? from : today,
                })
              }
            >
              Add time off
            </button>
          )}
        </div>
      )}

      {view === "availability" && data.kind === "loading" && <p>Loading availability…</p>}
      {view === "availability" && data.kind === "error" && <p role="alert">{data.message}</p>}
      {view === "availability" && data.kind === "ok" && (
        <>
          <AvailabilityGrid
            data={data.value}
            today={today}
            onCell={(row, cell) =>
              setEditing({
                kind: "time-off",
                person: row.person,
                entry: cell.entries[0] ?? null,
                date: cell.date,
              })
            }
            onPattern={(row) => setEditing({ kind: "pattern", person: row.person })}
          />
          <Legend />
          <HolidayCalendars group={group} lead={data.value.me.lead} onChange={reloadCurrent} />
        </>
      )}

      {editing?.kind === "time-off" && data.kind === "ok" && (
        <TimeOffDialog
          data={data.value}
          group={group}
          person={editing.person}
          entry={editing.entry}
          date={editing.date}
          onClose={(changed) => {
            setEditing(null);
            if (changed) load();
          }}
          onSwitch={(entry) => setEditing({ ...editing, entry })}
        />
      )}
      {editing?.kind === "pattern" && (
        <PatternDialog
          group={group}
          person={editing.person}
          onClose={(changed) => {
            setEditing(null);
            if (changed) load();
          }}
        />
      )}
    </section>
  );
}

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

function AvailabilityGrid({
  data,
  today,
  onCell,
  onPattern,
}: {
  data: AvailabilityResponse;
  today: string;
  onCell: (row: Row, cell: Cell) => void;
  onPattern: (row: Row) => void;
}) {
  const grid = buildGrid(data, today);
  if (!grid.rows.length) return <p>No one in this group yet.</p>;
  return (
    <div className="av-scroll">
      <table className="av-grid">
        <caption className="sr-only">
          Availability of {data.group.name} from {longDate(data.from)} to {longDate(data.to)}. Each
          cell shows time off by code; the legend follows the table.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="av-person">
              Person
            </th>
            {grid.days.map((d) => (
              <th
                key={d.date}
                scope="col"
                className={[
                  "av-day",
                  d.isWeekend && "is-weekend",
                  d.isToday && "is-today",
                  d.holiday && "is-holiday",
                ]
                  .filter(Boolean)
                  .join(" ")}
                {...(d.isToday && { "aria-current": "date" as const })}
                {...(d.holiday && { title: d.holiday })}
              >
                <span>{d.weekday.slice(0, 2)}</span>
                <span>{d.dayOfMonth}</span>
                {d.holiday && <span className="sr-only">, public holiday: {d.holiday}</span>}
              </th>
            ))}
            <th scope="col" className="av-total">
              Days
            </th>
          </tr>
        </thead>
        <tbody>
          {grid.rows.map((row) => (
            <tr key={row.person.gitlabUserId}>
              <th scope="row" className="av-person">
                <span className="av-name">
                  {row.person.name}
                  {row.person.lead && <span className="av-tag">lead</span>}
                </span>
                {row.canEdit ? (
                  <button type="button" className="av-pattern" onClick={() => onPattern(row)}>
                    {patternSummary(row.person.pattern)}
                    <span className="sr-only">, change working days for {row.person.name}</span>
                  </button>
                ) : (
                  <span className="av-pattern">{patternSummary(row.person.pattern)}</span>
                )}
              </th>
              {row.cells.map((cell) => (
                <td
                  key={cell.date}
                  className={[
                    "av-cell",
                    cell.holidays.length ? "k-holiday" : cell.kind && `k-${cell.kind}`,
                    cell.usual === 0 && !cell.kind && !cell.holidays.length && "is-off",
                    cell.code.includes("½") && "is-half",
                    cell.date === today && "is-today",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {row.canEdit ? (
                    <button
                      type="button"
                      title={cell.label}
                      aria-label={cell.label}
                      onClick={() => onCell(row, cell)}
                    >
                      {cell.code}
                    </button>
                  ) : (
                    <span title={cell.label} aria-label={cell.label} role="img">
                      {cell.code}
                    </span>
                  )}
                </td>
              ))}
              <td className="av-total">
                <strong>{row.available}</strong>
                <span className="av-of"> / {row.usual}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Legend() {
  return (
    <ul className="av-legend" aria-label="Legend">
      {TIME_OFF_KINDS.map((k) => (
        <li key={k}>
          <span className={`av-swatch k-${k}`}>{KIND_CODE[k]}</span>
          {TIME_OFF_LABELS[k]}
        </li>
      ))}
      <li>
        <span className="av-swatch k-holiday">{HOLIDAY_CODE}</span>Public holiday
      </li>
      <li>
        <span className="av-swatch is-half k-leave">L½</span>Half day
      </li>
      <li>
        <span className="av-swatch k-leave">L+</span>More than one entry
      </li>
      <li>
        <span className="av-swatch is-off">–</span>Not a working day
      </li>
      <li>
        Days column: <strong>&nbsp;available&nbsp;</strong> / usual days in these weeks
      </li>
    </ul>
  );
}

function TimeOffDialog({
  data,
  group,
  person: initialPerson,
  entry,
  date,
  onClose,
  onSwitch,
}: {
  data: AvailabilityResponse;
  group: string;
  person: TeamMember;
  entry: TimeOff | null;
  date: string;
  onClose: (changed: boolean) => void;
  onSwitch: (entry: TimeOff | null) => void;
}) {
  const close = useCallback(() => onClose(false), [onClose]);
  const id = useId();
  const [personId, setPersonId] = useState(entry?.gitlabUserId ?? initialPerson.gitlabUserId);
  const [kind, setKind] = useState<TimeOffKind>(entry?.kind ?? "leave");
  const [startDate, setStart] = useState(entry?.startDate ?? date);
  const [endDate, setEnd] = useState(entry?.endDate ?? date);
  const [portion, setPortion] = useState<Portion>(entry?.portion ?? "full");
  const [reachable, setReachable] = useState(entry?.reachable ?? false);
  const [note, setNote] = useState(entry?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useModal(close, busy);

  // Re-seed the form when switching between entries on the same day.
  useEffect(() => {
    setPersonId(entry?.gitlabUserId ?? initialPerson.gitlabUserId);
    setKind(entry?.kind ?? "leave");
    setStart(entry?.startDate ?? date);
    setEnd(entry?.endDate ?? date);
    setPortion(entry?.portion ?? "full");
    setReachable(entry?.reachable ?? false);
    setNote(entry?.note ?? "");
    setError(null);
  }, [entry, date, initialPerson]);

  const editable = data.people.filter(
    (p) => data.me.lead || p.gitlabUserId === data.me.gitlabUserId,
  );
  const person = data.people.find((p) => p.gitlabUserId === personId) ?? initialPerson;
  // The grid only loaded time off for the weeks on screen. When the draft reaches past them,
  // fetch the draft's own dates so "takes N days" counts bookings outside the grid too.
  const outside =
    Boolean(startDate && endDate && endDate >= startDate) &&
    (startDate < data.from || endDate > data.to) &&
    daysBetween(startDate, endDate) < MAX_RANGE_DAYS;
  const [extra, setExtra] = useState<{
    key: string;
    timeOff: TimeOff[];
    holidays: Holiday[];
  } | null>(null);
  const extraKey = `${startDate}:${endDate}`;
  useEffect(() => {
    if (!outside) return;
    let live = true;
    const q = new URLSearchParams({ group, from: startDate, to: endDate });
    fetchParsed(`/api/v1/availability?${q}`, (v) => AvailabilityResponseSchema.parse(v))
      .then((v) => live && setExtra({ key: extraKey, timeOff: v.timeOff, holidays: v.holidays }))
      .catch(() => live && setExtra(null));
    return () => {
      live = false;
    };
  }, [outside, group, startDate, endDate, extraKey]);
  const known = new Map(data.timeOff.map((t) => [t.id, t]));
  if (outside && extra?.key === extraKey) for (const t of extra.timeOff) known.set(t.id, t);
  const others = [...known.values()].filter(
    (t) => t.gitlabUserId === person.gitlabUserId && t.id !== entry?.id,
  );
  const checking = outside && extra?.key !== extraKey;
  const range = { from: data.from, to: data.to };
  const holidayDates = new Set(data.holidays.map((h) => h.date));
  if (outside && extra?.key === extraKey) for (const h of extra.holidays) holidayDates.add(h.date);
  const impact = previewImpact(
    person,
    others,
    { startDate, endDate, portion },
    range,
    holidayDates,
  );
  const sameDay = data.timeOff.filter(
    (t) =>
      t.gitlabUserId === initialPerson.gitlabUserId && t.startDate <= date && t.endDate >= date,
  );

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { gitlabUserId: personId, kind, startDate, endDate, portion, reachable, note };
    const g = encodeURIComponent(group);
    try {
      if (entry) await send("PUT", `/api/v1/availability/time-off/${entry.id}?group=${g}`, body);
      else await send("POST", `/api/v1/availability/time-off?group=${g}`, body);
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!entry) return;
    setBusy(true);
    setError(null);
    try {
      await send(
        "DELETE",
        `/api/v1/availability/time-off/${entry.id}?group=${encodeURIComponent(group)}`,
      );
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="av-dialog" aria-labelledby={`${id}-h`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h3 id={`${id}-h`}>{entry ? "Change time off" : "Add time off"}</h3>

        {sameDay.length > 1 && (
          <div className="av-switch" role="group" aria-label="Entries on this day">
            {sameDay.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={t.id === entry?.id}
                onClick={() => onSwitch(t)}
              >
                {TIME_OFF_LABELS[t.kind]}{" "}
                {t.startDate === t.endDate ? "" : `(${t.startDate} – ${t.endDate})`}
              </button>
            ))}
            <button type="button" aria-pressed={!entry} onClick={() => onSwitch(null)}>
              New entry
            </button>
          </div>
        )}

        <Field label="Person">
          {(fid) => (
            <select
              id={fid}
              value={personId}
              onChange={(e) => setPersonId(Number(e.target.value))}
              disabled={editable.length < 2}
            >
              {editable.map((p) => (
                <option key={p.gitlabUserId} value={p.gitlabUserId}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Field>

        <Field label="Type">
          {(fid) => (
            <select id={fid} value={kind} onChange={(e) => setKind(e.target.value as TimeOffKind)}>
              {TIME_OFF_KINDS.map((k) => (
                <option key={k} value={k}>
                  {TIME_OFF_LABELS[k]}
                </option>
              ))}
            </select>
          )}
        </Field>

        <div className="av-dates">
          <Field label="From">
            {(fid) => (
              <input
                id={fid}
                type="date"
                required
                value={startDate}
                onChange={(e) => setStart(e.target.value)}
              />
            )}
          </Field>
          <Field label="To">
            {(fid) => (
              <input
                id={fid}
                type="date"
                required
                value={endDate}
                min={startDate}
                onChange={(e) => setEnd(e.target.value)}
              />
            )}
          </Field>
        </div>

        <fieldset>
          <legend>Each day</legend>
          {(["full", "am", "pm"] as const).map((p) => (
            <label key={p} className="av-radio">
              <input
                type="radio"
                name={`${id}-portion`}
                checked={portion === p}
                onChange={() => setPortion(p)}
              />
              {p === "full" ? "All day" : p === "am" ? "Morning only" : "Afternoon only"}
            </label>
          ))}
        </fieldset>

        <label className="av-check">
          <input
            type="checkbox"
            checked={reachable}
            onChange={(e) => setReachable(e.target.checked)}
          />
          Reachable (e.g. working from home), but not doing sprint work
        </label>

        <Field
          label={
            <>
              Note <small>(seen by the team)</small>
            </>
          }
        >
          {(fid) => (
            <input
              id={fid}
              value={note}
              maxLength={500}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>

        <p className="av-impact" aria-live="polite">
          {impact
            ? `${impactText(impact, range)}${checking ? " Checking dates outside these weeks…" : ""}`
            : "Choose a valid date range to see the effect on capacity."}
        </p>

        {error && (
          <p role="alert" className="av-error">
            {error}
          </p>
        )}

        <div className="av-actions">
          <button type="submit" className="av-primary" disabled={busy || !impact}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          {entry && (
            <button
              type="button"
              className="av-danger"
              onClick={() => void remove()}
              disabled={busy}
            >
              Remove
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function PatternDialog({
  group,
  person,
  onClose,
}: {
  group: string;
  person: TeamMember;
  onClose: (changed: boolean) => void;
}) {
  const close = useCallback(() => onClose(false), [onClose]);
  const id = useId();
  const [days, setDays] = useState<WorkingPattern>(person.pattern);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useModal(close, busy);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await send(
        "PUT",
        `/api/v1/availability/patterns/${person.gitlabUserId}?group=${encodeURIComponent(group)}`,
        { days },
      );
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="av-dialog" aria-labelledby={`${id}-h`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h3 id={`${id}-h`}>Working days: {person.name}</h3>
        <div className="av-week">
          {WEEKDAYS.map((name, i) => (
            <Field key={name} label={name}>
              {(fid) => (
                <select
                  id={fid}
                  value={String(days[i])}
                  onChange={(e) => {
                    const next = [...days] as WorkingPattern;
                    next[i] = Number(e.target.value) as WorkingPattern[number];
                    setDays(next);
                  }}
                >
                  <option value="1">Works</option>
                  <option value="0.5">Half day</option>
                  <option value="0">Off</option>
                </select>
              )}
            </Field>
          ))}
        </div>
        <p className="av-impact" aria-live="polite">
          {patternSummary(days)}
        </p>
        {error && (
          <p role="alert" className="av-error">
            {error}
          </p>
        )}
        <div className="av-actions">
          <button type="submit" className="av-primary" disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
