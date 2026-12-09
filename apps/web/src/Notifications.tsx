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

import { useCallback, useEffect, useRef, useState } from "react";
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
 * Notifications (#173): replies, help and reactions on your updates, replies in conversations
 * you're in, and mentions, in every team. Opening the page reads them; this visit still shows
 * which were new.
 */
export function NotificationsPage({ active, me }: { active: boolean; me: number }) {
  const [list, setList] = useState<Notification[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loaded, setLoaded] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Older ones, after what's shown (#207); reading them too. */
  /** Bumped by each fresh load: an older page fetched before it is dropped. */
  const seq = useRef(0);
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
      setList((l) => [...(l ?? []), ...v.notifications]);
      setNext(v.next);
      setLoaded(`Loaded ${v.notifications.length} older.`);
      const shown = v.notifications.filter((n) => !n.read).map((n) => n.id);
      if (shown.length > 0) {
        void send("POST", "/api/v1/notifications/read", { ids: shown })
          .then(notificationsChanged)
          .catch(() => undefined);
      }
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
      // Only those shown: any arriving meanwhile, or past this list, stay unread.
      const shown = v.notifications.filter((n) => !n.read).map((n) => n.id);
      if (shown.length > 0) {
        void send("POST", "/api/v1/notifications/read", { ids: shown })
          .then(notificationsChanged)
          .catch(() => undefined); // quiet: they stay unread and show again
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  // Kept mounted; fresh each time it's shown.
  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  return (
    <section aria-labelledby="notifications-h" className="flex flex-col gap-4 py-2">
      <div>
        <h2 id="notifications-h" className="text-[26px] font-bold">
          Notifications
        </h2>
        <p className="text-muted-foreground">
          Replies, offers of help and reactions on your standups, replies in conversations you're
          in, @mentions of you, and your reminders, in all your teams.
        </p>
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
          {list.map((n) => (
            <li
              key={n.id}
              className={cn(
                "flex flex-col gap-1 border-b border-muted px-4 py-3 last:border-0",
                !n.read && "bg-accent/40",
              )}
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
                {fromOpenRituals(n) ? (
                  // Late: to post yours (Today), or to see the team's (Standup).
                  <a
                    href={pageHref(n.kind === "late" ? "today" : "standup", n.group)}
                    className="inline-flex min-h-11 items-center text-primary underline"
                    onClick={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
                        return;
                      e.preventDefault();
                      openPage(n.kind === "late" ? "today" : "standup", n.group);
                    }}
                  >
                    {n.kind === "late" ? "Post your standup" : "See the team's standups"}
                  </a>
                ) : n.message ? (
                  // The team conversation, at the message (#323).
                  <a
                    href={pageHref("standup", n.group, { message: n.message })}
                    className="inline-flex min-h-11 items-center text-primary underline"
                    onClick={(e) => {
                      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
                        return;
                      e.preventDefault();
                      openPage("standup", n.group, { message: n.message ?? "" });
                    }}
                  >
                    Open the team conversation
                  </a>
                ) : (
                  <UpdateLink
                    group={n.group}
                    username={n.update.username}
                    date={n.update.date}
                    className="inline-flex min-h-11 items-center text-primary underline"
                  >
                    Open the update
                    <span className="sr-only">
                      {" "}
                      ({n.update.gitlabUserId === me ? "yours" : `${n.update.name}'s`},{" "}
                      {n.update.date})
                    </span>
                  </UpdateLink>
                )}
              </p>
            </li>
          ))}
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
        {loaded}
      </p>
      <WhatsNewSection />
    </section>
  );
}

/** The latest of What's new (#511), the unseen marked, with the whole list a click away. */
function WhatsNewSection() {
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
