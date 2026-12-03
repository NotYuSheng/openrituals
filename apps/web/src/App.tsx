import { ErrorSchema, type Me, MeSchema, type Meta, MetaSchema } from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Sidebar, TabBar } from "./AppShell.js";
import { CalendarPage } from "./Calendar.js";
import { HealthPage } from "./Health.js";
import { InstallHint, OfflineBanner } from "./Install.js";
import { type Page, readGroup, setGroupInUrl, usePage } from "./nav.js";
import { clearOfflineData, forgetPush, noteResponse } from "./offline.js";
import { PlanView } from "./Plan.js";
import { RetroSection } from "./Retro.js";
import { SessionSection } from "./Session.js";
import { SettingsPage } from "./Shell.js";
import { SprintPanel } from "./SprintPanel.js";
import { TeamPage } from "./Team.js";
import { TodayPage } from "./Today.js";

/** Pages rebuilt on the UI kit (#78); the rest render inside `.legacy`. */
const REBUILT = new Set([
  "today",
  "roadmap",
  "health",
  "calendar",
  "availability",
  "planning",
  "retro",
  "session",
  "settings",
]);

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };

const SIGNIN_ERRORS: Record<string, string> = {
  expired: "The sign-in took too long or was started in another browser. Try again.",
  state_mismatch: "The sign-in couldn't be verified. Try again.",
  access_denied: "You declined access on GitLab.",
  gitlab_error: "GitLab didn't accept the sign-in. Check the OAuth application settings.",
};

async function getJson(url: string) {
  const res = await fetch(url, { credentials: "same-origin" });
  noteResponse(res);
  const body = await res.json().catch(() => null);
  const parsed = res.ok ? null : ErrorSchema.safeParse(body);
  return {
    status: res.status,
    body: res.ok ? body : null,
    error: parsed?.success ? parsed.data.message : null,
  };
}

export function App() {
  const [meta, setMeta] = useState<Load<Meta>>({ kind: "loading" });
  const [me, setMe] = useState<Load<Me | null>>({ kind: "loading" });
  const [page, go] = usePage();
  /** Chosen group: ?group= first, then the instance default once meta has loaded. */
  const [group, setGroup] = useState(() => readGroup(window.location.search, null));
  /** Bumped on every "Open group", so submitting the same group again retries. */
  const [reload, setReload] = useState(0);
  /** Pages are mounted on first visit and kept, so switching back keeps their state. */
  const [visited, setVisited] = useState<Set<Page>>(() => new Set([page]));
  useEffect(() => setVisited((v) => (v.has(page) ? v : new Set(v).add(page))), [page]);
  const defaultGroup = meta.kind === "ok" ? meta.value.defaultGroup : null;
  // Back/forward can land on a URL with another ?group=; follow it.
  useEffect(() => {
    const onPop = () => setGroup(readGroup(window.location.search, defaultGroup));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [defaultGroup]);
  const chooseGroup = (g: string) => {
    setGroup(g);
    setGroupInUrl(g);
    setReload((n) => n + 1);
  };
  const signinError = new URLSearchParams(window.location.search).get("signin_error");

  const loadMe = useCallback(() => {
    getJson("/api/v1/me")
      .then(({ status, body }) => {
        // Signed out (or the session ended elsewhere): keep nobody's data on the device.
        if (status === 401) void clearOfflineData();
        setMe(
          status === 401
            ? { kind: "ok", value: null }
            : { kind: "ok", value: MeSchema.parse(body) },
        );
      })
      .catch((err: unknown) => setMe({ kind: "error", message: String(err) }));
  }, []);

  useEffect(() => {
    getJson("/api/v1/meta")
      .then(({ status, body }) => {
        if (status !== 200) throw new Error(`API returned ${status}`);
        const value = MetaSchema.parse(body);
        setMeta({ kind: "ok", value });
        setGroup((g) => g || value.defaultGroup || "");
      })
      .catch((err: unknown) =>
        setMeta({ kind: "error", message: err instanceof Error ? err.message : String(err) }),
      );
    loadMe();
  }, [loadMe]);

  const signOut = async () => {
    try {
      await forgetPush();
      await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch {
      // Offline or the API is down: the device is still cleared below.
    } finally {
      // Nothing of this person's stays on the device for the next one.
      await clearOfflineData();
      loadMe();
    }
  };

  // Keep the query (e.g. a shared ?by=&filter= view) and hash through sign-in.
  const returnTo = encodeURIComponent(
    `${window.location.pathname}${window.location.search}${window.location.hash}`,
  );

  const signedIn = meta.kind === "ok" && me.kind === "ok" && me.value ? me.value : null;
  const needGroup = <p>Choose a team with the switcher at the top.</p>;
  // Today and Standup are one page: one copy, so they never show different data or repeat
  // element IDs. Calendar is mounted only while open, so it's fresh after Availability edits.
  const instanceOf = (p: Page): string => (p === "standup" ? "today" : p);
  // A page heading for screens without one of their own; rebuilt screens show their own
  // title (e.g. "Plan Sprint 3"), so the wrapper's is for screen readers only.
  const titled = (title: string, body: ReactNode, rebuilt = false) => (
    <section aria-label={title} style={{ marginTop: rebuilt ? 0 : 24 }}>
      <h2 className={rebuilt ? "sr-only" : undefined} style={{ fontSize: 20 }}>
        {title}
      </h2>
      {body}
    </section>
  );
  const pageFor = (instance: string, myId: number) => {
    if (!group && instance !== "today" && instance !== "settings") return needGroup;
    switch (instance) {
      case "today":
        return <TodayPage key={reload} group={group} myId={myId} />;
      case "roadmap":
        return <SprintPanel key={reload} group={group} view="roadmap" />;
      case "health":
        return <HealthPage key={reload} group={group} myId={myId} />;
      case "availability":
        return <TeamPage key={reload} group={group} view="availability" />;
      case "calendar":
        return <CalendarPage key={`${reload}:${group}`} group={group} />;
      case "planning":
        return titled("Planning", <PlanView key={`${reload}:${group}`} group={group} />, true);
      case "retro":
        return titled("Retro", <RetroSection key={`${reload}:${group}`} group={group} />, true);
      case "session":
        return titled(
          "Sprint session",
          <SessionSection key={`${reload}:${group}`} group={group} />,
          true,
        );
      case "settings":
        return meta.kind === "ok" ? (
          <SettingsPage key={`${reload}:${group}`} group={group} meta={meta.value} />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <>
      <a
        href="#main"
        onClick={(e) => {
          // Focus without a #main history entry or hash in shared links.
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only z-50 rounded-md bg-card px-4 py-3 font-semibold text-primary focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      {signedIn ? (
        <Sidebar
          page={page}
          group={group}
          go={go}
          me={signedIn}
          onGroup={chooseGroup}
          onSignOut={signOut}
        />
      ) : (
        <header className="border-b border-border bg-card">
          <div className="mx-auto flex min-h-15 max-w-[1360px] items-center px-4 sm:px-6">
            <span className="text-base font-bold">OpenRituals</span>
          </div>
        </header>
      )}
      <div className={signedIn ? "md:pl-60" : undefined}>
        <main
          id="main"
          tabIndex={-1}
          className="mx-auto max-w-[1360px] px-4 pt-2 pb-24 leading-normal outline-none sm:px-6 md:pt-4 md:pb-12"
        >
          <div className="legacy">
            <OfflineBanner />
          </div>

          {signinError && (
            <p role="alert" style={{ color: "#8A3A0B" }}>
              {SIGNIN_ERRORS[signinError] ?? `Sign-in failed (${signinError}).`}
            </p>
          )}

          {meta.kind === "error" && <p role="alert">API not reachable: {meta.message}</p>}

          {meta.kind === "ok" && me.kind === "error" && (
            <section aria-label="Sign-in status" className="legacy">
              <p role="alert" style={{ color: "#8A3A0B" }}>
                Couldn't check your sign-in: {me.message}
              </p>
              <button type="button" onClick={loadMe} style={{ minHeight: 44, padding: "0 16px" }}>
                Try again
              </button>{" "}
              {meta.value.signIn.gitlab && (
                <a href={`/auth/login?returnTo=${returnTo}`}>Sign in with GitLab again</a>
              )}
            </section>
          )}

          {signedIn &&
            // Pages are mounted on first visit and kept, so switching back keeps their state
            // (except Calendar, which reloads each visit so it reflects Availability edits).
            [...new Set([...visited].map(instanceOf))]
              .filter((instance) => instance !== "calendar" || page === "calendar")
              .map((instance) => (
                <div key={instance} hidden={instanceOf(page) !== instance}>
                  {/* Screens not rebuilt on the kit yet keep their old look inside .legacy (#78). */}
                  {REBUILT.has(instance) ? (
                    pageFor(instance, signedIn.gitlabUserId)
                  ) : (
                    <div className="legacy">{pageFor(instance, signedIn.gitlabUserId)}</div>
                  )}
                </div>
              ))}

          {meta.kind === "ok" && me.kind === "ok" && !me.value && (
            <section aria-label="Sign in" className="legacy">
              {meta.value.signIn.gitlab ? (
                <a
                  href={`/auth/login?returnTo=${returnTo}`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    minHeight: 44,
                    padding: "0 20px",
                    borderRadius: 8,
                    background: "#2557D6",
                    color: "#FFFFFF",
                    fontWeight: 600,
                    textDecoration: "none",
                  }}
                >
                  Sign in with GitLab
                </a>
              ) : (
                <p>
                  GitLab sign-in isn't configured yet. See <code>docs/setup-gitlab-oauth.md</code>.
                </p>
              )}
            </section>
          )}

          {meta.kind === "ok" && (
            <p className="legacy mt-8 text-muted-foreground">
              API {meta.value.version} · GitLab {meta.value.gitlabUrl ?? "not configured"} ·{" "}
              <a href="/docs">API docs</a>
              <InstallHint />
            </p>
          )}
        </main>
      </div>
      {signedIn && <TabBar page={page} group={group} go={go} />}
    </>
  );
}
