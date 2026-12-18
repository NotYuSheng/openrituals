import {
  byOpenRituals,
  fromOpenRituals,
  type Notification,
  NotificationsSchema,
  notificationSentence,
  type Reminder,
} from "@openrituals/shared";
import { Avatar } from "./Avatar.js";
import { OPEN_WHATS_NEW, useWhatsNew, WhatsNewEntries } from "./WhatsNew.js";

export { notificationSentence };

import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchParsed, send } from "./api.js";
import { openPage, pageHref } from "./nav.js";
import { remindersChanged, reminderWhen, useReminders } from "./Remind.js";
import { UpdateLink } from "./StandupUpdate.js";

/** Fired when notifications are read, so the badge catches up at once (#173). */
export const NOTIFICATIONS_CHANGED = "openrituals:notifications";
export const notificationsChanged = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

/**
 * Opening an update's page: its notifications are read, and what's new in it is seen (#182),
 * so Team today stops highlighting it. Quiet on failure.
 */
export function readUpdate(group: string, gitlabUserId: number, date: string, at?: string) {
  void send("POST", "/api/v1/notifications/read", { update: { group, gitlabUserId, date } })
    .then(notificationsChanged)
    .catch(() => undefined);
  const view = send("POST", `/api/v1/standups/views?group=${encodeURIComponent(group)}`, {
    owner: gitlabUserId,
    date,
    ...(at && { at }),
  }).catch(() => undefined);
  pending = Promise.all([pending, view]).then(() => undefined);
}

let pending: Promise<void> = Promise.resolve();
/** Settles once views being recorded are stored, so Team today reads them back (#182). */
export const viewsRecorded = () => pending;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Notifications (#173), in the Inbox (#554): replies, help and reactions on your updates,
 * replies in conversations you're in, mentions and reminders, in every team. One is read when
 * it's opened (its link) or marked read; one can be made unread again to come back to (#549).
 */
export function NotificationsSection({ active, me }: { active: boolean; me: number }) {
  const [list, setList] = useState<Notification[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Unread in all, as the server counts them: past the loaded pages too (#554 review). */
  const [unreadTotal, setUnreadTotal] = useState(0);
  /** Bumped by each fresh load: an older page fetched before it is dropped. */
  const seq = useRef(0);
  /** Marks go one at a time, so a quick read-then-unread lands in that order (#554 review). */
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** Mark all as read's time this visit, for older pages still on their way. */
  const readUpTo = useRef<string | null>(null);
  const loadOlder = async () => {
    if (!next) return;
    const at = seq.current;
    setLoadingOlder(true);
    try {
      const v = await fetchParsed(
        `/api/v1/notifications?limit=50&cursor=${encodeURIComponent(next)}`,
        (x) => NotificationsSchema.parse(x),
      );
      if (at !== seq.current) return;
      // Marked read meanwhile by Mark all as read (#554 review): shown as read.
      const upTo = readUpTo.current;
      setList((l) => [
        ...(l ?? []),
        ...v.notifications.map((n) =>
          upTo && Date.parse(n.createdAt) <= Date.parse(upTo) ? { ...n, read: true } : n,
        ),
      ]);
      setNext(v.next);
      setStatus(`Loaded ${v.notifications.length} older.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const load = useCallback(async () => {
    setError(null);
    try {
      const at = ++seq.current;
      const v = await fetchParsed("/api/v1/notifications?limit=50", (x) =>
        NotificationsSchema.parse(x),
      );
      if (at !== seq.current) return;
      setList(v.notifications);
      setNext(v.next);
      setUnreadTotal(v.unread);
      readUpTo.current = null;
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  // Kept mounted; fresh each time it's shown.
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  /** Sends one mark after the ones before it; the list shows it at once, the count on answer. */
  const post = (path: "read" | "unread", body: object) => {
    queue.current = queue.current.then(() =>
      send("POST", `/api/v1/notifications/${path}`, body)
        .then((r) => {
          const n = (r as { unread?: unknown } | null)?.unread;
          if (typeof n === "number") setUnreadTotal(n);
          notificationsChanged();
        })
        // The list is read again; the error stays in view after it (#554 review).
        .catch((err: Error) => load().then(() => setError(err.message))),
    );
  };
  const mark = (ids: string[], read: boolean, said?: string) => {
    if (ids.length === 0) return;
    setList((l) => l?.map((n) => (ids.includes(n.id) ? { ...n, read } : n)) ?? l);
    if (said) setStatus(said);
    post(read ? "read" : "unread", { ids });
  };
  /** Everything up to the newest shown: one arriving meanwhile isn't read unseen. */
  const markAll = () => {
    const newest = list?.[0];
    if (!newest) return;
    setList((l) => l?.map((n) => ({ ...n, read: true })) ?? l);
    setStatus("All notifications marked read.");
    readUpTo.current = newest.createdAt;
    post("read", { upTo: newest.createdAt });
  };

  return (
    <section aria-labelledby="notifications-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 id="notifications-h" className="text-lg font-bold">
          Notifications{" "}
          {unreadTotal > 0 && (
            <span className="font-normal text-muted-foreground">{unreadTotal} unread</span>
          )}
        </h3>
        {unreadTotal > 0 && (
          <Button variant="outline" size="sm" className="ml-auto min-h-11" onClick={markAll}>
            Mark all as read
          </Button>
        )}
      </div>
      <UpcomingReminders />
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-warn-ink">
          {error}
          <Button variant="outline" size="sm" className="min-h-11" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}
      {!list && !error && <p className="text-muted-foreground">Loading…</p>}
      {list && list.length === 0 && (
        <p className="rounded-xl border border-border bg-card p-4 text-muted-foreground">
          Nothing yet. When someone replies to or mentions you, it shows up here.
        </p>
      )}
      {list && list.length > 0 && (
        <ul className="flex flex-col rounded-xl border border-border bg-card">
          {list.map((n) => {
            const what = `${n.actor.name}, ${when(n.createdAt)}`;
            return (
              <li
                key={n.id}
                className={cn(
                  "flex flex-col gap-1 border-b border-muted px-4 py-3 last:border-0",
                  !n.read && "bg-accent/40",
                )}
                // Opening one reads it (#554).
                onClickCapture={(e) => {
                  if (!n.read && (e.target as HTMLElement).closest("a")) mark([n.id], true);
                }}
              >
                <p>
                  {!n.read && (
                    <span className="mr-2 rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold text-primary-foreground">
                      New
                    </span>
                  )}
                  <Avatar
                    name={n.actor.name}
                    url={n.actor.avatarUrl}
                    size={24}
                    className="mr-2 align-middle"
                  />
                  <strong>{n.actor.name}</strong>
                  {byOpenRituals(n) ? ": " : " "}
                  {notificationSentence(n, me)}
                </p>
                {/* The sentence carries an emoji's or a late notice's text already. */}
                {n.text && n.kind !== "reaction" && !fromOpenRituals(n) && (
                  <p className="line-clamp-2 whitespace-pre-line text-ink-2">{n.text}</p>
                )}
                <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                  <span>
                    {when(n.createdAt)} · {n.group}
                  </span>
                  <NotificationLink n={n} me={me} />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="ml-auto min-h-11"
                    aria-label={`Mark ${n.read ? "unread" : "read"}: ${what}`}
                    onClick={() =>
                      mark([n.id], !n.read, `Marked ${n.read ? "unread" : "read"}: ${what}.`)
                    }
                  >
                    {n.read ? "Mark unread" : "Mark read"}
                  </Button>
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {next && (
        <Button
          variant="outline"
          className="min-h-11 self-start"
          disabled={loadingOlder}
          onClick={() => void loadOlder()}
        >
          {loadingOlder ? "Loading…" : "Load older notifications"}
        </Button>
      )}
      <p aria-live="polite" className="sr-only">
        {status}
      </p>
    </section>
  );
}

/** Where a notification leads: your Today or the team's standups, the conversation, the update. */
function NotificationLink({ n, me }: { n: Notification; me: number }) {
  const plain = (e: MouseEvent) =>
    e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  if (fromOpenRituals(n)) {
    // Late: to post yours (Today), or to see the team's (Standup).
    const to = n.kind === "late" ? "today" : "standup";
    return (
      <a
        href={pageHref(to, n.group)}
        className="inline-flex min-h-11 items-center text-primary underline"
        onClick={(e) => {
          if (!plain(e)) return;
          e.preventDefault();
          openPage(to, n.group);
        }}
      >
        {n.kind === "late" ? "Post your standup" : "See the team's standups"}
      </a>
    );
  }
  if (n.message) {
    // The team conversation, at the message (#323).
    const message = n.message;
    return (
      <a
        href={pageHref("conversation", n.group, { message })}
        className="inline-flex min-h-11 items-center text-primary underline"
        onClick={(e) => {
          if (!plain(e)) return;
          e.preventDefault();
          openPage("conversation", n.group, { message });
        }}
      >
        Open the team conversation
      </a>
    );
  }
  return (
    <UpdateLink
      group={n.group}
      username={n.update.username}
      date={n.update.date}
      className="inline-flex min-h-11 items-center text-primary underline"
    >
      Open the update
      <span className="sr-only">
        {" "}
        ({n.update.gitlabUserId === me ? "yours" : `${n.update.name}'s`}, {n.update.date})
      </span>
    </UpdateLink>
  );
}

/** The latest of What's new (#511), the unseen marked, with the whole list a click away. */
export function WhatsNewSection() {
  const { list } = useWhatsNew();
  if (!list || list.entries.length === 0) return null;
  return (
    <section
      aria-labelledby="whats-new-h"
      className="mt-4 flex flex-col gap-3 border-t border-border pt-4"
    >
      <h3 id="whats-new-h" className="text-lg font-semibold">
        What's new{list.unseen > 0 ? ` (${list.unseen} new)` : ""}
      </h3>
      <WhatsNewEntries entries={list.entries.slice(0, 3)} />
      <Button
        variant="outline"
        className="min-h-11 self-start"
        onClick={() => window.dispatchEvent(new Event(OPEN_WHATS_NEW))}
      >
        See all changes
      </Button>
    </section>
  );
}

/** What a reminder is about, for a person: "Sam's update", "a reply on Sam's update". */
const reminderAbout = (r: Reminder) =>
  r.kind === "message"
    ? `a message from ${r.owner.name}`
    : r.kind === "response"
      ? `a reply on ${r.owner.name}'s update`
      : `${r.owner.name}'s update`;

/** Your upcoming reminders (#518), soonest first, each with Cancel; nothing when there are none. */
function UpcomingReminders() {
  const reminders = useReminders();
  const [error, setError] = useState<string | null>(null);
  // An error stays in view even when the list is empty or couldn't be read (#519 review).
  if (!error && (!reminders || reminders.length === 0)) return null;
  return (
    <section aria-labelledby="reminders-h" className="flex flex-col gap-2">
      <h3 id="reminders-h" className="font-semibold">
        Upcoming reminders
      </h3>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <ul className="flex flex-col rounded-xl border border-border bg-card">
        {(reminders ?? []).map((r) => (
          <li
            key={r.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-muted px-4 py-2 last:border-0"
          >
            <span className="min-w-0 flex-1 basis-60">
              <strong>{reminderWhen(r.dueAt)}</strong>: {reminderAbout(r)} ({r.group})
              {r.excerpt && <span className="block truncate text-sm text-ink-2">{r.excerpt}</span>}
            </span>
            <a
              href={r.url}
              className="inline-flex min-h-11 items-center text-sm text-primary underline"
            >
              Open
            </a>
            <Button
              variant="ghost"
              size="sm"
              className="min-h-11"
              aria-label={`Cancel the reminder about ${reminderAbout(r)}, ${reminderWhen(r.dueAt)}`}
              onClick={async () => {
                setError(null);
                try {
                  await send("DELETE", `/api/v1/reminders/${r.id}`);
                  remindersChanged();
                } catch (err) {
                  setError((err as Error).message);
                  remindersChanged();
                }
              }}
            >
              Cancel
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
