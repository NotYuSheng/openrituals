import {
  DraftsResponseSchema,
  ErrorSchema,
  type Me,
  MeSchema,
  type Meta,
  MetaSchema,
  NotificationsSchema,
} from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sidebar, TabBar } from "./AppShell.js";
import { AuditPage } from "./Audit.js";
import { AvatarPolicyContext } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { CalendarPage } from "./Calendar.js";
import { ConversationLauncher, ConversationPage } from "./ConversationHost.js";
import { GetReadyPage } from "./GetReady.js";
import { DOCS_URL, DocsUrlContext, GitLabUrlContext } from "./GuideLink.js";
import { HealthPage } from "./Health.js";
import { InboxPage } from "./Inbox.js";
import { InstallHint, OfflineBanner } from "./Install.js";
import { NOTIFICATIONS_CHANGED } from "./Notifications.js";
import { mayLeave, type Page, readGroup, setGroupInUrl, usePage } from "./nav.js";
import { clearOfflineData, forgetPush, noteResponse } from "./offline.js";
import { PlanView } from "./Plan.js";
import { forgetReminders } from "./Remind.js";
import { forgetReminderOffers } from "./Reminders.js";
import { RetroSection } from "./Retro.js";
import { SessionSection } from "./Session.js";
import { SettingsPage } from "./Settings.js";
import { SignInCard, SignInLoading, type SignInState, signInErrorText } from "./SignIn.js";
import { SprintPanel } from "./SprintPanel.js";
import { StandupUpdatePage } from "./StandupUpdate.js";
import { TeamPage } from "./Team.js";
import { TodayPage } from "./Today.js";
import { WhatsNewPanel } from "./WhatsNew.js";

type Load<T> =
  | { kind: "loading" }
  | { kind: "ok"; value: T }
  | { kind: "error"; message: string; reason?: "network" | "server" };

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

/**
 * Drafts waiting for approval (#31), for the Inbox badge: checked on sign-in, every minute,
 * when the tab comes back into view, and when the Inbox decides one.
 */
function usePendingDrafts(on: boolean): [number, () => void] {
  const [n, setN] = useState(0);
  const refresh = useCallback(() => {
    if (!on) return;
    fetchParsed("/api/v1/drafts?status=pending&limit=200", (v) => DraftsResponseSchema.parse(v))
      .then((v) => setN(v.drafts.length))
      .catch(() => undefined); // the badge is a help; the Inbox shows the truth
  }, [on]);
  useEffect(() => {
    refresh();
    if (!on) return;
    const t = setInterval(refresh, 60_000);
    const seen = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", seen);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [on, refresh]);
  return [on ? n : 0, refresh];
}

/**
 * Unread notifications (#173), for the badge: checked on sign-in, every minute, when the tab
 * comes back into view, and whenever something reads them (NOTIFICATIONS_CHANGED).
 */
function useUnreadNotifications(on: boolean): number {
  const [n, setN] = useState(0);
  const refresh = useCallback(() => {
    if (!on) return;
    fetchParsed("/api/v1/notifications?limit=1", (v) => NotificationsSchema.parse(v))
      .then((v) => setN(v.unread))
      .catch(() => undefined); // the badge is a help; the page shows the truth
  }, [on]);
  useEffect(() => {
    refresh();
    if (!on) return;
    const t = setInterval(refresh, 60_000);
    const seen = () => document.visibilityState === "visible" && refresh();
    document.addEventListener("visibilitychange", seen);
    window.addEventListener(NOTIFICATIONS_CHANGED, refresh);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener(NOTIFICATIONS_CHANGED, refresh);
    };
  }, [on, refresh]);
  return on ? n : 0;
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
    // Unsaved changes in Settings: ask first (switching team starts Settings again).
    if (!mayLeave()) return;
    setGroup(g);
    setGroupInUrl(g);
    setReload((n) => n + 1);
  };
  // A failed sign-in's reason, read once: taken out of the address so a reload, a later
  // sign-out or the next sign-in's return address never shows it again.
  const [signinError, setSigninError] = useState(() =>
    new URLSearchParams(window.location.search).get("signin_error"),
  );
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("signin_error")) return;
    url.searchParams.delete("signin_error");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  const loadMe = useCallback(
    () =>
      getJson("/api/v1/me")
        .then(({ status, body, error }) => {
          // Signed out (or the session ended elsewhere): keep nobody's data on the device.
          if (status === 401) {
            void clearOfflineData();
            setMe({ kind: "ok", value: null });
          } else if (status !== 200) {
            setMe({ kind: "error", message: error ?? `The server answered ${status}.` });
          } else {
            const parsed = MeSchema.safeParse(body);
            setMe(
              parsed.success
                ? { kind: "ok", value: parsed.data }
                : { kind: "error", message: "The server's answer made no sense." },
            );
          }
        })
        .catch(() => setMe({ kind: "error", message: "The server didn't answer." })),
    [],
  );

  useEffect(() => {
    getJson("/api/v1/meta")
      .then(({ status, body }) => {
        if (status !== 200) throw new Error(`API returned ${status}`);
        const value = MetaSchema.parse(body);
        setMeta({ kind: "ok", value });
        setGroup((g) => g || value.defaultGroup || "");
      })
      .catch((err: unknown) =>
        setMeta({
          kind: "error",
          // fetch itself throws a TypeError when nothing answered; anything else is a reply.
          reason: err instanceof TypeError ? "network" : "server",
          message: err instanceof Error ? err.message : String(err),
        }),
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
      forgetReminderOffers();
      forgetReminders();
      loadMe();
    }
  };

  // Keep the query (e.g. a shared ?by=&filter= view) and hash through sign-in.
  // Never a sign-in error, which belongs to the attempt that failed.
  const kept = new URLSearchParams(window.location.search);
  kept.delete("signin_error");
  const query = kept.toString();
  const returnTo = encodeURIComponent(
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );

  const signedIn = meta.kind === "ok" && me.kind === "ok" && me.value ? me.value : null;
  // Which people's pictures show (#212): the instance may keep to GitLab's own.
  const avatarPolicy = useMemo(
    () => ({
      gitlabUrl: meta.kind === "ok" ? meta.value.gitlabUrl : null,
      outside: meta.kind === "ok" ? meta.value.outsideAvatars : true,
    }),
    [meta],
  );
  const [pending, refreshPending] = usePendingDrafts(Boolean(signedIn));
  const unread = useUnreadNotifications(Boolean(signedIn));
  // Signed out, or we can't tell: the sign-in card says which, with a next step.
  const signInState: SignInState | null =
    meta.kind === "error"
      ? { kind: "api_unreachable", reason: meta.reason ?? "server", message: meta.message }
      : meta.kind !== "ok"
        ? null
        : me.kind === "error"
          ? { kind: "me_failed", meta: meta.value, message: me.message }
          : me.kind === "ok" && !me.value
            ? { kind: "signed_out", meta: meta.value, error: signinError }
            : null;
  const needGroup = (
    <p className="mt-6 text-muted-foreground">Choose a team with the team switcher.</p>
  );
  // Today and Standup are one page: one copy, so they never show different data or repeat
  // element IDs. Calendar is mounted only while open, so it's fresh after Availability edits.
  const instanceOf = (p: Page): string => (p === "standup" ? "today" : p);
  // A page-level heading for screen readers; the screens show their own title
  // (e.g. "Plan Sprint 3").
  const titled = (title: string, body: ReactNode) => (
    <section aria-label={title}>
      <h2 className="sr-only">{title}</h2>
      {body}
    </section>
  );
  const pageFor = (instance: string, myId: number) => {
    if (!group && instance !== "today" && instance !== "settings" && instance !== "inbox") {
      return needGroup;
    }
    switch (instance) {
      case "today":
        return <TodayPage key={reload} group={group} myId={myId} page={page} />;
      case "roadmap":
        return (
          <SprintPanel key={reload} group={group} view="roadmap" active={page === "roadmap"} />
        );
      case "health":
        return <HealthPage key={reload} group={group} myId={myId} active={page === "health"} />;
      case "availability":
        return <TeamPage key={reload} group={group} view="availability" />;
      case "calendar":
        return <CalendarPage key={`${reload}:${group}`} group={group} />;
      case "planning":
        return titled("Planning", <PlanView key={`${reload}:${group}`} group={group} />);
      case "retro":
        return titled("Retro", <RetroSection key={`${reload}:${group}`} group={group} />);
      case "prep":
        return titled(
          "Get ready",
          <GetReadyPage key={`${reload}:${group}`} group={group} active={page === "prep"} />,
        );
      case "review":
        return titled(
          "Review",
          <SessionSection key={`${reload}:${group}:review`} group={group} part="review" />,
        );
      case "refine":
        // Never shown: an old Refinement address lands on the Review's step (#428).
        return null;
      case "session":
        return titled(
          "Sprint session",
          <SessionSection key={`${reload}:${group}`} group={group} />,
        );
      case "update":
        return <StandupUpdatePage key={`${reload}:${group}`} group={group} />;
      case "inbox":
        return <InboxPage onChange={refreshPending} active={page === "inbox"} me={myId} />;
      case "conversation":
        return (
          <ConversationPage
            key={`${reload}:${group}`}
            group={group}
            me={myId}
            active={page === "conversation"}
          />
        );
      case "audit":
        return <AuditPage key={`${reload}:${group}`} group={group} />;
      case "settings":
        return meta.kind === "ok" ? (
          <SettingsPage
            key={`${reload}:${group}`}
            group={group}
            meta={meta.value}
            active={page === "settings"}
          />
        ) : null;
      default:
        return null;
    }
  };

  return (
    <AvatarPolicyContext.Provider value={avatarPolicy}>
      <DocsUrlContext.Provider value={meta.kind === "ok" ? meta.value.docsUrl : DOCS_URL}>
        <GitLabUrlContext.Provider value={meta.kind === "ok" ? meta.value.gitlabUrl : null}>
          <a
            href="#main"
            onClick={(e) => {
              // Focus without a #main history entry or hash in shared links.
              e.preventDefault();
              document.getElementById("main")?.focus();
            }}
            className="sr-only z-50 min-h-11 items-center rounded-md bg-card px-4 font-semibold text-primary focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:inline-flex"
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
              pending={pending}
              unread={unread}
            />
          ) : null}
          <div className={signedIn ? "md:pl-60" : undefined}>
            <main
              id="main"
              tabIndex={-1}
              className="mx-auto max-w-[1360px] px-4 pt-2 pb-24 leading-normal outline-none sm:px-6 md:pt-4 md:pb-24"
            >
              <OfflineBanner />

              {signedIn && signinError && (
                // A failed sign-in while an older session still holds (e.g. switching accounts).
                <div
                  role="alert"
                  className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-warn-line bg-warn-soft px-3 text-sm text-warn-ink"
                >
                  <span className="py-2">
                    {signInErrorText(signinError)} You're still signed in as {signedIn.name}.
                  </span>
                  <Button variant="ghost" className="ml-auto" onClick={() => setSigninError(null)}>
                    Dismiss
                  </Button>
                </div>
              )}
              {!signedIn && !signInState && <SignInLoading />}
              {signInState && (
                <SignInCard state={signInState} returnTo={returnTo} onRetry={loadMe} />
              )}

              {signedIn &&
                // Pages are mounted on first visit and kept, so switching back keeps their state
                // (except Calendar, which reloads each visit so it reflects Availability edits).
                [...new Set([...visited].map(instanceOf))]
                  .filter((instance) => instance !== "calendar" || page === "calendar")
                  .map((instance) => (
                    <div key={instance} hidden={instanceOf(page) !== instance}>
                      {pageFor(instance, signedIn.gitlabUserId)}
                    </div>
                  ))}

              {signedIn && meta.kind === "ok" && (
                <p className="mt-8 text-sm text-muted-foreground [&_a]:text-primary [&_a]:underline">
                  API {meta.value.version} · GitLab {meta.value.gitlabUrl ?? "not configured"} ·{" "}
                  <a href="/docs">API docs</a>
                  <InstallHint />
                </p>
              )}
            </main>
          </div>
          {signedIn && (
            <TabBar page={page} group={group} go={go} pending={pending} unread={unread} />
          )}
          {signedIn && <WhatsNewPanel />}
          {/* The team conversation from every other page (#557). */}
          {signedIn && group && page !== "conversation" && (
            <ConversationLauncher key={group} group={group} me={signedIn.gitlabUserId} />
          )}
        </GitLabUrlContext.Provider>
      </DocsUrlContext.Provider>
    </AvatarPolicyContext.Provider>
  );
}
