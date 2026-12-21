import type { StandupFeed, StandupMark } from "@openrituals/shared";
import { OctagonAlert } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { pageOf } from "./nav.js";
import { UpdateThread } from "./StandupThread.js";
import { entryContext, UpdateLink, useUpdateEntry } from "./StandupUpdate.js";
import {
  dayLabel,
  MARK,
  NOT_A_STANDUP_DAY,
  offByReason,
  type RosterRow,
  rosterGroups,
  weekdayShort,
} from "./standupLayout.js";

/** Wide enough for the roster and the reading pane side by side; narrower, the roster alone. */
const WIDE = "(min-width: 900px)";

function useWide(): boolean {
  const [wide, setWide] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.(WIDE).matches !== false,
  );
  useEffect(() => {
    const m = window.matchMedia?.(WIDE);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

/** Who's picked, kept in the address (`?who=`), so the view can be shared (#199). */
function usePicked(): [string | null, (username: string) => void] {
  const read = () => new URLSearchParams(window.location.search).get("who");
  const [who, setWho] = useState<string | null>(read);
  useEffect(() => {
    // Only on Today or Standup: elsewhere (an update's page, say) there's no ?who= to follow.
    const on = () => {
      const page = pageOf(window.location.pathname, window.location.search);
      if (page === "today" || page === "standup") setWho(read());
    };
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  const pick = (username: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("who", username);
    window.history.replaceState(window.history.state, "", url);
    setWho(username);
  };
  return [who, pick];
}

const RAG_TONE = {
  green: "bg-ok-soft text-ok-ink",
  amber: "bg-amber-faint text-amber-ink",
  red: "bg-danger-soft text-destructive",
} as const;
const RAG_NAME = { green: "Green", amber: "Amber", red: "Red" } as const;

/** The record's marks as small squares (words for screen readers). */
const DOT: Record<StandupMark, string> = {
  posted: "bg-primary",
  missed: "border-[1.5px] border-line-stronger",
  not_working:
    "bg-[repeating-linear-gradient(135deg,var(--hatch-mark)_0_3px,var(--hatch-b)_3px_6px)]",
  off: "bg-[repeating-linear-gradient(135deg,var(--hatch-mark)_0_3px,var(--hatch-b)_3px_6px)]",
  due: "border-[1.5px] border-dashed border-line-stronger",
  upcoming: "bg-muted",
};

/** A person's tag in the roster: their due-dates level, or Late. */
function Tag({ row }: { row: RosterRow }) {
  // Blocked (#564): its own tag, beside the level when there's one.
  if (row.blocked) {
    return (
      <span className="flex flex-col items-end gap-1">
        <span className="inline-flex items-center gap-1 rounded-full bg-destructive px-2 py-0.5 text-xs font-bold text-background">
          <OctagonAlert className="size-3.5" aria-hidden="true" />
          Blocked
        </span>
        {/* Its level, or Posted late (#564 review); nothing when there's neither. */}
        <Level row={row} />
      </span>
    );
  }
  return <Level row={row} />;
}

function Level({ row }: { row: RosterRow }) {
  if (row.entry?.rag) {
    return (
      <span
        className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", RAG_TONE[row.entry.rag])}
      >
        {RAG_NAME[row.entry.rag]}
        {row.late === "posted_late" ? " · late" : ""}
      </span>
    );
  }
  if (row.late === "late") {
    return (
      <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", RAG_TONE.red)}>
        Late
      </span>
    );
  }
  if (row.entry && row.late === "posted_late") {
    return (
      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-ink-2">
        Posted late
      </span>
    );
  }
  return null;
}

/**
 * Team today as a roster and a reading pane (#199): the team grouped by what's needed, and the
 * picked person's update with its whole conversation beside it. On a phone, the roster alone,
 * each person opening their update's page.
 */
export function TeamRoster({
  feed,
  day,
  group,
  onChanged,
  offReasonFor,
  header,
  active,
}: {
  /** Whether the page is shown: hidden, the pane loads nothing (and records nothing). */
  active: boolean;
  feed: StandupFeed;
  day: string;
  group: string;
  onChanged: () => void;
  /** Why someone is off that day (time off, a holiday, not a working day), if known. */
  offReasonFor: (gitlabUserId: number) => string | null;
  /** Above the roster: the leads' note on asks nobody is helping with. */
  header?: ReactNode;
}) {
  const id = useId();
  const wide = useWide();
  const groups = rosterGroups(feed, day, offReasonFor);
  const all = [...groups.help, ...groups.posted, ...groups.notPosted];
  // Everyone off (a weekend, a holiday): said so, not as a count (#257).
  const isToday = day === feed.today;
  const nobody = all.length === 0 && groups.off.length > 0;
  // Everyone off only because it isn't one of their standup days (#317): they may be working.
  const noStandups = nobody && groups.off.every((r) => r.summary === NOT_A_STANDUP_DAY);
  const nobodyText = noStandups
    ? `No standups ${isToday ? "today" : "that day"}`
    : `Nobody's working ${isToday ? "today" : "that day"}`;
  const [who, pick] = usePicked();
  // To start: the first person asking for help, else the first who posted.
  const picked =
    all.find((r) => r.username === who) ?? groups.help[0] ?? groups.posted[0] ?? all[0] ?? null;
  // Shown only while the page is; counted as opened only when someone was picked (a click or
  // a shared ?who=), not for the one shown to start. Once recorded, the roster reloads.
  const explicit = Boolean(who && picked?.username === who);
  const reading = useUpdateEntry(
    group,
    picked?.username ?? "",
    day,
    active && wide && Boolean(picked?.entry && !picked.entry.notWorking),
    { record: explicit, onRead: onChanged },
  );
  const col = feed.days.indexOf(day);
  const person = feed.people.find((p) => p.gitlabUserId === picked?.gitlabUserId);

  const section = (key: string, title: string, tone: string, rows: RosterRow[]) =>
    rows.length > 0 && (
      <li key={key} className="flex flex-col gap-1">
        <h4
          id={`${id}-${key}`}
          className={cn("px-2.5 pt-2 text-xs font-bold tracking-wider uppercase", tone)}
        >
          {title}
        </h4>
        <ul aria-labelledby={`${id}-${key}`} className="flex flex-col gap-0.5">
          {rows.map((r) => {
            const current = wide && picked?.gitlabUserId === r.gitlabUserId;
            const body = (
              <>
                <Avatar name={r.name} url={r.avatarUrl} size={36} />
                <span className="flex min-w-0 flex-col">
                  <strong className="text-[15px]">{r.name}</strong>
                  <span className="truncate text-[13px] text-ink-2">{r.summary}</span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  <Tag row={r} />
                  {r.fresh && (
                    <span className="text-xs font-semibold text-primary">
                      {r.fresh === "edited" ? "Edited" : "New"}
                      <span className="sr-only"> to you</span>
                    </span>
                  )}
                </span>
              </>
            );
            const cls = cn(
              "grid min-h-11 grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2.5 py-2 text-foreground no-underline hover:bg-muted",
              current && "bg-accent hover:bg-accent",
            );
            return (
              <li key={r.gitlabUserId}>
                {!wide && !r.entry ? (
                  // On a phone, nothing to open for someone who hasn't posted.
                  <div className={cls}>{body}</div>
                ) : wide ? (
                  <a
                    href={`?${new URLSearchParams({ group, who: r.username })}`}
                    aria-current={current ? "true" : undefined}
                    className={cls}
                    onClick={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
                        return;
                      }
                      e.preventDefault();
                      pick(r.username);
                    }}
                  >
                    {body}
                  </a>
                ) : (
                  // On a phone, their update's own page.
                  <UpdateLink group={group} username={r.username} date={day} className={cls}>
                    {body}
                  </UpdateLink>
                )}
              </li>
            );
          })}
        </ul>
      </li>
    );

  return (
    <section aria-labelledby={`${id}-h`} className="flex w-full min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 id={`${id}-h`} className="text-lg font-bold">
          Team {isToday ? "today" : `on ${dayLabel(day)}`}
        </h3>
        <p className="text-sm text-muted-foreground">
          {nobody
            ? nobodyText
            : [
                groups.help.length && `${groups.help.length} blocked or asking for help`,
                groups.posted.length && `${groups.posted.length} posted`,
                groups.notPosted.length &&
                  `${groups.notPosted.length} not posted${isToday ? " yet" : ""}`,
                groups.off.length && `${groups.off.length} off`,
              ]
                .filter(Boolean)
                .join(" · ")}
        </p>
      </div>
      {header}
      <div className="flex flex-wrap items-start gap-4">
        <nav
          aria-label="The team"
          className="flex min-w-0 flex-[1_1_300px] flex-col gap-1 rounded-xl border border-border bg-card p-2 md:max-w-[380px]"
        >
          <ul className="flex flex-col gap-1">
            {section("help", "Blocked or asking for help", "text-destructive", groups.help)}
            {section("posted", "Posted", "text-ink-2", groups.posted)}
            {section(
              "not",
              isToday ? "Not posted yet" : "Not posted",
              "text-destructive",
              groups.notPosted,
            )}
          </ul>
          {groups.off.length > 0 && (
            // Off (#257): grouped by why, each reason once; nothing to open, so not links.
            <section
              aria-labelledby={`${id}-off`}
              className="flex flex-col gap-1.5 px-2.5 pt-2 pb-1"
            >
              <h4
                id={`${id}-off`}
                className="text-xs font-bold tracking-wider text-muted-foreground uppercase"
              >
                Off
              </h4>
              <ul aria-labelledby={`${id}-off`} className="flex flex-col gap-2">
                {offByReason(groups.off).map((g) => (
                  <li key={g.reason ?? ""} className="flex flex-col gap-1">
                    {/* No reason known (another day): the heading says enough. */}
                    {g.reason && <span className="text-[13px] text-ink-2">{g.reason}</span>}
                    <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
                      {g.rows.map((r) => (
                        <li
                          key={r.gitlabUserId}
                          className="inline-flex items-center gap-1.5 text-sm"
                        >
                          <Avatar name={r.name} url={r.avatarUrl} size={22} />
                          <span>
                            {r.name}
                            {r.gitlabUserId === feed.me.gitlabUserId && (
                              <span className="text-muted-foreground"> (you)</span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </nav>
        {wide && (
          <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-3">
            {/* A short announcement, not the whole thread, when the pick changes. */}
            <p aria-live="polite" className="sr-only">
              {picked ? `Showing ${picked.name}` : ""}
            </p>
            {!picked && (
              <p className="text-muted-foreground">
                {nobody
                  ? `${nobodyText}, so there are no updates to read.`
                  : "Nobody to show for this day."}
              </p>
            )}
            {picked && person && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h4 className="text-base font-bold">{picked.name}</h4>
                {/* Their record: the last few working days, words for screen readers. */}
                <span className="flex items-end gap-1.5 text-xs text-muted-foreground">
                  {person.marks.map((m, i) => (
                    <span
                      key={feed.days[i]}
                      title={`${dayLabel(feed.days[i] ?? "")}: ${MARK[m].label}`}
                      className="flex flex-col items-center gap-0.5"
                    >
                      <span
                        className={cn(
                          "size-3 rounded",
                          DOT[m],
                          i === col && "ring-2 ring-primary/40",
                        )}
                      />
                      <span aria-hidden="true" className="text-[10px] leading-none">
                        {weekdayShort(feed.days[i] ?? "")}
                      </span>
                      <span className="sr-only">
                        {dayLabel(feed.days[i] ?? "")}: {MARK[m].label}
                      </span>
                    </span>
                  ))}
                </span>
                {picked.entry && !picked.entry.notWorking && (
                  <UpdateLink
                    group={group}
                    username={picked.username}
                    date={day}
                    className="ml-auto inline-flex min-h-11 items-center text-sm text-primary underline"
                  >
                    Open the update's page
                  </UpdateLink>
                )}
              </div>
            )}
            {picked && person && (
              // What the squares mean, and Late against the deadline (#182, #183).
              <p className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <span className={cn("size-3 rounded-sm", DOT.posted)} />
                  Posted
                </span>
                <span className="flex items-center gap-1">
                  <span className={cn("size-3 rounded-sm", DOT.missed)} />
                  Missed
                </span>
                <span className="flex items-center gap-1">
                  <span className={cn("size-3 rounded-sm", DOT.off)} />
                  No update expected
                </span>
                <span className="flex items-center gap-1">
                  <span className={cn("size-3 rounded-sm", DOT.due)} />
                  Not posted yet
                </span>
                {feed.conversation.deadline && (
                  <span>Late: not posted by {feed.conversation.deadline}, the team's deadline</span>
                )}
              </p>
            )}
            {picked && !picked.entry && (
              <p className="rounded-xl border border-border bg-card p-5 text-muted-foreground">
                {picked.name} hasn't posted
                {isToday ? " yet" : ""}
                {picked.late === "late" && feed.conversation.deadline
                  ? ` (due by ${feed.conversation.deadline})`
                  : ""}
                . {picked.summary}.
              </p>
            )}
            {picked?.entry?.notWorking && (
              <p className="rounded-xl border border-border bg-card p-5 text-muted-foreground">
                {picked.name} isn't working {isToday ? "today" : "that day"}.
              </p>
            )}
            {picked?.entry && !picked.entry.notWorking && reading.error && (
              <p role="alert" className="text-warn-ink">
                {reading.error}
              </p>
            )}
            {picked?.entry && !picked.entry.notWorking && !reading.data && !reading.error && (
              <p className="text-muted-foreground">Loading {picked.name}'s update…</p>
            )}
            {reading.data?.entry && !reading.data.entry.notWorking && (
              <UpdateThread
                // Each person's thread starts at its latest replies (#207).
                key={`${reading.data.person.gitlabUserId}:${reading.data.entry.date}`}
                data={reading.data}
                entry={reading.data.entry}
                group={group}
                ctx={entryContext(reading.data)}
                onChanged={() => {
                  reading.load();
                  onChanged();
                }}
              />
            )}
          </div>
        )}
      </div>
    </section>
  );
}
