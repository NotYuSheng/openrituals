import type { TeamConversation, TeamMessage } from "@openrituals/shared";

/** How the team conversation is laid out in its panel (#538). */

/** A page of threads asked for at a time. */
export const THREADS_A_PAGE = 20;

/** Answers a long thread shows before "Show earlier answers". */
const ANSWERS_SHOWN = 3;

/** A thread's answers: the earlier ones folded away, unless only one would be. */
export function foldAnswers<T>(answers: readonly T[]): { folded: T[]; shown: T[] } {
  if (answers.length <= ANSWERS_SHOWN + 1) return { folded: [], shown: [...answers] };
  return { folded: answers.slice(0, -ANSWERS_SHOWN), shown: answers.slice(-ANSWERS_SHOWN) };
}

/** What's loaded with an older page put before it. */
export function withOlder(now: TeamConversation, older: TeamConversation): TeamConversation {
  const have = new Set(now.messages.map((m) => m.id));
  const known = new Set(now.people.map((p) => p.gitlabUserId));
  return {
    ...now,
    messages: [...older.messages.filter((m) => !have.has(m.id)), ...now.messages],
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
