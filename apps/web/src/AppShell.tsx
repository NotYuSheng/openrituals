import {
  GroupsResponseSchema,
  type Me,
  type RetroOrder,
  type RetroVoting,
  TeamSettingsSchema,
} from "@openrituals/shared";
import {
  CalendarDays,
  ChartGantt,
  ChevronDown,
  ChevronsUpDown,
  ClipboardCheck,
  Eye,
  HeartPulse,
  Inbox,
  ListChecks,
  ListFilter,
  LogOut,
  type LucideIcon,
  Menu,
  MessageCircle,
  MessagesSquare,
  Presentation,
  ScrollText,
  Settings,
  StickyNote,
  Sun,
  Users,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { CONVERSATION_SLOT, useNewConversationCount } from "./ConversationHost.js";
import {
  marksCurrent,
  openPage,
  PAGE_NAME,
  type Page,
  pageHref,
  ritualGroups,
  SECTION_HOME,
  SECTIONS,
  SETTINGS_CHANGED,
  sectionOf,
  stepWhenStore,
} from "./nav.js";
import { onSync, syncGroup } from "./sync.js";
import { THEME_CHOICES, THEME_NAMES, type ThemeChoice, useThemeChoice } from "./theme.js";
import { OPEN_WHATS_NEW } from "./WhatsNew.js";

/**
 * The app shell (#69, on shadcn/ui since #78, sidebar since #88): a left sidebar with every
 * page, the team switcher, sync status and your menu; on phones, a slim top bar with a menu
 * drawer and a bottom tab bar. Colours and type follow the design drafts.
 */

type Go = (page: Page, group: string) => void;

/** A real link that navigates in place on a plain click, and opens normally otherwise. */
export function PageLink({
  to,
  group,
  go,
  current,
  children,
  className,
  label,
  marked = true,
  params,
}: {
  to: Page;
  group: string;
  go: Go;
  current: boolean;
  children: ReactNode;
  className?: string;
  label?: string;
  /** False for a second link to the same page, so only one says "current page". */
  marked?: boolean;
  /** A request for the page in its address (#402), delivered even when it's open already. */
  params?: Record<string, string>;
}) {
  return (
    <a
      href={pageHref(to, group, params)}
      aria-current={current && marked ? "page" : undefined}
      aria-label={label}
      className={className}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (params && current) {
          // Already here: the request without another history entry (#402).
          window.history.replaceState(null, "", pageHref(to, group, params));
          window.dispatchEvent(new PopStateEvent("popstate"));
        } else if (params) openPage(to, group, params);
        else if (!current) go(to, group);
      }}
    >
      {children}
    </a>
  );
}

/** "just now", "2 min ago", "3 h ago". */
export function agoText(iso: string, now: number) {
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`;
}

export const Logo = () => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <path d="M4 6h9M8 12h12M4 18h7" />
  </svg>
);

const PAGE_ICON: Record<Page, LucideIcon> = {
  today: Sun,
  roadmap: ChartGantt,
  health: HeartPulse,
  calendar: CalendarDays,
  standup: MessagesSquare,
  prep: ClipboardCheck,
  refine: ListFilter,
  review: Eye,
  planning: ListChecks,
  retro: StickyNote,
  session: Presentation,
  availability: Users,
  settings: Settings,
  audit: ScrollText,
  inbox: Inbox,
  conversation: MessageCircle,
  update: MessagesSquare,
};

/** How many wait, in words for screen readers and as a number to see. */
/** The Inbox's count (#554): unread notifications plus drafts waiting; nothing when both are 0. */
function InboxBadge({
  unread,
  pending,
  small = false,
}: {
  unread: number;
  pending: number;
  small?: boolean;
}) {
  if (unread + pending === 0) return null;
  const said = [
    unread > 0 && `${unread} unread`,
    pending > 0 && `${pending} ${pending === 1 ? "draft" : "drafts"} waiting`,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <span
      className={cn(
        "ml-auto rounded-full bg-primary px-1.5 font-semibold text-primary-foreground",
        small ? "absolute -top-1 right-[calc(50%-22px)] text-[10px]" : "text-xs",
      )}
    >
      <span aria-hidden="true">{unread + pending}</span>
      <span className="sr-only"> {said}</span>
    </span>
  );
}

/** A sidebar link's look; the current page has an accent fill, bold text and a bar, not colour alone. */
const navLink = (on: boolean) =>
  cn(
    "relative flex min-h-11 items-center gap-3 rounded-md px-3 text-ink-2 no-underline hover:bg-muted",
    on &&
      "bg-accent font-semibold text-accent-foreground before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-primary hover:bg-accent",
  );

/**
 * The Inbox with its count (notifications and drafts, #554), in the sidebar's fixed part: at
 * the end of the scrolling list, what's waiting was below the fold.
 */
export function AlertLinks({
  page,
  group,
  go,
  pending,
  unread,
}: {
  page: Page;
  group: string;
  go: Go;
  /** Drafts waiting for approval, for the Inbox badge. */
  pending: number;
  /** Unread notifications (#173). */
  unread: number;
}) {
  const link = (p: Page, badge: ReactNode) => {
    const Icon = PAGE_ICON[p];
    return (
      <li>
        <PageLink to={p} group={group} go={go} current={page === p} className={navLink(page === p)}>
          <Icon className="size-[18px] flex-none" aria-hidden="true" />
          {PAGE_NAME[p]}
          {badge}
        </PageLink>
      </li>
    );
  };
  return (
    <nav aria-label="Waiting for you">
      <ul className="flex flex-col gap-0.5">
        {link("inbox", <InboxBadge unread={unread} pending={pending} />)}
      </ul>
    </nav>
  );
}

/** Every page in one list: Today, then Sprint, Rituals and Team with their pages. */
function NavList({
  page,
  group,
  go,
  agenda,
  retroWay,
}: {
  page: Page;
  group: string;
  go: Go;
  /** The team's session agenda (part ids), for how Rituals is grouped (#293); null until known. */
  agenda: readonly string[] | null;
  /** How the team's retros go (#374, #345), for the retro's place and steps in Rituals. */
  retroWay: { order: RetroOrder; voting: RetroVoting };
}) {
  // Drawn twice (sidebar and phone drawer), so the heading ids are unique per copy.
  const uid = useId();
  // A page listed twice (the retro, #378) says "current page" only once: the link in the group
  // of the step it has open (#426), else the first.
  const stepWhen = useSyncExternalStore(stepWhenStore.subscribe, stepWhenStore.get);
  const groups = ritualGroups(agenda, retroWay);
  const marked = new Set<Page>();
  const item = (
    p: Page,
    hint?: string,
    params?: Record<string, string>,
    /** The group it's listed in, when a page is listed in two. */
    groupId?: string,
  ) => {
    const Icon = PAGE_ICON[p];
    const on = page === p;
    const first = marksCurrent({
      said: stepWhen[p],
      listedIn: groups.filter((g) => g.pages.includes(p)).map((g) => g.id),
      group: groupId,
      first: !marked.has(p),
    });
    marked.add(p);
    return (
      <li key={p}>
        <PageLink
          to={p}
          group={group}
          go={go}
          current={on}
          marked={first}
          {...(params && { params })}
          className={navLink(on && first)}
        >
          <Icon className="size-[18px] flex-none" aria-hidden="true" />
          {p === "conversation" ? (
            <ConversationNavName />
          ) : hint ? (
            // What you do there (#378), under the name.
            <span className="flex min-w-0 flex-col py-1.5 leading-tight">
              <span>{PAGE_NAME[p]}</span>
              <span className="text-xs font-normal text-ink-2">{hint}</span>
            </span>
          ) : (
            PAGE_NAME[p]
          )}
        </PageLink>
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-0.5">{item("today")}</ul>
      {SECTIONS.map((s) => (
        <div key={s.id} className="flex flex-col gap-1">
          <h2
            id={`${uid}-${s.id}`}
            className="px-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase"
          >
            {s.name}
          </h2>
          {s.id === "rituals" ? (
            // Every day, before the session, and the session in the team's order (#293).
            groups.map((g) => (
              <div key={g.id} className="flex flex-col gap-0.5">
                <h3
                  id={`${uid}-${g.id}`}
                  className="px-3 pt-1 text-[11px] font-medium text-muted-foreground"
                >
                  {g.name}
                </h3>
                <ul aria-labelledby={`${uid}-${g.id}`} className="flex flex-col gap-0.5">
                  {g.pages.map((p) =>
                    // The retro and the Review in both groups (#413, #417): each link opens
                    // its own step.
                    item(
                      p,
                      g.hints[p],
                      p === "retro" && retroWay.order === "write_first"
                        ? { step: g.id === "session" ? "session" : "write" }
                        : p === "review"
                          ? { step: g.id === "session" ? "session" : "before" }
                          : undefined,
                      g.id === "before" || g.id === "session" ? g.id : undefined,
                    ),
                  )}
                </ul>
              </div>
            ))
          ) : (
            <ul aria-labelledby={`${uid}-${s.id}`} className="flex flex-col gap-0.5">
              {s.pages.map((p) => item(p))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

const Brand = ({ page, group, go }: { page: Page; group: string; go: Go }) => (
  <PageLink
    to="today"
    group={group}
    go={go}
    current={page === "today"}
    marked={false}
    label="OpenRituals, go to Today"
    className="inline-flex min-h-11 items-center gap-2.5 text-base font-bold text-primary no-underline"
  >
    <Logo />
    <span className="text-foreground">OpenRituals</span>
  </PageLink>
);

/** Where the last agenda seen for a team is kept, so the sidebar doesn't regroup on load. */
const agendaKey = (group: string) => `openrituals:agenda:${group}`;
const rememberedAgenda = (group: string): string[] | null => {
  try {
    const v = JSON.parse(localStorage.getItem(agendaKey(group)) ?? "null");
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
  } catch {
    return null;
  }
};

/** Whether the team writes retro cards first (#374), as last seen, so the sidebar holds still. */
const retroWayKey = (group: string) => `openrituals:retroway:${group}`;
const USUAL_RETRO = { order: "last_actions_first", voting: "dots" } as const;
const rememberedRetroWay = (group: string): { order: RetroOrder; voting: RetroVoting } => {
  try {
    const v = JSON.parse(localStorage.getItem(retroWayKey(group)) ?? "null") as {
      order?: unknown;
      voting?: unknown;
    } | null;
    return {
      order: v?.order === "write_first" ? "write_first" : "last_actions_first",
      voting: v?.voting === "decide" ? "decide" : "dots",
    };
  } catch {
    return USUAL_RETRO;
  }
};

/**
 * The team's session agenda part ids (#293), for how Rituals is grouped (null until known), and
 * whether it writes retro cards first (#378).
 */
function useAgenda(group: string): {
  agenda: string[] | null;
  retroWay: { order: RetroOrder; voting: RetroVoting };
} {
  const [agenda, setAgenda] = useState<string[] | null>(() => rememberedAgenda(group));
  const [retroWay, setRetroWay] = useState(() => rememberedRetroWay(group));
  useEffect(() => {
    // Another team: the last agenda seen for it, else the default order, until its own loads
    // (#357: a team that keeps refinement in the session doesn't see it move on every load).
    setAgenda(rememberedAgenda(group));
    setRetroWay(rememberedRetroWay(group));
    if (!group) return;
    let live = true;
    const load = () =>
      fetch(`/api/v1/team-settings?group=${encodeURIComponent(group)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((v) => {
          const parsed = TeamSettingsSchema.safeParse(
            (v as { settings?: unknown } | null)?.settings,
          );
          if (!live || !parsed.success) return;
          const ids = parsed.data.session.agenda.map((a) => a.id);
          const way = {
            order: parsed.data.cadence.retroOrder,
            voting: parsed.data.cadence.retroVoting,
          };
          setAgenda(ids);
          setRetroWay(way);
          try {
            localStorage.setItem(agendaKey(group), JSON.stringify(ids));
            localStorage.setItem(retroWayKey(group), JSON.stringify(way));
          } catch {
            // Only a convenience: the sidebar regroups once loaded anyway.
          }
        })
        .catch(() => undefined); // the default order until it loads
    void load();
    // A changed agenda in Settings regroups the sidebar at once.
    window.addEventListener(SETTINGS_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(SETTINGS_CHANGED, load);
    };
  }, [group]);
  return { agenda, retroWay };
}

/**
 * Wide screens (#88): one sidebar with every page, the team, sync status and you.
 * Phones: a slim top bar with a menu button that opens the same list as a drawer.
 */
export function Sidebar({
  page,
  group,
  go,
  me,
  onGroup,
  onSignOut,
  pending,
  unread,
}: {
  page: Page;
  group: string;
  go: Go;
  me: Me;
  onGroup: (g: string) => void;
  onSignOut: () => void;
  pending: number;
  unread: number;
}) {
  const { agenda, retroWay } = useAgenda(group);
  const [open, setOpen] = useState(false);
  // Widening past the phone layout leaves no drawer open over the sidebar.
  useEffect(() => {
    const wide = window.matchMedia("(min-width: 768px)");
    const close = () => wide.matches && setOpen(false);
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);
  return (
    <>
      {/* On a very short screen (a phone held sideways) the fixed parts leave the list no room, so
          there the whole sidebar scrolls instead (#540 review). */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-border bg-card md:flex [@media(max-height:32rem)]:overflow-y-auto">
        <div className="flex flex-col gap-3 px-3 pt-3 pb-2">
          <div className="px-1">
            <Brand page={page} group={group} go={go} />
          </div>
          <TeamSwitcher group={group} onChange={onGroup} wide />
        </div>
        <nav
          aria-label="Main"
          className="min-h-0 flex-1 overflow-y-auto px-3 py-2 [@media(max-height:32rem)]:flex-none [@media(max-height:32rem)]:overflow-visible"
        >
          <NavList page={page} group={group} go={go} agenda={agenda} retroWay={retroWay} />
        </nav>
        <div className="flex flex-col gap-2 border-t border-border p-3">
          <SyncStatus group={group} />
          <AvatarMenu me={me} onSignOut={onSignOut} wide />
          <AlertLinks page={page} group={group} go={go} pending={pending} unread={unread} />
        </div>
      </aside>
      <header className="sticky top-0 z-30 border-b border-border bg-card md:hidden">
        <div className="flex min-h-14 items-center gap-2 px-2">
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="Menu">
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 gap-0 bg-card p-0">
              <SheetHeader className="px-4 pt-3 pb-2">
                <SheetTitle className="flex min-h-11 items-center gap-2.5">
                  <span className="text-primary">
                    <Logo />
                  </span>
                  OpenRituals
                </SheetTitle>
                <SheetDescription className="sr-only">Every page of OpenRituals</SheetDescription>
              </SheetHeader>
              {/* Any link closes the drawer, the current page's too. */}
              <nav
                aria-label="Main"
                className="min-h-0 flex-1 overflow-y-auto px-3 pb-3"
                onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}
              >
                <NavList page={page} group={group} go={go} agenda={agenda} retroWay={retroWay} />
              </nav>
              <div
                className="flex flex-col gap-2 border-t border-border p-3"
                onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}
              >
                <SyncStatus group={group} />
                <AlertLinks page={page} group={group} go={go} pending={pending} unread={unread} />
              </div>
            </SheetContent>
          </Sheet>
          <span className="min-w-0 truncate font-semibold">{PAGE_NAME[page]}</span>
          <div className="ml-auto flex items-center gap-2">
            {/* The team conversation's button on phones (#557), put here by its launcher. */}
            <span id={CONVERSATION_SLOT} className="contents" />
            <TeamSwitcher group={group} onChange={onGroup} />
            <AvatarMenu me={me} onSignOut={onSignOut} />
          </div>
        </div>
      </header>
    </>
  );
}

/** The conversation's sidebar name, with how many of others' messages are new (#559). */
function ConversationNavName() {
  const n = useNewConversationCount();
  return (
    <>
      {PAGE_NAME.conversation}
      {n > 0 && (
        <span className="ml-auto rounded-full bg-destructive px-1.5 text-xs font-bold text-background">
          {n}
          <span className="sr-only"> new</span>
        </span>
      )}
    </>
  );
}

/** Phone navigation: Today · Sprint · Rituals · Team · Inbox. */
export function TabBar({
  page,
  group,
  go,
  pending,
  unread,
}: {
  page: Page;
  group: string;
  go: Go;
  pending: number;
  /** Unread notifications, counted with drafts on the Inbox tab (#554). */
  unread: number;
}) {
  const section = sectionOf(page);
  const item =
    "flex min-h-12 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-semibold no-underline";
  const mark = (on: boolean) => (
    <span className={cn("h-1 w-[22px] rounded-sm", on ? "bg-primary" : "bg-transparent")} />
  );
  const tab = (to: Page, label: string, on: boolean) => (
    <PageLink
      to={to}
      group={group}
      go={go}
      current={on}
      className={cn(item, on ? "text-accent-foreground" : "text-muted-foreground")}
    >
      {mark(on)}
      {label}
    </PageLink>
  );
  return (
    <nav
      aria-label="Main (phone)"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card px-1 pt-1.5 pb-[max(14px,env(safe-area-inset-bottom))] md:hidden"
    >
      {tab("today", "Today", page === "today")}
      {tab(SECTION_HOME.sprint, "Sprint", section === "sprint")}
      {tab(SECTION_HOME.rituals, "Rituals", section === "rituals")}
      {tab(SECTION_HOME.team, "Team", section === "team")}
      <PageLink
        to="inbox"
        group={group}
        go={go}
        current={page === "inbox"}
        className={cn(
          item,
          "relative",
          page === "inbox" ? "text-accent-foreground" : "text-muted-foreground",
        )}
      >
        {mark(page === "inbox")}
        Inbox
        <InboxBadge unread={unread} pending={pending} small />
      </PageLink>
    </nav>
  );
}

/** Your groups to pick from, or any group path typed in (empty clears the team). */
function TeamSwitcher({
  group,
  onChange,
  wide = false,
}: {
  group: string;
  onChange: (g: string) => void;
  wide?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [groups, setGroups] = useState<{ path: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState(group);
  useEffect(() => setTyped(group), [group]);
  useEffect(() => {
    if (!open || groups) return;
    // Closing the menu drops this request's answer, so a late failure can't sit above a list
    // a later request loaded.
    let live = true;
    setError(null);
    fetchParsed("/api/v1/groups", (v) => GroupsResponseSchema.parse(v))
      .then((v) => live && setGroups(v.groups))
      // Shown, and asked again the next time the menu opens.
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [open, groups]);
  const pick = (g: string) => {
    setOpen(false);
    onChange(g);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn("bg-secondary text-ink-2", wide ? "w-full justify-between" : "max-w-36")}
        >
          <span className="sr-only">Team: </span>
          <span className="truncate">{group || "Choose a team"}</span>
          {wide ? <ChevronsUpDown aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        {groups === null && !error && (
          <p className="text-sm text-muted-foreground">Loading your groups…</p>
        )}
        {error && (
          <p role="alert" className="text-sm text-warn-ink">
            Couldn't list your groups: {error}
          </p>
        )}
        {groups && groups.length > 0 && (
          <ul aria-label="Your groups" className="mb-3 max-h-80 overflow-y-auto">
            {groups.map((g) => (
              <li key={g.path}>
                <button
                  type="button"
                  aria-current={g.path === group ? "true" : undefined}
                  onClick={() => pick(g.path)}
                  className={cn(
                    "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent",
                    g.path === group && "bg-accent",
                  )}
                >
                  <strong className="font-semibold">{g.path}</strong>
                  {g.name !== g.path && (
                    <span className="truncate text-sm text-muted-foreground">{g.name}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pick(typed.trim());
          }}
          className="flex flex-col gap-1.5"
        >
          <Label htmlFor={`${id}-path`} className="text-muted-foreground">
            Or type a group path
          </Label>
          <div className="flex gap-2">
            <Input
              id={`${id}-path`}
              value={typed}
              placeholder="my-team"
              onChange={(e) => setTyped(e.target.value)}
            />
            <Button type="submit" variant="outline">
              Open
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** How fresh the team's GitLab data is, as the pages last read it. */
function SyncStatus({ group }: { group: string }) {
  const [at, setAt] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => onSync(setAt), []);
  useEffect(() => syncGroup(group), [group]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!at) return null;
  return <span className="px-1 text-[13px] text-muted-foreground">Synced {agoText(at, now)}</span>;
}

function AvatarMenu({
  me,
  onSignOut,
  wide = false,
}: {
  me: Me;
  onSignOut: () => void;
  wide?: boolean;
}) {
  const [theme, setTheme] = useThemeChoice();
  // Decorative: the button around it is named (Signed in as …).
  const avatar = <Avatar name={me.name} url={me.avatarUrl} size={44} />;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {wide ? (
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-2.5 rounded-md p-1 text-left hover:bg-muted"
          >
            {avatar}
            <span className="min-w-0 flex-1">
              <span className="sr-only">Signed in as </span>
              <span className="block truncate text-sm font-semibold">{me.name}</span>
              <span className="block truncate text-xs text-muted-foreground">@{me.username}</span>
            </span>
            <ChevronsUpDown className="size-4 text-muted-foreground" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            aria-label={`Signed in as ${me.name}`}
            className="inline-flex rounded-full"
          >
            {avatar}
          </button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={wide ? "start" : "end"}
        side={wide ? "top" : "bottom"}
        className="w-56"
      >
        <DropdownMenuLabel>
          <span className="block font-semibold">{me.name}</span>
          <span className="block text-xs font-normal text-muted-foreground">@{me.username}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {/* Light or dark (#353), on this device. */}
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Theme
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          aria-label="Theme"
          value={theme}
          onValueChange={(v) => setTheme(v as ThemeChoice)}
        >
          {THEME_CHOICES.map((c) => (
            <DropdownMenuRadioItem key={c} value={c} className="min-h-11">
              {THEME_NAMES[c]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {/* Changes to the app (#511), any time. */}
        <DropdownMenuItem
          className="min-h-11"
          onSelect={() => window.dispatchEvent(new Event(OPEN_WHATS_NEW))}
        >
          What's new
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
