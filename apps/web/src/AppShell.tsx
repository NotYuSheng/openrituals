import { GroupsResponseSchema, type Me } from "@openrituals/shared";
import { ChevronDown, Inbox, LogOut, Settings } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { fetchParsed } from "./api.js";
import {
  PAGE_NAME,
  type Page,
  pageHref,
  SECTION_HOME,
  SECTIONS,
  type Section,
  sectionOf,
} from "./nav.js";
import { onSync, resetSync } from "./sync.js";

/**
 * The app shell (#69, rebuilt on shadcn/ui in #78): top bar with the team switcher,
 * sections, sync status, inbox, settings and your avatar; the section's pages as tabs
 * underneath; on phones, a bottom tab bar. Styles follow the drafts' top bar.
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
}: {
  to: Page;
  group: string;
  go: Go;
  current: boolean;
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <a
      href={pageHref(to, group)}
      aria-current={current ? "page" : undefined}
      aria-label={label}
      className={className}
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        if (!current) go(to, group);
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

const Logo = () => (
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

/** A bar on wide screens; the brand, team and avatar on phones (one row). */
export function TopBar({
  page,
  group,
  go,
  me,
  onGroup,
  onSignOut,
}: {
  page: Page;
  group: string;
  go: Go;
  me: Me;
  onGroup: (g: string) => void;
  onSignOut: () => void;
}) {
  const section = sectionOf(page);
  return (
    <header className="border-b border-border bg-card">
      <div className="mx-auto flex min-h-15 max-w-[1360px] items-center gap-2 px-4 sm:gap-3 sm:px-6">
        <PageLink
          to="today"
          group={group}
          go={go}
          current={page === "today"}
          className="inline-flex min-h-11 items-center gap-2.5 text-base font-bold text-primary no-underline"
        >
          <Logo />
          <span className="text-foreground">OpenRituals</span>
        </PageLink>
        <TeamSwitcher group={group} onChange={onGroup} />
        <nav aria-label="Sections" className="ml-2 hidden gap-1 sm:flex">
          {SECTIONS.map((s) => (
            <PageLink
              key={s.id}
              to={SECTION_HOME[s.id]}
              group={group}
              go={go}
              current={section === s.id}
              className={cn(
                "inline-flex min-h-11 items-center rounded-md px-3 font-medium text-ink-2 no-underline hover:bg-muted",
                section === s.id &&
                  "bg-accent font-semibold text-accent-foreground hover:bg-accent",
              )}
            >
              {s.name}
            </PageLink>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <SyncStatus group={group} />
          <span
            role="img"
            aria-label="Agent inbox: comes with drafts to approve"
            title="Agent inbox: comes with drafts to approve"
            className="hidden size-11 items-center justify-center rounded-md border border-dashed border-input bg-card text-muted-foreground sm:inline-flex"
          >
            <Inbox className="size-[18px]" aria-hidden="true" />
          </span>
          <PageLink
            to="settings"
            group={group}
            go={go}
            current={page === "settings"}
            label="Settings"
            className={cn(
              "hidden size-11 items-center justify-center rounded-md border border-input bg-card text-ink-2 sm:inline-flex",
              page === "settings" && "border-primary bg-accent",
            )}
          >
            <Settings className="size-[18px]" aria-hidden="true" />
          </PageLink>
          <AvatarMenu me={me} onSignOut={onSignOut} />
        </div>
      </div>
      {section && <PageTabs section={section} page={page} group={group} go={go} />}
    </header>
  );
}

function PageTabs({
  section,
  page,
  group,
  go,
}: {
  section: Section;
  page: Page;
  group: string;
  go: Go;
}) {
  const s = SECTIONS.find((x) => x.id === section);
  if (!s) return null;
  return (
    <nav
      aria-label={`${s.name} pages`}
      className="mx-auto flex max-w-[1360px] gap-1 overflow-x-auto px-4 sm:px-6"
    >
      {s.pages.map((p) => (
        <PageLink
          key={p}
          to={p}
          group={group}
          go={go}
          current={page === p}
          className={cn(
            "inline-flex min-h-11 items-center whitespace-nowrap border-b-2 border-transparent px-3 text-ink-2 no-underline",
            page === p && "border-primary font-semibold text-accent-foreground",
          )}
        >
          {PAGE_NAME[p]}
        </PageLink>
      ))}
    </nav>
  );
}

/** Phone navigation: Today · Sprint · Rituals · Team · Inbox. */
export function TabBar({ page, group, go }: { page: Page; group: string; go: Go }) {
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
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card px-1 pt-1.5 pb-[max(14px,env(safe-area-inset-bottom))] sm:hidden"
    >
      {tab("today", "Today", page === "today")}
      {tab(SECTION_HOME.sprint, "Sprint", section === "sprint")}
      {tab(SECTION_HOME.rituals, "Rituals", section === "rituals")}
      {tab(SECTION_HOME.team, "Team", section === "team")}
      <span
        aria-disabled="true"
        title="Comes with drafts to approve"
        className={cn(item, "text-muted-foreground")}
      >
        {/* Not built yet: a dashed mark, not faded text, so the label keeps its contrast. */}
        <span className="h-0 w-[22px] border-t-2 border-dashed border-muted-foreground/60" />
        Inbox
      </span>
    </nav>
  );
}

/** Your groups to pick from, or any group path typed in (empty clears the team). */
function TeamSwitcher({ group, onChange }: { group: string; onChange: (g: string) => void }) {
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
        <Button variant="outline" className="max-w-36 bg-secondary text-ink-2 sm:max-w-none">
          <span className="sr-only">Team: </span>
          <span className="truncate">{group || "Choose a team"}</span>
          <ChevronDown aria-hidden="true" />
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
  useEffect(() => {
    if (group) resetSync();
  }, [group]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!at) return null;
  return (
    <span className="hidden text-[13px] text-muted-foreground sm:inline">
      Synced {agoText(at, now)}
    </span>
  );
}

function AvatarMenu({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Signed in as ${me.name}`}
          className="inline-flex size-11 items-center justify-center overflow-hidden rounded-full bg-ink-2 font-bold text-white"
        >
          {me.avatarUrl ? (
            <img src={me.avatarUrl} alt="" className="size-full object-cover" />
          ) : (
            me.name.slice(0, 1).toUpperCase()
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <span className="block font-semibold">{me.name}</span>
          <span className="block text-xs font-normal text-muted-foreground">@{me.username}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
