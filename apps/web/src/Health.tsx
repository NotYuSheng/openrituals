import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  addDays,
  type DueDateMeans,
  daysBetween,
  type HealthPerson,
  type HealthResponse,
  HealthResponseSchema,
  type HealthTicket,
  type HolidayDates,
  holidayDates,
  MAX_RANGE_DAYS,
  type Milestone,
  MilestonesResponseSchema,
  type RagLevel,
  RagReportedSchema,
  type RagRule,
  type StandupFeed,
  StandupFeedSchema,
  type TimeOffType,
  timeOffType,
  toDays,
} from "@openrituals/shared";
import { Check, Copy, Settings } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { useAssist } from "./Assist.js";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import { copyText } from "./copy.js";
import { GuideLink } from "./GuideLink.js";
import { HealthAdvice } from "./HealthAdvice.js";
import {
  dayStrip,
  days,
  healthSummary,
  LEVEL_LABEL,
  listedPerson,
  type StripDay,
} from "./healthLayout.js";
import { SETTINGS_CHANGED } from "./nav.js";
import { localToday } from "./Roadmap.js";
import { SettingsLink } from "./SettingsFields.js";
import { StandupHistoryCard } from "./StandupHistory.js";
import { oldestOpenSprint } from "./standupLayout.js";
import { useCatchUp } from "./sync.js";
import { longDay } from "./Today.js";
import { useFresh } from "./useFresh.js";

/**
 * Sprint → Health (#21, rebuilt on the kit in #78): what people report next to what their
 * tickets say, capacity, the days left, and what needs attention. As in the Health draft.
 */

type Load<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; value: T }
  | { kind: "error"; message: string };

const fmt = (d: number) => String(Math.round(d * 10) / 10);

/** Each level with a mark that differs in shape too, so colour isn't the only cue. */
const LEVEL: Record<RagLevel, { ink: string; box: string; mark: React.ReactNode }> = {
  green: {
    ink: "text-ok",
    box: "border border-border",
    mark: <span aria-hidden="true" className="size-3.5 rounded-full bg-ok-mark" />,
  },
  amber: {
    ink: "text-amber-text",
    box: "border-2 border-amber bg-amber-faint",
    mark: (
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3 22 20H2z" fill="var(--amber)" />
      </svg>
    ),
  },
  red: {
    ink: "text-destructive",
    box: "border-2 border-destructive bg-danger-soft",
    mark: <span aria-hidden="true" className="size-3.5 rotate-45 bg-destructive" />,
  },
};

/** Working days (Monday to Friday, less public holidays) from `from` to `to`, both included. */
const weekdays = (from: string, to: string, holidays: HolidayDates) => {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (dow !== 0 && dow !== 6 && !holidays.has(d)) n += holidays.half?.(d) ? 0.5 : 1;
  }
  return n;
};

/** "As of Sun 29 Nov · 6 working days left · sprint ends Mon 7 Dec". */
export function asOfText(
  h: Pick<HealthResponse, "today" | "range">,
  holidays: HolidayDates = new Set<string>(),
): string {
  const parts = [`As of ${longDay(h.today)}`];
  if (h.range && h.today <= h.range.to) {
    const from = h.today > h.range.from ? h.today : h.range.from;
    const left = weekdays(from, h.range.to, holidays);
    parts.push(`${left} working day${left === 1 ? "" : "s"} left`);
  }
  if (h.range) parts.push(`sprint ends ${longDay(h.range.to)}`);
  return parts.join(" · ");
}

/** A ticket's problem as a short tag, from its worst reason. */
const TAG: Record<RagRule, { text: string; tone: string }> = {
  blocked: { text: "Blocked", tone: "bg-warn-soft text-warn-ink" },
  unfit: { text: "Won't fit", tone: "bg-warn-soft text-warn-ink" },
  overdue: { text: "Overdue", tone: "bg-warn-soft text-warn-ink" },
  waiting: { text: "Follow up", tone: "bg-amber-soft text-amber-ink" },
  unestimated: { text: "No estimate", tone: "bg-accent text-accent-foreground" },
  status_conflict: { text: "Two statuses", tone: "bg-accent text-accent-foreground" },
  overloaded: { text: "Overloaded", tone: "bg-muted text-ink-2" },
};
/** Worst first; every rule in TAG is listed (checked by the type below). */
const ORDER = [
  "blocked",
  "unfit",
  "overdue",
  "waiting",
  "unestimated",
  "status_conflict",
  "overloaded",
] as const satisfies readonly RagRule[];
const AT_RISK = { text: "At risk", tone: "bg-muted text-ink-2" };
export const problemTag = (t: Pick<HealthTicket, "reasons">) => {
  const rule = ORDER.find((r) => t.reasons.some((x) => x.rule === r));
  return rule ? TAG[rule] : AT_RISK;
};

/** What a remaining day holds for someone: work, time off (and which), a holiday, or off. */
export function dayWhat(
  d: StripDay,
  timeOff: AvailabilityResponse["timeOff"],
  gitlabUserId: number,
  types: readonly TimeOffType[],
): string {
  if (d.holiday) return "Off for everyone";
  if (d.usualOff) return "Not working";
  // Every kind on the day, e.g. a morning exam and an afternoon off: "Exam + Leave".
  const kinds = [
    ...new Set(
      timeOff
        .filter(
          (x) => x.gitlabUserId === gitlabUserId && x.startDate <= d.date && x.endDate >= d.date,
        )
        .map((x) => timeOffType(types, x.kind).name),
    ),
  ];
  if (kinds.length && d.halfHoliday) return `${kinds.join(" + ")} + Off for everyone (half)`;
  if (kinds.length) return d.available > 0 ? `${kinds.join(" + ")} (half)` : kinds.join(" + ");
  if (d.halfHoliday && d.available > 0) return "Off for everyone (half)";
  return d.available === 1 ? "Work" : d.available > 0 ? "Half day" : "Off";
}

export function HealthPage({
  group,
  myId,
  active,
}: {
  group: string;
  myId: number;
  /** Whether it's the page shown: pages stay mounted, and a hidden one reads nothing. */
  active: boolean;
}) {
  const [milestones, setMilestones] = useState<Load<Milestone[]>>({ kind: "idle" });
  const [milestone, setMilestone] = useState("");
  const [health, setHealth] = useState<Load<HealthResponse>>({ kind: "idle" });
  // Keyed by the health it belongs to, so the days are never drawn from another sprint's.
  const [availability, setAvailability] = useState<{
    key: string;
    data: AvailabilityResponse | null;
  } | null>(null);
  const [feed, setFeed] = useState<StandupFeed | null>(null);
  const [reporting, setReporting] = useState<HealthPerson | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  // Assistance (#384): whether the team asks the model what to do for someone amber or red.
  const assist = useAssist(group);

  // Leads can change the team's thresholds and status labels; the standup feed gives each
  // person's last standup.
  useEffect(() => {
    if (!group) return;
    let live = true;
    setCanEdit(false);
    setFeed(null);
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) =>
      Boolean((v as { editable?: unknown }).editable),
    )
      .then((e) => live && setCanEdit(e))
      .catch(() => undefined);
    fetchParsed(`/api/v1/standups?${new URLSearchParams({ group, today: localToday() })}`, (v) =>
      StandupFeedSchema.parse(v),
    )
      .then((v) => live && setFeed(v))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [group]);
  const seq = useRef(0);
  /** The sprint whose health is being read from GitLab now, if one is. */
  const freshHealth = useRef<string | null>(null);
  // A first read that failed is tried again at a catch-up (#486 review).
  const [retry, setRetry] = useState(0);
  const groupNow = useRef(group);
  groupNow.current = group;

  useEffect(() => {
    void retry;
    if (!group) return;
    let live = true;
    // Anything still loading belongs to the previous group.
    seq.current++;
    setMilestones({ kind: "loading" });
    setMilestone("");
    setHealth({ kind: "idle" });
    setAvailability(null);
    fetchParsed(`/api/v1/milestones?group=${encodeURIComponent(group)}`, (v) =>
      MilestonesResponseSchema.parse(v),
    )
      .then((v) => {
        if (!live) return;
        setMilestones({ kind: "ok", value: v.milestones });
        // The oldest recent sprint not closed yet, else the one a page opens on (#446).
        const first = oldestOpenSprint(v.milestones, localToday());
        setMilestone(first?.id ?? "");
      })
      .catch((err: Error) => live && setMilestones({ kind: "error", message: err.message }));
    return () => {
      live = false;
    };
  }, [group, retry]);

  // Quiet (#486): a catch-up, which keeps the last copy if it can't read.
  const load = useCallback(
    async (quiet = false, fresh = false): Promise<string | null> => {
      if (!group || !milestone) return null;
      let at: string | null = null;
      // While GitLab is being read, so does anything after it: it mustn't win with the kept copy.
      const refresh = fresh || freshHealth.current === milestone;
      if (refresh) freshHealth.current = milestone;
      const n = ++seq.current;
      const today = localToday();
      const key = `${group}\n${milestone}`;
      setHealth((h) =>
        h.kind === "ok" && h.value.milestone.id === milestone ? h : { kind: "loading" },
      );
      const q = new URLSearchParams({
        group,
        milestone,
        today,
        ...(refresh && { refresh: "true" }),
      });
      await fetchParsed(`/api/v1/health?${q}`, (v) => HealthResponseSchema.parse(v), {
        live: quiet,
      })
        .then(async (value) => {
          if (n !== seq.current) return;
          freshHealth.current = null;
          at = value.sync.syncedAt;
          setHealth({ kind: "ok", value });
          // The remaining days need each day's availability, from today to the due date.
          const from = value.range && (today > value.range.from ? today : value.range.from);
          if (value.range && from && from <= value.range.to) {
            const a = await fetchParsed(
              `/api/v1/availability?${new URLSearchParams({ group, from, to: value.range.to })}`,
              (v) => AvailabilityResponseSchema.parse(v),
            ).catch(() => null);
            if (n === seq.current && (a || !quiet)) setAvailability({ key, data: a });
          } else if (n === seq.current) {
            setAvailability({ key, data: null });
          }
        })
        .catch((err: Error) => {
          if (n !== seq.current) return;
          freshHealth.current = null;
          if (!quiet) setHealth({ kind: "error", message: err.message });
        });
      return at;
    },
    [group, milestone],
  );
  useEffect(() => void load(), [load]);
  // Catching up with GitLab (#486): the sprints (a closed one shows as closed) and the
  // sprint's health, the sprint chosen kept.
  const catchUp = async (refresh: boolean): Promise<string | null> => {
    if (!group) return null;
    if (milestones.kind === "error") {
      setRetry((n) => n + 1);
      return null;
    }
    // Still reading: nothing to catch up on yet (#486 review).
    if (milestones.kind !== "ok" || health.kind === "loading") return null;
    const asked = group;
    const q = new URLSearchParams({ group, ...(refresh && { refresh: "true" }) });
    fetchParsed(`/api/v1/milestones?${q}`, (v) => MilestonesResponseSchema.parse(v), { live: true })
      // Only for the team still shown (#486 review).
      .then((v) => groupNow.current === asked && setMilestones({ kind: "ok", value: v.milestones }))
      .catch(() => undefined); // the last list stays
    return load(true, refresh);
  };
  useCatchUp(() => void catchUp(false));
  // As GitLab has it now (#582), once the kept copy shows and on coming back.
  const showing = health.kind === "ok" && health.value.milestone.id === milestone;
  useFresh(active && showing ? `${group}\n${milestone}` : null, () => catchUp(true));
  // Rules changed in Settings (#258): shown with the new ones when you come back.
  useEffect(() => {
    const again = () => void load();
    window.addEventListener(SETTINGS_CHANGED, again);
    return () => window.removeEventListener(SETTINGS_CHANGED, again);
  }, [load]);

  const h = health.kind === "ok" ? health.value : null;

  return (
    <section aria-labelledby="health-h" className="flex flex-col gap-5 py-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="health-h" className="text-2xl font-bold">
            {h ? `${h.milestone.title} health` : "Health"}
          </h2>
          <GuideLink ritual="health" />
          {h && (
            <span className="text-ink-2">
              {asOfText(
                h,
                holidayDates(
                  availability?.key === `${group}\n${h.milestone.id}`
                    ? (availability.data?.holidays ?? [])
                    : [],
                ),
              )}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2 sm:ml-auto">
          {milestones.kind === "ok" && milestones.value.length > 0 && (
            <div className="flex flex-col gap-1">
              <Label htmlFor="health-milestone" className="text-muted-foreground">
                Milestone
              </Label>
              <select
                id="health-milestone"
                value={milestone}
                onChange={(e) => setMilestone(e.target.value)}
                className="h-11 rounded-md border border-input bg-card px-3"
              >
                {milestones.value.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                    {m.state === "closed" ? " (closed)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
          {h && <CopySummary key={h.milestone.id} health={h} />}
        </div>
      </div>

      {!group && <p>Choose a team with the team switcher.</p>}
      {milestones.kind === "loading" && <p>Loading milestones…</p>}
      {milestones.kind === "error" && (
        <p role="alert" className="text-warn-ink">
          {milestones.message}
        </p>
      )}
      {milestones.kind === "ok" && milestones.value.length === 0 && (
        <p>This group has no milestones yet.</p>
      )}
      {health.kind === "loading" && <p>Checking the sprint…</p>}
      {health.kind === "error" && (
        <p role="alert" className="text-warn-ink">
          {health.message}
        </p>
      )}

      {h && (
        <>
          <TeamLine health={h} />
          <People
            health={h}
            availability={
              availability?.key === `${group}\n${h.milestone.id}` ? availability.data : null
            }
            feed={feed}
            myId={myId}
            onReport={setReporting}
            // What to do for someone amber or red (#384): leads, and each person for themselves.
            advice={
              assist?.available && assist.health
                ? { group, lead: canEdit, model: assist.model }
                : null
            }
          />
          <NeedsAttention health={h} />
          <StandupHistoryCard
            group={group}
            milestone={h.milestone.id}
            dated={Boolean(
              h.milestone.startDate &&
                h.milestone.dueDate &&
                h.milestone.dueDate >= h.milestone.startDate &&
                daysBetween(h.milestone.startDate, h.milestone.dueDate) < MAX_RANGE_DAYS,
            )}
          />
          <Rules health={h} group={canEdit ? group : null} />
        </>
      )}
      {reporting && h && (
        <ReportDialog
          group={group}
          milestone={h.milestone.id}
          person={reporting}
          onClose={(saved) => {
            setReporting(null);
            if (saved) void load();
          }}
        />
      )}
    </section>
  );
}

function CopySummary({ health }: { health: HealthResponse }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    // Over plain HTTP too (#527 review).
    setState((await copyText(healthSummary(health))) ? "copied" : "failed");
  };
  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant="outline" onClick={copy}>
        {state === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {state === "copied" ? "Copied" : "Copy summary for standup thread"}
      </Button>
      <span aria-live="polite" className="text-xs text-muted-foreground">
        {state === "failed"
          ? "Couldn't copy; your browser blocked the clipboard."
          : state === "copied"
            ? "Summary copied. Paste it into your standup thread."
            : ""}
      </span>
    </div>
  );
}

/** The team's level in one line, with its reasons. */
function TeamLine({ health }: { health: HealthResponse }) {
  const l = health.team.level;
  return (
    <p className="flex flex-wrap items-center gap-2 text-ink-2">
      <span className="font-semibold text-foreground">The team's tickets say</span>
      <span className={cn("inline-flex items-center gap-1.5 font-bold", LEVEL[l].ink)}>
        {LEVEL[l].mark}
        {LEVEL_LABEL[l]}
      </span>
      <span>
        {health.team.reasons.length
          ? health.team.reasons.map((r) => r.message).join("; ")
          : health.settings.planning.dueDateMeans === "finished"
            ? "Nothing flagged, and the work fits the days left."
            : "Nothing past due, and the work fits the days left."}
      </span>
      {health.truncated && (
        <span className="text-muted-foreground">
          (This milestone has more tickets than OpenRituals reads.)
        </span>
      )}
    </p>
  );
}

/** The date someone last posted a standup, from the record's days. */
function lastStandup(feed: StandupFeed | null, gitlabUserId: number | null): string {
  if (!feed || gitlabUserId === null) return "";
  const mine = feed.entries
    .filter((e) => e.gitlabUserId === gitlabUserId && !e.notWorking)
    .map((e) => e.date)
    .sort();
  const last = mine.at(-1);
  return last ? `last standup ${longDay(last).replace(/^\w+ /, "")}` : "no standup this week";
}

function People({
  health,
  availability,
  feed,
  myId,
  onReport,
  advice,
}: {
  health: HealthResponse;
  availability: AvailabilityResponse | null;
  feed: StandupFeed | null;
  myId: number;
  onReport: (p: HealthPerson) => void;
  /** The assistant's suggestions (#384), when the team has them on. */
  advice: { group: string; lead: boolean; model: string | null } | null;
}) {
  const people = health.people.filter((p) => p.inGroup && listedPerson(p, myId));
  // One scale for every bar, so lengths compare across people.
  const scale = Math.max(
    1,
    ...people.map((p) => Math.max(toDays(p.estimate), p.availableDays ?? 0, p.daysLeft ?? 0)),
  );
  const from =
    health.range && (health.today > health.range.from ? health.today : health.range.from);
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,420px),1fr))] gap-4">
      {people.map((p) => {
        const strip: StripDay[] =
          availability && health.range && from && p.gitlabUserId !== null
            ? dayStrip(availability, p.gitlabUserId, from, health.range.to)
            : [];
        // Their working days, holidays and time off; days they never work are left out.
        const working = strip.filter((d) => !(d.usualOff && !d.holiday));
        const mismatch = p.reported && p.reported.level !== p.level;
        return (
          <section
            key={p.username}
            aria-label={p.name}
            className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
          >
            <div className="flex items-center gap-3">
              <Avatar name={p.name} url={p.avatarUrl} size={40} />
              <div className="flex flex-col">
                <h3 className="text-[17px] font-bold">{p.name}</h3>
                <span className="text-muted-foreground">
                  @{p.username}
                  {feed && lastStandup(feed, p.gitlabUserId)
                    ? ` · ${lastStandup(feed, p.gitlabUserId)}`
                    : ""}
                </span>
              </div>
              {p.gitlabUserId === myId && (
                <Button
                  type="button"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => onReport(p)}
                >
                  {p.reported ? "Change my report" : "Report my status"}
                </Button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="flex flex-col gap-1.5 rounded-[10px] border border-border p-3">
                <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  They reported
                </span>
                {p.reported ? (
                  <span
                    className={cn(
                      "flex items-center gap-2 text-lg font-bold",
                      LEVEL[p.reported.level].ink,
                    )}
                  >
                    {LEVEL[p.reported.level].mark}
                    {LEVEL_LABEL[p.reported.level]}
                  </span>
                ) : (
                  <span className="text-lg font-bold text-muted-foreground">Not reported</span>
                )}
                <span className="text-xs text-muted-foreground">
                  {p.reported?.note ? `“${p.reported.note}”` : "This sprint"}
                </span>
              </div>
              <div
                className={cn(
                  "flex flex-col gap-1.5 rounded-[10px] p-3",
                  p.level === "green" ? "border border-border" : LEVEL[p.level].box,
                )}
              >
                <span className="text-xs font-semibold tracking-wide text-ink-2 uppercase">
                  The tickets say
                </span>
                <span
                  className={cn("flex items-center gap-2 text-lg font-bold", LEVEL[p.level].ink)}
                >
                  {LEVEL[p.level].mark}
                  {LEVEL_LABEL[p.level]}
                </span>
                <span className="text-xs text-ink-2">
                  {mismatch
                    ? "Mismatch: worth a check-in"
                    : p.reported
                      ? "Matches the report"
                      : "From dates and capacity"}
                </span>
              </div>
            </div>

            {p.reasons.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <span className="font-semibold">Why {LEVEL_LABEL[p.level].toLowerCase()}</span>
                <ul className="flex list-disc flex-col gap-1 pl-[18px] text-ink-2">
                  {p.reasons.map((r) => (
                    <li key={r.rule}>{r.message}</li>
                  ))}
                </ul>
              </div>
            )}

            {advice && p.level !== "green" && (advice.lead || p.gitlabUserId === myId) && (
              <HealthAdvice
                group={advice.group}
                milestone={health.milestone.id}
                today={health.today}
                username={p.username}
                name={p.name}
                model={advice.model}
              />
            )}

            {p.availableDays !== null && (
              <div className="flex flex-col gap-2">
                <span className="font-semibold">Capacity (working days)</span>
                <div className="grid grid-cols-[130px_1fr_52px] items-center gap-x-2.5 gap-y-1.5 text-[13px]">
                  <Bar
                    label="Estimated work"
                    days={toDays(p.estimate)}
                    scale={scale}
                    colour="bg-bar-muted"
                  />
                  {p.daysLeft !== null && (
                    // What the overload rule weighs: work left against the days left.
                    <Bar
                      label="Work left"
                      days={toDays(p.remaining)}
                      scale={scale}
                      colour={toDays(p.remaining) > p.daysLeft ? "bg-warn" : "bg-bar-strong"}
                      over={toDays(p.remaining) > p.daysLeft}
                    />
                  )}
                  <Bar
                    label="Available (sprint)"
                    days={p.availableDays}
                    scale={scale}
                    colour="bg-primary"
                  />
                  {p.daysLeft !== null && (
                    <Bar
                      label="Left from today"
                      days={p.daysLeft}
                      scale={scale}
                      colour="bg-accent-foreground"
                    />
                  )}
                </div>
              </div>
            )}

            {working.length > 0 && availability && p.gitlabUserId !== null && (
              <div className="flex flex-col gap-2">
                {/* Every day left, holidays and time off included but not counted (#432). */}
                <span className="font-semibold">Rest of the sprint</span>
                {/* Only for someone whose days the team counts (#313), as the bars above. */}
                {p.daysLeft !== null && (
                  <span className="-mt-1 text-xs text-ink-2">
                    {days(working.reduce((t, d) => t + d.available, 0))} left to work; hatched days
                    (holidays, time off) aren't counted, half days count as half.
                  </span>
                )}
                <ul className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1.5">
                  {working.map((d) => {
                    const last = d.date === health.range?.to;
                    const day = dayWhat(
                      d,
                      availability.timeOff,
                      p.gitlabUserId as number,
                      availability.types,
                    );
                    // The last day says so, and still says if they're off on it.
                    const what = last ? (day === "Work" ? "Last day" : `Last day · ${day}`) : day;
                    return (
                      <li
                        key={d.date}
                        className={cn(
                          "flex flex-col gap-0.5 rounded-lg px-1.5 py-2 text-center text-xs",
                          last && day === "Work"
                            ? "bg-foreground text-background"
                            : day === "Work"
                              ? "border border-primary-line-soft bg-accent text-accent-foreground"
                              : d.available > 0
                                ? // Half a day: counted as half, so not hatched (#432).
                                  "border border-dashed border-primary-line-soft bg-card text-accent-foreground"
                                : "border border-line-strong bg-[repeating-linear-gradient(135deg,var(--hatch-a)_0_5px,var(--hatch-b)_5px_10px)] text-ink-2",
                        )}
                      >
                        <span className="font-bold">
                          {d.weekday} {Number(d.date.slice(8))}
                        </span>
                        <span>{what}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** A bar with its number in text; the scale is shared across people. */
function Bar({
  label,
  days,
  scale,
  colour,
  over = false,
}: {
  label: string;
  days: number;
  scale: number;
  colour: string;
  /** More than the days left: said in words too, not by colour alone. */
  over?: boolean;
}) {
  return (
    <>
      <span className="text-ink-2">{label}</span>
      <span aria-hidden="true" className="h-3 rounded-md bg-surface-sunk">
        <span
          className={cn("block h-3 rounded-md", colour)}
          style={{ width: `${Math.min(100, (days / scale) * 100)}%` }}
        />
      </span>
      <span className={cn("text-right font-semibold", over && "text-warn-ink")}>
        {fmt(days)} d{over && <span className="block text-[11px] font-semibold">over</span>}
        {over && <span className="sr-only"> (more than the days left)</span>}
      </span>
    </>
  );
}

function NeedsAttention({ health }: { health: HealthResponse }) {
  return (
    <section
      aria-labelledby="hl-needs-h"
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex flex-wrap items-baseline gap-2 border-b border-border px-5 py-4">
        <h3 id="hl-needs-h" className="text-base font-bold">
          Needs attention
        </h3>
        <span className="text-muted-foreground">Checked against the team's rules every sync</span>
      </div>
      {health.tickets.length === 0 ? (
        <p className="px-5 py-4 text-muted-foreground">
          No open tickets are late, blocked or at risk.
        </p>
      ) : (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-[13px]">
            <thead>
              <tr className="text-left text-xs tracking-wide text-muted-foreground uppercase">
                <th scope="col" className="px-5 py-2.5 font-semibold">
                  Ticket
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Owner
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Problem
                </th>
                <th scope="col" className="px-5 py-2.5 font-semibold">
                  Suggested fix
                </th>
              </tr>
            </thead>
            <tbody>
              {health.tickets.map((t) => {
                const tag = problemTag(t);
                return (
                  <tr key={t.ref} className="border-t border-line-soft align-top">
                    <th scope="row" className="px-5 py-2.5 text-left font-normal">
                      {/* Ref and title are one link, so the target is 44 px tall. */}
                      <a
                        href={t.webUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="group flex min-h-11 flex-col justify-center no-underline"
                      >
                        <span className="font-mono text-xs text-primary group-hover:underline">
                          {t.ref}
                        </span>
                        <span className="text-ink-2">{t.title}</span>
                      </a>
                    </th>
                    <td className="px-3 py-2.5">
                      {/* Who, as on the person cards (#386): picture, name and @username. */}
                      {t.assignees.length ? (
                        <ul className="flex flex-col gap-1.5">
                          {t.assignees.map((a) => (
                            <li key={a.username} className="flex items-center gap-2">
                              <Avatar name={a.name} url={a.avatarUrl} size={28} />
                              {/* A long name wraps rather than widening the table. */}
                              <span className="flex min-w-0 flex-col leading-tight break-words [overflow-wrap:anywhere]">
                                <span className="font-semibold">{a.name}</span>
                                <span className="text-xs text-muted-foreground">@{a.username}</span>
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-muted-foreground">Unassigned</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={cn("rounded px-2 py-0.5 font-semibold", tag.tone)}>
                        {tag.text}
                      </span>{" "}
                      <span className="text-ink-2">
                        {t.reasons.map((r) => r.message).join("; ")}
                      </span>
                    </td>
                    <td className="px-5 py-2.5 text-ink-2">{t.fix}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** "a, b or c". */
export const orList = (xs: string[]) =>
  xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`;

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** The amber rules as the server applies them, in the team's thresholds. */
export const amberRules = (
  r: HealthResponse["settings"]["rag"],
  /** Where it means finished (#533), nothing is past due. */
  means: DueDateMeans = "plan",
) => [
  ...(means === "finished"
    ? []
    : [
        `${r.amberOverdueTickets} or more ticket${r.amberOverdueTickets === 1 ? "" : "s"} past their due date`,
      ]),
  `the work left is over ${pct(r.amberLoad)} of the days left`,
  ...(r.amberWaitingDays > 0
    ? [
        `a waiting ticket has had no change for ${r.amberWaitingDays} day${r.amberWaitingDays === 1 ? "" : "s"}`,
      ]
    : []),
  // #532: a ticket with no estimate, once past the team's grace.
  ...(r.amberUnestimatedHours === null
    ? []
    : [
        r.amberUnestimatedHours === 0
          ? "a ticket has no estimate"
          : `a ticket has no estimate ${r.amberUnestimatedHours} hour${r.amberUnestimatedHours === 1 ? "" : "s"} after it's created`,
      ]),
  "a ticket has more than one status label",
];

export const redRules = (r: HealthResponse["settings"]["rag"], means: DueDateMeans = "plan") => [
  `the work left is over ${pct(r.redLoad)} of the days left`,
  ...(r.redUnfit
    ? [
        means === "finished"
          ? "a ticket can't be finished before the sprint ends"
          : "a ticket can't be finished before it's due",
      ]
    : []),
  ...(r.redBlocked ? ["a ticket is blocked"] : []),
];

/** How "the tickets say" is worked out, in the team's own thresholds. */
function Rules({
  health,
  group,
}: {
  health: HealthResponse;
  /** A lead's team, for the link to change these; null for everyone else. */
  group: string | null;
}) {
  const r = health.settings.rag;
  const means = health.settings.planning.dueDateMeans;
  return (
    <section
      aria-labelledby="rules-h"
      className="flex flex-col gap-2 rounded-xl border border-dashed border-line-strong px-5 py-4 text-ink-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="rules-h" className="text-sm font-bold text-foreground">
          How "the tickets say" is worked out
        </h3>
        {group && (
          <SettingsLink
            group={group}
            section="health"
            className="ml-auto inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground no-underline hover:bg-muted [&_svg]:size-4"
          >
            <Settings aria-hidden="true" />
            Change in Settings
          </SettingsLink>
        )}
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-3">
        <span>
          <strong className="text-ok">Green</strong>: none of the below.
        </span>
        <span>
          <strong className="text-amber-text">Amber</strong>: {orList(amberRules(r, means))}.
        </span>
        <span>
          <strong className="text-destructive">Red</strong>: {orList(redRules(r, means))}.
        </span>
      </div>
    </section>
  );
}

function ReportDialog({
  group,
  milestone,
  person,
  onClose,
}: {
  group: string;
  milestone: string;
  person: HealthPerson;
  onClose: (saved: boolean) => void;
}) {
  const id = useId();
  const [level, setLevel] = useState<RagLevel>(person.reported?.level ?? person.level);
  const [note, setNote] = useState(person.reported?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      RagReportedSchema.parse(
        await send("PUT", `/api/v1/health/report?${new URLSearchParams({ group, milestone })}`, {
          level,
          note,
        }),
      );
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      <DialogContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>How is your sprint going?</DialogTitle>
            <DialogDescription>
              The tickets say <strong>{LEVEL_LABEL[person.level]}</strong>
              {person.reasons.length ? `: ${person.reasons.map((r) => r.message).join("; ")}` : ""}.
            </DialogDescription>
          </DialogHeader>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-semibold">Your status</legend>
            <RadioGroup
              value={level}
              onValueChange={(v) => setLevel(v as RagLevel)}
              className="grid grid-cols-3 gap-2"
            >
              {(["green", "amber", "red"] as const).map((l) => (
                <Label
                  key={l}
                  htmlFor={`${id}-${l}`}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-center gap-2 rounded-[10px] px-3",
                    level === l ? LEVEL[l].box : "border border-input",
                  )}
                >
                  <RadioGroupItem id={`${id}-${l}`} value={l} />
                  <strong className={LEVEL[l].ink}>{LEVEL_LABEL[l]}</strong>
                </Label>
              ))}
            </RadioGroup>
          </fieldset>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-note`}>Note (optional)</Label>
            <Input
              id={`${id}-note`}
              value={note}
              maxLength={280}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
