import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  addDays,
  daysBetween,
  type Holiday,
  holidayDates,
  holidayRuns,
  holidaysNamed,
  holidayTitle,
  MAX_RANGE_DAYS,
  type Milestone,
  MilestonesResponseSchema,
  type Portion,
  type TeamMember,
  type TimeOff,
  type TimeOffKind,
  type TimeOffType,
  timeOffType,
  type WorkingPattern,
} from "@openrituals/shared";
import { CalendarDays, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import {
  buildGrid,
  type Cell,
  datedSprints,
  declaredText,
  HOLIDAY_CODE,
  impactText,
  patternNow,
  patternSummary,
  previewImpact,
  type Row,
  shownPatternDay,
  sprintOn,
  startOfWeek,
} from "./availabilityLayout.js";
import { HolidaySummary } from "./HolidayCalendars.js";
import { openPage, pageHref, useUrlRequest } from "./nav.js";
import { rangeText } from "./Plan.js";
import { localToday } from "./Roadmap.js";
import { openingSprint } from "./standupLayout.js";
import { useCatchUp } from "./sync.js";
import { markPatch, TypeSwatch, typeStyle } from "./timeOffLook.js";
import { Field } from "./ui.js";

/**
 * Availability, before the session (#415; #17, rebuilt on the kit in #78): who is around, day by day; working
 * patterns; time off with its effect on capacity. As in the Availability draft.
 */

type Load<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; value: T }
  | { kind: "error"; message: string };

/** How many weeks the grid shows at once. */
const WEEKS = 4;

/** Team availability edits working patterns; time off is added in the Calendar (#264). */
type Editing = { kind: "pattern"; person: TeamMember };

/** Looks for cells that aren't time off; time off takes its type's look (typeStyle). */
const CELL = {
  work: "bg-primary-soft text-accent-foreground",
  none: "border border-dashed border-input bg-background text-muted-foreground",
  holiday: "bg-ink-2 text-background",
};

/** A cell's class and, for time off, its type's inline style. */
const cellLook = (c: Cell, types: readonly TimeOffType[]) =>
  // Not on a day they don't work anyway, unless it's off for everyone (#600 review).
  c.code.startsWith(HOLIDAY_CODE) && c.holidays.length
    ? { className: CELL.holiday }
    : c.kind
      ? {
          className: "",
          style: typeStyle(timeOffType(types, c.kind)),
          patch: markPatch(timeOffType(types, c.kind)),
        }
      : { className: c.usual === 0 ? CELL.none : CELL.work };

const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** Upcoming time off and holidays from today, one line each: "16–18 Dec · Alex: Exam". */
export function comingUp(data: AvailabilityResponse, today: string) {
  const names = new Map(data.people.map((p) => [p.gitlabUserId, p.name]));
  const items = [
    ...data.timeOff
      .filter((t) => t.endDate >= today)
      .map((t) => ({
        id: `t:${t.id}`,
        start: t.startDate,
        when: rangeText(t.startDate, t.endDate),
        what: `${names.get(t.gitlabUserId) ?? "Someone"}: ${timeOffType(data.types, t.kind).name}${t.portion === "full" ? "" : t.portion === "am" ? " (morning)" : " (afternoon)"}`,
      })),
    // The same holiday can come from the group's and a parent group's calendars: once each.
    ...holidayRuns(holidaysNamed(data.holidays).filter((h) => h.date >= today)).map((h) => ({
      id: `h:${h.date}:${h.name}`,
      start: h.date,
      when: rangeText(h.date, h.to),
      what: `Off for everyone: ${holidayTitle(h)}`,
    })),
  ];
  return items.sort((a, b) => a.start.localeCompare(b.start)).slice(0, 8);
}

export function TeamPage({ group }: { group: string; view?: "availability" }) {
  const today = localToday();
  // By sprint (#347) when the group's milestones have dates; else, or when asked, by weeks.
  // Kept with the group they're for, so a team switch never shows the old team's dates (review).
  const [loaded, setLoaded] = useState<{
    group: string;
    list: ReturnType<typeof datedSprints<Milestone>>;
    /** In GitLab's order (newest due first), which openingSprint's fallbacks expect. */
    api: Milestone[];
    failed: boolean;
  } | null>(null);
  const sprints = loaded?.group === group ? loaded.list : null;
  const [mode, setMode] = useState<"sprint" | "weeks">("sprint");
  const [sprintId, setSprintId] = useState("");
  const [weekFrom, setWeekFrom] = useState(() => startOfWeek(today));
  // The sprint the page opens on, as other pages choose it (review).
  const opening = (api: Milestone[], list: { id: string }[]) =>
    openingSprint(
      api.filter((m) => list.some((x) => x.id === m.id)),
      localToday(),
    )?.id ?? "";
  // Once per group: a date rolling over at midnight doesn't undo what the person chose (review).
  useEffect(() => {
    if (!group) return;
    let live = true;
    fetchParsed(`/api/v1/milestones?group=${encodeURIComponent(group)}`, (v) =>
      MilestonesResponseSchema.parse(v),
    )
      .then((v) => {
        if (!live) return;
        const list = datedSprints(v.milestones);
        setLoaded({ group, list, api: v.milestones, failed: false });
        setSprintId(opening(v.milestones, list));
        setMode(list.length ? "sprint" : "weeks");
      })
      .catch(() => {
        if (!live) return;
        setLoaded({ group, list: [], api: [], failed: true });
        setMode("weeks");
      });
    return () => {
      live = false;
    };
  }, [group]);
  // A link can ask for a day (?week=, e.g. from a Calendar entry): open the sprint it falls in,
  // or its week (#136, #347), once the sprints are known.
  const [wantedWeek, weekDone] = useUrlRequest("week", "availability");
  useEffect(() => {
    if (!wantedWeek || sprints === null) return;
    if (/^\d{4}-\d{2}-\d{2}$/.test(wantedWeek)) {
      const s = sprintOn(sprints, wantedWeek);
      if (s) {
        setMode("sprint");
        setSprintId(s.id);
      } else {
        setMode("weeks");
        setWeekFrom(startOfWeek(wantedWeek));
      }
    }
    weekDone();
  }, [wantedWeek, weekDone, sprints]);
  const sprintAt = sprints?.findIndex((x) => x.id === sprintId) ?? -1;
  const sprint = mode === "sprint" ? (sprints?.[sprintAt] ?? null) : null;
  const from = sprint ? sprint.startDate : weekFrom;
  const to = sprint ? sprint.dueDate : addDays(weekFrom, WEEKS * 7 - 1);
  // The day whose working pattern is shown, and where a change starts by default: today while
  // it's in the days shown, else the first of them. Another sprint shows its own pattern, and a
  // change made while looking at it starts with it (#421).
  const shownDay = shownPatternDay(today, from, to);
  const ready = sprints !== null;
  const [data, setData] = useState<Load<AvailabilityResponse>>({ kind: "idle" });
  const [editing, setEditing] = useState<Editing | null>(null);
  // "Coming up" is from today, whatever weeks the grid shows: its own window.
  const [upcoming, setUpcoming] = useState<AvailabilityResponse | null>(null);
  const seq = useRef(0);

  const load = useCallback(() => {
    if (!group || !ready) return;
    const n = ++seq.current;
    // Keep showing the grid while reloading the same weeks (after a save), not other weeks.
    setData((d) =>
      d.kind === "ok" && d.value.from === from && d.value.to === to ? d : { kind: "loading" },
    );
    const q = new URLSearchParams({ group, from, to });
    fetchParsed(`/api/v1/availability?${q}`, (v) => AvailabilityResponseSchema.parse(v))
      .then((value) => n === seq.current && setData({ kind: "ok", value }))
      .catch((err: Error) => n === seq.current && setData({ kind: "error", message: err.message }));
  }, [group, from, to, ready]);

  useEffect(() => {
    setData({ kind: "idle" });
  }, [group]);
  useEffect(load, [load]);
  const loadUpcoming = useCallback(() => {
    if (!group) return;
    const q = new URLSearchParams({ group, from: today, to: addDays(today, 8 * 7) });
    fetchParsed(`/api/v1/availability?${q}`, (v) => AvailabilityResponseSchema.parse(v))
      .then(setUpcoming)
      .catch(() => setUpcoming(null));
  }, [group, today]);
  useEffect(loadUpcoming, [loadUpcoming]);
  // Catching up with GitLab (#486): the sprints, the one shown kept; then the days. Quietly:
  // a read that fails keeps what's shown, and an answer for a team no longer shown is dropped.
  const groupNow = useRef(group);
  groupNow.current = group;
  useCatchUp(() => {
    if (!group || !ready || data.kind !== "ok") return;
    const asked = group;
    const failedBefore = Boolean(loaded?.failed);
    fetchParsed(`/api/v1/milestones?group=${encodeURIComponent(group)}`, (v) =>
      MilestonesResponseSchema.parse(v),
    )
      .then((v) => {
        if (groupNow.current !== asked) return;
        const list = datedSprints(v.milestones);
        setLoaded({ group: asked, list, api: v.milestones, failed: false });
        // The first read had failed: open on a sprint now, as it would have.
        if (failedBefore && list.length) {
          setSprintId(opening(v.milestones, list));
          setMode("sprint");
        }
      })
      .catch(() => undefined);
    const n = ++seq.current;
    fetchParsed(`/api/v1/availability?${new URLSearchParams({ group, from, to })}`, (v) =>
      AvailabilityResponseSchema.parse(v),
    )
      .then((value) => n === seq.current && setData({ kind: "ok", value }))
      .catch(() => undefined);
    const up = new URLSearchParams({ group, from: today, to: addDays(today, 8 * 7) });
    fetchParsed(`/api/v1/availability?${up}`, (v) => AvailabilityResponseSchema.parse(v))
      .then((v) => groupNow.current === asked && setUpcoming(v))
      .catch(() => undefined);
  });

  const d = data.kind === "ok" ? data.value : null;
  const me = d?.people.find((p) => p.gitlabUserId === d.me.gitlabUserId);

  return (
    <section aria-labelledby="team-h" className="flex flex-col gap-4 py-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="team-h" className="text-2xl font-bold">
            Team availability
          </h2>
          <span className="text-ink-2">
            {sprint ? `${sprint.title} · ` : ""}
            {longDate(from)} – {longDate(to)} · capacity feeds Planning and Health
          </span>
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {!!sprints?.length && (
            <div role="group" aria-label="Show by" className="flex gap-1">
              {(["sprint", "weeks"] as const).map((m) => (
                <Button
                  key={m}
                  variant={mode === m ? "default" : "outline"}
                  aria-pressed={mode === m}
                  onClick={() => {
                    setMode(m);
                    // Weeks pick up where the sprint was, so the switch doesn't jump away.
                    if (m === "weeks") setWeekFrom(startOfWeek(sprint ? from : today));
                    // And back: the sprint the weeks were showing, if any (review).
                    else
                      setSprintId(
                        sprintOn(sprints, weekFrom)?.id ??
                          (sprints.some((x) => x.id === sprintId)
                            ? sprintId
                            : opening(loaded?.api ?? [], sprints)),
                      );
                  }}
                >
                  {m === "sprint" ? "By sprint" : "By week"}
                </Button>
              ))}
            </div>
          )}
          {sprint && sprints ? (
            <>
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous sprint"
                disabled={sprintAt <= 0}
                onClick={() => setSprintId(sprints[sprintAt - 1]?.id ?? sprintId)}
              >
                <ChevronLeft />
              </Button>
              <select
                aria-label="Sprint"
                value={sprintId}
                onChange={(e) => setSprintId(e.target.value)}
                className="h-11 rounded-md border border-input bg-card px-3"
              >
                {sprints.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title} · {rangeText(x.startDate, x.dueDate)}
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                size="icon"
                aria-label="Next sprint"
                disabled={sprintAt >= sprints.length - 1}
                onClick={() => setSprintId(sprints[sprintAt + 1]?.id ?? sprintId)}
              >
                <ChevronRight />
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous week"
                onClick={() => setWeekFrom(addDays(weekFrom, -7))}
              >
                <ChevronLeft />
              </Button>
              <Button variant="outline" onClick={() => setWeekFrom(startOfWeek(today))}>
                This week
              </Button>
              <Button
                variant="outline"
                size="icon"
                aria-label="Next week"
                onClick={() => setWeekFrom(addDays(weekFrom, 7))}
              >
                <ChevronRight />
              </Button>
            </>
          )}
          {d && (
            <Button variant="outline" asChild>
              <a href="#hc-h">
                <CalendarDays aria-hidden="true" />
                Public holidays
              </a>
            </Button>
          )}
          {me && (
            // Time off is added and changed in the Calendar (#264), alongside everything else
            // that's on.
            <Button asChild>
              <a
                href={pageHref("calendar", group, {
                  day: today < from ? from : today,
                  add: "time-off",
                })}
                onClick={(e) => {
                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  openPage("calendar", group, {
                    day: today < from ? from : today,
                    add: "time-off",
                  });
                }}
              >
                <Plus aria-hidden="true" />
                Add time off in the Calendar
              </a>
            </Button>
          )}
        </div>
      </div>

      {!group && <p>Choose a team with the team switcher.</p>}
      {loaded?.group === group && loaded.failed && (
        <p className="text-sm text-muted-foreground">
          Couldn't load the sprints, so this shows weeks.
        </p>
      )}
      {(data.kind === "loading" || (group && !ready)) && <p>Loading availability…</p>}
      {data.kind === "error" && (
        <p role="alert" className="text-warn-ink">
          {data.message}
        </p>
      )}
      {d && (
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex min-w-0 flex-[999_1_720px] flex-col gap-4">
            {/* Working patterns first: they're this page's job (#264). */}
            <Patterns
              data={d}
              today={shownDay}
              onEdit={(person) => setEditing({ kind: "pattern", person })}
            />
            <h3 className="-mb-2 text-base font-bold">Who's in</h3>
            <p className="-mt-2 text-sm text-ink-2">
              Working days are the ones each person declared in their working pattern, less time off
              and days off for everyone. Read only: a day opens in the Calendar, where time off is
              added and changed.
            </p>
            <AvailabilityGrid
              data={d}
              today={today}
              shownDay={shownDay}
              period={sprint ? `in ${sprint.title}` : "in these weeks"}
              onCell={(_row, cell) => openPage("calendar", group, { day: cell.date })}
            />
            <Legend types={d.types} />
          </div>
          <aside className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
            <section
              aria-labelledby="up-h"
              className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4"
            >
              <h3 id="up-h" className="text-base font-bold">
                Coming up
              </h3>
              {!upcoming ? (
                <p className="text-muted-foreground">Loading…</p>
              ) : comingUp(upcoming, today).length === 0 ? (
                <p className="text-muted-foreground">
                  No time off or holidays in the next 8 weeks.
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {comingUp(upcoming, today).map((u) => (
                    <li key={u.id} className="flex items-baseline gap-2.5">
                      <span className="w-24 shrink-0 font-semibold">{u.when}</span>
                      <span className="text-ink-2">{u.what}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      )}
      {d && <HolidaySummary group={group} />}

      {editing?.kind === "pattern" && (
        <PatternDialog
          group={group}
          person={editing.person}
          // A later sprint's first day when one is shown; never a past day, which would rewrite
          // past sprints and replace changes after it (#421 review).
          today={shownDay > today ? shownDay : today}
          onClose={(changed) => {
            setEditing(null);
            if (changed) load();
          }}
        />
      )}
    </section>
  );
}

// Each person's name and working days stay in view across the days (#606); narrower on a phone,
// so a few days still show beside them.
const STICKY_NAME =
  "sticky left-0 z-10 w-28 min-w-28 max-w-28 sm:w-48 sm:min-w-48 sm:max-w-48 bg-card";
const STICKY_DAYS =
  "sticky left-28 z-10 w-24 min-w-24 max-w-24 border-r border-r-border bg-card sm:left-48 sm:w-32 sm:min-w-32 sm:max-w-32";

function AvailabilityGrid({
  data,
  today,
  shownDay = today,
  period,
  onCell,
}: {
  data: AvailabilityResponse;
  today: string;
  /** Whose pattern each row sums up: the sprint shown's (#421). */
  shownDay?: string;
  /** What the days shown are, after "Working days": "in Sprint 3". */
  period: string;
  onCell: (row: Row, cell: Cell) => void;
}) {
  const grid = buildGrid(data, today);
  if (!grid.rows.length) return <p>No one in this group yet.</p>;
  // Working days only, as drafted; a gap marks each new week. Weekends show when someone
  // works them or has time off then, so nothing booked is hidden.
  const weekendUsed = grid.rows.some((r) =>
    r.cells.some((c, i) => grid.days[i]?.isWeekend && (c.usual > 0 || c.entries.length > 0)),
  );
  const cols = grid.days.map((d, i) => ({ d, i })).filter(({ d }) => weekendUsed || !d.isWeekend);
  const weekStart = (i: number) => i > 0 && grid.days[i]?.weekday === "Mon";
  return (
    <section
      aria-label="Availability grid"
      // A day reached with the keyboard comes out from under the fixed columns: the browser's own
      // scroll on focus takes one hidden there as in view.
      onFocus={(e) => {
        if (e.target.matches(":focus-visible"))
          e.target.scrollIntoView({ block: "nearest", inline: "nearest" });
      }}
      className="relative scroll-pl-52 overflow-x-auto rounded-xl border border-border bg-card sm:scroll-pl-80"
    >
      <table className="w-full min-w-[1150px] border-separate border-spacing-y-0">
        <caption className="sr-only">
          Availability of {data.group.name} from {longDate(data.from)} to {longDate(data.to)}. Each
          cell shows time off by code; the legend follows the table.
        </caption>
        <thead>
          <tr>
            <th
              scope="col"
              className={cn(
                STICKY_NAME,
                "px-3.5 py-2.5 text-left align-bottom text-xs font-semibold tracking-wide text-muted-foreground uppercase",
              )}
            >
              Person
            </th>
            <th
              scope="col"
              className={cn(
                STICKY_DAYS,
                "px-2 py-2.5 text-left align-bottom text-xs leading-tight font-semibold text-ink-2",
              )}
            >
              Working days {period}
            </th>
            {cols.map(({ d, i }) => (
              <th
                key={d.date}
                scope="col"
                {...(d.isToday && { "aria-current": "date" as const })}
                {...(d.holiday && { title: d.holiday })}
                className={cn(
                  "py-2 text-center text-[11px] leading-tight font-normal",
                  d.holiday ? "font-bold text-foreground" : "text-ink-2",
                  d.isToday && "font-bold text-primary",
                  weekStart(i) && "pl-1.5",
                )}
              >
                <div aria-hidden="true">{d.weekday.slice(0, 1)}</div>
                <div aria-hidden="true" className="font-bold">
                  {d.dayOfMonth}
                </div>
                <span className="sr-only">{longDate(d.date)}</span>
                {d.holiday && <span className="sr-only">, off for everyone: {d.holiday}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.rows.map((row) => (
            <tr key={row.person.gitlabUserId}>
              <th
                scope="row"
                className={cn(STICKY_NAME, "border-t border-line-soft px-3.5 py-2.5 text-left")}
              >
                <span className="flex items-center gap-2 font-bold">
                  <span className="hidden sm:block">
                    <Avatar name={row.person.name} url={row.person.avatarUrl} size={28} />
                  </span>
                  <span className="min-w-0 text-sm break-words sm:text-base">
                    {row.person.name}
                  </span>
                </span>
                <span className="block text-xs font-normal text-muted-foreground">
                  {patternSummary(patternNow(row.person, shownDay).days)}
                  {
                    // Changes ahead (#315): each one inside the days shown, as their totals
                    // count them (#421 review), else the next one after.
                    (() => {
                      const ahead = (row.person.changes ?? []).filter(
                        (c) => c.from !== null && c.from > shownDay,
                      );
                      const inside = ahead.filter((c) => (c.from ?? "") <= data.to);
                      return (inside.length ? inside : ahead.slice(0, 1))
                        .map(
                          (c) =>
                            ` · from ${rangeText(c.from ?? "", c.from ?? "")}: ${patternSummary(c.days)}`,
                        )
                        .join("");
                    })()
                  }
                </span>
              </th>
              <td className={cn(STICKY_DAYS, "border-t border-line-soft px-2 py-2.5")}>
                <strong className="block text-base leading-tight whitespace-nowrap sm:text-lg">
                  {row.available} {row.available === 1 ? "day" : "days"}
                </strong>
                <span className="block text-xs text-muted-foreground">{declaredText(row)}</span>
              </td>
              {cols.map(({ i }) => {
                const cell = row.cells[i] as Cell;
                const { className: tone, style, patch } = cellLook(cell, data.types);
                const look = cn(
                  "flex h-11 w-full min-w-11 items-center justify-center rounded-md text-[11px] font-bold",
                  tone,
                  cell.date === today && "ring-2 ring-primary ring-offset-1",
                );
                return (
                  <td
                    key={cell.date}
                    className={cn(
                      "border-t border-line-soft px-[1.5px] py-2",
                      weekStart(i) && "pl-1.5",
                    )}
                  >
                    {row.canEdit ? (
                      <button
                        type="button"
                        title={cell.label}
                        aria-label={`${cell.label}. Open the day in the Calendar`}
                        onClick={() => onCell(row, cell)}
                        className={cn(look, "cursor-pointer")}
                        style={style}
                      >
                        <span style={patch}>{cell.code}</span>
                      </button>
                    ) : (
                      <span
                        role="img"
                        title={cell.label}
                        aria-label={cell.label}
                        className={look}
                        style={style}
                      >
                        <span style={patch}>{cell.code}</span>
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Legend({ types }: { types: readonly TimeOffType[] }) {
  const item = (look: string, code: string, label: string) => (
    <li key={label} className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={cn(
          "flex h-[18px] w-[26px] items-center justify-center rounded text-[10px] font-bold",
          look,
        )}
      >
        {code}
      </span>
      {label}
    </li>
  );
  const first = types[0];
  return (
    <ul aria-label="Legend" className="flex flex-wrap gap-3.5 text-xs text-ink-2">
      {item(CELL.work, "", "Working")}
      {item(CELL.none, "", "Not a working day")}
      {types.map((x) => (
        <li key={x.id} className="flex items-center gap-1.5">
          <TypeSwatch type={x} />
          {x.name}
        </li>
      ))}
      {item(CELL.holiday, "H", "Off for everyone")}
      {item(CELL.holiday, "H½", "Half a day off for everyone")}
      {first && (
        <>
          <li className="flex items-center gap-1.5">
            <TypeSwatch type={first} mark={`${first.mark}½`} />
            Half day
          </li>
          <li className="flex items-center gap-1.5">
            <TypeSwatch type={first} mark={`${first.mark}+`} />
            More than one entry
          </li>
        </>
      )}
    </ul>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Working patterns: the usual week per person, changed by those allowed to. */
function Patterns({
  data,
  today,
  onEdit,
}: {
  data: AvailabilityResponse;
  today: string;
  onEdit: (person: TeamMember) => void;
}) {
  const rows = buildGrid(data, today).rows;
  const mark = (v: number) => (v === 1 ? "Works" : v === 0.5 ? "Half" : "Off");
  // All seven days, so it's clear the weekend can be set too (each person's own value shows).
  return (
    <section
      aria-labelledby="pat-h"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-5 py-4"
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 id="pat-h" className="text-base font-bold">
          Working patterns
        </h3>
        <span className="text-muted-foreground">
          The usual week{today !== localToday() ? `, as of ${rangeText(today, today)}` : ""}. Time
          off is added in the Calendar, on top of it.
        </span>
      </div>
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse">
          <thead>
            <tr className="text-left text-xs tracking-wide text-muted-foreground uppercase">
              <th scope="col" className="px-2 py-1.5 font-semibold">
                Person
              </th>
              {DAYS.map((d) => (
                <th key={d} scope="col" className="px-2 py-1.5 font-semibold">
                  {d}
                </th>
              ))}
              <th scope="col" className="px-2 py-1.5 font-semibold">
                Week
              </th>
              <th scope="col" className="sr-only">
                Change
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              // The shown sprint's (#421; today's in the current one), with any change ahead (#315).
              const now = patternNow(r.person, today);
              return (
                <tr key={r.person.gitlabUserId} className="border-t border-line-soft">
                  <th scope="row" className="px-2 py-2 text-left font-semibold">
                    <span className="flex items-center gap-2">
                      <Avatar name={r.person.name} url={r.person.avatarUrl} size={28} />
                      {r.person.name}
                    </span>
                  </th>
                  {now.days.map((v, i) => (
                    <td
                      key={i}
                      className={cn(
                        "px-2 py-2",
                        v === 0 ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {mark(v)}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-ink-2">
                    {patternSummary(now.days)}
                    {now.next?.from && (
                      <span className="block text-xs">
                        From {rangeText(now.next.from, now.next.from)}:{" "}
                        {patternSummary(now.next.days)}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-right">
                    {r.canEdit && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => onEdit(r.person)}
                      >
                        Change<span className="sr-only"> working days for {r.person.name}</span>
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const SELECT = "h-11 rounded-md border border-input bg-card px-3";

export function TimeOffDialog({
  data,
  group,
  person: initialPerson,
  entry,
  date,
  onClose,
  onSwitch,
  multi = false,
  startEmpty = false,
}: {
  data: AvailabilityResponse;
  group: string;
  person: TeamMember;
  entry: TimeOff | null;
  date: string;
  onClose: (changed: boolean) => void;
  onSwitch: (entry: TimeOff | null) => void;
  /** New time off for several people at once (the Calendar's Add, #264); leads only. */
  multi?: boolean;
  /** Nobody chosen to start (a lead who isn't one of the team's people, #264). */
  startEmpty?: boolean;
}) {
  const id = useId();
  const [personId, setPersonId] = useState(entry?.gitlabUserId ?? initialPerson.gitlabUserId);
  // For several people: who's chosen (the first is the one whose capacity is previewed).
  const firstChosen = () => (startEmpty ? [] : [initialPerson.gitlabUserId]);
  const [chosen, setChosen] = useState<number[]>(firstChosen);
  // Some people's time off was added though others' failed: closing still reloads (#264).
  const [addedAny, setAddedAny] = useState(false);
  const [kind, setKind] = useState<TimeOffKind>(entry?.kind ?? data.types[0]?.id ?? "leave");
  const [startDate, setStart] = useState(entry?.startDate ?? date);
  const [endDate, setEnd] = useState(entry?.endDate ?? date);
  const [portion, setPortion] = useState<Portion>(entry?.portion ?? "full");
  const [reachable, setReachable] = useState(entry?.reachable ?? false);
  const [note, setNote] = useState(entry?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-seed the form when switching between entries on the same day.
  useEffect(() => {
    setPersonId(entry?.gitlabUserId ?? initialPerson.gitlabUserId);
    setKind(entry?.kind ?? data.types[0]?.id ?? "leave");
    setChosen(startEmpty ? [] : [initialPerson.gitlabUserId]);
    setStart(entry?.startDate ?? date);
    setEnd(entry?.endDate ?? date);
    setPortion(entry?.portion ?? "full");
    setReachable(entry?.reachable ?? false);
    setNote(entry?.note ?? "");
    setError(null);
  }, [entry, date, initialPerson, data.types, startEmpty]);

  const editable = data.people.filter(
    (p) => data.me.lead || p.gitlabUserId === data.me.gitlabUserId,
  );
  const many = multi && !entry && editable.length > 1;
  const previewId = many ? (chosen[0] ?? personId) : personId;
  const person = data.people.find((p) => p.gitlabUserId === previewId) ?? initialPerson;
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
  const daysOff = holidayDates(
    // The same one in both lists counts once: a date's halves are taken together.
    outside && extra?.key === extraKey ? [...data.holidays, ...extra.holidays] : data.holidays,
  );
  const impact = previewImpact(person, others, { startDate, endDate, portion }, range, daysOff);
  const sameDay = data.timeOff.filter(
    (t) =>
      t.gitlabUserId === initialPerson.gitlabUserId && t.startDate <= date && t.endDate >= date,
  );

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { gitlabUserId: personId, kind, startDate, endDate, portion, reachable, note };
    const g = encodeURIComponent(group);
    if (entry) {
      try {
        await send("PUT", `/api/v1/availability/time-off/${entry.id}?group=${g}`, body);
        onClose(true);
      } catch (err) {
        setError((err as Error).message);
        setBusy(false);
      }
      return;
    }
    // One entry per person; those that fail are said by name, the rest are kept.
    const ids = many ? chosen : [personId];
    const failed: { who: number; message: string }[] = [];
    for (const who of ids) {
      try {
        await send("POST", `/api/v1/availability/time-off?group=${g}`, {
          ...body,
          gitlabUserId: who,
        });
      } catch (err) {
        failed.push({ who, message: (err as Error).message });
      }
    }
    if (!failed.length) {
      onClose(true);
      return;
    }
    const added = ids.length - failed.length;
    if (added) setAddedAny(true);
    // Added for some: only the others stay chosen, so trying again doesn't add anyone twice.
    if (added) setChosen(failed.map((f) => f.who));
    const name = (who: number) =>
      data.people.find((p) => p.gitlabUserId === who)?.name ?? String(who);
    setError(
      `${added ? `Added for ${added}. ` : ""}Not added: ${failed.map((f) => `${name(f.who)}: ${f.message}`).join("; ")}`,
    );
    setBusy(false);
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
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(addedAny)}>
      <DialogContent
        aria-describedby={undefined}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{entry ? "Change time off" : "Add time off"}</DialogTitle>
          </DialogHeader>

          {sameDay.length > 1 && (
            <div role="group" aria-label="Entries on this day" className="flex flex-wrap gap-2">
              {sameDay.map((t) => (
                <Button
                  key={t.id}
                  type="button"
                  variant={t.id === entry?.id ? "default" : "outline"}
                  aria-pressed={t.id === entry?.id}
                  onClick={() => onSwitch(t)}
                >
                  {timeOffType(data.types, t.kind).name}{" "}
                  {t.startDate === t.endDate ? "" : `(${t.startDate} – ${t.endDate})`}
                </Button>
              ))}
              <Button
                type="button"
                variant={entry ? "outline" : "default"}
                aria-pressed={!entry}
                onClick={() => onSwitch(null)}
              >
                New entry
              </Button>
            </div>
          )}

          {many ? (
            <fieldset className="flex flex-col">
              <legend className="mb-1 font-semibold">Who</legend>
              <ul className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
                {editable.map((p) => (
                  <li key={p.gitlabUserId} className="flex min-h-11 items-center gap-2">
                    <Checkbox
                      id={`${id}-who-${p.gitlabUserId}`}
                      checked={chosen.includes(p.gitlabUserId)}
                      onCheckedChange={(v) =>
                        setChosen((c) =>
                          v === true
                            ? [...c, p.gitlabUserId]
                            : c.filter((x) => x !== p.gitlabUserId),
                        )
                      }
                    />
                    <Label
                      htmlFor={`${id}-who-${p.gitlabUserId}`}
                      className="flex min-h-11 flex-1 cursor-pointer items-center font-normal"
                    >
                      {p.name}
                      {p.gitlabUserId === data.me.gitlabUserId ? " (me)" : ""}
                    </Label>
                  </li>
                ))}
              </ul>
            </fieldset>
          ) : (
            <Field label="Who">
              {(fid) => (
                <select
                  id={fid}
                  value={personId}
                  onChange={(e) => setPersonId(Number(e.target.value))}
                  disabled={editable.length < 2}
                  className={SELECT}
                >
                  {editable.map((p) => (
                    <option key={p.gitlabUserId} value={p.gitlabUserId}>
                      {p.name}
                      {p.gitlabUserId === data.me.gitlabUserId ? " (me)" : ""}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          )}

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 font-semibold">Type</legend>
            <RadioGroup
              value={kind}
              onValueChange={(v) => setKind(v as TimeOffKind)}
              className="grid grid-cols-2 gap-1.5"
            >
              {/* The team's types; an entry keeps a type removed meanwhile, shown last. */}
              {[
                ...data.types,
                ...(data.types.some((x) => x.id === kind) ? [] : [timeOffType(data.types, kind)]),
              ].map((x) => (
                <Label
                  key={x.id}
                  htmlFor={`${id}-${x.id}`}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2.5 font-normal",
                    // Picked: an outline outside the 1px border, so the grid never shifts.
                    "border",
                    kind === x.id
                      ? "border-primary bg-accent outline outline-primary"
                      : "border-input",
                  )}
                >
                  <RadioGroupItem id={`${id}-${x.id}`} value={x.id} />
                  <TypeSwatch type={x} />
                  {x.name}
                </Label>
              ))}
            </RadioGroup>
          </fieldset>

          <div className="grid grid-cols-2 gap-2">
            <Field label="From">
              {(fid) => (
                <Input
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
                <Input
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

          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 font-semibold">Each day</legend>
            <RadioGroup
              value={portion}
              onValueChange={(v) => setPortion(v as Portion)}
              className="flex flex-wrap gap-x-4"
            >
              {(["full", "am", "pm"] as const).map((p) => (
                <Label
                  key={p}
                  htmlFor={`${id}-p-${p}`}
                  className="flex min-h-11 cursor-pointer items-center gap-2 font-normal"
                >
                  <RadioGroupItem id={`${id}-p-${p}`} value={p} />
                  {p === "full" ? "All day" : p === "am" ? "Morning only" : "Afternoon only"}
                </Label>
              ))}
            </RadioGroup>
          </fieldset>

          <div className="flex min-h-11 items-center gap-2">
            <Checkbox
              id={`${id}-reach`}
              checked={reachable}
              onCheckedChange={(v) => setReachable(v === true)}
            />
            <Label htmlFor={`${id}-reach`} className="min-h-11 font-normal text-ink-2">
              Reachable (e.g. working from home), but not doing sprint work
            </Label>
          </div>

          <Field
            label={
              <>
                Note <span className="font-normal text-muted-foreground">(seen by the team)</span>
              </>
            }
          >
            {(fid) => (
              <Input
                id={fid}
                value={note}
                maxLength={500}
                placeholder="e.g. final paper"
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </Field>

          <p
            aria-live="polite"
            className="rounded-lg bg-secondary px-3 py-2.5 text-[13px] text-ink-2"
          >
            {impact
              ? `${many && chosen.length > 1 ? `For ${person.name}: ` : ""}${impactText(impact, range)}${checking ? " Checking dates outside these weeks…" : ""}`
              : "Choose a valid date range to see the effect on capacity."}
          </p>

          {error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}

          <DialogFooter className="gap-2">
            {entry && (
              <Button
                type="button"
                variant="outline"
                className="border-destructive text-destructive sm:mr-auto"
                onClick={() => void remove()}
                disabled={busy}
              >
                Remove
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => onClose(addedAny)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !impact || (many && chosen.length === 0)}>
              {busy
                ? "Saving…"
                : entry
                  ? "Save"
                  : many && chosen.length > 1
                    ? `Add for ${chosen.length} people`
                    : "Add"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function PatternDialog({
  group,
  person,
  today,
  onClose,
}: {
  group: string;
  person: TeamMember;
  today: string;
  onClose: (changed: boolean) => void;
}) {
  const id = useId();
  const [days, setDays] = useState<WorkingPattern>(patternNow(person, today).days);
  // From when (#315): a date, so earlier sprints keep the pattern they had, or from the start.
  // Someone's first pattern applies from the start anyway.
  const [when, setWhen] = useState<"date" | "start">("date");
  const [from, setFrom] = useState(today);
  // A date is needed to save "from a date".
  const missingDate = person.patternSet && when === "date" && !from;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await send(
        "PUT",
        `/api/v1/availability/patterns/${person.gitlabUserId}?group=${encodeURIComponent(group)}`,
        { days, from: person.patternSet && when === "date" ? from : null },
      );
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      <DialogContent aria-describedby={undefined} className="sm:max-w-lg">
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>Working days: {person.name}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {WEEKDAYS.map((name, i) => (
              <Field key={name} label={name}>
                {(fid) => (
                  <select
                    id={fid}
                    value={String(days[i])}
                    className={SELECT}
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
          <p aria-live="polite" className="text-sm text-ink-2">
            {patternSummary(days)}
          </p>
          {person.patternSet ? (
            <fieldset className="flex flex-col gap-1">
              <legend className="mb-1 text-sm font-semibold">Applies</legend>
              <RadioGroup
                value={when}
                onValueChange={(v) => setWhen(v as "date" | "start")}
                className="flex flex-col gap-1"
              >
                <div className="flex min-h-11 flex-wrap items-center gap-2">
                  {/* The radio's whole row height is its target (44px). */}
                  <Label
                    htmlFor={`${id}-date`}
                    className="flex min-h-11 cursor-pointer items-center gap-2 pr-1 font-normal"
                  >
                    <RadioGroupItem id={`${id}-date`} value="date" />
                    From
                  </Label>
                  <Input
                    type="date"
                    aria-label="First day it applies"
                    className="h-11 w-auto"
                    value={from}
                    disabled={when !== "date"}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                  <span className="text-sm text-muted-foreground">
                    {missingDate
                      ? "Choose the first day it applies."
                      : from < localToday()
                        ? "Days from this date change, past ones too; earlier days keep the pattern they had."
                        : "Earlier days, and past sprints, keep the pattern they had."}
                    {!missingDate &&
                      person.changes?.some((c) => c.from !== null && c.from > from) &&
                      " A change already set after this date is replaced."}
                  </span>
                </div>
                <Label
                  htmlFor={`${id}-start`}
                  className="flex min-h-11 cursor-pointer items-center gap-2 font-normal"
                >
                  <RadioGroupItem id={`${id}-start`} value="start" />
                  From the start: every day, past sprints too (to correct a mistake)
                </Label>
              </RadioGroup>
            </fieldset>
          ) : (
            <p className="text-sm text-muted-foreground">
              Their first pattern applies from the start. Later changes can start from a date.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onClose(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || missingDate}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
