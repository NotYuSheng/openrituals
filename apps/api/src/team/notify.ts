import {
  fromOpenRituals,
  type Notification,
  notificationSentence,
  notificationUrl,
} from "@openrituals/shared";
import type { PushSender } from "./push.js";
import type { AddedNotification, AvailabilityStore, NewNotification } from "./store.js";

/** An added notification as the API shows it. */
const asNotification = (n: AddedNotification): Notification => ({
  id: n.id,
  kind: n.kind,
  group: n.groupPath,
  actor: n.actor,
  update: { ...n.owner, date: n.date },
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
): Promise<AddedNotification[]> {
  const added = await store.addNotifications(list);
  if (!push) return added;
  for (const n of added) {
    try {
      const subs = await store.activityPush(n.recipient, n.groupId);
      const message = pushMessage(asNotification(n), n.recipient);
      for (const sub of subs) {
        const result = await push.send(sub, message).catch(() => "failed" as const);
        if (result === "gone") await store.dropEndpoint(sub.endpoint).catch(() => undefined);
      }
    } catch (err) {
      console.warn("Pushing a notification failed:", String(err));
    }
  }
  return added;
}
