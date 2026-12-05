import type {
  Standup,
  StandupConversation,
  StandupFeed,
  StandupResponse,
} from "@openrituals/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { send } from "./api.js";
import { Markdown, WritePreview } from "./Markdown.js";
import { Reactions, reactionGroups } from "./StandupReactions.js";
import { type PersonChoice, type RefChoice, RefTextarea, type refContext } from "./StandupRefs.js";
import { UpdateLink } from "./StandupUpdate.js";
import { newnessOf, REPLIES_SHOWN } from "./standupLayout.js";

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

/** Amber and red updates for a day that nobody has offered to help with yet. */
export function unhelpedAsks(feed: StandupFeed, date: string): Standup[] {
  return feed.entries.filter(
    (e) =>
      e.date === date &&
      (e.rag === "amber" || e.rag === "red") &&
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
      <ul className="flex flex-col gap-1.5">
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

/** "New" or "Edited" since you last opened the update (#182). */
export function NewBadge({ kind }: { kind: "new" | "edited" }) {
  return (
    <span className="mr-1.5 rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold text-primary-foreground">
      {kind === "new" ? "New" : "Edited"}
    </span>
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
  const stored = all.filter((r) => r.kind === "seen");
  const seen = ownSeen && !stored.some((r) => r.author === me) ? [...stored, ownSeen] : stored;
  const replies = all.filter((r) => r.kind === "reply");
  const myHelp = helping.find((r) => r.author === me);
  const mySeen = seen.find((r) => r.author === me);
  const asking = entry.rag === "amber" || entry.rag === "red";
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
  const seenToggle =
    receipts === "manual" ||
    (receipts === "auto" && (Boolean(mySeen) || (!onPage && !canWatchViews())));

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
  const add = (kind: StandupResponse["kind"], body = "", on: string | null = null) =>
    act(() =>
      send("POST", `/api/v1/standups/responses?${q}`, {
        owner: entry.gitlabUserId,
        date: entry.date,
        kind,
        text: body,
        on,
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

  const toggleSeen = () => {
    if (!mySeen) return void add("seen");
    setUndone(true);
    setOwnSeen(null);
    void remove(mySeen);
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

/**
 * Under a teammate's update in Team today: who's helping, replies, and (for others' updates)
 * Reply, I'll help (amber/red) and Seen. Your own update shows its replies and helpers.
 */
export function StandupResponses({
  feed,
  group,
  entry,
  ctx,
  onChanged,
  ownerUsername,
  viewedAt = null,
  choices = [],
  people = [],
}: {
  /** What # and ! and @ suggest in the reply box (#186). */
  choices?: readonly RefChoice[];
  people?: readonly PersonChoice[];
  feed: ResponsesSource;
  group: string;
  entry: Standup;
  ctx: ReturnType<typeof refContext>;
  onChanged: () => void;
  /** For the link to the update's page, where every reply is (#182). */
  ownerUsername: string;
  /** When you last opened the update's page: what's since is marked new (#182). */
  viewedAt?: string | null;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const {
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
    add,
    remove,
    receipts,
    seenToggle,
    toggleSeen,
    reactionsOn,
    owner,
    what,
  } = useConversation({ feed, group, entry, onChanged, onPage: false, root });
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  // Replies past the latest few that are new or edited to you (#182).
  const hiddenNew = replies
    .slice(0, Math.max(0, replies.length - REPLIES_SHOWN))
    .filter((r) => newnessOf(r, viewedAt, r.author === me)).length;

  return (
    <div ref={root} className="flex flex-col gap-2 border-t border-muted pt-2 text-sm">
      {reactionsOn(null, `${owner} update`)}
      {/* Also after it turned green, so offers stay visible (and can be taken back). */}
      {(asking || helping.length > 0) && (
        <p className={helping.length ? "text-ok-ink" : "text-amber-ink"}>
          {helping.length
            ? `Helping: ${helping.map((r) => nameOf(feed, r.author)).join(", ")}`
            : "Nobody has offered to help yet."}
        </p>
      )}
      {replies.length > 0 && (
        <ul aria-label="Replies" className="flex flex-col gap-1.5">
          {/* The latest few; every reply is on the update's page (#182). */}
          {replies.length > REPLIES_SHOWN && (
            <li>
              <UpdateLink
                group={group}
                username={ownerUsername}
                date={entry.date}
                className="inline-flex min-h-11 items-center text-primary underline"
              >
                {replies.length - REPLIES_SHOWN} earlier{" "}
                {replies.length - REPLIES_SHOWN === 1 ? "reply" : "replies"}
                {/* New ones among them still say so (#182). */}
                {hiddenNew > 0 && `, ${hiddenNew} new`}
                <span className="sr-only"> on {owner} update</span>
              </UpdateLink>
            </li>
          )}
          {replies.slice(-REPLIES_SHOWN).map((r) => {
            const fresh = newnessOf(r, viewedAt, r.author === me);
            return (
              <li
                key={r.id}
                className={cn(
                  "flex flex-col gap-0.5",
                  // New to you until you open the update (#182): a mark and a word, not colour alone.
                  fresh && "-mx-2 rounded-md border-l-4 border-primary bg-accent/40 px-2 py-1",
                )}
              >
                <p className="text-ink-2">
                  {fresh && <NewBadge kind={fresh} />}
                  <strong>{nameOf(feed, r.author)}:</strong>
                  {r.author === me && (
                    <Button
                      variant="link"
                      size="sm"
                      className="ml-1 h-auto min-h-11 px-1 align-baseline"
                      disabled={busy}
                      onClick={() => void deleteReply(window.confirm.bind(window), () => remove(r))}
                    >
                      Delete<span className="sr-only"> your reply</span>
                    </Button>
                  )}
                  {/* No reactions yet: the add button ends the line instead of a row (#172). */}
                  {!reactionGroups(all, r.id, me).length && (
                    <> {reactionsOn(r.id, what(r), true)}</>
                  )}
                </p>
                {/* Markdown (#179), under the name and its actions. */}
                <Markdown text={r.text} ctx={ctx} className="text-ink-2" />
                {reactionGroups(all, r.id, me).length > 0 && reactionsOn(r.id, what(r))}
              </li>
            );
          })}
        </ul>
      )}
      {receipts !== "off" && seen.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Seen by {seen.map((r) => nameOf(feed, r.author)).join(", ")}
        </p>
      )}
      {replying ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void add("reply", text).then((ok) => {
              if (!ok) return;
              setText("");
              setReplying(false);
            });
          }}
        >
          <Label htmlFor={`${id}-reply`}>Reply to {nameOf(feed, entry.gitlabUserId)}</Label>
          <WritePreview
            value={text}
            ctx={ctx}
            label={`Reply to ${nameOf(feed, entry.gitlabUserId)}`}
          >
            <RefTextarea
              id={`${id}-reply`}
              value={text}
              maxLength={1000}
              compact
              onChange={setText}
              choices={choices}
              people={people}
              groupPath={group}
            />
          </WritePreview>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" className="min-h-11" disabled={busy || !text.trim()}>
              Send reply
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              onClick={() => setReplying(false)}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11"
            onClick={() => setReplying(true)}
          >
            Reply<span className="sr-only"> to {nameOf(feed, entry.gitlabUserId)}</span>
          </Button>
          {!mine && (asking || myHelp) && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11"
              aria-pressed={Boolean(myHelp)}
              disabled={busy}
              onClick={() => void (myHelp ? remove(myHelp) : add("help"))}
            >
              {myHelp ? "Helping (undo)" : "I'll help"}
            </Button>
          )}
          {!mine && seenToggle && (
            <Button
              variant="outline"
              size="sm"
              className="min-h-11"
              aria-pressed={Boolean(mySeen)}
              disabled={busy}
              onClick={toggleSeen}
            >
              {mySeen ? (receipts === "auto" ? "Seen ✓ (undo)" : "Seen ✓") : "Seen"}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
    </div>
  );
}
