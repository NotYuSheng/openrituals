import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  addDays,
  byOpenRituals,
  DEFAULT_TEAM_SETTINGS,
  DraftsResponseSchema,
  type DueDateMeans,
  daysBetween,
  describeDays,
  type HealthPerson,
  HealthResponseSchema,
  helpLabel,
  isWaiting,
  type MergeRequestChoice,
  type Milestone,
  MilestonesResponseSchema,
  type NextRituals,
  NextRitualsSchema,
  type Notifications,
  NotificationsSchema,
  namesTicket,
  notificationSentence,
  PREP_WHO_NAMES,
  type Prep,
  type PrepLink,
  PrepSchema,
  partsWithoutTicket,
  plannedDue,
  prepWarning,
  type RagLevel,
  type ReviewRequests,
  ReviewRequestsSchema,
  type SprintItem,
  SprintResponseSchema,
  STANDUP_AHEAD_DAYS,
  STANDUP_NOTES_MAX,
  type Standup,
  type StandupAhead,
  StandupDraftSchema,
  type StandupFeed,
  StandupFeedSchema,
  type StandupPart,
  type StandupPosted,
  StandupPostedSchema,
  StandupReferencesSchema,
  type StandupSettings,
  type StatusLabels,
  shortRef,
  type TeamIntegrations,
  TeamIntegrationsSchema,
  TeamSettingsSchema,
  ticketStatus,
  type Waiting,
  WaitingSchema,
  weekdayIndex,
  worst,
} from "@openrituals/shared";
import {
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Hourglass,
  Info,
  ListChecks,
  OctagonAlert,
  Pencil,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { TidyUp, useAssist } from "./Assist.js";
import { useAttach, withLine } from "./Attach.js";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import { GitLabUrlContext, GuideLink } from "./GuideLink.js";
import { IconAction } from "./IconAction.js";
import { LastActionAnswers } from "./LastActionAnswers.js";
import { MARKDOWN_HINT, Markdown, WritePreview } from "./Markdown.js";
import { NOTIFICATIONS_CHANGED, viewsRecorded } from "./Notifications.js";
import { openPage, type Page, pageHref, pageOf, SETTINGS_CHANGED } from "./nav.js";
import { needsYou } from "./needsYou.js";
import { ReminderOffer, suggestedReminder } from "./Reminders.js";
import { ReviewsCard } from "./ReviewsCard.js";
import { localToday } from "./Roadmap.js";
import { SettingsLink } from "./SettingsFields.js";
import { type PersonChoice, type RefChoice, RefTextarea, refContext } from "./StandupRefs.js";
import {
  deleteStandup,
  ResponsesForYou,
  responsesForMe,
  unhelpedAsks,
} from "./StandupResponses.js";
import { UpdateLink } from "./StandupUpdate.js";
import {
  asksFor,
  atRiskLinks,
  currentSprint,
  dayLabel,
  lateReminder,
  offReason,
  openAsks,
  overdueFor,
  overdueRows,
  overdueText,
  pastFeed,
  prepGroups,
  quietText,
  sprintOn,
  standupTodo,
  TICKET_CHOICES_SHOWN,
  ticketChoices,
  unreadToShow,
} from "./standupLayout.js";
import { useCatchUp } from "./sync.js";
import { TeamRoster } from "./TeamRoster.js";
import { usePrep } from "./usePrep.js";
import { ticketRefChoices } from "./useTicketChoices.js";

/**
 * Today and Rituals → Standup (#24, rebuilt on the kit in #78): post your update, and see
 * the team's. Follows the Standup and phone Today drafts.
 */

interface Context {
  milestone: Milestone | null;
  /** The team's milestones, for the sprint of a past day being posted for (#452). */
  milestones: Milestone[];
  items: SprintItem[];
  /** The person's own merge requests to pick and mention (#112). */
  mergeRequests: MergeRequestChoice[];
  /** The group's projects, which references resolve against. */
  projects: string[];
  suggestion: HealthPerson | null;
  /** What the team's due dates mean (#533). */
  dueDateMeans: DueDateMeans;
  availability: AvailabilityResponse | null;
  integrations: TeamIntegrations | null;
  /** The team's standup prompts (#134). */
  standup: StandupSettings;
  /** Whether the team's settings loaded: if not, the server decides what's required. */
  settingsLoaded: boolean;
  /** The team's status labels, to tell a waiting ticket (#273) from an overdue one. */
  statusLabels: StatusLabels;
}

/** "Tue 1 Dec". */
export const longDay = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/** "day 15 of 19": the sprint's working days (Monday to Friday) up to a date. */
export function sprintDay(m: Pick<Milestone, "startDate" | "dueDate">, date: string) {
  if (!m.startDate || !m.dueDate || date < m.startDate || date > m.dueDate) return null;
  let n = 0;
  let total = 0;
  for (let d = m.startDate; d <= m.dueDate; d = addDays(d, 1)) {
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    total++;
    if (d <= date) n++;
  }
  return { n, total };
}

/**
 * Picked choices keep a 1px border and add a 1px outline outside it: their size never changes
 * (nothing around them moves), and an outline survives forced-colours (High Contrast) mode.
 */
const RAG: Record<RagLevel, { name: string; hint: string; ink: string; on: string }> = {
  green: {
    name: "Green",
    hint: "My dates hold",
    ink: "text-ok",
    on: "border border-ok outline outline-ok bg-ok-soft",
  },
  amber: {
    name: "Amber",
    hint: "One will slip, or I'm unsure",
    ink: "text-amber-text",
    on: "border border-amber outline outline-amber bg-amber-faint",
  },
  red: {
    name: "Red",
    hint: "A commitment won't make it",
    ink: "text-destructive",
    on: "border border-destructive outline outline-destructive bg-danger-soft",
  },
};

/**
 * What else Today lists (#189): your unread notifications, drafts waiting for you, and the next
 * ritual (for when everything's done). Refreshed when shown, when notifications are read, and
 * when the tab comes back.
 */
function useTodoExtras(group: string, active: boolean, today: string) {
  const [unread, setUnread] = useState<Notifications | null>(null);
  // Getting ready for the next ritual (#204); a failure only leaves it out.
  const { prep, loaded: prepLoaded, tick: tickPrep } = usePrep(group, today, active);
  const [drafts, setDrafts] = useState<number | null>(null);
  const [next, setNext] = useState<NextRituals | null>(null);
  // Your tickets waiting on others (#273); a failure only leaves them out.
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  // Answered (or failed), so "All clear" waits for it as for the others.
  const [waitingLoaded, setWaitingLoaded] = useState(false);
  // Merge requests waiting for your review (#516); a failure only leaves them out.
  const [reviews, setReviews] = useState<ReviewRequests | null>(null);
  const [reviewsLoaded, setReviewsLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  // Another team's answers never count for this one.
  useEffect(() => {
    setNext(null);
    setWaiting(null);
    setWaitingLoaded(false);
    setReviews(null);
    setReviewsLoaded(false);
  }, [group]);
  const load = useCallback(() => {
    if (!active) return;
    const n = ++seq.current;
    const mine =
      <T,>(f: (v: T) => void) =>
      (v: T) =>
        n === seq.current && f(v);
    setFailed(false);
    fetchParsed("/api/v1/notifications?limit=50", (v) => NotificationsSchema.parse(v))
      .then(mine(setUnread))
      .catch(() => n === seq.current && setFailed(true));
    fetchParsed("/api/v1/drafts?status=pending&limit=200", (v) => DraftsResponseSchema.parse(v))
      .then(mine((v: { drafts: unknown[] }) => setDrafts(v.drafts.length)))
      .catch(() => n === seq.current && setFailed(true));
    if (group) {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      fetchParsed(
        `/api/v1/rituals/next?${new URLSearchParams({ group, today, timeZone: tz })}`,
        (v) => NextRitualsSchema.parse(v),
      )
        .then(mine(setNext))
        .catch(() => n === seq.current && setNext(null));
      // Quiet days on your calendar when the team has no time zone, as for the checklist.
      fetchParsed(`/api/v1/waiting?${new URLSearchParams({ group, today, timeZone: tz })}`, (v) =>
        WaitingSchema.parse(v),
      )
        .then(mine(setWaiting))
        .catch(() => n === seq.current && setWaiting(null))
        .finally(() => n === seq.current && setWaitingLoaded(true));
      fetchParsed(`/api/v1/reviews/mine?${new URLSearchParams({ group })}`, (v) =>
        ReviewRequestsSchema.parse(v),
      )
        .then(mine(setReviews))
        .catch(() => n === seq.current && setReviews(null))
        .finally(() => n === seq.current && setReviewsLoaded(true));
    }
  }, [group, active, today]);
  useEffect(() => {
    load();
    if (!active) return;
    const seen = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", seen);
    window.addEventListener(NOTIFICATIONS_CHANGED, load);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener(NOTIFICATIONS_CHANGED, load);
    };
  }, [active, load]);
  // Known once both have answered; until then nothing is said to be clear.
  return {
    unread,
    drafts: drafts ?? 0,
    next,
    prep,
    tickPrep,
    waiting,
    reviews,
    loaded:
      unread !== null &&
      drafts !== null &&
      ((prepLoaded && waitingLoaded && reviewsLoaded) || !group),
    failed,
  };
}

export function TodayPage({
  group,
  myId,
  page,
}: {
  group: string;
  myId: number;
  /**
   * The page shown: on Today, a list of what needs you, each gone once done (#189); on
   * Rituals → Standup, the full page. Elsewhere (hidden), it keeps the last of the two.
   */
  page: Page;
}) {
  const [dashboard, setDashboard] = useState(page !== "standup");
  useEffect(() => {
    if (page === "today") setDashboard(true);
    if (page === "standup") setDashboard(false);
  }, [page]);
  // Re-read the date every minute, so a page left open overnight moves on with it.
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const today = localToday();
  // A day being looked back at, or null to follow today. Within the team's days back, you
  // can post or change your update for it (#452).
  const [viewing, setViewing] = useState<string | null>(null);
  // Later days gone to (#482 review): each one's form stays mounted, so what's typed is kept.
  const [visited, setVisited] = useState<string[]>([]);
  // Asked to write or edit a later day's update (Write it now, Edit): that day's form opens.
  const [laterAsk, setLaterAsk] = useState<{ day: string; n: number }>({ day: "", n: 0 });
  const [feed, setFeed] = useState<StandupFeed | null>(null);
  const [context, setContext] = useState<Context | null>(null);
  // A team still on the defaults (#299): a lead is offered setup; others told a lead can.
  const [setupState, setSetupState] = useState<"done" | "offer" | "ask-a-lead">("done");
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const feedSeq = useRef(0);
  // The far day's loader (#452), for the return handlers declared before it.
  const reloadDay = useRef<() => void>(() => undefined);

  // Always today's feed: it holds the last few days, which is what looking back shows.
  const loadFeed = useCallback(() => {
    const n = ++feedSeq.current;
    // After any update just opened is recorded, so it isn't still marked new (#182).
    viewsRecorded()
      .then(() =>
        fetchParsed(`/api/v1/standups?${new URLSearchParams({ group, today })}`, (v) =>
          StandupFeedSchema.parse(v),
        ),
      )
      .then((v) => {
        if (n !== feedSeq.current) return;
        setFeed(v);
        setError(null);
      })
      .catch((err: Error) => n === feedSeq.current && setError(err.message));
  }, [group, today]);

  // Back on Today (from an update's page, say): fresh replies and help, since Today stays
  // mounted while hidden (#162).
  useEffect(() => {
    const onPop = () => {
      const page = pageOf(window.location.pathname, window.location.search);
      if (group && (page === "today" || page === "standup")) {
        loadFeed();
        // And a far day being looked at (#452), changed there meanwhile.
        reloadDay.current();
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [group, loadFeed]);

  useEffect(() => {
    // Another team or day: nothing of the last one's feed may reach the form.
    setFeed(null);
    setViewing(null);
    setVisited([]);
    if (group) loadFeed();
  }, [group, loadFeed]);

  // A day further back than today's feed holds (#452): its own feed, ending that day.
  const [dayFeed, setDayFeed] = useState<StandupFeed | null>(null);
  const [dayFeedError, setDayFeedError] = useState<string | null>(null);
  const dayFeedSeq = useRef(0);
  const farDay =
    viewing && viewing < today && feed && !feed.days.includes(viewing) ? viewing : null;
  const loadDayFeed = useCallback(() => {
    const n = ++dayFeedSeq.current;
    setDayFeedError(null);
    if (!group || !farDay) {
      setDayFeed(null);
      return;
    }
    fetchParsed(`/api/v1/standups?${new URLSearchParams({ group, today: farDay })}`, (v) =>
      StandupFeedSchema.parse(v),
    )
      .then((v) => n === dayFeedSeq.current && setDayFeed(v))
      .catch((err: Error) => n === dayFeedSeq.current && setDayFeedError(err.message));
  }, [group, farDay]);
  useEffect(() => {
    setDayFeed(null);
    loadDayFeed();
  }, [loadDayFeed]);
  reloadDay.current = loadDayFeed;
  const reloadFeeds = () => {
    loadFeed();
    loadDayFeed();
  };

  // Bumped when settings are saved (#258): the context (the team's standup days, deadline…)
  // and the feed (your days) are loaded again, keeping what's shown meanwhile.
  const [settingsStamp, setSettingsStamp] = useState(0);
  // Catching up with GitLab (#486): the sprint, tickets and health read again, quietly.
  const [caughtUp, setCaughtUp] = useState(0);
  const caughtUpSeen = useRef(0);
  // Not while the first read is still going (#486 review): nothing to keep yet.
  const hasContext = useRef(false);
  hasContext.current = context !== null;
  useCatchUp(() => hasContext.current && setCaughtUp((n) => n + 1));
  useEffect(() => {
    const changed = () => setSettingsStamp((n) => n + 1);
    window.addEventListener(SETTINGS_CHANGED, changed);
    return () => window.removeEventListener(SETTINGS_CHANGED, changed);
  }, []);
  const contextGroup = useRef(group);
  const contextUser = useRef(myId);
  useEffect(() => {
    if (settingsStamp) loadFeed();
  }, [settingsStamp, loadFeed]);
  useEffect(() => {
    if (!group) return;
    const n = ++seq.current;
    // A catch-up keeps everything shown (and every form) while it reads.
    const quiet = caughtUpSeen.current !== caughtUp && contextGroup.current === group;
    caughtUpSeen.current = caughtUp;
    // Another team or person: nothing of the last one's may show. The same team again, a new day
    // included (#531 review: past midnight), keeps it meanwhile, so a half-written team message
    // isn't dropped.
    if (contextGroup.current !== group || contextUser.current !== myId) setContext(null);
    if (contextGroup.current !== group) setSetupState("done");
    contextGroup.current = group;
    contextUser.current = myId;
    setError(null);
    // What the form needs: the sprint, your tickets in it, what the tickets say, and who is
    // working today. Each part is optional; the form works without it.
    (async () => {
      try {
        const g = encodeURIComponent(group);
        const milestones = await fetchParsed(`/api/v1/milestones?group=${g}`, (v) =>
          MilestonesResponseSchema.parse(v),
        ).catch(() => null);
        const milestone = currentSprint(milestones?.milestones ?? [], today);
        const q = milestone && new URLSearchParams({ group, milestone: milestone.id, today });
        const [sprint, health, availability, integrations, mrs, teamSettings] = await Promise.all([
          q
            ? fetchParsed(`/api/v1/sprint?${q}`, (v) => SprintResponseSchema.parse(v)).catch(
                () => null,
              )
            : null,
          q
            ? fetchParsed(`/api/v1/health?${q}`, (v) => HealthResponseSchema.parse(v)).catch(
                () => null,
              )
            : null,
          fetchParsed(
            `/api/v1/availability?${new URLSearchParams({ group, from: today, to: today })}`,
            (v) => AvailabilityResponseSchema.parse(v),
          ).catch(() => null),
          fetchParsed(`/api/v1/team-integrations?group=${g}`, (v) =>
            TeamIntegrationsSchema.parse(v),
          ).catch(() => null),
          fetchParsed(`/api/v1/standups/references?group=${g}`, (v) =>
            StandupReferencesSchema.parse(v),
          ).catch(() => null),
          fetchParsed(`/api/v1/team-settings?group=${g}`, (v) => {
            const r = v as { settings: unknown; configured?: boolean; editable?: boolean };
            return {
              settings: TeamSettingsSchema.parse(r.settings),
              // Whether the team has been set up yet (#299).
              setup: (r.configured === false ? (r.editable ? "offer" : "ask-a-lead") : "done") as
                | "done"
                | "offer"
                | "ask-a-lead",
            };
          }).catch(() => null),
        ]);
        // A catch-up that couldn't read the sprint keeps what's shown (#486).
        if (quiet && (!milestones || (q && !sprint))) return;
        if (n !== seq.current) return;
        // Only this team's answer counts; none (it failed) offers nothing.
        if (!quiet || teamSettings) setSetupState(teamSettings?.setup ?? "done");
        const settings = teamSettings?.settings ?? null;
        setContext((prev) => {
          // A catch-up keeps the last copy of any part it couldn't read (#486 review); the
          // sprint's own parts only while it's the same sprint.
          const was = quiet ? prev : null;
          const same = was && was.milestone?.id === milestone?.id ? was : null;
          return {
            milestone,
            milestones: milestones?.milestones ?? [],
            items: sprint?.sprint.items.filter((i) => i.state === "open") ?? [],
            mergeRequests: mrs?.mergeRequests ?? was?.mergeRequests ?? [],
            projects: mrs?.projects ?? was?.projects ?? [],
            suggestion: health
              ? (health.people.find((p) => p.gitlabUserId === myId) ?? null)
              : (same?.suggestion ?? null),
            availability: availability ?? was?.availability ?? null,
            integrations: integrations ?? was?.integrations ?? null,
            standup: settings?.standup ?? was?.standup ?? DEFAULT_TEAM_SETTINGS.standup,
            dueDateMeans: settings?.planning.dueDateMeans ?? was?.dueDateMeans ?? "plan",
            settingsLoaded: settings !== null || Boolean(was?.settingsLoaded),
            statusLabels:
              settings?.statusLabels ?? was?.statusLabels ?? DEFAULT_TEAM_SETTINGS.statusLabels,
          };
        });
      } catch (err) {
        if (n === seq.current && !quiet) {
          setError((err as Error).message);
          setContext({
            milestone: null,
            milestones: [],
            items: [],
            mergeRequests: [],
            projects: [],
            suggestion: null,
            availability: null,
            integrations: null,
            standup: DEFAULT_TEAM_SETTINGS.standup,
            dueDateMeans: "plan",
            settingsLoaded: false,
            statusLabels: DEFAULT_TEAM_SETTINGS.statusLabels,
          });
        }
      }
    })();
  }, [group, today, myId, settingsStamp, caughtUp]);

  const day = viewing && viewing < today ? viewing : today;
  // A later day (#482), gone to with the arrows or the date: its update, written ahead.
  const later = viewing && viewing > today ? viewing : null;
  const onDay = later ?? day;
  // How far back the day picker goes (#452): a year of the team's standups.
  const earliest = addDays(today, -366);
  // What the team posted on the day shown: today's feed, or the far day's (#452), read as
  // past: nobody is still due then.
  const dayShown: StandupFeed | null =
    feed && feed.days.includes(day)
      ? feed
      : dayFeed && dayFeed.today === day
        ? pastFeed(dayFeed, today)
        : null;
  // Your update on a past day (#452): posted or changed within the team's days back.
  const backfill = context?.standup.backfillDays ?? 0;
  const pastOk = day < today && day >= addDays(today, -backfill);
  const pastMine =
    day < today
      ? (dayShown?.entries.find((e) => e.gitlabUserId === myId && e.date === day) ?? null)
      : null;
  const pastSprint = context ? sprintOn(context.milestones, day) : null;
  const mine = feed?.entries.find((e) => e.gitlabUserId === myId && e.date === today) ?? null;
  const me = feed?.people.find((p) => p.gitlabUserId === myId);
  const sd = context?.milestone ? sprintDay(context.milestone, day) : null;
  const people = feed?.people.map((p) => p.username) ?? [];
  const refTeam = {
    choices: context ? refChoices(context, null) : [],
    projects: context?.projects ?? [],
    groupPath: group,
    people,
    // What # suggests in your reply boxes: yours first, as in the form (#186).
    myChoices: context ? refChoices(context, me?.username) : [],
    // Who @ suggests (#186): the team's people, not you.
    peopleChoices: (feed?.people ?? [])
      .filter((p) => p.gitlabUserId !== myId)
      .map((p) => ({ username: p.username, name: p.name })),
  };
  const asks = feed && me ? asksFor(feed, me.username, today) : [];
  // Today's to-do list (#189).
  const shown = page === "today" || page === "standup";
  const extras = useTodoExtras(group, dashboard && shown, today);
  // Coming back (by a link too, not only Back): what you opened or answered meanwhile is done.
  const wasShown = useRef(shown);
  useEffect(() => {
    if (shown && !wasShown.current && group) {
      loadFeed();
      loadDayFeed();
    }
    wasShown.current = shown;
  }, [shown, group, loadFeed, loadDayFeed]);
  const [editingStandup, setEditingStandupState] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Each ask to edit opens the form once (#201).
  const [openSignal, setOpenSignal] = useState(0);
  const setEditingStandup = (v: boolean) => {
    setEditingStandupState(v);
    if (v) setOpenSignal((n) => n + 1);
  };
  const offToday = context?.availability
    ? offReason(context.availability, myId, today) !== null
    : false;
  // "Not working today" is an answer too: done, not due.
  const standupState = standupTodo({
    posted: Boolean(mine),
    standupDays: feed?.me.standupDays ?? null,
    weekday: weekdayIndex(today),
    off: offToday,
  });
  // Your update still due past the team's deadline (#261): said so above the form, within a
  // minute of it passing (the page's minute tick above re-reads the time).
  const late = lateReminder({
    due: standupState === "due",
    today,
    postBy: context?.standup.postBy ?? null,
    timeZone: context?.standup.timeZone ?? null,
    from: context?.standup.postByFrom ?? null,
    now: new Date(),
  });
  const aheadDays = feed?.me.aheadDays ?? [];
  const aheads = feed?.me.aheads ?? [];
  const asksLeft = feed ? openAsks(feed, asks) : [];
  const waitingItems = extras.waiting?.items ?? [];
  // Waiting from the sprint tickets' own labels, so it never shows as overdue, even while the
  // waiting list loads or if it fails; and from the list, for tickets the sprint doesn't have.
  const waitingRefs = new Set([
    ...(context?.items ?? [])
      .filter((i) => context && isWaiting(i, context.statusLabels))
      .map((i) => i.ref),
    ...waitingItems.map((i) => i.ref),
  ]);
  // None where the due date is the day it was finished (#533).
  const overdue =
    context?.dueDateMeans === "finished"
      ? []
      : overdueFor(context?.items ?? [], me?.username, today, waitingRefs);
  // Your open tickets Health finds with no estimate, past the team's grace (#532).
  const noEstimate = unestimatedFor(context?.items ?? [], context?.suggestion ?? null);
  // Waiting tickets count only once they need a follow-up (#273).
  const followUps = waitingItems.filter((i) => i.followUp).length;
  // Each merge request waiting on your review is one thing to do (#516).
  const reviewItems = extras.reviews?.items ?? [];
  const toReview = reviewItems.filter((r) => r.waitingOnYou).length;
  // Notifications already on the list (an ask's mention, a late notice) aren't counted again.
  const { list: unreadList, count: unreadCount } = unreadToShow(
    extras.unread?.notifications ?? [],
    extras.unread?.unread ?? 0,
    asksLeft,
    standupState === "due",
    today,
  );
  // The checklist for the next ritual counts until everything on it is ticked (#204).
  const prepLeft = Boolean(extras.prep?.shown && extras.prep.items.some((i) => !i.done));
  const needs = needsYou({
    standup: standupState === "due",
    standupLate: Boolean(late),
    overdue: overdue.length,
    asks: asksLeft.length,
    reviews: toReview,
    checklist: prepLeft,
    // Not pressing once you've said you're ready (#608 review), as in the banner below it.
    checklistToday:
      !extras.prep?.readyAt && extras.prep?.ritual?.date === today ? extras.prep.ritual.name : null,
    drafts: extras.drafts,
    followUps,
    noEstimate: noEstimate.length,
    unread: unreadCount,
  });
  // Today's list, kept (hidden) on a later day (#482); that day's heading and guide link are
  // the Standup page's (#499).
  const todo = dashboard && day === today;
  // As far as the arrows go (#513): two weeks ahead, whatever days you work, and any day
  // already written for.
  const latest = [
    // As the team's today has it (#514 review), else from yours.
    feed?.me.aheadUntil ?? addDays(today, STANDUP_AHEAD_DAYS),
    ...(feed?.me.aheads ?? []).map((a) => a.date),
  ]
    .sort()
    .at(-1) as string;
  const go = (d: string) => {
    const to = d === today ? null : d < earliest ? earliest : d > latest ? latest : d;
    setViewing(to);
    if (to && to > today) setVisited((v) => (v.includes(to) ? v : [...v, to]));
  };
  // Write it now, or Edit (#214, #253): to that day, its form open (#482 review: one form a day).
  const writeFor = (d: string) => {
    go(d);
    setLaterAsk((a) => ({ day: d, n: a.n + 1 }));
  };
  // The sprint the day shown is in: today's as the team has it, else the one covering it.
  const daySprint =
    day === today && !later ? null : context ? sprintOn(context.milestones, onDay) : null;

  if (!group) {
    return (
      <section className="py-6">
        <h2 className="text-2xl font-bold">Standup</h2>
        <p className="mt-2 text-muted-foreground">Choose a team with the team switcher.</p>
      </section>
    );
  }

  return (
    // On phones, room at the bottom for the post bar above the tab bar.
    <section aria-labelledby="today-h" className="flex flex-col gap-4 pt-6 pb-44 md:pb-6">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous day"
          disabled={onDay <= earliest}
          onClick={() => go(addDays(onDay, -1))}
        >
          <ChevronLeft />
        </Button>
        <h2 id="today-h" className="text-2xl font-bold">
          {/* A later day isn't today (#499): its heading says Standup, as on that page. */}
          {todo && !later ? "Today" : "Standup"} · {longDay(onDay)}
        </h2>
        <Button
          variant="outline"
          size="icon"
          aria-label="Next day"
          disabled={onDay >= latest}
          onClick={() => go(addDays(onDay, 1))}
        >
          <ChevronRight />
        </Button>
        {/* Straight to any day (#452), not only a day at a time. */}
        <Input
          type="date"
          aria-label="Go to a day"
          className="w-auto min-h-11"
          min={earliest}
          max={latest}
          value={onDay}
          onChange={(e) => {
            const v = e.target.value;
            if (v) go(v);
          }}
        />
        {context?.milestone && sd && onDay === today && (
          <span className="text-muted-foreground">
            {context.milestone.title} · day {sd.n} of {sd.total}
          </span>
        )}
        {daySprint && (
          <span className="text-muted-foreground">
            {daySprint.title}
            {(() => {
              const d = sprintDay(daySprint, onDay);
              return d ? ` · day ${d.n} of ${d.total}` : "";
            })()}
          </span>
        )}
        {onDay !== today && (
          <Button variant="link" onClick={() => setViewing(null)}>
            Back to today
          </Button>
        )}
      </div>
      {/* The Standup page links to its guide (#197); Today is a to-do list, not the ritual. */}
      {(!todo || later) && <GuideLink ritual="standup" />}
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
      {(!context || !feed) && !error && <p>Loading today…</p>}
      {/* Today's late reminder, heard on a later day too (#482 review). */}
      {later && (
        <p role="status" className="sr-only">
          {late
            ? `Your standup for today is late: it was due by ${late.postBy} (${late.timeZone}).`
            : ""}
        </p>
      )}
      {context &&
        feed &&
        visited.map((d) => (
          <LaterDay
            key={`${group}:${d}`}
            hidden={d !== later}
            day={d}
            feed={feed}
            group={group}
            name={me?.name ?? null}
            avatarUrl={me?.avatarUrl ?? null}
            myId={myId}
            context={context}
            refTeam={refTeam}
            openSignal={laterAsk.day === d ? laterAsk.n : 0}
            onPosted={loadFeed}
            onDeleted={loadFeed}
          />
        ))}
      {context && feed && (
        // One layout for Today's list and the Standup page, so the form and Team today keep
        // their place (and a draft or a half-written reply survives switching, #189). The
        // team's day is below, full width.
        // Kept mounted on a later day (#482), only hidden: a draft of today's isn't lost.
        <div hidden={Boolean(later)} className="flex flex-col gap-6">
          <section
            aria-labelledby={todo ? "todo-h" : undefined}
            // Full width, like the form and Team today (#213); text inside each card keeps a
            // readable line length (75ch).
            className="flex w-full min-w-0 flex-col gap-4"
          >
            {todo && (
              <>
                <h3 id="todo-h" className="sr-only">
                  What needs you
                </h3>
                <NeedsYou needs={needs} failed={extras.failed} loaded={extras.loaded} />
              </>
            )}
            {todo && extras.prep && <PrepBanner prep={extras.prep} group={group} today={today} />}
            {/* Reminders in this browser, in one click, until on or dismissed here (#497). */}
            {todo && context?.settingsLoaded && (
              <ReminderOffer key={group} group={group} time={suggestedReminder(context.standup)} />
            )}
            {!todo && asks.length > 0 && <AsksForYou feed={feed} asks={asks} refTeam={refTeam} />}
            {!todo && responsesForMe(feed, today).length > 0 && (
              <ResponsesForYou
                feed={feed}
                responses={responsesForMe(feed, today)}
                ctx={refContext(refTeam, [])}
              />
            )}
            {todo && standupState === "posted" && !editingStandup && mine && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-2">
                <span>
                  <span aria-hidden="true">✓ </span>
                  {mine.notWorking
                    ? "You said you're not working today"
                    : `Your standup is posted (${new Date(mine.postedAt ?? mine.updatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })})`}
                </span>
                <span className="flex flex-wrap gap-1">
                  <IconAction
                    icon={Pencil}
                    label="Edit your standup"
                    onClick={() => setEditingStandup(true)}
                  />
                  <IconAction
                    icon={Trash2}
                    label="Delete your standup"
                    disabled={deleting}
                    onClick={() => {
                      setDeleteError(null);
                      setDeleting(true);
                      deleteStandup(window.confirm.bind(window), group, today)
                        .then((gone) => gone && loadFeed())
                        .catch((err: unknown) =>
                          setDeleteError(
                            err instanceof Error ? err.message : "Couldn't delete your standup",
                          ),
                        )
                        .finally(() => setDeleting(false));
                    }}
                  />
                </span>
                {deleteError && (
                  <p role="alert" className="basis-full text-sm text-warn-ink">
                    {deleteError}
                  </p>
                )}
              </div>
            )}
            {day === today && standupState === "not_due" && !editingStandup && (
              // Not counted as something to do; still possible (#189). On the Standup page too:
              // a line, not a second form beside the next day's (#482).
              <p className="text-sm text-muted-foreground">
                No standup due from you today.{" "}
                <Button
                  variant="link"
                  className="h-auto min-h-11 px-0 align-baseline"
                  onClick={() => setEditingStandup(true)}
                >
                  Post one anyway
                </Button>
              </p>
            )}
            {todo && editingStandup && (
              <Button
                variant="outline"
                className="self-start"
                onClick={() => setEditingStandup(false)}
              >
                Cancel{standupState === "posted" ? " editing" : ""}
              </Button>
            )}
            {/* Always there on today's page, so screen readers hear it when it fills in. */}
            {day === today && (
              <p
                role="status"
                className="rounded-xl border border-amber-ink/30 bg-amber-soft px-4 py-3 font-semibold text-amber-ink empty:hidden"
              >
                {late && !editingStandup
                  ? `Your standup is late: it was due by ${late.postBy} (${late.timeZone}). Post it now.`
                  : ""}
              </p>
            )}
            {/* Always mounted: shown on the Standup page for today, and on Today when it's due
                or being edited; hidden otherwise, so a draft is kept. */}
            <StandupForm
              key={`${group}:${today}`}
              hidden={
                day !== today ||
                (!editingStandup &&
                  (standupState === "not_due" || (todo && standupState !== "due")))
              }
              group={group}
              today={today}
              name={me?.name ?? null}
              avatarUrl={me?.avatarUrl ?? null}
              myId={myId}
              context={context}
              existing={mine}
              onPosted={() => {
                loadFeed();
                setEditingStandup(false);
              }}
              myDays={feed.me.standupDays}
              refTeam={refTeam}
              openSignal={openSignal}
              onFold={() => setEditingStandup(false)}
            />
            {/* Writing ahead (#214, #253), on Today and the Standup page alike: what's written,
                and a day to write for. Writing goes to that day (#482 review), its one form. */}
            {day === today && (aheadDays.length > 0 || aheads.length > 0) && !editingStandup && (
              <AheadLine
                // While today's is due, one written ahead for today is today's form's now
                // (#474 review): not offered as a second form for the same day.
                aheads={standupState === "due" ? aheads.filter((a) => a.date > today) : aheads}
                days={aheadDays}
                today={today}
                todayIsStandupDay={standupState !== "not_due"}
                group={group}
                onWrite={writeFor}
                onDeleted={loadFeed}
              />
            )}
            {!todo && day !== today && pastOk && dayShown && (
              // Your update for a past day (#452): a day forgotten, or one to correct.
              <StandupForm
                key={`${group}:past:${day}`}
                hidden={false}
                group={group}
                today={day}
                name={me?.name ?? null}
                avatarUrl={me?.avatarUrl ?? null}
                myId={myId}
                context={context}
                existing={pastMine}
                past={{ milestone: pastSprint?.id ?? null }}
                onPosted={reloadFeeds}
                myDays={feed.me.standupDays}
                refTeam={refTeam}
              />
            )}
            {!todo && day !== today && !pastOk && (
              <p className="rounded-xl border border-border bg-card p-5 text-muted-foreground">
                {backfill === 0
                  ? "This team posts updates for today only."
                  : `Updates can be posted or changed up to ${backfill} ${backfill === 1 ? "day" : "days"} back.`}{" "}
                This shows what the team posted on {longDay(day)}.
              </p>
            )}
            {todo && asksLeft.length > 0 && (
              <AsksForYou feed={feed} asks={asksLeft} refTeam={refTeam} />
            )}
            {todo && unreadCount > 0 && (
              <TodoCard
                title={`${unreadCount} unread ${unreadCount === 1 ? "notification" : "notifications"}`}
                to="inbox"
                group={group}
                action="See them all"
              >
                {unreadList.length > 0 && (
                  <ul className="flex flex-col gap-1 text-sm">
                    {unreadList.slice(0, 3).map((n) => (
                      <li key={n.id}>
                        <strong>{n.actor.name}</strong>
                        {byOpenRituals(n) ? ": " : " "}
                        {notificationSentence(n, myId)}
                      </li>
                    ))}
                  </ul>
                )}
              </TodoCard>
            )}
            {todo && setupState !== "done" && (
              <section
                aria-labelledby="setup-offer-h"
                className="flex flex-col gap-2 rounded-xl border border-primary/40 bg-accent/40 px-4 py-3.5"
              >
                <h3 id="setup-offer-h" className="font-bold">
                  {setupState === "offer"
                    ? "Set up OpenRituals for this team"
                    : "This team isn't set up yet"}
                </h3>
                <p className="text-sm text-ink-2">
                  {setupState === "offer"
                    ? "A few short steps: your time zone and roles, standups, when retros and sessions happen, your product goal, and assistance. Skip any; you can come back from Settings."
                    : "Everything runs on OpenRituals' defaults until a lead (a GitLab Maintainer or Owner) sets it up for the team."}
                </p>
                {setupState === "offer" && (
                  <a
                    href={pageHref("settings", group, { section: "team", setup: "1" })}
                    onClick={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
                        return;
                      e.preventDefault();
                      openPage("settings", group, { section: "team", setup: "1" });
                    }}
                    className="inline-flex min-h-11 items-center self-start rounded-md bg-primary px-4 font-semibold text-primary-foreground no-underline"
                  >
                    Start setup
                  </a>
                )}
              </section>
            )}
            {todo && extras.drafts > 0 && (
              <TodoCard
                title={`${extras.drafts} ${extras.drafts === 1 ? "draft waits" : "drafts wait"} for your approval`}
                to="inbox"
                group={group}
                action="Open the Inbox"
              >
                <p className="text-sm text-muted-foreground">
                  Something an agent would send as you: approve or turn it down.
                </p>
              </TodoCard>
            )}
            {todo && overdue.length > 0 && (
              <OverdueCard items={overdue} group={group} today={today} />
            )}
            {todo && noEstimate.length > 0 && <UnestimatedCard items={noEstimate} group={group} />}
            {todo && reviewItems.length > 0 && extras.reviews && (
              <ReviewsCard reviews={extras.reviews} group={group} />
            )}
            {todo && waitingItems.length > 0 && extras.waiting && (
              <WaitingCard waiting={extras.waiting} group={group} />
            )}
            {todo && extras.prep?.shown && (
              <PrepCard
                key={`${extras.prep.ritual?.milestone.id}:${extras.prep.ritual?.name}`}
                prep={extras.prep}
                group={group}
                today={today}
                tickPrep={extras.tickPrep}
                rememberFold
              />
            )}
            {todo && extras.loaded && !extras.failed && needs.count === 0 && (
              <div className="rounded-xl border border-border bg-card px-4 py-5 text-center">
                <p className="text-lg font-semibold">All clear</p>
                <p className="text-muted-foreground">
                  {nextRitualLine(extras.next, today) ?? "Nothing coming up that needs you."}
                </p>
              </div>
            )}
          </section>
          {dayShown ? (
            <TeamToday
              active={shown}
              feed={dayShown}
              day={day}
              group={group}
              lead={context.integrations?.editable ?? false}
              onChanged={reloadFeeds}
              availability={context.availability ?? null}
              refTeam={refTeam}
            />
          ) : dayFeedError ? (
            <p role="alert" className="flex flex-wrap items-center gap-2 text-warn-ink">
              Couldn't load {longDay(day)}: {dayFeedError}
              <Button variant="outline" className="min-h-11" onClick={loadDayFeed}>
                Try again
              </Button>
            </p>
          ) : (
            <p>Loading {longDay(day)}…</p>
          )}
        </div>
      )}
      {/* An earlier sprint's day (#484): its team conversation is read back on its page (#557). */}
      {daySprint && !later && daySprint.id !== context?.milestone?.id && (
        <p className="text-sm">
          <a
            href={pageHref("conversation", group, { milestone: daySprint.id })}
            className="inline-flex min-h-11 items-center text-primary underline"
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              openPage("conversation", group, { milestone: daySprint.id });
            }}
          >
            Read {daySprint.title}'s team conversation
          </a>
        </p>
      )}
      {/* Settings live on Rituals → Standup only: Today is the day's list (#189). They're
          edited in Settings (#258); this says where. */}
      {!dashboard && (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm">
          Standup settings are in Settings:{" "}
          <SettingsLink group={group} section="you">
            your reminders and standup days
          </SettingsLink>
          {", "}
          <SettingsLink group={group} section="standups">
            the team's standups and chat
          </SettingsLink>
          .
        </p>
      )}
    </section>
  );
}

/** A card in Today's list (#189): what's waiting, a few lines, and where to deal with it. */
/** Where each prep item is done (#204). */
const PREP_PAGE: Record<PrepLink, { page: Page; name: string }> = {
  tickets: { page: "roadmap", name: "your tickets" },
  retro: { page: "retro", name: "the retro" },
  availability: { page: "availability", name: "Availability" },
  planning: { page: "planning", name: "Planning" },
  session: { page: "session", name: "the sprint session" },
};

/**
 * What needs you, at the top of Today (#603): a plain line with the count and what the things
 * are; the alert is the checklist's deadline under it (#614). One status region throughout, so
 * screen readers hear the count change.
 */
function NeedsYou({
  needs,
  failed,
  loaded,
}: {
  needs: ReturnType<typeof needsYou>;
  failed: boolean;
  loaded: boolean;
}) {
  const { count, parts, late } = needs;
  const some = loaded && !failed && count > 0;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      <p role="status" className={cn("font-semibold", some && late && "text-warn-ink")}>
        {failed
          ? "Some of what needs you couldn't be checked just now."
          : !loaded
            ? "Checking what needs you…"
            : count === 0
              ? "All clear: nothing needs you right now."
              : `${count} ${count === 1 ? "thing needs" : "things need"} you`}
      </p>
      {/* Outside the status line: it would be read out again at every change. */}
      {some && <p className="text-ink-2">{parts.join(" · ")}</p>}
    </div>
  );
}

/**
 * When to finish your checklist by (#581, #614), from the day it shows until it's done or you say
 * you're ready: blue, yellow on your last working day before the session, red on its day. The
 * words and the icon say which, not only the colour.
 */
export function PrepBanner({ prep, group, today }: { prep: Prep; group: string; today: string }) {
  const by = prepDeadline(prep, today);
  const total = prep.items.length;
  const left = prep.items.filter((i) => !i.done).length;
  if (!by || !prep.ritual || !prep.shown || prep.readyAt || left === 0) return null;
  const level = prepWarning(prep, today)?.level ?? "early";
  const Icon = level === "today" ? OctagonAlert : level === "soon" ? TriangleAlert : CalendarClock;
  const { name, date } = prep.ritual;
  const the = `the ${name.toLowerCase()}`;
  const todo =
    left === total
      ? `You haven't started: ${total} ${total === 1 ? "item" : "items"} to do.`
      : `${left} of ${total} items still to do.`;
  const session = `${longDay(date)} (${howFar(date, today)})`;
  return (
    <section
      aria-label="Your checklist isn't done"
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border-2 border-l-8 px-4 py-4",
        level === "today"
          ? "border-warn bg-danger-soft text-warn-ink"
          : level === "soon"
            ? "border-amber bg-amber-soft text-amber-ink"
            : "border-primary bg-accent text-accent-foreground",
      )}
    >
      <Icon aria-hidden="true" className="size-8 shrink-0" />
      <div className="min-w-0 flex-[1_1_240px]">
        <p className="text-xl font-bold">
          {level === "today"
            ? `${name} is today: finish your checklist before it starts`
            : `Finish your checklist ${prep.lastDay === today ? "today" : `by ${by.day}`}`}
        </p>
        <p>
          {level !== "today" &&
            (by.lastDay
              ? `${prep.lastDay === today ? "It's your" : "Your"} last working day before ${the} on ${session}. `
              : `Before ${the} on ${session}. `)}
          {todo}
        </p>
      </div>
      <a
        href={pageHref("prep", group)}
        className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          openPage("prep", group);
        }}
      >
        Open your checklist
      </a>
    </section>
  );
}

/** "today", "tomorrow", "in 4 days". */
function howFar(date: string, today: string): string {
  const n = daysBetween(today, date);
  return n === 0 ? "today" : n === 1 ? "tomorrow" : n > 1 ? `in ${n} days` : "past";
}

/**
 * When to finish the checklist by (#605): your last working day before the session, or, once
 * that's gone, before the session itself. `now` when that's today.
 */
export function prepDeadline(
  prep: Pick<Prep, "ritual" | "lastDay">,
  today: string,
): { text: string; day: string; lastDay: boolean; now: boolean } | null {
  if (!prep.ritual || today > prep.ritual.date) return null;
  // Its last working day, unless that's gone: then the session's own day.
  const lastDay = Boolean(prep.lastDay && prep.lastDay >= today && today < prep.ritual.date);
  const date = lastDay ? (prep.lastDay as string) : prep.ritual.date;
  const now = date === today;
  const day = longDay(date);
  return {
    text: `${now ? "Today" : day}, ${lastDay ? "your last working day before it" : "before it starts"}`,
    day,
    lastDay,
    now,
  };
}

/**
 * Getting ready for the next retro or sprint session (#204): a checklist each person ticks off
 * in the days before it. The whole card folds from its heading (#605), still saying when it's due
 * and how much is done.
 */
export function PrepCard({
  prep,
  group,
  today,
  tickPrep,
  rememberFold = false,
}: {
  /** On Today: folded by hand, it stays folded for this session in this browser. */
  rememberFold?: boolean;
  prep: Prep;
  group: string;
  today: string;
  tickPrep: (save: () => Promise<Prep>) => Promise<void>;
}) {
  const id = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Parts already complete when the card appears start folded; ticking never folds or moves
  // anything, so focus stays on the checkbox you used (#265).
  const [foldedAtStart] = useState(
    () =>
      new Set(
        prepGroups(prep.items)
          .filter((g) => g.todo.length === 0)
          .map((g) => g.title),
      ),
  );
  const ritual = prep.ritual;
  const foldKey = `openrituals-prep-folded:${ritual?.milestone.id}:${ritual?.name}`;
  // Likewise the whole checklist: folded if it was all done when the card appeared, so the last
  // tick (or an untick) never folds it under you; or as you left it on Today.
  const [allAtStart] = useState(() => prep.items.length > 0 && prep.items.every((i) => i.done));
  const [open, setOpen] = useState(() => {
    if (allAtStart || !rememberFold) return !allAtStart;
    try {
      return localStorage.getItem(foldKey) === null;
    } catch {
      return true;
    }
  });
  const fold = () => {
    setOpen(!open);
    if (!rememberFold) return;
    try {
      if (open) localStorage.setItem(foldKey, "1");
      else localStorage.removeItem(foldKey);
    } catch {
      // A private window: the choice lasts this visit.
    }
  };
  // No items: the checklist is off, nothing to show.
  if (!ritual || prep.items.length === 0) return null;
  const total = prep.items.length;
  const done = prep.items.filter((i) => i.done).length;
  const all = done === total;
  const by = all ? null : prepDeadline(prep, today);
  const tick = async (item: string, value: boolean) => {
    setBusy(item);
    setError(null);
    try {
      await tickPrep(async () =>
        PrepSchema.parse(
          // The same time zone as the checklist was read with, so a scheduled session's day
          // agrees (a team with no time zone of its own).
          await send(
            "PUT",
            `/api/v1/prep/ticks?${new URLSearchParams({
              group,
              today,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            })}`,
            {
              milestone: ritual.milestone.id,
              item,
              done: value,
            },
          ),
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setBusy(null);
    }
  };
  const groups = prepGroups(prep.items);
  const row = (i: Prep["items"][number]) => (
    <li key={i.id} className="flex flex-col">
      {/* The link stays on the item's line on a wide screen, and under it (indented) on a phone. */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0 flex-1">
          <CheckRow
            checked={i.done}
            // Found done by its check (#254): nothing to tick, and nothing to untick. Not
            // disabled while a tick saves (a disabled box drops keyboard focus): ignored instead.
            disabled={
              (i.check?.state === "done" && !i.ticked) ||
              // Done by answering (#594), not by hand.
              Boolean(i.check?.actions?.length)
            }
            onChange={(v) => {
              if (busy === null) void tick(i.id, v);
            }}
          >
            <span className={i.done ? "text-muted-foreground" : "text-foreground"}>{i.text}</span>
            {i.who !== "everyone" && (
              <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-xs font-medium text-ink-2">
                {PREP_WHO_NAMES[i.who]}
              </span>
            )}
          </CheckRow>
        </div>
        {i.link && (
          <a
            href={pageHref(PREP_PAGE[i.link].page, group)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 pl-7 text-sm whitespace-nowrap text-primary sm:pl-0"
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              openPage(PREP_PAGE[i.link as PrepLink].page, group);
            }}
          >
            Open {PREP_PAGE[i.link].name}
            <ChevronRight aria-hidden="true" className="size-4" />
          </a>
        )}
      </div>
      {/* Always: what's still flagged after a tick, or why a check found it done. */}
      {i.check?.actions?.length ? (
        <LastActionAnswers
          check={i.check}
          milestone={ritual.milestone.id}
          group={group}
          today={today}
          tickPrep={tickPrep}
        />
      ) : (
        i.check && <PrepFindings check={i.check} />
      )}
    </li>
  );
  const list = (
    <div className="flex flex-col gap-3">
      {groups.map((g) => {
        const items = prep.items.filter((i) => g.todo.includes(i) || g.done.includes(i));
        return (
          // One list per part, in the checklist's order (done ones stay put, muted).
          <details
            key={g.title}
            open={allAtStart || !foldedAtStart.has(g.title)}
            className="group rounded-lg border border-border px-3 py-1"
          >
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
              />
              <h4 className="flex flex-1 items-center justify-between text-xs font-bold tracking-wider text-ink-2 uppercase">
                <span>{g.title}</span>
                <span className="font-semibold tabular-nums">
                  {g.done.length}/{g.total}
                  <span className="sr-only"> done</span>
                </span>
              </h4>
            </summary>
            <ul className="flex flex-col pb-1">{items.map(row)}</ul>
          </details>
        );
      })}
    </div>
  );
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-full",
            all ? "bg-ok-soft text-ok-ink" : "bg-accent text-primary",
          )}
        >
          {all ? <Check className="size-5" /> : <ListChecks className="size-5" />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="text-lg font-bold">
            {/* The whole heading row folds the card; stretched over it, so it's easy to hit. */}
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-list`}
              onClick={fold}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 text-left"
            >
              <span id={id}>
                {all ? "Ready for" : "Get ready for"} the {ritual.name.toLowerCase()}
              </span>
              <span className="flex items-center gap-1.5 text-sm font-semibold whitespace-nowrap tabular-nums text-ink-2">
                {done}/{total}
                <span className="sr-only"> done</span>
                <ChevronRight
                  aria-hidden="true"
                  className={cn("size-5 transition-transform", open && "rotate-90")}
                />
              </span>
            </button>
          </h3>
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            <div>
              <dt className="text-sm text-muted-foreground">
                {ritual.name}, {ritual.milestone.title}
              </dt>
              <dd className="text-lg font-bold">
                {longDay(ritual.date)}{" "}
                <span className="text-base font-semibold text-ink-2">
                  ({howFar(ritual.date, today)})
                </span>
              </dd>
            </div>
            {by && (
              <div>
                <dt className="text-sm text-muted-foreground">Finish this by</dt>
                <dd
                  className={cn(
                    "rounded-md px-2 text-lg font-bold",
                    by.now ? "bg-amber-soft text-amber-ink" : "bg-accent text-accent-foreground",
                  )}
                >
                  {by.text}
                </dd>
              </div>
            )}
          </dl>
        </div>
      </div>
      <div
        role="progressbar"
        aria-label="Prep done"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-valuetext={`${done} of ${total} done`}
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn("h-full rounded-full", all ? "bg-ok" : "bg-primary")}
          style={{ width: `${total ? (done / total) * 100 : 0}%` }}
        />
      </div>
      <p className="sr-only" aria-live="polite">
        {done} of {total} done
      </p>
      <div id={`${id}-list`} hidden={!open}>
        {list}
      </div>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
    </section>
  );
}

/** Your open tickets Health says have gone unestimated too long (#532), in the sprint's order. */
export function unestimatedFor(
  items: readonly SprintItem[],
  me: Pick<HealthPerson, "reasons"> | null,
): SprintItem[] {
  const refs = new Set(me?.reasons.find((r) => r.rule === "unestimated")?.refs ?? []);
  // Not one estimated since Health was last read (#536 review).
  return items.filter((i) => refs.has(i.ref) && i.timeEstimate <= 0);
}

function UnestimatedCard({ items, group }: { items: readonly SprintItem[]; group: string }) {
  const id = useId();
  const one = items.length === 1;
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-soft text-amber-ink"
        >
          <Hourglass className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col">
          <h3 id={id} className="font-bold">
            {items.length} of your tickets {one ? "has" : "have"} no estimate
          </h3>
          <p className="text-sm text-muted-foreground">
            Estimate {one ? "it" : "each"} in GitLab: write <code>/estimate 1d</code> (or 4h, 2d) in
            a comment, or set the time estimate.
          </p>
        </div>
      </div>
      <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
        {items.map((i) => (
          <li key={i.ref}>
            <a
              href={i.webUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-foreground no-underline hover:bg-muted"
            >
              <span className="font-mono text-xs text-ink-2">{shortRef(i.ref, group)}</span>
              <span className="min-w-0 flex-1 basis-40">{i.title}</span>
              <span className="sr-only">(opens GitLab in a new tab)</span>
              <ExternalLink aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Your overdue tickets (#265): a row each, most overdue first, linked to GitLab. */
function OverdueCard({
  items,
  group,
  today,
}: {
  items: readonly SprintItem[];
  group: string;
  today: string;
}) {
  const id = useId();
  const rows = overdueRows(items, today);
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-soft text-amber-ink"
        >
          <CalendarClock className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col">
          <h3 id={id} className="font-bold">
            {rows.length} of your tickets {rows.length === 1 ? "is" : "are"} overdue
          </h3>
          <p className="text-sm text-muted-foreground">
            Finish {rows.length === 1 ? "it" : "them"}, move the due date in GitLab, or say what's
            in the way in your standup.
          </p>
        </div>
      </div>
      <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
        {rows.map((i) => (
          <li key={i.ref}>
            <a
              href={i.webUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-foreground no-underline hover:bg-muted"
            >
              <span className="font-mono text-xs text-ink-2">{shortRef(i.ref, group)}</span>
              <span className="min-w-0 flex-1 basis-40">{i.title}</span>
              <span className="rounded-full bg-amber-soft px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-amber-ink">
                {overdueText(i.daysOver)}
              </span>
              <span className="sr-only">
                , due {longDay(i.dueDate ?? "")} (opens GitLab in a new tab)
              </span>
              <ExternalLink aria-hidden="true" className="size-3.5 text-muted-foreground" />
            </a>
          </li>
        ))}
      </ul>
      <a
        href={pageHref("health", group)}
        className="inline-flex min-h-11 items-center gap-1 self-start text-sm text-primary"
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          openPage("health", group);
        }}
      >
        See the sprint's health
        <ChevronRight aria-hidden="true" className="size-4" />
      </a>
    </section>
  );
}

/**
 * Your tickets waiting on others (#273): a row each, quietest first, linked to GitLab; those
 * quiet for the team's days ask for a follow-up. Nothing is posted.
 */
function WaitingCard({ waiting, group }: { waiting: Waiting; group: string }) {
  const id = useId();
  const rows = waiting.items;
  const due = rows.filter((i) => i.followUp).length;
  const list = (
    <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
      {rows.map((i) => (
        <li key={i.ref}>
          <a
            href={i.webUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-foreground no-underline hover:bg-muted"
          >
            <span className="font-mono text-xs text-ink-2">{shortRef(i.ref, group)}</span>
            <span className="min-w-0 flex-1 basis-40">
              {i.title}
              <span className="block text-xs text-muted-foreground">
                {i.milestone ? i.milestone.title : "Not in a sprint"}
              </span>
            </span>
            {i.quietDays !== null && (
              <span
                className={cn(
                  "rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap",
                  i.followUp ? "bg-amber-soft text-amber-ink" : "bg-muted text-ink-2",
                )}
              >
                {quietText(i.quietDays)}
                {i.followUp && <span className="sr-only">: follow up</span>}
              </span>
            )}
            <span className="sr-only"> (opens GitLab in a new tab)</span>
            <ExternalLink aria-hidden="true" className="size-3.5 text-muted-foreground" />
          </a>
        </li>
      ))}
    </ul>
  );
  const cut = waiting.truncated && (
    <p className="text-xs text-muted-foreground">
      You have more open tickets than were read; some waiting ones may not be listed.
    </p>
  );
  const count =
    rows.length === 1
      ? "1 of your tickets is waiting on others"
      : `${rows.length} of your tickets are waiting on others`;
  // Nothing to do yet: one folded line, so it doesn't read as something that needs you.
  if (due === 0) {
    return (
      <details className="group rounded-xl border border-border bg-card px-4 py-1">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm text-ink-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          />
          <Hourglass aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span>
            {count}: nothing to do yet
            {waiting.followUpDays > 0 &&
              ` (a follow-up after ${waiting.followUpDays} days with no change)`}
          </span>
        </summary>
        <div className="flex flex-col gap-2 pb-3">
          {list}
          {cut}
        </div>
      </details>
    );
  }
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-soft text-amber-ink"
        >
          <Hourglass className="size-5" />
        </span>
        <div className="flex min-w-0 flex-col">
          <h3 id={id} className="font-bold">
            {count}
          </h3>
          <p className="text-sm text-muted-foreground">
            {due === 1 ? "One has" : `${due} have`} had no change in {waiting.followUpDays} days or
            more: follow up, and note the answer on the ticket.
          </p>
        </div>
      </div>
      {list}
      {cut}
    </section>
  );
}

/** What an item's check found (#254): a line, and what's left as compact rows, linked. */
function PrepFindings({ check }: { check: NonNullable<Prep["items"][number]["check"]> }) {
  const tone =
    check.state === "done"
      ? "text-ok-ink"
      : check.state === "todo"
        ? "text-warn-ink"
        : "text-muted-foreground";
  const first = check.items.slice(0, 4);
  const rest = check.items.slice(4);
  const ticket = (t: (typeof check.items)[number], i: number) => (
    // Several can share a ref and why (two of your retro cards in Change, #351).
    <li key={`${t.ref}-${t.why}-${i}`} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
      {t.url ? (
        <a
          href={t.url}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex min-h-11 items-center font-mono text-xs text-primary"
        >
          {t.ref}
        </a>
      ) : (
        <span className="font-mono text-xs text-ink-2">{t.ref}</span>
      )}
      <span className="min-w-0 flex-1 text-ink-2">{t.title}</span>
      <span className="text-xs text-muted-foreground">{t.why}</span>
    </li>
  );
  return (
    <div className="mb-1.5 ml-7 flex flex-col gap-1 rounded-md bg-muted/60 px-3 py-2 text-sm">
      <p className={cn("font-medium", tone)}>
        {check.state === "done" && <span aria-hidden="true">✓ </span>}
        {check.summary}
      </p>
      {first.length > 0 && <ul className="flex flex-col">{first.map(ticket)}</ul>}
      {rest.length > 0 && (
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-xs text-primary">
            and {rest.length} more
          </summary>
          <ul className="flex flex-col">{rest.map(ticket)}</ul>
        </details>
      )}
    </div>
  );
}

/**
 * A later day gone to with the arrows or the date (#482): your update for it, written ahead
 * (new, or yours to change), or why there's none to write.
 */
function LaterDay({
  hidden,
  day,
  feed,
  group,
  name,
  avatarUrl,
  myId,
  context,
  refTeam,
  openSignal,
  onPosted,
  onDeleted,
}: {
  /** Another day is shown: kept mounted, so what's typed here is kept (#482 review). */
  hidden: boolean;
  day: string;
  feed: StandupFeed;
  group: string;
  name: string | null;
  avatarUrl: string | null;
  myId: number;
  context: ComponentProps<typeof StandupForm>["context"];
  refTeam: ComponentProps<typeof StandupForm>["refTeam"];
  /** Write it now or Edit asked for this day: the form opens, focus on it. */
  openSignal: number;
  onPosted: () => void;
  onDeleted: () => void;
}) {
  const written = feed.me.aheads.find((a) => a.date === day) ?? null;
  // A day you don't work can be written for all the same (#513), when asked.
  const [anyway, setAnyway] = useState(false);
  const works = feed.me.aheadDays.includes(day) || Boolean(written?.offDay) || anyway;
  // Within the days the server takes (#514 review): the team's today, not only yours.
  const writable =
    (!feed.me.aheadFrom || day >= feed.me.aheadFrom) &&
    (!feed.me.aheadUntil || day <= feed.me.aheadUntil);
  // Edit on its line: the form below opens.
  const [editAsk, setEditAsk] = useState(0);
  // Deleted: once the feed says it's gone, the form starts again, empty.
  const deleting = useRef(false);
  const [fresh, setFresh] = useState(0);
  useEffect(() => {
    if (written || !deleting.current) return;
    deleting.current = false;
    setFresh((n) => n + 1);
  }, [written]);
  return (
    <div hidden={hidden} className="flex flex-col gap-3">
      {written && (
        // When it posts (or that it won't), with Delete (#482 review).
        <AheadRow
          ahead={written}
          standupDay={works}
          group={group}
          onEdit={() => setEditAsk((n) => n + 1)}
          onDeleted={() => {
            deleting.current = true;
            onDeleted();
          }}
        />
      )}
      {!works && (
        <p className="rounded-xl border border-border bg-card px-4 py-3">
          {longDay(day)} isn't a day you work (time off, a holiday, a day off in your pattern, or
          not one of the team's days), so no update is due.{" "}
          {writable && (
            <Button
              variant="link"
              className="h-auto min-h-11 px-0 align-baseline"
              onClick={() => setAnyway(true)}
            >
              {written ? "Post it anyway" : "Write one anyway"}
            </Button>
          )}
        </p>
      )}
      {works && (
        // Only for a day you work: a day you no longer do won't post, so it isn't edited.
        <StandupForm
          key={fresh}
          hidden={false}
          startOpen
          group={group}
          today={day}
          name={name}
          avatarUrl={avatarUrl}
          myId={myId}
          context={context}
          existing={
            written ? { ...written, gitlabUserId: myId, notWorking: false, editedAt: null } : null
          }
          ahead={{
            share: written?.share ?? null,
            next: day === feed.me.nextDay,
            anyway: !feed.me.aheadDays.includes(day),
          }}
          onPosted={onPosted}
          myDays={feed.me.standupDays}
          refTeam={refTeam}
          openSignal={openSignal + editAsk}
        />
      )}
    </div>
  );
}

/**
 * Your next standup day's update (#214): written ahead (with Edit and Delete), or an offer to
 * write it now.
 */
function AheadLine({
  aheads,
  days,
  today,
  todayIsStandupDay,
  group,
  onWrite,
  onDeleted,
}: {
  /** What you've written ahead, by day. */
  aheads: readonly StandupAhead[];
  /** The days you work in the next two weeks (#478): the days you can write for (#253). */
  days: readonly string[];
  today: string;
  /** Today is one of your working standup days: one written for today still posts. */
  todayIsStandupDay: boolean;
  group: string;
  onWrite: (date: string) => void;
  onDeleted: () => void;
}) {
  const id = useId();
  const free = days.filter((d) => !aheads.some((a) => a.date === d));
  const [pick, setPick] = useState(free[0] ?? "");
  const chosen = free.includes(pick) ? pick : (free[0] ?? "");
  return (
    <div className="flex flex-col gap-2">
      {aheads.map((a) => (
        <AheadRow
          key={a.date}
          ahead={a}
          standupDay={
            days.includes(a.date) || Boolean(a.offDay) || (a.date === today && todayIsStandupDay)
          }
          group={group}
          onEdit={() => onWrite(a.date)}
          onDeleted={onDeleted}
        />
      ))}
      {free.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Label htmlFor={`${id}-day`} className="font-normal">
            {aheads.length
              ? "Busy on another day you work? Write ahead for"
              : "Busy on a day you work? Write your update ahead for"}
          </Label>
          <select
            id={`${id}-day`}
            className="h-11 rounded-md border border-input bg-card px-2 text-foreground"
            value={chosen}
            onChange={(e) => setPick(e.target.value)}
          >
            {free.map((d) => (
              <option key={d} value={d}>
                {longDay(d)}
              </option>
            ))}
          </select>
          <Button variant="outline" className="min-h-11" onClick={() => onWrite(chosen)}>
            Write it now
          </Button>
        </div>
      )}
    </div>
  );
}

/** One update written ahead: when it posts, with Edit and Delete. */
function AheadRow({
  ahead,
  standupDay,
  group,
  onEdit,
  onDeleted,
}: {
  ahead: StandupAhead;
  /** Its day is still one of your standup days (no time off since). */
  standupDay: boolean;
  group: string;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-2">
      <span>
        <span aria-hidden="true">✓ </span>
        {standupDay
          ? `Your update for ${longDay(ahead.date)} is written: only you see it until that day starts, when it posts.`
          : `You wrote an update for ${longDay(ahead.date)}, which isn't one of your working standup days any more: it won't be posted unless that changes.`}
      </span>
      <span className="flex flex-wrap gap-1">
        {standupDay && (
          <IconAction
            icon={Pencil}
            label={`Edit your update for ${longDay(ahead.date)}`}
            onClick={onEdit}
          />
        )}
        <IconAction
          icon={Trash2}
          label={`Delete your update for ${longDay(ahead.date)}`}
          disabled={deleting}
          onClick={() => {
            setError(null);
            setDeleting(true);
            deleteStandup(window.confirm.bind(window), group, ahead.date, true)
              .then((gone) => gone && onDeleted())
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : "Couldn't delete it"),
              )
              .finally(() => setDeleting(false));
          }}
        />
      </span>
      {error && (
        <p role="alert" className="basis-full text-sm text-warn-ink">
          {error}
        </p>
      )}
    </div>
  );
}

function TodoCard({
  title,
  to,
  group,
  action,
  children,
}: {
  title: string;
  to: Page;
  group: string;
  action: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <h3 id={id} className="font-bold">
        {title}
      </h3>
      <div className="max-w-[75ch]">{children}</div>
      <a
        href={pageHref(to, group)}
        className="inline-flex min-h-11 items-center self-start text-primary underline"
        onClick={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          openPage(to, group);
        }}
      >
        {action}
      </a>
    </section>
  );
}

/** "Next: Retro on Fri 11 Dec (Sprint 3)", for when everything's done (#189). */
export function nextRitualLine(next: NextRituals | null, today: string): string | null {
  const coming = [
    next?.retro && { name: "Retro", ...next.retro },
    next?.session && { name: "Sprint session", ...next.session },
    next?.refinement && { name: "Refinement meeting", ...next.refinement },
  ]
    .filter((r): r is NonNullable<typeof r> & { name: string } => Boolean(r))
    .filter((r) => r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const first = coming[0];
  if (!first) return null;
  const when = first.date === today ? "today" : `on ${longDay(first.date)}`;
  return `Next: ${first.name} ${when} (${first.milestone.title}).`;
}

function CheckRow({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    // The whole row is the target: 44 px tall, as AGENTS.md asks.
    <div className="flex min-h-11 items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(v === true)}
      />
      {/* Its words are read whether or not its box can be ticked (#597): not dimmed with it. */}
      <Label
        htmlFor={id}
        className="min-h-11 leading-snug font-normal text-ink-2 peer-disabled:opacity-100"
      >
        {children}
      </Label>
    </div>
  );
}

/** "what got done", "what's next", or both, for the no-ticket dialog (#493). */
const partNames = (parts: readonly StandupPart[]) =>
  parts.map((p) => (p === "done" ? "what got done" : "what's next")).join(" and ");

/** The sprint's open tickets and the person's merge requests, as things a standup mentions. */
function refChoices(context: Context, myUsername: string | null | undefined): RefChoice[] {
  return ticketRefChoices(context.items, context.mergeRequests, myUsername);
}

function StandupForm({
  hidden,
  group,
  today,
  name,
  avatarUrl = null,
  myId,
  context,
  existing,
  onPosted,
  myDays,
  refTeam,
  openSignal = 0,
  onFold,
  ahead = null,
  past = null,
  startOpen = false,
}: {
  /** Open from the start: a later day gone to on purpose, to write for it (#482). */
  startOpen?: boolean;
  /**
   * For a past day (#452), posted late or changed: `today` is that day; `milestone` is the
   * sprint it was in.
   */
  past?: { milestone: string | null } | null;
  /**
   * Written ahead for one of your standup days (#214, #253): `today` is that day; what it
   * shares is kept until it posts. `next`: it's your next standup day.
   */
  ahead?: {
    share: { chat: boolean; comment: boolean } | null;
    next?: boolean;
    /** A day you don't work (#513): written to post all the same. */
    anyway?: boolean;
  } | null;
  /** Opens the form each time it changes (someone asked to edit or post). */
  openSignal?: number;
  /** Folded by its own Hide (Today then stops editing). */
  onFold?: () => void;
  /** For previews' links (#179) and @ suggestions (#186). */
  refTeam: Parameters<typeof refContext>[0] & {
    peopleChoices: readonly PersonChoice[];
    myChoices: readonly RefChoice[];
  };
  /** My standup days (#133), from the feed; null if not known. */
  myDays: readonly boolean[] | null;
  hidden: boolean;
  group: string;
  today: string;
  name: string | null;
  /** Your GitLab picture (#212). */
  avatarUrl?: string | null;
  myId: number;
  context: Context;
  existing: Standup | null;
  onPosted: () => void;
}) {
  const id = useId();
  // Away: known for today only; a past day (#452) can be posted for anyway.
  const off = context.availability && !past ? offReason(context.availability, myId, today) : null;
  // Open when you're due to post; folded when you're away, it isn't your standup day, or
  // it's posted (#201). Folded, the header says why.
  const notToday = Boolean(myDays && !myDays[weekdayIndex(today)]);
  // Follows what you need to do (posted elsewhere, say, it folds) until you open or fold it.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? (startOpen || (!ahead && !off && !notToday && !existing));
  const postedAt = existing
    ? new Date(existing.postedAt ?? existing.updatedAt).toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  // Posted on another day than its own (#452): said with that day.
  const postedOn =
    existing && past
      ? (() => {
          const at = new Date(existing.postedAt ?? existing.updatedAt);
          const local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
          return local === today ? postedAt : `${longDay(local)}, ${postedAt}`;
        })()
      : postedAt;
  const setOpen = (v: boolean) => {
    setChosen(v);
    if (!v) onFold?.();
  };
  // Asked to edit (Today's "Edit", "Post one anyway"): each ask opens it once.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!openSignal) return;
    setChosen(true);
    // Written ahead (#474 review): the button that opened it is gone, so focus goes here.
    if (ahead) requestAnimationFrame(() => heading.current?.focus());
  }, [openSignal, ahead]);
  const folded = ahead
    ? existing
      ? `Written ahead: it posts when ${longDay(today)} starts`
      : ahead.next
        ? `For ${longDay(today)}, the next day you work`
        : `For ${longDay(today)}`
    : existing
      ? existing.notWorking
        ? past
          ? "Marked not working that day"
          : "Marked not working today"
        : `Posted ${past && postedOn !== postedAt ? "" : "at "}${postedOn}`
      : past
        ? notToday
          ? "Not one of your standup days; you can still post"
          : "Not posted"
        : off
          ? `You're away ${ahead ? longDay(today) : "today"}: no need to post`
          : notToday
            ? "Not one of your standup days"
            : "Not posted yet";
  // A missing estimate is a to-do, not a risk to the sprint (#536 review): it doesn't colour
  // the suggested level or fill the at-risk quick picks.
  const risks = context.suggestion?.reasons.filter((r) => r.rule !== "unestimated") ?? [];
  const suggested = context.suggestion ? worst(risks.map((r) => r.level)) : null;
  const [tickets, setTickets] = useState<string[]>(existing?.tickets ?? []);
  // Each picked ticket's tags as you set them (#404); otherwise where your text names it.
  const [tagSet, setTagSet] = useState<Record<string, { done: boolean; next: boolean }>>(() =>
    // Said, even as none: as kept. Never said (an older update): from the text, as shown.
    existing && (existing.doneTickets != null || existing.nextTickets != null)
      ? Object.fromEntries(
          existing.tickets.map((r) => [
            r,
            {
              done: Boolean(existing.doneTickets?.includes(r)),
              next: Boolean(existing.nextTickets?.includes(r)),
            },
          ]),
        )
      : {},
  );
  const tagOf = (ref: string) => {
    const set = tagSet[ref];
    if (set) return set;
    const said = { done: namesTicket(done, ref), next: namesTicket(next, ref) };
    // Picked but named nowhere: worked on, so the last update's.
    return said.done || said.next ? said : { done: true, next: false };
  };
  const setTag = (ref: string, which: "done" | "next", on: boolean) =>
    setTagSet((x) => ({ ...x, [ref]: { ...tagOf(ref), [which]: on } }));
  const [done, setDone] = useState(existing?.done ?? "");
  const [next, setNext] = useState(existing?.next ?? "");
  const [blockers, setBlockers] = useState(existing?.blockers ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  // Files (#506): the button adds to Notes; pasted or dropped, to that field.
  const attach = useAttach({
    group,
    text: `${done} ${next} ${blockers} ${notes}`,
    onAttached: (md) => setNotes((t) => withLine(t, md)),
    label: "Attach a file to Notes",
  });
  // The team asks each update to name its tickets (#491): a part with none is asked about on
  // Post (#493), and posted as not on a ticket if the person says so.
  const needTickets = context.settingsLoaded && context.standup.requireTickets;
  const [askNoTicket, setAskNoTicket] = useState<StandupPart[] | null>(null);
  // Parts already said to be not on a ticket, in a posted update or a draft (#493 review):
  // an edit doesn't ask about them again.
  const [saidNoTicket, setSaidNoTicket] = useState<StandupPart[]>(existing?.noTicket ?? []);
  const pickTicket = useRef(false);
  const ticketsBox = useRef<HTMLFieldSetElement>(null);
  // Today's suggestion is about today: never picked for an earlier day (#452).
  const [rag, setRag] = useState<RagLevel | null>(existing?.rag ?? (past ? null : suggested));
  const [showAll, setShowAll] = useState(false);
  const [toChat, setToChat] = useState(ahead?.share?.chat ?? false);
  const [toTickets, setToTickets] = useState(ahead?.share?.comment ?? false);
  const chatReady = context.integrations?.chat.configured ?? false;
  const commentsReady = context.integrations?.comments.available ?? false;
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  // From Health, else Availability; never "everyone" when it isn't known.
  const myUsername =
    context.suggestion?.username ??
    context.availability?.people.find((p) => p.gitlabUserId === myId)?.username;
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  // The order stays put while you tap: what was picked when the form opened leads.
  const [pinned] = useState(() => existing?.tickets ?? []);
  // Picked first, then yours (issues and merge requests), then everyone's when asked; a
  // sprint can hold hundreds, so only a few show until asked for more.
  const {
    shown: choices,
    more,
    total,
  } = ticketChoices<{
    ref: string;
    title: string;
    webUrl: string | null;
  }>({
    items: context.items,
    mergeRequests: context.mergeRequests,
    picked: tickets,
    myUsername,
    showAll,
    query,
    expanded,
    pinned,
    missing: (ref) => ({ ref, title: "Not open in this sprint any more", webUrl: null }),
    // What you're on first, then what to pick up next, soonest due (#404).
    rank: (i) => {
      const item = context.items.find((x) => x.ref === i.ref);
      if (!item) return [3, "~"];
      const status = ticketStatus(item, context.statusLabels).status;
      // On it: in progress, in review, or held up (blocked, waiting) after starting.
      const at = ["in_progress", "review", "blocked", "waiting"].includes(status)
        ? 0
        : status === "done"
          ? 2
          : 1;
      return [at, plannedDue(item, context.dueDateMeans) ?? "~"];
    },
  });
  const mentionable = refChoices(context, myUsername);
  const previewCtx = refContext(refTeam, tickets);
  const assist = useAssist(group);
  // Amber or red: the third field asks what would help (#134).
  const asking = rag === "amber" || rag === "red" ? rag : null;
  const helpRequired = rag === "red" && context.standup.requireHelpOnRed;
  // Only when the team's settings are known; otherwise the server says (#157).
  const needDoneNext = context.settingsLoaded && context.standup.requireDoneNext;
  const gitlabUrl = useContext(GitLabUrlContext);
  // Tickets behind the suggestion, not yet in the text: quick picks for what's at risk.
  const atRisk = [...new Set(past ? [] : risks.flatMap((r) => r.refs))]
    .filter((ref) => !writesRef(blockers, shortRef(ref, group)))
    .slice(0, 5);

  // A draft (#440): kept for the day, unposted; brought back when nothing's posted yet.
  const [draftAt, setDraftAt] = useState<string | null>(null);
  const draftUrl = `/api/v1/standups/mine/draft?${new URLSearchParams({
    group,
    date: today,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  })}`;
  const draftOk = !ahead && !existing;
  // What's in the form now, for a draft arriving later: read when it arrives (#441 review).
  const typed = useRef({ done, next, blockers, notes, tickets });
  typed.current = { done, next, blockers, notes, tickets };
  const shownRef = useRef(open && !hidden);
  shownRef.current = open && !hidden;
  useEffect(() => {
    if (!draftOk) return;
    let live = true;
    fetchParsed(draftUrl, (v) => StandupDraftSchema.parse(v).draft)
      .then((d) => {
        if (!live) return;
        // None (any more): no saved time to show.
        if (!d) {
          setDraftAt(null);
          return;
        }
        // Only into an empty form: never over what's being typed.
        const t = typed.current;
        if (
          t.done.trim() ||
          t.next.trim() ||
          t.blockers.trim() ||
          t.notes.trim() ||
          t.tickets.length
        )
          return;
        setTickets(d.tickets);
        setTagSet(
          d.doneTickets != null || d.nextTickets != null
            ? Object.fromEntries(
                d.tickets.map((r) => [
                  r,
                  {
                    done: Boolean(d.doneTickets?.includes(r)),
                    next: Boolean(d.nextTickets?.includes(r)),
                  },
                ]),
              )
            : {},
        );
        setDone(d.done);
        setNext(d.next);
        setSaidNoTicket(d.noTicket ?? []);
        setBlockers(d.blockers);
        setNotes(d.notes);
        if (d.rag) setRag(d.rag);
        setDraftAt(d.savedAt);
        // Said only where it's seen: not into a folded or hidden form.
        if (shownRef.current) setStatus("Your draft is back: post it when it's ready.");
      })
      .catch(() => undefined); // a draft is a help, not a must
    return () => {
      live = false;
    };
    // Once per day and form: later typing is the person's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftUrl, draftOk]);
  const saveDraft = async () => {
    setBusy(true);
    setStatus("");
    try {
      const d = StandupDraftSchema.parse(
        await send("PUT", draftUrl, {
          tickets,
          doneTickets: tickets.filter((r) => tagOf(r).done),
          nextTickets: tickets.filter((r) => tagOf(r).next),
          noTicket: saidNoTicket,
          done,
          next,
          blockers,
          notes,
          rag,
        }),
      ).draft;
      setDraftAt(d?.savedAt ?? null);
      setStatus("Draft saved. Only you can see it; post it when it's ready.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const discardDraft = async () => {
    if (!window.confirm("Discard your draft? What's written in the form stays until you leave."))
      return;
    setBusy(true);
    try {
      await send("DELETE", draftUrl);
      setDraftAt(null);
      setStatus("Draft discarded.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** Post; `noTicket`: the parts the person said aren't on a ticket, in the dialog (#493). */
  const post = async (noTicket: StandupPart[] = saidNoTicket, asked = false) => {
    // Done and Doing next are the update (#157); blockers only when there are some.
    if (needDoneNext && (!done.trim() || !next.trim())) {
      setStatus("Say what got done and what's next before posting (blockers are optional).");
      return;
    }
    if (helpRequired && !blockers.trim()) {
      setStatus(`Red needs "What would help": ${context.standup.redPrompt}`);
      return;
    }
    if (needTickets) {
      const missing = partsWithoutTicket({
        tickets,
        doneTickets: tickets.filter((r) => tagOf(r).done),
        nextTickets: tickets.filter((r) => tagOf(r).next),
        noTicket,
      });
      if (missing.length) {
        setAskNoTicket(missing);
        return;
      }
    }
    setBusy(true);
    setStatus("");
    try {
      const posted = StandupPostedSchema.parse(
        await send(
          "PUT",
          `/api/v1/standups/mine?${new URLSearchParams({
            group,
            date: today,
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
          })}`,
          {
            // Written ahead: the sprint its own day is in, maybe the next (#482 review).
            milestone: past
              ? past.milestone
              : ahead
                ? (sprintOn(context.milestones, today)?.id ?? null)
                : (context.milestone?.id ?? null),
            tickets,
            doneTickets: tickets.filter((r) => tagOf(r).done),
            nextTickets: tickets.filter((r) => tagOf(r).next),
            // Only while the team asks (#491 review): its boxes show only then.
            // Kept while the team asks, or when just asked in the dialog.
            noTicket: needTickets || asked ? noTicket : [],
            ...(ahead?.anyway && { anyway: true }),
            done,
            next,
            blockers,
            notes,
            rag,
            // Being away comes from Availability now; posting means you worked.
            notWorking: false,
            share: {
              // An earlier day's update is never shared (#452).
              chat: !past && toChat && chatReady,
              comment: !past && toTickets && commentsReady,
            },
          },
        ),
      );
      setStatus(
        posted.ahead
          ? `Saved. Only you can see it until ${longDay(posted.date)} starts, when it posts.`
          : postedMessage(posted),
      );
      // Posting removed the day's draft (#440).
      if (!posted.ahead) setDraftAt(null);
      // Sharing is per post: an update shouldn't post to the chat or the tickets again. One
      // written ahead hasn't shared yet: what you picked stays picked.
      if (!posted.ahead) {
        setToChat(false);
        setToTickets(false);
      }
      onPosted();
    } catch (err) {
      // The rule turned on since the page loaded, or settings didn't load (#493 review): ask.
      const missing = partsWithoutTicket({
        tickets,
        doneTickets: tickets.filter((r) => tagOf(r).done),
        nextTickets: tickets.filter((r) => tagOf(r).next),
        noTicket,
      });
      if (/^Pick the ticket for /.test((err as Error).message) && missing.length) {
        setAskNoTicket(missing);
      } else setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      aria-labelledby={`${id}-h`}
      hidden={hidden}
      className="flex min-w-0 flex-col gap-5 rounded-xl border border-border bg-card p-5"
      onSubmit={(e) => {
        e.preventDefault();
        // Not while a file is still uploading (#515 review): its link isn't in yet.
        if (attach.busy) return;
        void post();
      }}
    >
      {askNoTicket && (
        // A part with no ticket (#493): post it as not on one, or go back and pick one.
        <Dialog open onOpenChange={(o) => !o && setAskNoTicket(null)}>
          <DialogContent
            className="sm:max-w-md"
            onCloseAutoFocus={(e) => {
              // Pick a ticket: on to Your tickets, not back to Post (#493 review).
              if (!pickTicket.current) return;
              pickTicket.current = false;
              e.preventDefault();
              ticketsBox.current?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>No ticket for {partNames(askNoTicket)}</DialogTitle>
              <DialogDescription>
                Your team asks each update to name its tickets. If this was work without one, like a
                meeting, support or training, post it anyway: the team sees "Not on a ticket" there.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  pickTicket.current = true;
                  setAskNoTicket(null);
                }}
              >
                Pick a ticket
              </Button>
              <Button
                type="button"
                className="min-h-11"
                onClick={() => {
                  const parts = [...new Set([...saidNoTicket, ...askNoTicket])];
                  setSaidNoTicket(parts);
                  setAskNoTicket(null);
                  void post(parts, true);
                }}
              >
                Post anyway
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <div className="flex flex-wrap items-center gap-2.5">
        {name && <Avatar name={name} url={avatarUrl} />}
        <h3
          ref={heading}
          tabIndex={-1}
          id={`${id}-h`}
          className="text-[17px] font-bold outline-none"
        >
          {ahead || past
            ? `Your update for ${longDay(today)}`
            : name
              ? `Your update, ${name}`
              : "Your update"}
        </h3>
        {!open && <span className="text-sm text-muted-foreground">{folded}</span>}
        {/* Folded when there's nothing you need to do here (#201). */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto min-h-11"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen(!open)}
        >
          {open ? "Hide" : existing ? "Show" : "Write"}
          {/* Two forms can be open at once (#474 review): each says which day it's for. */}
          <span className="sr-only">
            {ahead || past ? ` your update for ${longDay(today)}` : " your update"}
          </span>
        </Button>
      </div>
      <div id={`${id}-body`} hidden={!open} className="flex flex-col gap-5">
        {ahead && (
          <p className="text-sm text-muted-foreground">
            Written ahead: only you can see it until {longDay(today)} starts. Then it posts, with
            the sharing you pick here, and the team is told about any @mentions. Until then you can
            change or delete it.
          </p>
        )}
        {existing && !ahead && !past && (
          <p className="text-sm text-muted-foreground">
            Posted at {postedAt}; you can change it until the end of the day.
            {existing.notWorking &&
              " You marked today as not working; posting an update replaces that."}
          </p>
        )}
        {past && (
          <p className="text-sm text-muted-foreground">
            {existing
              ? `Posted ${postedOn !== postedAt ? "" : "at "}${postedOn}. Saving changes it for ${longDay(today)}; the team sees the change.`
              : `Posting now adds it to ${longDay(today)}, with the time you posted it.`}
            {existing?.notWorking &&
              ` You marked ${longDay(today)} as not working; posting an update replaces that.`}{" "}
            Your newest update stays what Health shows for the sprint.
          </p>
        )}
        {off && (
          <p className="rounded-lg bg-secondary px-3.5 py-3 text-ink-2 [&_a]:text-primary [&_a]:underline">
            {/* Written ahead, it's that day, not today (#514 review). */}
            <strong className="font-semibold">
              You're away {ahead ? `on ${longDay(today)}` : "today"}:
            </strong>{" "}
            {off}, as set in{" "}
            <a
              href={pageHref("availability", group)}
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                openPage("availability", group);
              }}
            >
              Availability
            </a>
            . There's no need to post, and it won't count as missed. Working anyway? Post as usual.
          </p>
        )}
        {!off && myDays && !myDays[weekdayIndex(today)] && (
          <p className="rounded-lg bg-secondary px-3.5 py-3 text-ink-2">
            <strong className="font-semibold">No standup today:</strong>{" "}
            {myDays.some(Boolean)
              ? `your standup days are ${describeDays(myDays)}.`
              : "you don't post standups in this team."}{" "}
            It won't count as missed. You can still post.
          </p>
        )}
        {(context.standup.time || context.standup.mode === "meeting") && (
          <p className="-mt-2 text-sm text-muted-foreground">
            {context.standup.mode === "meeting" ? "Standup meeting" : "Usual standup time"}
            {context.standup.time ? ` at ${context.standup.time}` : ""}
            {context.standup.timeZone ? ` (${context.standup.timeZone})` : ""}.
          </p>
        )}
        {context.standup.postBy && (
          // The team's deadline (#183, #201), where you post; leads can change it.
          <p className="-mt-2 text-sm text-muted-foreground [&_a]:text-primary [&_a]:underline">
            Post by {context.standup.postBy}
            {context.standup.timeZone ? ` (${context.standup.timeZone})` : ""}, the team's deadline.
            {context.integrations?.editable && (
              <>
                {" "}
                <SettingsLink group={group} section="standups" className="">
                  Change it in Settings
                </SettingsLink>
              </>
            )}
          </p>
        )}

        {/* Two columns on wide screens (#201): what you write, and what you decide and post. */}
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col gap-5">
            <p id={`${id}-refs`} className="-mb-1 text-sm text-muted-foreground">
              Type <kbd className="font-mono">#</kbd> for an issue or{" "}
              <kbd className="font-mono">!</kbd> for a merge request to mention it; it links to
              GitLab. <kbd className="font-mono">@name</kbd> asks a teammate. {MARKDOWN_HINT}
              {(needDoneNext || helpRequired) && (
                <>
                  {" "}
                  {/* Each field announces "required" itself, so screen readers skip this (#167). */}
                  <span aria-hidden="true">
                    Fields marked <span className="text-destructive">*</span> are required.
                  </span>
                </>
              )}
            </p>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-3">
              <Field
                label="Done since last update"
                required={needDoneNext}
                value={done}
                onChange={setDone}
                onFiles={
                  attach.onFiles &&
                  ((files) => attach.onFiles?.(files, (md) => setDone((t) => withLine(t, md))))
                }
                placeholder={STANDUP_HINTS.done}
                choices={mentionable}
                group={group}
                hintId={`${id}-refs`}
                ctx={previewCtx}
                people={refTeam.peopleChoices}
              />
              <Field
                label="Doing next"
                required={needDoneNext}
                value={next}
                onChange={setNext}
                onFiles={
                  attach.onFiles &&
                  ((files) => attach.onFiles?.(files, (md) => setNext((t) => withLine(t, md))))
                }
                placeholder={STANDUP_HINTS.next}
                choices={mentionable}
                group={group}
                hintId={`${id}-refs`}
                ctx={previewCtx}
                people={refTeam.peopleChoices}
              />
              <Field
                label={helpLabel(rag)}
                required={helpRequired}
                value={blockers}
                onChange={setBlockers}
                onFiles={
                  attach.onFiles &&
                  ((files) => attach.onFiles?.(files, (md) => setBlockers((t) => withLine(t, md))))
                }
                placeholder={
                  rag === "amber"
                    ? context.standup.amberPrompt
                    : rag === "red"
                      ? context.standup.redPrompt
                      : STANDUP_HINTS.blockers
                }
                choices={mentionable}
                group={group}
                hintId={`${id}-refs`}
                ctx={previewCtx}
                people={refTeam.peopleChoices}
              />
            </div>
            {/* Anything beyond the three (#179): optional, full width. */}
            <Field
              label="Notes (optional)"
              maxLength={STANDUP_NOTES_MAX}
              value={notes}
              onChange={setNotes}
              onFiles={
                attach.onFiles &&
                ((files) => attach.onFiles?.(files, (md) => setNotes((t) => withLine(t, md))))
              }
              placeholder="Anything else: a decision, links, a checklist for the team…"
              choices={mentionable}
              group={group}
              hintId={`${id}-refs`}
              ctx={previewCtx}
              people={refTeam.peopleChoices}
            />
            {attach.button}
            {assist?.available && assist.standups && (
              <TidyUp
                group={group}
                done={done}
                next={next}
                blockers={blockers}
                rag={rag}
                model={assist.model}
                onUse={(v) => {
                  setDone(v.done);
                  setNext(v.next);
                  setBlockers(v.blockers);
                }}
              />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-5 xl:border-l xl:border-line-soft xl:pl-6">
            <fieldset ref={ticketsBox} tabIndex={-1} className="flex flex-col gap-2">
              <legend className="mb-2 font-semibold">
                Your tickets{" "}
                <span className="font-normal text-muted-foreground">
                  (what you're on first, then what to pick up next
                  {context.dueDateMeans === "plan" && ", soonest due"}: tap the ones this update is
                  about, and mark each Last update, Doing next or both)
                </span>
              </legend>
              {/* Only worth a filter once there's more than a screenful to pick from. */}
              {(total > TICKET_CHOICES_SHOWN || query) && (
                <div className="flex max-w-sm flex-col gap-1">
                  <Label htmlFor={`${id}-filter`} className="text-sm">
                    Filter by number or title
                  </Label>
                  <Input
                    id={`${id}-filter`}
                    type="search"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setExpanded(false);
                    }}
                    placeholder="E.g. core#12 or parser"
                  />
                </div>
              )}
              {choices.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  {query
                    ? "Nothing in this sprint matches that."
                    : !context.milestone
                      ? "No active sprint."
                      : myUsername
                        ? "No open tickets of yours in this sprint."
                        : "Your tickets couldn't be matched to you; show everyone's to pick from them."}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {choices.map((i) => {
                  const on = tickets.includes(i.ref);
                  // The ticket toggles; the icon next to it opens the issue in GitLab (a sibling
                  // link, so the two never nest).
                  return (
                    <div
                      key={i.ref}
                      // The same border width either way, and the picked outline drawn outside the
                      // box (see RAG): tapping never changes a chip's size, so nothing around it moves.
                      className={cn(
                        "flex flex-col overflow-hidden rounded-[10px] border",
                        on
                          ? "border-primary bg-accent outline outline-primary"
                          : "border-input bg-card",
                      )}
                    >
                      <div className="flex items-stretch">
                        <button
                          type="button"
                          aria-pressed={on}
                          onClick={() =>
                            setTickets(
                              on ? tickets.filter((t) => t !== i.ref) : [...tickets, i.ref],
                            )
                          }
                          className="flex min-h-11 flex-col py-1.5 pr-2 pl-3 text-left focus-visible:-outline-offset-3"
                        >
                          <span
                            className={cn(
                              "font-mono text-xs",
                              on ? "text-accent-foreground" : "text-muted-foreground",
                            )}
                          >
                            {i.ref}
                          </span>
                          <span className="text-[13px]">{i.title}</span>
                        </button>
                        {i.webUrl && (
                          <a
                            href={i.webUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                            aria-label={`Open ${i.ref} in GitLab`}
                            title="Open in GitLab"
                            className={cn(
                              "flex w-11 flex-none items-center justify-center border-l text-muted-foreground hover:bg-muted hover:text-primary focus-visible:-outline-offset-3",
                              on ? "border-primary/30" : "border-input",
                            )}
                          >
                            <ExternalLink className="size-4" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                      {/* Picked: which part of the update it's for, or both (#404). */}
                      {on && (
                        <div
                          role="group"
                          aria-label={`${i.ref} is in`}
                          className="flex flex-wrap gap-1 border-t border-primary/30 px-2 py-1.5"
                        >
                          {(
                            [
                              ["done", "Last update"],
                              ["next", "Doing next"],
                            ] as const
                          ).map(([which, label]) => {
                            const pressed = tagOf(i.ref)[which];
                            return (
                              <button
                                key={which}
                                type="button"
                                aria-pressed={pressed}
                                onClick={() => setTag(i.ref, which, !pressed)}
                                className={cn(
                                  "min-h-11 rounded-md border px-2.5 text-xs font-medium",
                                  pressed
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-input bg-card text-ink-2",
                                )}
                              >
                                {pressed ? "✓ " : ""}
                                {label}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-x-4">
                {(more > 0 || (expanded && total > TICKET_CHOICES_SHOWN)) && (
                  <Button
                    type="button"
                    variant="link"
                    className="self-start px-0"
                    onClick={() => setExpanded(!expanded)}
                  >
                    {expanded ? "Show fewer" : `Show ${more} more`}
                  </Button>
                )}
                {context.items.length > 0 && (
                  <Button
                    type="button"
                    variant="link"
                    className="self-start px-0"
                    onClick={() => {
                      setShowAll(!showAll);
                      setExpanded(false);
                    }}
                  >
                    {showAll ? "Only my tickets" : "Show everyone's tickets"}
                  </Button>
                )}
              </div>
            </fieldset>
            <fieldset className="flex flex-col gap-2.5">
              <legend className="mb-2 font-semibold">
                {context.dueDateMeans === "finished"
                  ? "Will your tickets be done this sprint?"
                  : "Will your due dates hold?"}
              </legend>
              <RadioGroup
                value={rag ?? ""}
                onValueChange={(v) => setRag(v as RagLevel)}
                className="grid grid-cols-1 gap-2"
              >
                {(["green", "amber", "red"] as const).map((l) => (
                  <Label
                    key={l}
                    htmlFor={`${id}-${l}`}
                    className={cn(
                      "flex min-h-11 cursor-pointer items-start gap-2 rounded-[10px] px-3 py-2.5 font-normal",
                      rag === l ? RAG[l].on : "border border-input bg-card",
                    )}
                  >
                    <RadioGroupItem id={`${id}-${l}`} value={l} className="mt-0.5" />
                    <span>
                      <strong className={cn("font-bold", RAG[l].ink)}>{RAG[l].name}</strong>
                      {l === suggested && <span className="sr-only"> (suggested)</span>}
                      <span className="hidden text-xs text-muted-foreground sm:block">
                        {l === "green" && context.dueDateMeans === "finished"
                          ? "They'll be done"
                          : RAG[l].hint}
                      </span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
              {context.suggestion && (
                <p className="flex items-start gap-2 rounded-[10px] bg-secondary px-3.5 py-3 text-sm text-ink-2">
                  <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>
                    Your tickets suggest <strong>{RAG[suggested ?? "green"].name}</strong>
                    {risks.length ? `: ${risks.map((r) => r.message).join("; ")}` : ""}.
                    {suggested !== "green" &&
                      " Amber is welcome; it gives the team time to adjust."}
                  </span>
                </p>
              )}
            </fieldset>
            {asking && (
              <div className="flex flex-col gap-2 rounded-[10px] bg-secondary px-3.5 py-3 text-sm text-ink-2">
                <p id={`${id}-ask`}>
                  {RAG[asking].name} means you could use support. Say what would help, and @mention
                  who could, so they can act on it{helpRequired ? " (needed before posting)" : ""}.
                </p>
                {atRisk.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>At risk:</span>
                    {atRiskLinks(atRisk, context.items, gitlabUrl).map(({ ref, url }) => (
                      // Each with its ticket, to check before saying what would help (#400).
                      <span key={ref} className="inline-flex items-stretch gap-1">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 font-mono text-xs"
                          aria-describedby={`${id}-ask`}
                          onClick={() =>
                            setBlockers(
                              (b) =>
                                `${b.trimEnd()}${b.trim() ? "\n" : ""}${shortRef(ref, group)}: `,
                            )
                          }
                        >
                          Add {shortRef(ref, group)}
                        </Button>
                        {url && (
                          <Button asChild variant="outline" size="icon" className="size-11">
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer noopener"
                              aria-label={`Open ${shortRef(ref, group)} in GitLab`}
                              title="Open in GitLab"
                            >
                              <ExternalLink className="size-4" aria-hidden="true" />
                            </a>
                          </Button>
                        )}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
            {/* On phones the post bar sticks to the bottom, above the tab bar, as drafted. */}
            <div className="fixed inset-x-0 bottom-[68px] z-20 flex flex-col gap-1 border-t border-border bg-card px-4 py-3 md:static md:flex-row md:flex-wrap md:items-center md:gap-3 md:border-0 md:border-t md:border-line-soft md:bg-transparent md:px-0 md:pt-4 md:pb-0">
              {past && (
                <p className="text-sm text-ink-2">
                  An earlier day's update isn't posted to chat or the tickets.
                </p>
              )}
              {!past && (
                <CheckRow checked={toChat && chatReady} disabled={!chatReady} onChange={setToChat}>
                  Also post to team chat
                  {!chatReady && (
                    <span className="hidden text-muted-foreground sm:inline">
                      {" "}
                      (a lead can add the chat's webhook)
                    </span>
                  )}
                </CheckRow>
              )}
              {!past && context.standup.ticketComments && (
                <CheckRow
                  checked={toTickets && commentsReady}
                  disabled={!commentsReady}
                  onChange={setToTickets}
                >
                  Add as a comment on the tickets I picked
                  {!commentsReady && (
                    <span className="hidden text-muted-foreground sm:inline">
                      {" "}
                      (needs write access to GitLab)
                    </span>
                  )}
                </CheckRow>
              )}
              {/* Kept unposted, seen only by you (#440): not for an update already out. */}
              {!ahead && !existing && (
                <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
                  {draftAt && (
                    <span className="text-sm text-ink-2">
                      Draft saved{" "}
                      {new Date(draftAt).toLocaleTimeString("en-GB", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  )}
                  {draftAt && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => void discardDraft()}
                    >
                      Discard draft
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={busy}
                    onClick={() => void saveDraft()}
                  >
                    Save as draft
                  </Button>
                </span>
              )}
              <Button
                type="submit"
                size="lg"
                className={ahead || existing ? "sm:ml-auto" : undefined}
                disabled={busy || attach.busy || !rag}
              >
                {ahead ? `Save for ${longDay(today)}` : existing ? "Update" : "Post update"}
              </Button>
              <span aria-live="polite" className="text-sm text-muted-foreground sm:basis-full">
                {status}
              </span>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}

/** Prompts in the empty standup fields: what to write, with an example. */
const STANDUP_HINTS = {
  done: "What you finished or moved forward. E.g. Merged the login fix (core#12); load test ran.",
  next: "What you'll work on before the next update. E.g. Review Sam's MR, then start core#15.",
  blockers:
    "Anything stopping you, and who could help. E.g. Waiting on staging access from Alex. Leave empty if nothing.",
} as const;

function Field({
  label,
  value,
  onChange,
  placeholder,
  choices,
  group,
  hintId,
  required = false,
  ctx,
  maxLength,
  people,
  onFiles,
}: {
  /** Files pasted or dropped in (#506). */
  onFiles?: ((files: File[]) => void) | undefined;
  /** Who @ suggests (#186). */
  people: readonly PersonChoice[];
  maxLength?: number;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  choices: RefChoice[];
  group: string;
  /** The shared "type # or !" hint. */
  hintId: string;
  required?: boolean;
  /** For the preview's links (#179). */
  ctx: ReturnType<typeof refContext>;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="font-semibold">
        {/* The field itself is announced as required; the star is for sighted readers (#167). */}
        <span>
          {label}
          {required && (
            <span aria-hidden="true" className="text-destructive">
              {" *"}
            </span>
          )}
        </span>
      </Label>
      <WritePreview value={value} ctx={ctx} label={label}>
        <RefTextarea
          id={id}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
          choices={choices}
          groupPath={group}
          describedBy={hintId}
          required={required}
          people={people}
          {...(maxLength && { maxLength })}
          onFiles={onFiles}
        />
      </WritePreview>
    </div>
  );
}

/** "Posted." plus where it was shared, and anything that failed. */
export function postedMessage(p: StandupPosted): string {
  const parts = ["Posted."];
  if (p.shared.chat) {
    parts.push(
      p.shared.chat.draftId
        ? "The chat post is waiting for approval in the Inbox."
        : p.shared.chat.ok
          ? "Sent to the chat."
          : `The chat post failed: ${p.shared.chat.error}`,
    );
  }
  const ok = p.shared.comments.filter((c) => c.ok).map((c) => c.ref);
  const drafted = p.shared.comments.filter((c) => c.draftId).map((c) => c.ref);
  const bad = p.shared.comments.filter((c) => !c.ok && !c.draftId);
  if (drafted.length) parts.push(`Comments on ${drafted.join(", ")} are waiting in the Inbox.`);
  if (ok.length) parts.push(`Commented on ${ok.join(", ")}.`);
  for (const c of bad) parts.push(`No comment on ${c.ref}: ${c.error}.`);
  return parts.join(" ");
}

function TeamToday({
  active,
  feed,
  day,
  group,
  lead,
  onChanged,
  availability,
  refTeam,
}: {
  /** Whether the page is shown (the reading pane only loads then, #199). */
  active: boolean;
  feed: StandupFeed;
  day: string;
  group: string;
  /** Leads see which asks nobody is helping with yet (#146). */
  lead: boolean;
  onChanged: () => void;
  availability: AvailabilityResponse | null;
  /** What #12 and !34 in their text resolve against (the same for every viewer). */
  refTeam: Parameters<typeof refContext>[0] & {
    peopleChoices: readonly PersonChoice[];
    myChoices: readonly RefChoice[];
  };
}) {
  const isToday = day === feed.today;
  // offReason speaks to you; about someone else it's "not a working day".
  const offReasonFor = (id: number) =>
    availability && isToday
      ? (offReason(availability, id, day)?.replace(
          "not one of your working days",
          "not a working day",
        ) ?? null)
      : null;
  const unhelped = unhelpedAsks(feed, day);
  // A roster of the team and a reading pane for the person picked (#199).
  return (
    <TeamRoster
      active={active}
      feed={feed}
      day={day}
      group={group}
      onChanged={onChanged}
      offReasonFor={offReasonFor}
      header={
        lead && unhelped.length > 0 ? (
          <p className="rounded-lg border border-amber bg-amber-faint px-3 py-2 text-sm text-amber-ink">
            {unhelped.length === 1 ? "1 ask has" : `${unhelped.length} asks have`} nobody helping
            yet:{" "}
            {unhelped
              .map(
                (e) =>
                  feed.people.find((p) => p.gitlabUserId === e.gitlabUserId)?.name ?? "Someone",
              )
              .join(", ")}
            .
          </p>
        ) : undefined
      }
    />
  );
}

/** Whether text already names a ticket: `core#1` as a whole reference, any case. */
export function writesRef(text: string, ref: string): boolean {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.-])${escaped}(?!\\d)`, "i").test(text);
}

function AsksForYou({
  feed,
  asks,
  refTeam,
}: {
  feed: StandupFeed;
  asks: Standup[];
  refTeam: Parameters<typeof refContext>[0] & {
    peopleChoices: readonly PersonChoice[];
    myChoices: readonly RefChoice[];
  };
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-amber bg-amber-faint px-4 py-3.5"
    >
      <h3 id={`${id}-h`} className="font-bold text-amber-ink">
        {asks.length === 1
          ? "A teammate asked you for help"
          : `${asks.length} teammates asked you for help`}
      </h3>
      <ul className="flex max-w-[75ch] flex-col gap-2">
        {asks.map((e) => {
          const who = feed.people.find((p) => p.gitlabUserId === e.gitlabUserId)?.name ?? "Someone";
          return (
            <li key={`${e.gitlabUserId}:${e.date}`} className="text-ink-2">
              <UpdateLink
                group={feed.group.path}
                username={
                  feed.people.find((p) => p.gitlabUserId === e.gitlabUserId)?.username ?? ""
                }
                date={e.date}
                className="inline-flex min-h-11 items-center font-bold text-primary underline"
              >
                {who}
              </UpdateLink>{" "}
              <span className="text-sm">
                ({RAG[e.rag ?? "amber"].name}, {e.date === feed.today ? "today" : longDay(e.date)})
              </span>
              <Markdown text={e.blockers} ctx={refContext(refTeam, e.tickets)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
