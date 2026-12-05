import { type Notification, NotificationsSchema } from "@openrituals/shared";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchParsed, send } from "./api.js";
import { openPage, pageHref } from "./nav.js";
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

/** Notices from OpenRituals itself (#183), not from a person. */
const fromOpenRituals = (n: Notification) => n.kind === "late" || n.kind === "team_late";

/** What happened, as a sentence (without the actor, who comes first in bold). */
export function notificationSentence(n: Notification, me: number): string {
  const whose = n.update.gitlabUserId === me ? "your update" : `${n.update.name}'s update`;
  switch (n.kind) {
    case "reply":
      return "replied to your update";
    case "help":
      return "offered to help with your update";
    case "reaction":
      return `reacted ${n.text} to ${n.onReply ? `your reply on ${whose}` : "your update"}`;
    case "thread_reply":
      return `replied on ${whose}`;
    case "mention":
      return n.inReply ? `mentioned you in a reply on ${whose}` : `mentioned you in ${whose}`;
    // From OpenRituals itself, at the team's deadline (#183).
    case "late":
      return `your standup isn't posted yet (${n.text.toLowerCase()})`;
    case "team_late":
      return `not posted yet: ${n.text}`;
  }
}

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
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const v = await fetchParsed("/api/v1/notifications?limit=50", (x) =>
        NotificationsSchema.parse(x),
      );
      setList(v.notifications);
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
          in, and @mentions of you, in all your teams.
        </p>
      </div>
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
                <strong>{n.actor.name}</strong>
                {fromOpenRituals(n) ? ": " : " "}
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
    </section>
  );
}
