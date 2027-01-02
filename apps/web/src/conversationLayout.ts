import type { TeamConversation, TeamMessage } from "@openrituals/shared";

/** How the team conversation is laid out in its panel (#538). */

/** A page of messages asked for at a time (#623: answers count on their own). */
export const MESSAGES_A_PAGE = 50;

/**
 * What a message quotes (#623): the one it answers, as Telegram shows it; "gone" when that was
 * deleted; null when it answers none.
 */
export function quoteOf(
  m: Pick<TeamMessage, "quotes" | "replyTo">,
  data: Pick<TeamConversation, "messages" | "quoted">,
): TeamMessage | "gone" | null {
  if (!m.quotes) return m.replyTo ? "gone" : null;
  const is = (x: TeamMessage) => x.id === m.quotes;
  return data.messages.find(is) ?? data.quoted.find(is) ?? "gone";
}

/** What's loaded with an older page put before it. */
export function withOlder(now: TeamConversation, older: TeamConversation): TeamConversation {
  const have = new Set(now.messages.map((m) => m.id));
  const known = new Set(now.people.map((p) => p.gitlabUserId));
  return {
    ...now,
    messages: [...older.messages.filter((m) => !have.has(m.id)), ...now.messages],
    quoted: [...now.quoted, ...older.quoted.filter((m) => !now.quoted.some((q) => q.id === m.id))],
    people: [...now.people, ...older.people.filter((p) => !known.has(p.gitlabUserId))],
    start: older.start ?? now.start,
    hasOlder: older.hasOlder,
  };
}

/** When the last message was written, answers included; null with none. */
export const newestOf = (messages: readonly TeamMessage[]): string | null =>
  messages.reduce<string | null>(
    (last, m) => (last === null || m.createdAt > last ? m.createdAt : last),
    null,
  );

/** Others' messages written since, oldest first. */
export const othersSince = (messages: readonly TeamMessage[], since: string | null, me: number) =>
  since === null
    ? []
    : messages
        .filter((m) => m.author !== me && m.createdAt > since)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/** Messages in a row count as one run up to this far apart. */
const RUN_MS = 5 * 60_000;

/**
 * Whether a message carries on the one before it (#614): the same person, within five minutes,
 * the same day, so the name and picture aren't said again.
 */
export function carriesOn(
  before: Pick<TeamMessage, "author" | "createdAt"> | undefined,
  m: Pick<TeamMessage, "author" | "createdAt">,
): boolean {
  if (!before || before.author !== m.author) return false;
  const [a, b] = [new Date(before.createdAt), new Date(m.createdAt)];
  const gap = b.getTime() - a.getTime();
  return gap >= 0 && gap <= RUN_MS && a.toDateString() === b.toDateString();
}
