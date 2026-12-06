import {
  fromOpenRituals,
  type Notification,
  notificationSentence,
  notificationUrl,
} from "@openrituals/shared";
import type { MemberCheck, PushSender } from "./push.js";
import type { AddedNotification, AvailabilityStore, NewNotification } from "./store.js";

/** An added notification as the API shows it. */
const asNotification = (n: AddedNotification): Notification => ({
  id: n.id,
  kind: n.kind,
  group: n.groupPath,
  actor: { ...n.actor, avatarUrl: n.actor.avatarUrl ?? null },
  update: { ...n.owner, date: n.date },
  message: n.messageId ?? null,
  onReply: n.onReply,
  inReply: n.responseId !== null,
  text: n.text,
  createdAt: n.createdAt,
  read: false,
});

/**
 * What a pushed notification says (#173): who as the title, what as the body (worded for the
 * person it's for, as the Notifications page does), and where it leads.
 */
export function pushMessage(
  n: Notification,
  recipient: number,
): { title: string; body: string; url: string; tag: string } {
  const sentence = notificationSentence(n, recipient);
  return {
    title: fromOpenRituals(n) ? "OpenRituals" : n.actor.name,
    body: sentence.charAt(0).toUpperCase() + sentence.slice(1),
    url: notificationUrl(n),
    tag: `notification-${n.id}`,
  };
}

/**
 * Adds notifications and pushes the new ones (#173) to each recipient's browsers that take
 * them for that team. A push failure never loses a notification: it's in the list either way.
 */
export async function deliver(
  store: AvailabilityStore,
  push: PushSender | null | undefined,
  list: readonly NewNotification[],
  member?: MemberCheck,
): Promise<AddedNotification[]> {
  const added = await store.addNotifications(list);
  // Pushed in the background, all at once: a slow push service never holds up the post,
  // reply or reaction that made the notification.
  if (push && added.length) void pushAll(store, push, added, member);
  return added;
}

/** Pushes added notifications to their recipients' browsers; never throws. */
export async function pushAll(
  store: AvailabilityStore,
  push: PushSender,
  added: readonly AddedNotification[],
  /** A browser whose owner signed out everywhere or left the team is unsubscribed instead. */
  member?: MemberCheck,
): Promise<void> {
  await Promise.allSettled(
    added.map(async (n) => {
      try {
        const subs = await store.activityPush(n.recipient, n.groupId);
        const message = pushMessage(asNotification(n), n.recipient);
        await Promise.allSettled(
          subs.map(async (sub) => {
            if (member && (await member(sub)) === "gone") {
              await store.deletePush(sub.gitlabUserId, sub.groupId, sub.endpoint);
              return;
            }
            const result = await push.send(sub, message);
            if (result === "gone") await store.dropEndpoint(sub.endpoint);
          }),
        );
      } catch (err) {
        console.warn("Pushing a notification failed:", String(err));
      }
    }),
  );
}
