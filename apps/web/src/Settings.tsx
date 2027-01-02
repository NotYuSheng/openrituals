import {
  type Meta,
  type StandupFeed,
  StandupFeedSchema,
  type TeamIntegrations,
  TeamIntegrationsSchema,
  type TeamSettings,
  TeamSettingsSchema,
} from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ApiTokensCard } from "./ApiTokens.js";
import { fetchParsed } from "./api.js";
import { ChatSetting } from "./ChatSetting.js";
import { EditionFeatures, editionText, useEdition } from "./Edition.js";
import { HolidayCalendars } from "./HolidayCalendars.js";
import { InstallApp } from "./Install.js";
import { LlmConnectionCard } from "./LlmConnection.js";
import { openPage, pageOf, setLeaveGuard, settingsChanged } from "./nav.js";
import { ReminderSetting } from "./Reminders.js";
import { localToday } from "./Roadmap.js";
import { CARD, DirtyContext, patchSettings, type SectionProps } from "./SettingsFields.js";
import { StandupDaysSetting } from "./StandupDays.js";
import {
  inSetup,
  SETUP_STEP_HINT,
  SETUP_STEPS,
  type SettingsSection,
  settingsMenu,
  settingsSectionInfo,
  settingsSectionOf,
} from "./settingsLayout.js";
import {
  AgentsSection,
  AssistSection,
  AttachmentsSection,
  HealthSection,
  RitualsSection,
  SprintsSection,
  StandupsSection,
  TeamPeopleSection,
} from "./TeamSettings.js";
import { TimeOffTypesCard } from "./TimeOffTypes.js";

const LEAVE = "You have unsaved changes in this section. Leave without saving them?";

/**
 * Settings (#258): a menu of sections (a select on a phone), each edited in place with its own
 * Save. Leads edit; everyone else sees the same, read-only. Leaving with unsaved changes asks.
 */
export function SettingsPage({
  group,
  meta,
  active,
}: {
  group: string;
  meta: Meta;
  /** On screen: the app keeps pages mounted, so the leave guard runs only while it is. */
  active: boolean;
}) {
  const id = useId();
  const [section, setSection] = useState(() => settingsSectionOf(window.location.search));
  const [settings, setSettings] = useState<{ value: TeamSettings; editable: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Bumped on each save, so the section starts again from what was stored.
  const [version, setVersion] = useState(0);
  // The parts with unsaved changes (a section's form, the chat webhook).
  const dirtyParts = useRef(new Set<string>());
  const [dirty, setDirty] = useState(false);
  // "Saved." for the section, kept on the page: the section itself starts again after a save.
  const [notice, setNotice] = useState("");
  const report = useCallback((key: string, d: boolean) => {
    if (d) dirtyParts.current.add(key);
    else dirtyParts.current.delete(key);
    setDirty(dirtyParts.current.size > 0);
    if (d) setNotice("");
  }, []);
  // Leaving without saving: the drafts go, and the section starts again from what's stored.
  const discard = useCallback(() => {
    dirtyParts.current.clear();
    setDirty(false);
    setVersion((v) => v + 1);
  }, []);
  /** Asks before unsaved changes are lost; true to go on (they're dropped). */
  const confirmLeave = useCallback(() => {
    if (dirtyParts.current.size === 0) return true;
    if (!window.confirm(LEAVE)) return false;
    discard();
    return true;
  }, [discard]);
  // The address Settings is showing: where to go back to when someone presses Back but
  // chooses to stay. Changed only here (not on render), so it's still the old one when Back
  // is heard, whatever order the app's listeners run in.
  const here = useRef(window.location.href);
  const sectionRef = useRef<SettingsSection>(section);
  const go = useCallback((s: SettingsSection) => {
    const url = new URL(window.location.href);
    url.searchParams.set("section", s);
    // A section setup doesn't cover leaves setup (#299); Run setup brings it back.
    if (!SETUP_STEPS.includes(s)) url.searchParams.delete("setup");
    window.history.pushState(null, "", url);
    here.current = url.href;
    setSection(s);
  }, []);
  // Back and forward: follow the address while it's Settings. Leaving the section shown with
  // unsaved changes asks; staying puts the address back and tells the app to follow it again.
  useEffect(() => {
    const pop = () => {
      const onSettings = pageOf(window.location.pathname, window.location.search) === "settings";
      const next = settingsSectionOf(window.location.search);
      const shown = settingsSectionOf(new URL(here.current).search);
      if (dirtyParts.current.size > 0 && (!onSettings || next !== shown)) {
        if (!window.confirm(LEAVE)) {
          window.history.pushState(null, "", here.current);
          window.dispatchEvent(new PopStateEvent("popstate"));
          return;
        }
        discard();
      }
      if (onSettings) {
        here.current = window.location.href;
        setSection(next);
      }
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [discard]);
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

  sectionRef.current = section;
  // Opened again from elsewhere (a link to a section, say): that's the address shown now.
  useEffect(() => {
    if (!active) return;
    here.current = window.location.href;
    setSection(settingsSectionOf(window.location.search));
  }, [active]);

  // Unsaved changes, while Settings is on screen: a reload or closing the tab asks, and so do a
  // link elsewhere in the app, Back and Forward, and switching team (through `mayLeave`).
  useEffect(() => {
    if (!dirty || !active) return;
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a || a.closest("[data-settings-section]") || e.defaultPrevented) return;
      if (!confirmLeave()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    setLeaveGuard(confirmLeave);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
      setLeaveGuard(null);
    };
  }, [dirty, active, confirmLeave]);

  const choose = (next: SettingsSection) => {
    if (next === section || !confirmLeave()) return;
    setNotice("");
    go(next);
    document.getElementById(`${id}-h`)?.focus();
  };

  const info = settingsSectionInfo(section);
  // In setup (#299) while the address says so.
  const setup = inSetup(window.location.search);
  const props: SectionProps | null = settings
    ? {
        group,
        settings: settings.value,
        editable: settings.editable,
        onSaved: (value) => {
          setSettings({ value, editable: settings.editable });
          // Only if that section is still the one shown: a save that lands after someone moved
          // on mustn't start the new section again (and lose what they're typing there).
          if (sectionRef.current !== section) return;
          setVersion((v) => v + 1);
          setNotice(`Saved ${info.name.toLowerCase()}.`);
        },
      }
    : null;
  const needsSettings = !["about", "time-off"].includes(section);

  return (
    <section aria-labelledby="settings-h" className="flex flex-col gap-4 pt-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="settings-h" className="text-[26px] font-bold">
          Settings
        </h2>
        {/* First-time setup (#299), to walk through the main sections again. */}
        {settings?.editable && !(setup && SETUP_STEPS.includes(section)) && (
          <a
            href={`?${new URLSearchParams({ ...(group && { group }), section: SETUP_STEPS[0] ?? "team", setup: "1" })}`}
            className="inline-flex min-h-11 items-center text-sm text-primary underline"
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              if (!confirmLeave()) return;
              const url = new URL(window.location.href);
              url.searchParams.set("setup", "1");
              url.searchParams.set("section", SETUP_STEPS[0] ?? "team");
              window.history.pushState(null, "", url);
              here.current = url.href;
              setSection(SETUP_STEPS[0] ?? "team");
            }}
          >
            Run setup
          </a>
        )}
      </div>
      {!group && <p className="text-muted-foreground">Choose a team with the team switcher.</p>}
      <div className="grid items-start gap-6 md:grid-cols-[210px_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="md:sticky md:top-4">
          {/* On a phone: one select, not a long list above the form. */}
          <div className="flex flex-col gap-1.5 md:hidden">
            <label htmlFor={`${id}-pick`} className="text-sm font-medium">
              Section
            </label>
            <select
              id={`${id}-pick`}
              className="h-11 rounded-md border border-input bg-card px-2 text-base"
              value={section}
              onChange={(e) => choose(e.target.value as SettingsSection)}
            >
              {settingsMenu().map((m) => (
                <optgroup key={m.heading} label={m.heading}>
                  {m.sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div className="hidden flex-col gap-4 md:flex">
            {settingsMenu().map((m) => (
              <div key={m.heading} className="flex flex-col gap-0.5">
                <h3
                  id={`${id}-${m.heading.replace(/\W+/g, "-")}`}
                  className="px-3 pb-1 text-xs font-bold tracking-wider text-muted-foreground uppercase"
                >
                  {m.heading}
                </h3>
                <ul
                  aria-labelledby={`${id}-${m.heading.replace(/\W+/g, "-")}`}
                  className="flex flex-col gap-0.5"
                >
                  {m.sections.map((s) => (
                    <li key={s.id}>
                      <a
                        data-settings-section
                        href={`?${new URLSearchParams({ ...(group && { group }), section: s.id })}`}
                        aria-current={s.id === section ? "page" : undefined}
                        className={cn(
                          "flex min-h-11 items-center rounded-lg px-3 text-sm text-foreground no-underline hover:bg-muted",
                          s.id === section && "bg-accent font-semibold hover:bg-accent",
                        )}
                        onClick={(e) => {
                          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
                            return;
                          }
                          e.preventDefault();
                          choose(s.id);
                        }}
                      >
                        {s.name}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </nav>
        <div className="flex min-w-0 flex-col gap-4">
          {/* First-time setup (#299): these sections as steps, each saved on its own. */}
          {setup && SETUP_STEPS.includes(section) && (
            <SetupSteps
              section={section}
              editable={settings ? settings.editable : null}
              onGo={choose}
              onSkip={(next) => {
                // Skipping drops this step's unsaved changes without asking.
                discard();
                setNotice("");
                go(next);
              }}
              onFinish={async () => {
                if (!confirmLeave()) return;
                // Set up, even with every step skipped: the defaults are the team's choice.
                if (settings?.editable) {
                  try {
                    await patchSettings(group, { setup: { done: true } });
                  } catch (err) {
                    setError((err as Error).message);
                    return;
                  }
                }
                const url = new URL(window.location.href);
                url.searchParams.delete("setup");
                window.history.replaceState(null, "", url);
                openPage("today", group);
              }}
            />
          )}
          <div className="flex flex-col gap-1">
            <h3 id={`${id}-h`} tabIndex={-1} className="text-xl font-bold outline-none">
              {info.name}
            </h3>
            <p className="text-muted-foreground">{info.blurb}</p>
            <p role="status" className="text-sm font-semibold text-ok empty:hidden">
              {notice}
            </p>
          </div>
          {needsSettings && error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          {needsSettings && group && !settings && !error && (
            <p className="text-muted-foreground">Loading…</p>
          )}
          <DirtyContext.Provider value={report}>
            <div key={`${section}:${version}`} className="flex flex-col gap-4">
              {section === "team" && props && <TeamPeopleSection {...props} />}
              {section === "standups" && props && (
                <>
                  <StandupsSection {...props} />
                  {props.editable && <TeamChat group={group} />}
                </>
              )}
              {section === "sprints" && props && <SprintsSection {...props} />}
              {section === "rituals" && props && <RitualsSection {...props} />}
              {section === "health" && props && <HealthSection {...props} />}
              {section === "assistance" && props && (
                <>
                  {props.editable && <LlmConnectionCard group={group} className={CARD} />}
                  <AssistSection {...props} />
                </>
              )}
              {section === "agents" && props && (
                <>
                  <AgentsSection {...props} />
                  <ApiTokensCard />
                </>
              )}
              {section === "attachments" && props && <AttachmentsSection {...props} />}
              {section === "time-off" && group && (
                <TimeOffAndHolidays group={group} lead={settings?.editable ?? false} />
              )}
              {section === "you" && group && (
                <YourStandups
                  group={group}
                  teamDays={settings?.value.standup.days ?? null}
                  lead={settings?.editable ?? false}
                />
              )}
              {section === "about" && <About group={group} meta={meta} />}
            </div>
          </DirtyContext.Provider>
        </div>
      </div>
    </section>
  );
}

/** The team chat's webhook (#88) or Slack app (#543), for leads: they're secrets. */
function TeamChat({ group }: { group: string }) {
  const [integrations, setIntegrations] = useState<TeamIntegrations | null>(null);
  useEffect(() => {
    let live = true;
    fetchParsed(`/api/v1/team-integrations?group=${encodeURIComponent(group)}`, (v) =>
      TeamIntegrationsSchema.parse(v),
    )
      .then((v) => live && setIntegrations(v))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [group]);
  if (!integrations?.editable) return null;
  return (
    <ChatSetting
      group={group}
      current={integrations}
      onSaved={(next) => {
        setIntegrations(next);
        settingsChanged();
      }}
    />
  );
}

function TimeOffAndHolidays({ group, lead }: { group: string; lead: boolean }) {
  return (
    <>
      <TimeOffTypesCard group={group} />
      <HolidayCalendars group={group} lead={lead} onChange={settingsChanged} />
    </>
  );
}

/** Your reminders and standup days (#133); a lead can set someone else's days too. */
function YourStandups({
  group,
  teamDays,
  lead,
}: {
  group: string;
  /** The team's standup days; null until team settings load (reminders don't need them). */
  teamDays: readonly boolean[] | null;
  lead: boolean;
}) {
  const [feed, setFeed] = useState<StandupFeed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchParsed(`/api/v1/standups?group=${encodeURIComponent(group)}&today=${localToday()}`, (v) =>
      StandupFeedSchema.parse(v),
    )
      .then(setFeed)
      .catch((err: Error) => setError(err.message));
  }, [group]);
  useEffect(load, [load]);
  return (
    <div className={CARD}>
      <ReminderSetting group={group} />
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {feed && teamDays && (
        <StandupDaysSetting
          key={`${group}:${feed.me.gitlabUserId}`}
          group={group}
          feed={feed}
          teamDays={teamDays}
          lead={lead}
          onSaved={() => {
            load();
            settingsChanged(); // Today follows your days
          }}
        />
      )}
    </div>
  );
}

/** One "name: value" row of a list. */
function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** The GitLab this instance uses, its edition (#4) and versions. */
function About({ group, meta }: { group: string; meta: Meta }) {
  const ed = useEdition(group);
  return (
    <>
      <section aria-labelledby="gl-h" className={CARD}>
        <h4 id="gl-h" className="font-semibold">
          GitLab connection
        </h4>
        <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2">
          <Row name="Instance">
            <span className="font-mono text-xs">{meta.gitlabUrl ?? "not configured"}</span>
          </Row>
          <Row name="Sign-in">
            {meta.signIn.gitlab ? (
              <>
                OAuth app · <span className="font-semibold text-ok">working</span>
              </>
            ) : (
              "not configured"
            )}
          </Row>
          <Row name="Version">
            {ed.edition ? (ed.edition.version ?? "unknown") : ed.error ? "unknown" : "…"}
          </Row>
          <Row name="Edition">
            {ed.edition ? (
              <>
                <span className="font-semibold">{editionText(ed.edition).plan}</span>{" "}
                <span className="text-muted-foreground">({editionText(ed.edition).how})</span>
              </>
            ) : ed.error ? (
              <>
                Free <span className="text-muted-foreground">(couldn't detect)</span>
              </>
            ) : (
              "Detecting…"
            )}
          </Row>
          <Row name="Group">{group || "none chosen"}</Row>
          <Row name="OpenRituals">{meta.version}</Row>
          <Row name="API">
            <a
              href="/docs"
              className="-my-2.5 inline-flex min-h-11 items-center text-primary underline"
            >
              API docs
            </a>
          </Row>
        </dl>
        <InstallApp />
        {ed.edition?.note && <p className="text-sm text-muted-foreground">{ed.edition.note}</p>}
        {ed.error && (
          <p role="alert" className="text-sm text-warn-ink">
            {ed.error}
          </p>
        )}
        <Button
          variant="outline"
          className="self-start"
          disabled={ed.busy}
          onClick={() => void ed.detectAgain()}
        >
          {ed.busy ? "Detecting…" : "Detect again"}
        </Button>
        <p aria-live="polite" className="sr-only">
          {ed.busy ? "" : ed.edition ? `Edition: ${editionText(ed.edition).plan}` : ""}
        </p>
      </section>
      <EditionFeatures edition={ed.edition} />
    </>
  );
}

/**
 * First-time setup's steps (#299): where you are, what this step is for, and Back, Skip (drop this
 * step's unsaved changes and move on) or Next.
 * Each step is the Settings section itself, saved with its own Save; moving on with unsaved
 * changes asks first.
 */
function SetupSteps({
  section,
  editable,
  onGo,
  onSkip,
  onFinish,
}: {
  section: SettingsSection;
  /** Null while settings load: neither message shows yet. */
  editable: boolean | null;
  onGo: (s: SettingsSection) => void;
  onSkip: (s: SettingsSection) => void;
  onFinish: () => void;
}) {
  const at = SETUP_STEPS.indexOf(section);
  const prev = SETUP_STEPS[at - 1];
  const next = SETUP_STEPS[at + 1];
  return (
    <section
      aria-labelledby="setup-h"
      className="flex flex-col gap-2 rounded-xl border border-primary/40 bg-accent/40 px-4 py-3"
    >
      <h3 id="setup-h" className="font-bold">
        Setting up OpenRituals · step {at + 1} of {SETUP_STEPS.length}:{" "}
        {settingsSectionInfo(section).name}
      </h3>
      <ol className="flex flex-wrap gap-x-3 gap-y-1 text-sm" aria-label="Setup steps">
        {SETUP_STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={s === section ? "step" : undefined}
            className={cn(s === section ? "font-semibold" : "text-ink-2")}
          >
            {i + 1}. {settingsSectionInfo(s).name}
          </li>
        ))}
      </ol>
      <p className="text-sm">{SETUP_STEP_HINT[section]}</p>
      {editable === true && (
        <p className="text-sm text-ink-2">
          Change what you want and press <strong>Save</strong> below, or <strong>Skip</strong> to
          keep the defaults. You can come back to any step with Run setup in Settings.
        </p>
      )}
      {editable === false && (
        <p className="text-sm text-ink-2">
          Only a lead (a GitLab Maintainer or Owner) can change these; here's how they're set.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {prev && (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onGo(prev)}>
            Back
          </Button>
        )}
        {next && (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onSkip(next)}>
            Skip<span className="sr-only"> {settingsSectionInfo(section).name}</span>
          </Button>
        )}
        {next ? (
          <Button type="button" className="min-h-11" onClick={() => onGo(next)}>
            Next: {settingsSectionInfo(next).name}
          </Button>
        ) : (
          <Button type="button" className="min-h-11" onClick={onFinish}>
            Finish
          </Button>
        )}
      </div>
    </section>
  );
}
