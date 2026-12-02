import { ErrorSchema, type Me, MeSchema, type Meta, MetaSchema } from "@openrituals/shared";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { HealthPage } from "./Health.js";
import { InstallHint, OfflineBanner } from "./Install.js";
import { type Page, pageHref, readGroup, setGroupInUrl, usePage } from "./nav.js";
import { clearOfflineData, forgetPush, noteResponse } from "./offline.js";
import { RitualsPage } from "./Rituals.js";
import { SprintPanel } from "./SprintPanel.js";
import { TeamPage } from "./Team.js";
import { TodayPage } from "./Today.js";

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

  return (
    <main
      style={{
        fontFamily: "system-ui, sans-serif",
        maxWidth: 1360,
        margin: "48px auto",
        padding: "0 16px",
        lineHeight: 1.5,
      }}
    >
      <header className="app-head">
        <h1 style={{ margin: 0 }}>OpenRituals</h1>
        {meta.kind === "ok" && me.kind === "ok" && me.value && (
          <TopNav page={page} group={group} go={go} />
        )}
      </header>
      <OfflineBanner />

      {signinError && (
        <p role="alert" style={{ color: "#8A3A0B" }}>
          {SIGNIN_ERRORS[signinError] ?? `Sign-in failed (${signinError}).`}
        </p>
      )}

      {meta.kind === "error" && <p role="alert">API not reachable: {meta.message}</p>}

      {meta.kind === "ok" && me.kind === "error" && (
        <section aria-label="Sign-in status">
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

      {meta.kind === "ok" && me.kind === "ok" && me.value && (
        <section aria-label="Signed in" style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {me.value.avatarUrl && (
            <img
              src={me.value.avatarUrl}
              alt=""
              width={40}
              height={40}
              style={{ borderRadius: "50%" }}
            />
          )}
          <p style={{ margin: 0 }}>
            Signed in as <strong>{me.value.name}</strong> (@{me.value.username})
          </p>
          <button type="button" onClick={signOut} style={{ minHeight: 44, padding: "0 16px" }}>
            Sign out
          </button>
        </section>
      )}

      {meta.kind === "ok" && me.kind === "ok" && me.value && (
        <>
          <GroupPicker group={group} onChange={chooseGroup} />
          {visited.has("today") && (
            <div hidden={page !== "today"}>
              <TodayPage key={reload} group={group} myId={me.value.gitlabUserId} />
            </div>
          )}
          {visited.has("sprint") && (
            <div hidden={page !== "sprint"}>
              <SprintPanel key={reload} group={group} />
            </div>
          )}
          {visited.has("health") && (
            <div hidden={page !== "health"}>
              <HealthPage key={reload} group={group} myId={me.value.gitlabUserId} />
            </div>
          )}
          {visited.has("rituals") && (
            <div hidden={page !== "rituals"}>
              <RitualsPage key={reload} group={group} />
            </div>
          )}
          {visited.has("team") && (
            <div hidden={page !== "team"}>
              <TeamPage key={reload} group={group} />
            </div>
          )}
        </>
      )}

      {meta.kind === "ok" && me.kind === "ok" && !me.value && (
        <section aria-label="Sign in">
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

      {meta.kind === "ok" && me.kind === "ok" && me.value && (
        <TabBar page={page} group={group} go={go} />
      )}

      {meta.kind === "ok" && (
        <p style={{ color: "#59606B" }}>
          API {meta.value.version} · GitLab {meta.value.gitlabUrl ?? "not configured"} ·{" "}
          <a href="/docs">API docs</a>
          <InstallHint />
        </p>
      )}
    </main>
  );
}

type NavProps = { page: Page; group: string; go: (page: Page, group: string) => void };

/** A real link that navigates in place on a plain click, and opens normally otherwise. */
function PageLink({
  to,
  group,
  go,
  current,
  children,
  className,
}: {
  to: Page;
  group: string;
  go: NavProps["go"];
  current: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <a
      href={pageHref(to, group)}
      aria-current={current ? "page" : undefined}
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

/** Desktop navigation; the phone uses the bottom tab bar instead. */
function TopNav({ page, group, go }: NavProps) {
  return (
    <nav className="topnav" aria-label="Main">
      <PageLink to="today" group={group} go={go} current={page === "today"}>
        Today
      </PageLink>
      <PageLink to="sprint" group={group} go={go} current={page === "sprint"}>
        Sprint
      </PageLink>
      <PageLink to="health" group={group} go={go} current={page === "health"}>
        Health
      </PageLink>
      <PageLink to="rituals" group={group} go={go} current={page === "rituals"}>
        Rituals
      </PageLink>
      <PageLink to="team" group={group} go={go} current={page === "team"}>
        Team
      </PageLink>
    </nav>
  );
}

/** The GitLab group every page works on; kept in ?group= so links carry it. */
function GroupPicker({ group, onChange }: { group: string; onChange: (g: string) => void }) {
  const [input, setInput] = useState(group);
  useEffect(() => setInput(group), [group]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onChange(input.trim());
      }}
      style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end", marginTop: 24 }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label htmlFor="group-input">GitLab group</label>
        <input
          id="group-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="my-team"
          style={{ minHeight: 40, padding: "0 8px" }}
        />
      </div>
      <button type="submit" style={{ minHeight: 44, padding: "0 14px" }}>
        Open group
      </button>
    </form>
  );
}

/** Phone navigation (#15). Sections not built yet are shown but disabled. */
function TabBar({ page, group, go }: NavProps) {
  const tab = (to: Page, label: string) => (
    <PageLink to={to} group={group} go={go} current={page === to}>
      <span className="tabbar-mark" />
      {label}
    </PageLink>
  );
  return (
    <nav className="tabbar" aria-label="Main (phone)">
      {tab("today", "Today")}
      {tab("sprint", "Sprint")}
      {tab("health", "Health")}
      {tab("rituals", "Rituals")}
      {tab("team", "Team")}
    </nav>
  );
}
