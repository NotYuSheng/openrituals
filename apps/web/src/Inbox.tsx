import {
  DRAFT_KIND_NAME,
  type Draft,
  DraftSchema,
  DraftsResponseSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { fetchParsed, send } from "./api.js";
import { NotificationsSection, WhatsNewSection } from "./Notifications.js";
import { openPage, PAGE_NAME, pageHref, readGroup } from "./nav.js";
import { SettingsLink } from "./SettingsFields.js";

/** "2 min ago", "3 h ago", "Tue 1 Dec". */
function ago(iso: string, now = Date.now()): string {
  const min = Math.round((now - Date.parse(iso)) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  return new Date(iso).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

const STATUS_WORD: Record<Draft["status"], string> = {
  pending: "Waiting",
  approved: "Sent",
  rejected: "Rejected",
  failed: "Failed",
  expired: "Expired",
};

/** Where a GitLab change's draft is changed: the page and the sprint or retro to open. */
export function changeLink(d: Draft): { href: string; open: () => void; name: string } | null {
  const c = d.changeIn;
  if (!c) return null;
  const params: Record<string, string> = {
    ...(c.milestone && { milestone: c.milestone }),
    ...(c.retro && { retro: c.retro }),
  };
  return {
    href: pageHref(c.page, d.group, params),
    open: () => openPage(c.page, d.group, params),
    name: PAGE_NAME[c.page],
  };
}

/**
 * Inbox: everything for you in one place (#554). First what agents would send as you, waiting
 * for your approval (#31), only when there is some: approving sends it at once, as you; you can
 * edit the text first (or, for a GitLab change, change it where it lives), or reject it. Then
 * your notifications (#173), then decided drafts, where agents connect, and What's new.
 */
export function InboxPage({
  onChange,
  active,
  me,
}: {
  onChange: () => void;
  active: boolean;
  me: number;
}) {
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  /** The waiting ones couldn't be read: the section shows, saying so (#554 review). */
  const [draftsFailed, setDraftsFailed] = useState(false);
  /** Decided ones, a page at a time (#207). */
  const [decided, setDecided] = useState<Draft[]>([]);
  const [decidedNext, setDecidedNext] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const historySeq = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(() => {
    setError(null);
    // Every waiting one; current: GitLab changes as they'd be sent now, after changes in
    // Planning, Session or Retro.
    fetchParsed("/api/v1/drafts?status=pending&current=true&limit=200", (v) =>
      DraftsResponseSchema.parse(v),
    )
      .then((v) => {
        setDrafts(v.drafts);
        setDraftsFailed(false);
      })
      .catch((err: Error) => {
        setError(err.message);
        setDraftsFailed(true);
      });
    // The history: the newest ten, older on request. Each load starts it again, and an older
    // page still on its way is then dropped.
    const at = ++historySeq.current;
    fetchParsed("/api/v1/drafts?status=decided&limit=10", (v) => DraftsResponseSchema.parse(v))
      .then((v) => {
        if (at !== historySeq.current) return;
        setDecided(v.drafts);
        setDecidedNext(v.next);
      })
      .catch((err: Error) => at === historySeq.current && setError(err.message));
  }, []);
  const loadOlder = async () => {
    if (!decidedNext) return;
    const at = historySeq.current;
    setLoadingOlder(true);
    try {
      const v = await fetchParsed(
        `/api/v1/drafts?status=decided&limit=20&cursor=${encodeURIComponent(decidedNext)}`,
        (x) => DraftsResponseSchema.parse(x),
      );
      if (at !== historySeq.current) return;
      setDecided((d) => [...d, ...v.drafts]);
      setDecidedNext(v.next);
      setStatus(`Loaded ${v.drafts.length} older decided drafts.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };
  // Kept mounted (edits and a new token survive leaving); fresh each time it's shown.
  useEffect(() => {
    if (active) load();
  }, [active, load]);

  const pending = drafts ?? [];
  /** Shown while drafts wait, and kept after the last is decided, so focus has a place. */
  const [hadWaiting, setHadWaiting] = useState(false);
  // Set on each visit with drafts waiting, cleared on leaving (#554 review).
  useEffect(() => {
    if (!active) setHadWaiting(false);
    else if (pending.length > 0) setHadWaiting(true);
  }, [active, pending.length]);
  const shownWaiting = pending.length > 0 || hadWaiting || draftsFailed;

  const decide = async (d: Draft, action: "approve" | "reject") => {
    setError(null);
    try {
      // Approving sends what's shown: if it changed since, nothing is sent and it comes back.
      const done = DraftSchema.parse(
        await send(
          "POST",
          `/api/v1/drafts/${d.id}/${action}`,
          action === "approve" ? { preview: d.preview } : undefined,
        ),
      );
      setStatus(
        done.status === "approved"
          ? `Sent: ${done.result ?? d.title}.`
          : done.status === "rejected"
            ? `Rejected: ${d.title}.`
            : done.status === "pending"
              ? `Not sent yet, "${d.title}": ${done.result ?? "try again"}.`
              : `Couldn't send "${d.title}": ${done.result ?? "it failed"}.`,
      );
      load();
      onChange();
      // The card is gone: focus the section heading rather than losing it.
      heading.current?.focus();
    } catch (err) {
      setError((err as Error).message);
      load();
      onChange();
    }
  };

  return (
    <section aria-labelledby="inbox-h" className="flex flex-col gap-4 py-2">
      <div>
        <h2 id="inbox-h" className="text-[26px] font-bold">
          Inbox
        </h2>
        <p className="text-muted-foreground">
          Replies, mentions and reminders from all your teams, and anything an agent would send as
          you, waiting for your approval.
        </p>
      </div>
      <p aria-live="polite" className="sr-only">
        {status}
      </p>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 max-w-3xl flex-1 flex-col gap-4">
          {/* Only when there's a draft (or was, this visit), so it's never missed nor in the way. */}
          {shownWaiting && (
            <section
              aria-labelledby="waiting-h"
              className="flex flex-col gap-3 rounded-xl border-2 border-primary/40 bg-card p-4"
            >
              <h3 id="waiting-h" ref={heading} tabIndex={-1} className="font-bold outline-none">
                Waiting for approval{" "}
                <span className="font-normal text-muted-foreground">
                  {drafts ? `${pending.length} ${pending.length === 1 ? "draft" : "drafts"}` : ""}
                </span>
              </h3>
              {draftsFailed ? (
                <p className="text-muted-foreground">
                  Drafts waiting for you couldn't be read just now.
                </p>
              ) : (
                pending.length === 0 && (
                  <p className="text-muted-foreground">Nothing waiting any more.</p>
                )
              )}
              {pending.map((d) => (
                <DraftCard
                  key={d.id}
                  draft={d}
                  onDecide={decide}
                  onEdited={load}
                  onError={setError}
                />
              ))}
            </section>
          )}
          <NotificationsSection active={active} me={me} />
          {decided.length > 0 && (
            <section
              aria-labelledby="decided-h"
              className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
            >
              <h3 id="decided-h" className="font-bold">
                Decided drafts
              </h3>
              <ul className="flex flex-col">
                {decided.map((d) => (
                  <li
                    key={d.id}
                    className="flex flex-wrap gap-x-3 gap-y-0.5 border-b border-muted py-2 text-sm last:border-0"
                  >
                    <span className="w-20 flex-none font-semibold">{STATUS_WORD[d.status]}</span>
                    <span className="min-w-0 flex-1">
                      {d.title}
                      {d.result && <span className="text-muted-foreground"> · {d.result}</span>}
                    </span>
                    <span className="text-muted-foreground">{ago(d.createdAt)}</span>
                  </li>
                ))}
              </ul>
              {decidedNext && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 self-start"
                  disabled={loadingOlder}
                  onClick={() => void loadOlder()}
                >
                  {loadingOlder ? "Loading…" : "Load older"}
                </Button>
              )}
            </section>
          )}
          <section
            aria-labelledby="connect-h"
            className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4"
          >
            <h3 id="connect-h" className="font-bold">
              Connect an agent
            </h3>
            <p className="text-[13px] text-muted-foreground">
              Make a token in{" "}
              <SettingsLink group={readGroup(window.location.search, null)} section="agents">
                Settings → Agents
              </SettingsLink>
              , then call the API with it. Writes that reach people or GitLab come back here as
              drafts.
            </p>
            <pre className="overflow-x-auto rounded-lg bg-foreground p-3 font-mono text-xs leading-relaxed text-background">
              {`curl -H "Authorization: Bearer $TOKEN" \\\n  ${window.location.origin}/api/v1/me`}
            </pre>
            <a
              href="/docs"
              className="inline-flex min-h-11 items-center self-start text-primary underline"
            >
              API docs and OpenAPI spec
            </a>
          </section>
          <WhatsNewSection />
        </div>
      </div>
    </section>
  );
}

function DraftCard({
  draft,
  onDecide,
  onEdited,
  onError,
}: {
  draft: Draft;
  onDecide: (d: Draft, action: "approve" | "reject") => Promise<void>;
  onEdited: () => void;
  onError: (message: string) => void;
}) {
  const id = useId();
  const change = changeLink(draft);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(draft.preview);
  const [busy, setBusy] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  /** Set when editing ends, so focus goes back to Edit once it's shown again. */
  const refocus = useRef(false);
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      aria-labelledby={`${id}-t`}
      className="flex flex-col gap-2.5 rounded-lg border border-border p-3.5"
    >
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <span className="rounded bg-accent px-2 py-0.5 text-xs font-semibold text-accent-foreground">
          {DRAFT_KIND_NAME[draft.kind]}
        </span>
        <h4 id={`${id}-t`} className="font-semibold">
          {draft.title}
        </h4>
        <span className="ml-auto text-xs text-muted-foreground">
          {draft.agent} · {draft.group} · {ago(draft.createdAt)} · expires {day(draft.expiresAt)}
        </span>
      </div>
      {draft.result && <p className="text-sm text-warn-ink">{draft.result}</p>}
      {editing ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-text`}>Text to send</Label>
          <Textarea
            id={`${id}-text`}
            value={text}
            rows={6}
            maxLength={4000}
            onChange={(e) => setText(e.target.value)}
            className="font-mono text-xs"
          />
        </div>
      ) : (
        <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
          {draft.preview}
        </pre>
      )}
      <div className="flex flex-wrap gap-2">
        {editing ? (
          <>
            <Button
              disabled={busy || !text.trim()}
              onClick={() =>
                void act(async () => {
                  try {
                    DraftSchema.parse(await send("PATCH", `/api/v1/drafts/${draft.id}`, { text }));
                    refocus.current = true;
                    setEditing(false);
                    onEdited();
                  } catch (err) {
                    onError((err as Error).message);
                  }
                })
              }
            >
              Save text
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setText(draft.preview);
                refocus.current = true;
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={() => void act(() => onDecide(draft, "approve"))}>
              Approve and send<span className="sr-only">: {draft.title}</span>
            </Button>
            {draft.editable && (
              <Button
                ref={editButton}
                variant="outline"
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                Edit<span className="sr-only">: {draft.title}</span>
              </Button>
            )}
            {change && (
              <Button variant="outline" asChild>
                <a
                  href={change.href}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    e.preventDefault();
                    change.open();
                  }}
                >
                  Change in {change.name}
                  <span className="sr-only">: {draft.title}</span>
                </a>
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void act(() => onDecide(draft, "reject"))}
            >
              Reject<span className="sr-only">: {draft.title}</span>
            </Button>
          </>
        )}
      </div>
    </article>
  );
}
