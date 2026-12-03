import {
  GroupsResponseSchema,
  type Me,
  type Meta,
  type TeamSettings,
  TeamSettingsSchema,
} from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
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
import { TeamSettingsDialog } from "./TeamSettings.js";

/**
 * The app shell (#69): top bar with the team switcher, sections, sync status, inbox, settings
 * and your avatar; the section's pages as tabs underneath; on phones, a bottom tab bar.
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
      className={[className, current ? "is-on" : ""].filter(Boolean).join(" ") || undefined}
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

/** Closes a menu on Escape (focus back on its button) or a click outside it. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      ref.current?.querySelector<HTMLButtonElement>(":scope > button")?.focus();
    };
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, close]);
  return ref;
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
    <header className="shell-head">
      <div className="shell-bar">
        <PageLink
          to="today"
          group={group}
          go={go}
          current={page === "today"}
          className="shell-brand"
        >
          <Logo />
          <span>OpenRituals</span>
        </PageLink>
        <TeamSwitcher group={group} onChange={onGroup} />
        <nav className="shell-sections" aria-label="Sections">
          {SECTIONS.map((s) => (
            <PageLink
              key={s.id}
              to={SECTION_HOME[s.id]}
              group={group}
              go={go}
              current={section === s.id}
            >
              {s.name}
            </PageLink>
          ))}
        </nav>
        <div className="shell-right">
          <SyncStatus group={group} />
          <span
            className="shell-icon is-off"
            role="img"
            aria-label="Agent inbox: comes with drafts to approve"
            title="Agent inbox: comes with drafts to approve"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M4 13h4l2 3h4l2-3h4" />
              <path d="M5 5h14l1 8v6H4v-6z" />
            </svg>
          </span>
          <PageLink
            to="settings"
            group={group}
            go={go}
            current={page === "settings"}
            className="shell-icon"
            label="Settings"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" />
            </svg>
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
    <nav className="shell-tabs" aria-label={`${s.name} pages`}>
      {s.pages.map((p) => (
        <PageLink key={p} to={p} group={group} go={go} current={page === p}>
          {PAGE_NAME[p]}
        </PageLink>
      ))}
    </nav>
  );
}

/** Phone navigation: Today · Sprint · Rituals · Team · Inbox. */
export function TabBar({ page, group, go }: { page: Page; group: string; go: Go }) {
  const section = sectionOf(page);
  const tab = (to: Page, label: string, on: boolean) => (
    <PageLink to={to} group={group} go={go} current={on}>
      <span className="tabbar-mark" />
      {label}
    </PageLink>
  );
  return (
    <nav className="tabbar" aria-label="Main (phone)">
      {tab("today", "Today", page === "today")}
      {tab(SECTION_HOME.sprint, "Sprint", section === "sprint")}
      {tab(SECTION_HOME.rituals, "Rituals", section === "rituals")}
      {tab(SECTION_HOME.team, "Team", section === "team")}
      <span className="tabbar-off" aria-disabled="true" title="Comes with drafts to approve">
        <span className="tabbar-mark" />
        Inbox
      </span>
    </nav>
  );
}

/** Your groups to pick from, or any group path typed in. */
function TeamSwitcher({ group, onChange }: { group: string; onChange: (g: string) => void }) {
  const id = useId();
  const [groups, setGroups] = useState<{ path: string; name: string }[] | null>(null);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(group);
  useEffect(() => setTyped(group), [group]);
  const ref = useDismiss(
    open,
    useCallback(() => setOpen(false), []),
  );
  useEffect(() => {
    if (!open || groups) return;
    setGroupsError(null);
    fetchParsed("/api/v1/groups", (v) => GroupsResponseSchema.parse(v))
      .then((v) => setGroups(v.groups))
      // Shown, and asked again the next time the menu opens.
      .catch((err: Error) => setGroupsError(err.message));
  }, [open, groups]);
  const pick = (g: string) => {
    setOpen(false);
    onChange(g); // an empty path clears the team
  };
  return (
    <div className="shell-switch" ref={ref}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        onClick={() => {
          if (!open && groupsError) setGroupsError(null);
          setOpen(!open);
        }}
      >
        <span className="sr-only">Team: </span>
        {group || "Choose a team"} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div id={`${id}-menu`} className="shell-menu">
          {groups === null && !groupsError && <p className="hl-muted">Loading your groups…</p>}
          {groupsError && <p role="alert">Couldn't list your groups: {groupsError}</p>}
          {groups && groups.length > 0 && (
            <ul aria-label="Your groups">
              {groups.map((g) => (
                <li key={g.path}>
                  <button
                    type="button"
                    aria-current={g.path === group ? "true" : undefined}
                    onClick={() => pick(g.path)}
                  >
                    <strong>{g.path}</strong>
                    {g.name !== g.path && <span className="hl-muted"> {g.name}</span>}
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
          >
            <label htmlFor={`${id}-path`}>Or type a group path</label>
            <div className="shell-menu-row">
              <input
                id={`${id}-path`}
                value={typed}
                placeholder="my-team"
                onChange={(e) => setTyped(e.target.value)}
              />
              <button type="submit">Open</button>
            </div>
          </form>
        </div>
      )}
    </div>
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
  return <span className="shell-sync">Synced {agoText(at, now)}</span>;
}

function AvatarMenu({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const ref = useDismiss(
    open,
    useCallback(() => setOpen(false), []),
  );
  return (
    <div className="shell-switch shell-me" ref={ref}>
      <button
        type="button"
        className="shell-avatar"
        aria-expanded={open}
        aria-controls={`${id}-menu`}
        aria-label={`Signed in as ${me.name}`}
        onClick={() => setOpen(!open)}
      >
        {me.avatarUrl ? (
          <img src={me.avatarUrl} alt="" width={34} height={34} />
        ) : (
          me.name.slice(0, 1).toUpperCase()
        )}
      </button>
      {open && (
        <div id={`${id}-menu`} className="shell-menu is-right">
          <p>
            <strong>{me.name}</strong> <span className="hl-muted">@{me.username}</span>
          </p>
          <button type="button" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

/** Team → Settings: the GitLab connection, and the team's settings for leads. */
export function SettingsPage({ group, meta }: { group: string; meta: Meta }) {
  const [settings, setSettings] = useState<{ value: TeamSettings; editable: boolean } | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setSettings(null);
    setError(null);
    if (!group) return;
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) => {
      const o = v as { settings: unknown; editable?: unknown };
      return { value: TeamSettingsSchema.parse(o.settings), editable: Boolean(o.editable) };
    })
      .then((v) => n === seq.current && setSettings(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [group]);
  useEffect(load, [load]);
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return (
    <section aria-labelledby="settings-h" style={{ marginTop: 24 }}>
      <h2 id="settings-h" style={{ fontSize: 20 }}>
        Settings
      </h2>
      <div className="settings-grid">
        <section className="settings-card" aria-labelledby="gl-h">
          <h3 id="gl-h">GitLab connection</h3>
          <dl>
            <dt>Instance</dt>
            <dd>
              <code>{meta.gitlabUrl ?? "not configured"}</code>
            </dd>
            <dt>Sign-in</dt>
            <dd>{meta.signIn.gitlab ? "OAuth app · working" : "not configured"}</dd>
            <dt>Group</dt>
            <dd>{group || "none chosen"}</dd>
            <dt>OpenRituals</dt>
            <dd>{meta.version}</dd>
          </dl>
        </section>
        <section className="settings-card" aria-labelledby="rules-h">
          <h3 id="rules-h">Team rules</h3>
          {error && <p role="alert">{error}</p>}
          {!group && <p className="hl-muted">Choose a team with the switcher at the top.</p>}
          {group && !settings && !error && <p>Loading…</p>}
          {settings && (
            <>
              <dl>
                <dt>Planning load limit</dt>
                <dd>{pct(settings.value.planning.loadLimit)}</dd>
                <dt>Spike cap</dt>
                <dd>
                  {settings.value.planning.spikeCapDays === null
                    ? "none"
                    : `${settings.value.planning.spikeCapDays} days`}
                </dd>
                <dt>Amber when past due</dt>
                <dd>{settings.value.rag.amberOverdueTickets} or more tickets</dd>
                <dt>Status labels</dt>
                <dd>{Object.values(settings.value.statusLabels).flat().slice(0, 6).join(", ")}</dd>
              </dl>
              {settings.editable ? (
                <button type="button" className="av-primary" onClick={() => setEditing(true)}>
                  Edit team settings
                </button>
              ) : (
                <p className="hl-muted">Maintainers and Owners can change these.</p>
              )}
            </>
          )}
        </section>
      </div>
      {editing && settings && (
        <TeamSettingsDialog
          group={group}
          settings={settings.value}
          onClose={(saved) => {
            setEditing(false);
            if (saved) load();
          }}
        />
      )}
    </section>
  );
}
