import type { StandupFeed, StandupMark } from "@openrituals/shared";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { UpdateThread } from "./StandupThread.js";
import { entryContext, UpdateLink, useUpdateEntry } from "./StandupUpdate.js";
import { dayLabel, MARK, type RosterRow, rosterGroups, weekdayShort } from "./standupLayout.js";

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
    const on = () => setWho(read());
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
  amber: "bg-[#fff8e6] text-amber-ink",
  red: "bg-[#fdecea] text-destructive",
} as const;
const RAG_NAME = { green: "Green", amber: "Amber", red: "Red" } as const;

/** The record's marks as small squares (words for screen readers). */
const DOT: Record<StandupMark, string> = {
  posted: "bg-primary",
  missed: "border-[1.5px] border-[#8a94a3]",
  not_working: "bg-[repeating-linear-gradient(135deg,#c9ced6_0_3px,#f4f5f7_3px_6px)]",
  off: "bg-[repeating-linear-gradient(135deg,#c9ced6_0_3px,#f4f5f7_3px_6px)]",
  due: "border-[1.5px] border-dashed border-[#8a94a3]",
  upcoming: "bg-muted",
};

/** A person's tag in the roster: their due-dates level, or Late. */
function Tag({ row }: { row: RosterRow }) {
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
}: {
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
  const [who, pick] = usePicked();
  // To start: the first person asking for help, else the first who posted.
  const picked =
    all.find((r) => r.username === who) ?? groups.help[0] ?? groups.posted[0] ?? all[0] ?? null;
  const reading = useUpdateEntry(
    group,
    picked?.username ?? "",
    day,
    wide && Boolean(picked?.entry && !picked.entry.notWorking),
  );
  const col = feed.days.indexOf(day);
  const person = feed.people.find((p) => p.gitlabUserId === picked?.gitlabUserId);
  const isToday = day === feed.today;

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
                <Avatar id={r.gitlabUserId} name={r.name} size={36} />
                <span className="flex min-w-0 flex-col">
                  <strong className="text-[15px]">{r.name}</strong>
                  <span className="truncate text-[13px] text-ink-2">{r.summary}</span>
                </span>
                <span className="flex flex-col items-end gap-1">
                  <Tag row={r} />
                  {r.fresh && (
                    <span className="text-xs font-semibold text-primary">
                      New<span className="sr-only"> to you</span>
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
                {wide || !r.entry ? (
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
          {[
            groups.help.length && `${groups.help.length} asking for help`,
            groups.posted.length && `${groups.posted.length} posted`,
            groups.notPosted.length && `${groups.notPosted.length} not posted yet`,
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
            {section("help", "Asking for help", "text-amber-ink", groups.help)}
            {section("posted", "Posted", "text-ink-2", groups.posted)}
            {section("not", "Not posted yet", "text-destructive", groups.notPosted)}
          </ul>
          {groups.off.length > 0 && (
            // Off: one line, not a row each.
            <p className="px-2.5 py-2 text-sm text-muted-foreground">
              <span className="font-semibold">Off: </span>
              {groups.off.map((r) => `${r.name} (${r.summary.toLowerCase()})`).join(", ")}
            </p>
          )}
        </nav>
        {wide && (
          <div aria-live="polite" className="flex min-w-0 flex-[999_1_560px] flex-col gap-3">
            {!picked && <p className="text-muted-foreground">Nobody to show for this day.</p>}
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
