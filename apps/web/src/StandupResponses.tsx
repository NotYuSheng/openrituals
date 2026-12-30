import type {
  Standup,
  StandupConversation,
  StandupFeed,
  StandupResponse,
} from "@openrituals/shared";
import { asksForHelp } from "@openrituals/shared";
import { useEffect, useId, useRef, useState } from "react";
import { send } from "./api.js";
import { Markdown } from "./Markdown.js";
import { Reactions, reactionGroups } from "./StandupReactions.js";
import type { refContext } from "./StandupRefs.js";
import { UpdateLink } from "./StandupUpdate.js";

/** What responses need to know: who's who, who you are, and the responses. */
export type ResponsesSource = {
  me: { gitlabUserId: number };
  people: readonly { gitlabUserId: number; name: string }[];
  responses: readonly StandupResponse[];
  conversation: StandupConversation;
};

/** How long an update stays on screen before it counts as seen (#171). */
export const SEEN_AFTER_MS = 2000;

/**
 * Whether to record a read receipt for you on this update (#171): only in automatic mode, on
 * someone else's update, and once.
 */
export function shouldRecordSeen(
  feed: ResponsesSource,
  entry: Pick<Standup, "gitlabUserId" | "date" | "notWorking">,
): boolean {
  const me = feed.me.gitlabUserId;
  return (
    feed.conversation.readReceipts === "auto" &&
    // Accounts the team lists as not people (#132) aren't shown, so they don't record.
    feed.people.some((p) => p.gitlabUserId === me) &&
    !entry.notWorking &&
    entry.gitlabUserId !== me &&
    !feed.responses.some(
      (r) =>
        r.kind === "seen" &&
        r.author === me &&
        r.owner === entry.gitlabUserId &&
        r.date === entry.date,
    )
  );
}

/**
 * Whether the Mark as seen / unseen button shows (#171, #193): always in manual mode; in
 * automatic mode, to take yours back, to mark it again after that, or where this browser can't
 * tell what's on screen.
 */
export function seenToggleShown(s: {
  receipts: StandupConversation["readReceipts"];
  seen: boolean;
  undone: boolean;
  onPage: boolean;
  canWatch: boolean;
}): boolean {
  if (s.receipts === "manual") return true;
  if (s.receipts !== "auto") return false;
  return s.seen || s.undone || (!s.onPage && !s.canWatch);
}

/** Whether this browser can tell when an update is on screen (else: the Seen button). */
export const canWatchViews = () => typeof IntersectionObserver !== "undefined";

/**
 * Records that you saw an update (#171): once it has been on screen for a moment while the tab
 * is visible, or, when `now` (its own page), once the page is visible. It watches the whole
 * update (the nearest article). A failure is quiet: it's tried again next time it's seen.
 */
function useReadReceipt(
  target: React.RefObject<HTMLElement | null>,
  record: boolean,
  now: boolean,
  send: () => Promise<boolean>,
) {
  const sending = useRef(false);
  const latest = useRef(send);
  latest.current = send;
  useEffect(() => {
    if (!record) return;
    let onScreen = now;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      if (sending.current) return;
      sending.current = true;
      void latest.current().finally(() => {
        sending.current = false;
      });
    };
    // Counting only while it's on screen and the tab is in front.
    const arm = () => {
      clearTimeout(timer);
      timer = undefined;
      if (!onScreen || document.visibilityState !== "visible") return;
      if (now) go();
      else timer = setTimeout(go, SEEN_AFTER_MS);
    };
    document.addEventListener("visibilitychange", arm);
    let watch: IntersectionObserver | undefined;
    const el = target.current?.closest("article") ?? target.current;
    if (!now && el && canWatchViews()) {
      watch = new IntersectionObserver(
        (entries) => {
          const e = entries.at(-1);
          // Half of it, or half the screen when it's taller than that.
          const screen = e?.rootBounds?.height ?? window.innerHeight;
          onScreen = Boolean(
            e?.isIntersecting &&
              (e.intersectionRatio >= 0.5 || e.intersectionRect.height >= screen / 2),
          );
          arm();
        },
        { threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
      );
      watch.observe(el);
    }
    arm();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", arm);
      watch?.disconnect();
    };
  }, [record, now, target]);
}

/** Responses on one person's update for a day (#146). */
export function responsesOn(feed: ResponsesSource, owner: number, date: string): StandupResponse[] {
  return feed.responses.filter((r) => r.owner === owner && r.date === date);
}

/** Amber and red updates, and ones naming a blocker (#564), for a day that nobody has offered to help with yet. */
export function unhelpedAsks(feed: StandupFeed, date: string): Standup[] {
  return feed.entries.filter(
    (e) =>
      e.date === date &&
      // Amber, red or a blocker (#564).
      asksForHelp(e) &&
      !feed.responses.some(
        (r) => r.owner === e.gitlabUserId && r.date === date && r.kind === "help",
      ),
  );
}

/**
 * Replies and offers of help others left on your updates in the last two days of the
 * record (#146), newest first: what Today tells you about.
 */
export function responsesForMe(feed: StandupFeed, today: string): StandupResponse[] {
  const days = feed.days.filter((d) => d <= today);
  const since = days[Math.max(0, days.length - 2)] ?? today;
  const me = feed.me.gitlabUserId;
  return feed.responses
    .filter(
      (r) =>
        r.owner === me &&
        r.author !== me &&
        (r.kind === "reply" || r.kind === "help") &&
        r.date >= since,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** On Today: someone replied to your update, or will help. */
export function ResponsesForYou({
  feed,
  responses,
  ctx,
}: {
  feed: StandupFeed;
  responses: StandupResponse[];
  ctx: ReturnType<typeof refContext>;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <h3 id={`${id}-h`} className="font-bold">
        On your update
      </h3>
      <ul className="flex max-w-[75ch] flex-col gap-1.5">
        {responses.map((r) => (
          <li key={r.id} className="text-ink-2">
            <strong>{nameOf(feed, r.author)}</strong>
            {r.kind === "help" ? (
              " will help."
            ) : (
              <>
                {" replied:"}
                <Markdown text={r.text} ctx={ctx} />
              </>
            )}{" "}
            <UpdateLink
              group={feed.group.path}
              username={
                feed.people.find((p) => p.gitlabUserId === feed.me.gitlabUserId)?.username ?? ""
              }
              date={r.date}
              className="inline-flex min-h-11 items-center text-primary underline"
            >
              Open your update
            </UpdateLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

export const DELETE_REPLY_QUESTION = "Delete your reply? This can't be undone.";

/**
 * Deletes a reply only once its author confirms, like other deletes in the app (#169): a reply
 * can't be brought back. False when they cancel.
 */
export async function deleteReply(
  confirm: (question: string) => boolean,
  remove: () => Promise<unknown>,
): Promise<boolean> {
  if (!confirm(DELETE_REPLY_QUESTION)) return false;
  await remove();
  return true;
}

/** What deleting an update takes with it, and what it can't reach (#203). */
export const DELETE_STANDUP_QUESTION =
  "Delete your update for this day? Its replies, help, reactions and read receipts go too, and it can't be undone. Chat posts and ticket comments already sent stay where they are.";

/** For an update written ahead (#214): nobody has seen it, and nothing has been sent. */
export const DELETE_AHEAD_QUESTION =
  "Delete the update you wrote ahead? Nobody has seen it yet, and nothing has been sent.";

/** Deletes your update for a day once you confirm (#203). False when you cancel. */
export async function deleteStandup(
  confirm: (question: string) => boolean,
  group: string,
  date: string,
  /** What you wrote ahead (#214), not the posted update. */
  ahead = false,
): Promise<boolean> {
  if (!confirm(ahead ? DELETE_AHEAD_QUESTION : DELETE_STANDUP_QUESTION)) return false;
  await send(
    "DELETE",
    `/api/v1/standups/mine?${new URLSearchParams({ group, date, ...(ahead && { ahead: "true" }) })}`,
  );
  return true;
}

const nameOf = (feed: ResponsesSource, id: number) =>
  feed.people.find((p) => p.gitlabUserId === id)?.name ?? "Someone";

/**
 * One update's conversation, for Team today's card and the update's own page (#178): its
 * responses sorted by kind, read receipts, and the actions (respond, take back, react).
 */
export function useConversation({
  feed,
  group,
  entry,
  onChanged,
  onPage,
  root,
}: {
  feed: ResponsesSource;
  group: string;
  entry: Standup;
  onChanged: () => void;
  /** On the update's own page: opening it is seeing it. */
  onPage: boolean;
  /** What's watched for being on screen (its nearest article). */
  root: React.RefObject<HTMLElement | null>;
}) {
  const me = feed.me.gitlabUserId;
  const mine = entry.gitlabUserId === me;
  const all = responsesOn(feed, entry.gitlabUserId, entry.date);
  const helping = all.filter((r) => r.kind === "help");
  // A receipt sent from here shows at once, without reloading the feed.
  const [ownSeen, setOwnSeen] = useState<StandupResponse | null>(null);
  // Once you take your receipt back, it isn't sent again for this update.
  const [undone, setUndone] = useState(false);
  // Your receipt as just taken back, hidden at once (before the feed reloads, #193).
  const [removed, setRemoved] = useState<string | null>(null);
  const stored = all.filter((r) => r.kind === "seen" && r.id !== removed);
  const seen = ownSeen && !stored.some((r) => r.author === me) ? [...stored, ownSeen] : stored;
  const replies = all.filter((r) => r.kind === "reply");
  const myHelp = helping.find((r) => r.author === me);
  const mySeen = seen.find((r) => r.author === me);
  const asking = asksForHelp(entry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = `group=${encodeURIComponent(group)}`;
  const receipts = feed.conversation.readReceipts;
  // On its own page, opening it is seeing it; in Team today, being on screen a moment (#171).
  const autoSeen = shouldRecordSeen(feed, entry) && !ownSeen && !undone;
  useReadReceipt(root, autoSeen, onPage, async () => {
    try {
      setOwnSeen(
        (await send("POST", `/api/v1/standups/responses?${q}`, {
          owner: entry.gitlabUserId,
          date: entry.date,
          kind: "seen",
          text: "",
        })) as StandupResponse,
      );
      return true;
    } catch {
      // Quiet: a receipt isn't worth an error; it's sent again when next seen.
      return false;
    }
  });
  // The Seen toggle: always in manual mode; in automatic mode, to take yours back, or where
  // this browser can't tell what's on screen.
  const seenToggle = seenToggleShown({
    receipts,
    seen: Boolean(mySeen),
    undone,
    onPage,
    canWatch: canWatchViews(),
  });

  /** Whether it worked: a failed send keeps what was typed. */
  const act = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onChanged();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = (
    kind: StandupResponse["kind"],
    body = "",
    on: string | null = null,
    /** For a reply: the comment it answers (#206). */
    replyTo: string | null = null,
    /** For a reply: offer help too, in one request (#569). */
    alsoHelp = false,
  ) =>
    act(() =>
      send("POST", `/api/v1/standups/responses?${q}`, {
        owner: entry.gitlabUserId,
        date: entry.date,
        kind,
        text: body,
        on,
        replyTo,
        ...(alsoHelp && { alsoHelp: true }),
      }),
    );
  const reactionsOn = (on: string | null, what: string, inline = false) => (
    <Reactions
      groups={reactionGroups(all, on, me)}
      choices={feed.conversation.reactions}
      // Accounts the team lists as not people (#132) can't react: they only see who did.
      readOnly={!canReact}
      nameOf={(a) => nameOf(feed, a)}
      what={what}
      busy={busy}
      onAdd={(emoji) => void add("reaction", emoji, on)}
      onRemove={(x) => void remove(x)}
      inline={inline}
    />
  );
  const owner = mine ? "your" : `${nameOf(feed, entry.gitlabUserId)}'s`;
  const canReact = feed.people.some((p) => p.gitlabUserId === me);
  const what = (r: StandupResponse) =>
    `${r.author === me ? "your" : `${nameOf(feed, r.author)}'s`} reply`;
  const remove = (r: StandupResponse) =>
    act(() => send("DELETE", `/api/v1/standups/responses/${r.id}?${q}`));

  // Each way, the button follows what the server said, at once (#193); a failure changes nothing.
  const toggleSeen = () => {
    if (busy) return;
    if (!mySeen) {
      void act(async () => {
        const r = (await send("POST", `/api/v1/standups/responses?${q}`, {
          owner: entry.gitlabUserId,
          date: entry.date,
          kind: "seen",
          text: "",
        })) as StandupResponse;
        setOwnSeen(r);
        setRemoved(null);
      });
      return;
    }
    const target = mySeen;
    void act(() => send("DELETE", `/api/v1/standups/responses/${target.id}?${q}`)).then((ok) => {
      if (!ok) return;
      setUndone(true);
      setOwnSeen(null);
      setRemoved(target.id);
    });
  };
  return {
    me,
    mine,
    all,
    helping,
    seen,
    replies,
    myHelp,
    mySeen,
    asking,
    busy,
    error,
    act,
    add,
    remove,
    receipts,
    seenToggle,
    toggleSeen,
    reactionsOn,
    owner,
    what,
    q,
  };
}
