import { ErrorSchema, type Me, MeSchema, type Meta, MetaSchema } from "@openrituals/shared";
import { useCallback, useEffect, useState } from "react";
import { SprintPanel } from "./SprintPanel.js";

type Load<T> = { kind: "loading" } | { kind: "ok"; value: T } | { kind: "error"; message: string };

const SIGNIN_ERRORS: Record<string, string> = {
  expired: "The sign-in took too long or was started in another browser. Try again.",
  state_mismatch: "The sign-in couldn't be verified. Try again.",
  access_denied: "You declined access on GitLab.",
  gitlab_error: "GitLab didn't accept the sign-in. Check the OAuth application settings.",
};

async function getJson(url: string) {
  const res = await fetch(url, { credentials: "same-origin" });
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
  const signinError = new URLSearchParams(window.location.search).get("signin_error");

  const loadMe = useCallback(() => {
    getJson("/api/v1/me")
      .then(({ status, body }) =>
        setMe(
          status === 401
            ? { kind: "ok", value: null }
            : { kind: "ok", value: MeSchema.parse(body) },
        ),
      )
      .catch((err: unknown) => setMe({ kind: "error", message: String(err) }));
  }, []);

  useEffect(() => {
    getJson("/api/v1/meta")
      .then(({ status, body }) => {
        if (status !== 200) throw new Error(`API returned ${status}`);
        setMeta({ kind: "ok", value: MetaSchema.parse(body) });
      })
      .catch((err: unknown) =>
        setMeta({ kind: "error", message: err instanceof Error ? err.message : String(err) }),
      );
    loadMe();
  }, [loadMe]);

  const signOut = async () => {
    await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
    loadMe();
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
      <h1>OpenRituals</h1>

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
        <SprintPanel defaultGroup={meta.value.defaultGroup} />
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

      {meta.kind === "ok" && me.kind === "ok" && me.value && <TabBar />}

      {meta.kind === "ok" && (
        <p style={{ color: "#59606B" }}>
          API {meta.value.version} · GitLab {meta.value.gitlabUrl ?? "not configured"} ·{" "}
          <a href="/docs">API docs</a>
        </p>
      )}
    </main>
  );
}

/** Phone navigation (#15). Sections not built yet are shown but disabled. */
function TabBar() {
  const tabs = [
    { label: "Today", ready: false },
    { label: "Sprint", ready: true, current: true },
    { label: "Rituals", ready: false },
    { label: "Team", ready: false },
    { label: "Inbox", ready: false },
  ];
  return (
    <nav className="tabbar" aria-label="Main">
      {tabs.map((t) =>
        t.ready ? (
          <a key={t.label} href="/" aria-current={t.current ? "page" : undefined} className="is-on">
            <span className="tabbar-mark" />
            {t.label}
          </a>
        ) : (
          <span key={t.label} aria-disabled="true" title="Coming soon">
            <span className="tabbar-mark" />
            {t.label}
            <small>soon</small>
          </span>
        ),
      )}
    </nav>
  );
}
