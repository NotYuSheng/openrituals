import { type Meta, scopesCanWrite } from "@openrituals/shared";
import { Check, Eye, ShieldCheck } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Logo } from "./AppShell.js";

/** What each OAuth scope lets OpenRituals see or do, in plain words. */
const SCOPE_TEXT: Record<string, string> = {
  openid: "Who you are on GitLab",
  profile: "Your name, username and avatar",
  email: "Your email address",
  read_user: "Your GitLab profile",
  read_api: "Your groups, projects, milestones and issues, read as you",
  api: "Your groups, projects, milestones and issues, read and changed as you",
};

export const SIGNIN_ERRORS: Record<string, string> = {
  expired: "The sign-in took too long or was started in another browser. Try again.",
  state_mismatch: "The sign-in couldn't be verified. Try again.",
  access_denied: "You declined access on GitLab. Sign in again to allow it.",
  gitlab_error:
    "GitLab didn't accept the sign-in. If this keeps happening, an admin should check the OAuth application's settings.",
};

export const signInErrorText = (code: string) =>
  SIGNIN_ERRORS[code] ?? `Sign-in failed (${code}). Try again.`;

/** A server's message as a sentence: some end without a full stop. */
const sentence = (m: string) => (/[.!?]$/.test(m.trim()) ? m.trim() : `${m.trim()}.`);

const host = (url: string | null) => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
};

/** What to show in the card's place: one of the signed-out states. */
export type SignInState =
  | { kind: "signed_out"; meta: Meta; error: string | null }
  /** `network`: no answer at all; `server`: an error status or a reply that made no sense. */
  | { kind: "api_unreachable"; reason: "network" | "server"; message: string }
  | { kind: "me_failed"; meta: Meta; message: string };

const Frame = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-[calc(100dvh-4rem)] items-center justify-center py-8">{children}</div>
);

/** While the app works out whether someone is signed in: the brand, not a blank page. */
export function SignInLoading() {
  return (
    <Frame>
      <p className="flex items-center gap-2 text-muted-foreground">
        <span className="text-primary">
          <Logo />
        </span>
        <span className="font-bold text-foreground">OpenRituals</span>
        <span>· Loading…</span>
      </p>
    </Frame>
  );
}

/**
 * The signed-out page (#100): what OpenRituals is, which GitLab it signs in to, what access it
 * asks for, and any problem with a next step.
 */
export function SignInCard({
  state,
  returnTo,
  onRetry,
}: {
  state: SignInState;
  returnTo: string;
  onRetry: () => Promise<unknown>;
}) {
  const [retrying, setRetrying] = useState(false);
  const meta = state.kind === "api_unreachable" ? null : state.meta;
  const gitlabHost = host(meta?.gitlabUrl ?? null);
  const scopes = meta?.signIn.scopes ?? [];
  const canWrite = scopesCanWrite(scopes);
  // `api` includes reading, so `read_api` beside it would say the same thing twice.
  const shown = scopes.includes("api") ? scopes.filter((s) => s !== "read_api") : scopes;
  const lines = [...new Set(shown.map((s) => SCOPE_TEXT[s] ?? `GitLab scope "${s}"`))];
  const signInHref = `/auth/login?returnTo=${returnTo}`;

  // The session check failed: retry it, with feedback while it runs.
  const retryButton = state.kind === "me_failed" && (
    <Button
      variant="outline"
      disabled={retrying}
      className="min-h-11"
      onClick={async () => {
        setRetrying(true);
        try {
          await onRetry();
        } finally {
          setRetrying(false);
        }
      }}
    >
      {retrying ? "Trying again…" : "Try again"}
    </Button>
  );

  let problem: ReactNode = null;
  if (state.kind === "api_unreachable") {
    problem =
      state.reason === "network" ? (
        <>
          <strong>Can't reach OpenRituals.</strong> The server didn't answer ({state.message}).
          Check your connection, then try again.
        </>
      ) : (
        <>
          <strong>OpenRituals isn't working right now.</strong> The server answered with an error (
          {state.message}). Try again in a moment; if it keeps happening, tell whoever runs it.
        </>
      );
  } else if (state.kind === "me_failed") {
    problem = (
      <>
        <strong>Couldn't check your sign-in.</strong> {sentence(state.message)} Try again, or sign
        in again.
      </>
    );
  } else if (state.error) {
    problem = signInErrorText(state.error);
  }

  return (
    <Frame>
      <section
        aria-labelledby="signin-h"
        className="flex w-full max-w-md flex-col gap-5 rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8"
      >
        <div className="flex flex-col gap-2">
          <span className="flex items-center gap-2 text-primary">
            <Logo />
            <span className="text-lg font-bold text-foreground">OpenRituals</span>
          </span>
          <h2 id="signin-h" className="text-2xl font-bold">
            Sign in to your team's rituals
          </h2>
          <p className="text-muted-foreground">
            Standups, planning, retros and a sprint roadmap, on top of your GitLab tickets.
          </p>
        </div>

        {problem && (
          <p
            role="alert"
            className="rounded-lg border border-warn-line bg-warn-soft p-3 text-sm text-warn-ink"
          >
            {problem}
          </p>
        )}

        {state.kind === "api_unreachable" ? (
          <Button onClick={() => window.location.reload()} className="min-h-11">
            Try again
          </Button>
        ) : meta?.signIn.gitlab ? (
          <div className="flex flex-col gap-2">
            {retryButton}
            <Button asChild className="min-h-11 text-base">
              <a href={signInHref}>Sign in with GitLab</a>
            </Button>
            {gitlabHost && (
              <p className="text-center text-sm text-muted-foreground">
                You'll sign in at <span className="font-mono text-foreground">{gitlabHost}</span>
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {retryButton}
            <div className="flex flex-col gap-1.5 rounded-lg bg-muted p-3 text-sm">
              <strong>GitLab sign-in isn't set up on this server yet.</strong>
              <span className="text-ink-2">
                If you run it: register an OAuth application on your GitLab and set its ID and
                secret; see <code className="font-mono">docs/setup-gitlab-oauth.md</code>.
              </span>
            </div>
          </div>
        )}

        {meta?.signIn.gitlab && lines.length > 0 && (
          <div className="flex flex-col gap-2 border-t border-border pt-4 text-sm">
            <h3 className="flex items-center gap-1.5 font-semibold">
              <Eye aria-hidden="true" className="size-4 text-ink-2" />
              What OpenRituals will see
            </h3>
            <ul className="flex flex-col gap-1.5">
              {lines.map((l) => (
                <li key={l} className="flex gap-2">
                  <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
                  {l}
                </li>
              ))}
            </ul>
            <p className="flex gap-2 text-ink-2">
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {canWrite
                ? "Only what you can already see in GitLab. It changes GitLab only when you act, such as committing a plan."
                : "Only what you can already see in GitLab, and it can't change anything there."}
            </p>
          </div>
        )}

        {meta && (
          <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
            OpenRituals {meta.version} ·
            <a href="/docs" className="inline-flex min-h-11 items-center text-primary underline">
              API docs
            </a>
          </p>
        )}
      </section>
    </Frame>
  );
}
