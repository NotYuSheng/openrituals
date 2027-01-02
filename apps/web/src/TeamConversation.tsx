import {
  reminderExcerpt,
  reminderFor,
  TEAM_MESSAGE_MAX,
  type TeamConversation,
  TeamConversationSchema,
  type TeamMessage,
} from "@openrituals/shared";
import {
  ArrowDown,
  BellRing,
  Ellipsis,
  type LucideIcon,
  Pencil,
  Pin,
  PinOff,
  Reply,
  Trash2,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { CharsLeft } from "@/components/ui/char-limit";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { RefineText } from "./Assist.js";
import { useAttach, withLine } from "./Attach.js";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import {
  carriesOn,
  MESSAGES_A_PAGE,
  newestOf,
  othersSince,
  quoteOf,
  withOlder,
} from "./conversationLayout.js";
import { IconAction } from "./IconAction.js";
import { Markdown } from "./Markdown.js";
import { PinnedStrip } from "./Pinned.js";
import { RemindMe, reminderWhen, useReminders } from "./Remind.js";
import { type ReactionGroup, Reactions } from "./StandupReactions.js";
import { type PersonChoice, type RefChoice, RefTextarea, refContext } from "./StandupRefs.js";
import { Edited } from "./StandupThread.js";
import { useCatchUp } from "./sync.js";
import { useMessageScroll } from "./useMessageScroll.js";

type RefTeam = Parameters<typeof refContext>[0] & {
  peopleChoices: readonly PersonChoice[];
  myChoices: readonly RefChoice[];
};

/** "Mon 23 Nov, 09:41" in your time. */
const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** "09:41" in your time. */
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** "Mon 23 Nov" in your time. */
const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** Up to when you've read a sprint's conversation, on this device (#538). */
export const readKey = (group: string, me: number, sprint: string | null) =>
  `openrituals:conversation-read:${group}:${me}:${sprint ?? ""}`;
export const readUpTo = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/**
 * A half-written message to the team, per team and person, kept while the app is open (#557):
 * one copy, shared by the page and the pop-up, so closing one or leaving the page doesn't lose it
 * and a message sent from one is gone from the other.
 */
const unsent = new Map<string, string>();
const unsentListeners = new Set<() => void>();
const setUnsent = (key: string, value: string) => {
  if (value) unsent.set(key, value);
  else unsent.delete(key);
  for (const l of unsentListeners) l();
};
const onUnsent = (l: () => void) => {
  unsentListeners.add(l);
  return () => {
    unsentListeners.delete(l);
  };
};

/** What's being answered (#623), kept beside the unsent message: who wrote it and how it starts. */
interface Replying {
  id: string;
  name: string;
  text: string;
}

/** The message a link is to (?message=), when it's a whole ID: a cut-off one is no message. */
const linkedMessage = () => {
  const id = new URLSearchParams(window.location.search).get("message");
  return id && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? id.toLowerCase() : null;
};

/**
 * The team conversation (#323): messages to the whole team, outside anyone's standup, for the
 * sprint. Answers sit under the message they answer; @mentions are told.
 */
export function TeamConversationPanel({
  group,
  milestone,
  current = milestone,
  title = null,
  onShown,
  me,
  lead,
  refTeam,
  page,
  active = true,
  note = null,
  tall = false,
  picker,
}: {
  group: string;
  /**
   * On its own page or in the pop-up (#557): it fills the height its parent gives it (a flex
   * column of fixed height), the messages taking what's left (#561).
   */
  tall?: boolean;
  /** Which sprint to show, at the top of the card beside the pins (#616). */
  picker?: ReactNode;
  /** Said under the heading, e.g. that a later day is in another sprint (#531 review). */
  note?: string | null;
  /** The page it's on (Today or Standup, #495): a link's ?message= is read on each change. */
  page?: string;
  /** Whether its page is shown: only then does it catch up with others' messages (#495). */
  active?: boolean;
  /** The sprint whose conversation is shown: the day's (#484). */
  milestone: string | null;
  /** The current sprint: new messages go there only (#484). */
  current?: string | null;
  /** The shown sprint's name, when it isn't the current one. */
  title?: string | null;
  /** It went to another sprint by itself (a linked or pinned message, one just posted): the picker follows. */
  onShown?: (sprint: string | null) => void;
  me: number;
  lead: boolean;
  refTeam: RefTeam;
}) {
  const id = useId();
  const [data, setData] = useState<TeamConversation | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The sprint shown: this one, or the linked message's.
  const [shown, setShown] = useState<string | null>(milestone);
  // What's answered, per sprint (#624 review), kept with the unsent text so the page and the
  // pop-up agree. An answer's text is its own (#627): switching sprint carries a message to
  // everyone along, never a half-written answer.
  const plainKey = `${group}:${me}`;
  const replyKey = `${plainKey}:${shown}:reply`;
  const answerKey = `${replyKey}:text`;
  const replyNow = () => unsent.get(replyKey) ?? "";
  const replyKept = useSyncExternalStore(onUnsent, replyNow, replyNow);
  const replying = useMemo(
    () => (replyKept ? (JSON.parse(replyKept) as Replying) : null),
    [replyKept],
  );
  const unsentNow = () => unsent.get(unsent.get(replyKey) ? answerKey : plainKey) ?? "";
  const draft = useSyncExternalStore(onUnsent, unsentNow, unsentNow);
  // Written to the shared copy at once, not in a state updater: an upload finishing after the
  // pop-up closed still lands in it (#558 review).
  const setDraft = useCallback(
    (next: string | ((was: string) => string)) => {
      const key = unsent.get(replyKey) ? answerKey : plainKey;
      setUnsent(key, typeof next === "function" ? next(unsent.get(key) ?? "") : next);
    },
    [replyKey, answerKey, plainKey],
  );
  /**
   * Answers a message, or none: what's in the box stays in it. Not over other text kept there, and
   * a message to everyone isn't taken for an answer in an earlier sprint (#628 review).
   */
  const setReplying = useCallback(
    (r: Replying | null) => {
      if (Boolean(unsent.get(replyKey)) !== Boolean(r)) {
        const [from, to] = r ? [plainKey, answerKey] : [answerKey, plainKey];
        const text = unsent.get(from);
        if (text && !unsent.get(to) && (!r || shown === current)) {
          setUnsent(from, "");
          setUnsent(to, text);
        }
      }
      setUnsent(replyKey, r ? JSON.stringify(r) : "");
    },
    [replyKey, answerKey, plainKey, shown, current],
  );
  const form = useRef<HTMLFormElement>(null);
  const writeNow = () =>
    requestAnimationFrame(() =>
      form.current?.querySelector("textarea")?.focus({ preventScroll: true }),
    );
  // Files on a new message (#506).
  const attachNew = useAttach({
    group,
    text: draft,
    onAttached: (md) => setDraft((t) => withLine(t, md)),
    quietLimits: tall,
    ...(tall && { label: "Attach" }),
  });
  const [busy, setBusy] = useState(false);
  // A pinned message gone to (#520): scrolled to, focused and marked for a moment, once shown.
  const [pinBusy, setPinBusy] = useState(false);
  const [goal, setGoal] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  // From a notification's link (?message=): shown and marked, in whichever sprint it's in.
  const [target, setTarget] = useState(linkedMessage);
  // The messages scroll in a box of their own (#538), opened at the newest.
  const box = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { atEnd, onScroll, toEnd, restart, reveal } = useMessageScroll(box, list, data);
  // Where what's loaded starts, and the message to reach back to, for the next read.
  const start = useRef<string | null>(null);
  const reach = useRef(target);
  const [olderBusy, setOlderBusy] = useState(false);
  const olderAsked = useRef(0);
  const olderButton = useRef<HTMLButtonElement>(null);
  // The sprint shown now: a reply for one shown before is dropped (#484 review).
  const shownNow = useRef(shown);
  shownNow.current = shown;
  const tellShown = useRef(onShown);
  tellShown.current = onShown;
  // Others' messages since you were last at the end, and since your last visit.
  const [seen, setSeen] = useState<string | null>(null);
  const [leftOff, setLeftOff] = useState<string | null>(null);
  /** Another sprint's conversation: from its newest, nothing of this one's kept. */
  const show = useCallback(
    (sprint: string | null) => {
      // Already shown, from a link (#542 review): nothing would read it again.
      if (sprint === shownNow.current) return;
      start.current = null;
      olderAsked.current += 1;
      setOlderBusy(false);
      restart();
      setData(null);
      setSeen(null);
      setShown(sprint);
    },
    [restart],
  );
  // Another day's sprint (#484): its messages, without remounting, so a draft below is kept.
  const was = useRef(milestone);
  useEffect(() => {
    if (was.current === milestone) return;
    was.current = milestone;
    // The picker following what's shown already (#627): the message gone to is still wanted.
    if (milestone === shownNow.current) return;
    reach.current = null;
    setTarget(null);
    show(milestone);
  }, [milestone, show]);
  const scrolled = useRef(false);
  const asked = useRef(0);
  const load = useCallback(() => {
    // After a write in a sprint since left (#542 review): the one shown has its own read.
    if (shownNow.current !== shown) return;
    asked.current += 1;
    const n = asked.current;
    const from = start.current;
    const message = reach.current;
    const q = new URLSearchParams({
      group,
      by: "message",
      limit: String(MESSAGES_A_PAGE),
      ...(shown && { milestone: shown }),
      ...(from && { from }),
      ...(message && { message }),
    });
    fetchParsed(`/api/v1/team-conversation?${q}`, (v) => TeamConversationSchema.parse(v))
      .then((v) => {
        if (shownNow.current !== shown || n !== asked.current) return;
        // Older ones came while this was read: read again, from there.
        if (start.current !== from) {
          load();
          return;
        }
        reach.current = null;
        setError(null);
        // A linked message from another sprint: that sprint's conversation instead.
        if (message && v.milestone && v.milestone !== shown) {
          show(v.milestone);
          reach.current = message;
          tellShown.current?.(v.milestone);
          return;
        }
        start.current = v.start;
        setData(v);
      })
      .catch((err: Error) => {
        if (n === asked.current) setError(err.message);
      });
  }, [group, shown, show]);
  useEffect(load, [load]);
  // After a write, the sprint shown by then is read again.
  const loadNow = useRef(load);
  loadNow.current = load;
  const loadOlder = async () => {
    const before = start.current;
    if (!before || olderBusy) return;
    olderAsked.current += 1;
    const n = olderAsked.current;
    setOlderBusy(true);
    try {
      const q = new URLSearchParams({
        group,
        by: "message",
        limit: String(MESSAGES_A_PAGE),
        before,
        ...(shown && { milestone: shown }),
      });
      const v = await fetchParsed(`/api/v1/team-conversation?${q}`, (x) =>
        TeamConversationSchema.parse(x),
      );
      // Another sprint's, or a read since reached further back (#542 review): not next to what's shown.
      if (n !== olderAsked.current || start.current !== before) return;
      start.current = v.start ?? before;
      setData((now) => now && withOlder(now, v));
      // The button goes with the last page: the keyboard stays in the messages.
      if (!v.hasOlder && document.activeElement === olderButton.current) {
        box.current?.focus({ preventScroll: true });
      }
      setError(null);
    } catch (err) {
      if (n === olderAsked.current) setError((err as Error).message);
    } finally {
      if (n === olderAsked.current) setOlderBusy(false);
    }
  };
  // On Today and Standup it stays mounted (#495): a notification's link opening the page is
  // read again, so the message is still scrolled to and marked.
  const seenPage = useRef(page);
  useEffect(() => {
    if (seenPage.current === page) return;
    seenPage.current = page;
    const linked = linkedMessage();
    if (!linked) return;
    scrolled.current = false;
    reach.current = linked;
    setTarget(linked);
    load();
  }, [page, load]);
  // Others' new messages (#495): read again when its page is shown and as open pages catch up.
  const activeNow = useRef(active);
  activeNow.current = active;
  useCatchUp(() => {
    if (activeNow.current) load();
  });
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) {
      // Back on the page is another visit: what's new is counted from here (#542 review).
      setSeen(null);
      load();
    }
    wasActive.current = active;
  }, [active, load]);
  // Scrolled to once, and the link's request cleared, so later changes don't jump back.
  useEffect(() => {
    if (!target || !data || scrolled.current) return;
    if (!reveal(target)) return;
    scrolled.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("message");
    window.history.replaceState(window.history.state, "", url);
  }, [target, data, reveal]);

  // What's new to you (#538): all of it counts as seen on opening, then what's below the end.
  const newest = useMemo(() => newestOf(data?.messages ?? []), [data]);
  const key = readKey(group, me, shown);
  useEffect(() => {
    if (!data || seen !== null) return;
    setLeftOff(readUpTo(key));
    setSeen(newest ?? "");
  }, [data, seen, newest, key]);
  useEffect(() => {
    if (seen !== null && atEnd && newest && newest > seen) setSeen(newest);
  }, [atEnd, newest, seen]);
  // Read once its end has been on screen, not just loaded further down the page.
  useEffect(() => {
    const end = box.current;
    if (!end || !atEnd || !newest || seen === null) return;
    const inView = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        try {
          localStorage.setItem(key, newest);
        } catch {
          // Storage full or off: the "New" line just shows again.
        }
      },
      { threshold: 0.6 },
    );
    inView.observe(end);
    return () => inView.disconnect();
  }, [atEnd, newest, seen, key]);
  const fresh = atEnd ? [] : othersSince(data?.messages ?? [], seen, me);

  // Gone to once: loading older ones, or others' arriving, while it's marked doesn't jump back.
  const gone = useRef<string | null>(null);
  useEffect(() => {
    if (!goal) gone.current = null;
    if (!goal || !data || gone.current === goal) return;
    const el = reveal(goal);
    if (!el) return;
    gone.current = goal;
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    setTimeout(() => setGoal((g) => (g === goal ? null : g)), 2500);
  }, [goal, data, reveal]);

  const post = async (text: string, replyTo: string | null) => {
    setBusy(true);
    setStatus("");
    try {
      await send("POST", `/api/v1/team-conversation/messages?group=${encodeURIComponent(group)}`, {
        text,
        milestone: replyTo ? shown : current,
        replyTo,
      });
      const here = shownNow.current === shown;
      // Written while reading an earlier sprint: shown where it went, unless you've since moved
      // on, or are answering or editing there (#628 review).
      if (here && !replyTo && shown !== current) {
        const editing = [
          ...(list.current?.querySelectorAll<HTMLTextAreaElement>("article textarea") ?? []),
        ].some((t) => t.value.trim());
        if (editing || replyNow()) {
          setStatus("Posted in the current sprint's conversation.");
          return true;
        }
        reach.current = null;
        setTarget(null);
        show(current);
        tellShown.current?.(current);
        return true;
      }
      // Your own message is shown, wherever you'd scrolled to.
      if (here) toEnd();
      loadNow.current();
      return true;
    } catch (err) {
      setStatus((err as Error).message);
      // What it answers may have been deleted: shown as it is now.
      if (replyTo) loadNow.current();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const messages = data?.messages ?? [];
  const person = (uid: number) => data?.people.find((p) => p.gitlabUserId === uid);
  const ctx = refContext(refTeam, []);
  // The first message someone else wrote since your last visit: the line goes above it.
  const firstNew = othersSince(messages, leftOff, me)[0];
  // Read here, once, and kept fresh for every message and its menu (#615 review).
  const reminders = useReminders();
  /** To a message, pinned or quoted: in its own sprint, and further back than what's loaded. */
  const goTo = (m: Pick<TeamMessage, "id" | "milestone">) => {
    const elsewhere = m.milestone && m.milestone !== shown;
    if (elsewhere) {
      show(m.milestone);
      onShown?.(m.milestone);
    }
    if (elsewhere || !messages.some((x) => x.id === m.id)) {
      reach.current = m.id;
      // Another sprint is read by being shown.
      if (!elsewhere) load();
    }
    setTarget(null);
    setGoal(m.id);
  };
  const message = (m: TeamMessage, before?: TeamMessage) => (
    <Message
      m={m}
      remindAt={
        reminders?.find((r) => reminderFor(r, group, { kind: "message", id: m.id }))?.dueAt ?? null
      }
      quoted={data && quoteOf(m, data)}
      onGo={goTo}
      carriesOn={carriesOn(before, m)}
      group={group}
      me={me}
      lead={lead}
      marked={m.id === target || m.id === goal}
      author={person(m.author)}
      personOf={person}
      reactions={data?.reactions ?? []}
      canPin={data?.canPin ?? false}
      ctx={ctx}
      refTeam={refTeam}
      onChanged={load}
      onReply={() => {
        setReplying({
          id: m.id,
          name: m.author === me ? "yourself" : (person(m.author)?.name ?? "someone who's left"),
          text: reminderExcerpt(m.text) || "(no text)",
        });
        writeNow();
      }}
    />
  );

  return (
    <section
      aria-labelledby={`${id}-h`}
      className={cn(
        "flex flex-col rounded-xl border border-border bg-card",
        // Fills the height it's given, the messages taking what the box to write leaves (#561).
        tall ? "flex-1 gap-2 p-2 sm:p-3" : "gap-3 p-4",
      )}
    >
      {/* Named for screen readers only: the page and the pop-up say what it is, and the room
          goes to the messages (#561). */}
      <h3 id={`${id}-h`} className="sr-only">
        Team conversation
      </h3>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {error && (
        <p role="alert" className="text-warn-ink">
          Team conversation: {error}
        </p>
      )}
      {(picker || Boolean(data?.pinned.length)) && (
        <div className="flex shrink-0 flex-wrap items-start gap-2">
          {picker}
          {data && (
            <PinnedStrip
              pinned={data.pinned}
              personOf={person}
              canPin={data.canPin}
              busy={pinBusy}
              onGo={goTo}
              onUnpin={async (m) => {
                // Its own busy (#521 review): never "Posting…" on the box below.
                setPinBusy(true);
                setStatus("");
                try {
                  await send(
                    "DELETE",
                    `/api/v1/team-conversation/messages/${m.id}/pin?group=${encodeURIComponent(group)}`,
                  );
                  load();
                } catch (err) {
                  setStatus((err as Error).message);
                } finally {
                  setPinBusy(false);
                }
              }}
            />
          )}
        </div>
      )}
      {shown === milestone && milestone !== current && (
        <p className="text-sm text-muted-foreground">
          {title ?? "An earlier sprint"}'s conversation. You can answer and react here; a new
          message goes to the current sprint's.
        </p>
      )}
      {shown !== milestone && (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          Showing the sprint the linked message was written in.
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              reach.current = null;
              setTarget(null);
              show(milestone);
            }}
          >
            Back to this sprint
          </Button>
        </p>
      )}
      {data && messages.length === 0 && (
        <p className="text-muted-foreground">
          {shown === current ? "Nothing yet this sprint." : "Nothing was written in this sprint."}
        </p>
      )}
      <div
        className={cn(
          "relative",
          tall && "flex flex-1 flex-col",
          messages.length === 0 && "hidden",
        )}
      >
        {/* Focusable, so the keyboard can scroll it. Its place is kept by useMessageScroll. */}
        <section
          ref={box}
          aria-label="Messages"
          data-scroll-panel
          tabIndex={0}
          onScroll={onScroll}
          className={cn(
            "relative overflow-y-auto [overflow-anchor:none] focus-visible:outline-2 focus-visible:outline-ring",
            // Never under 45% of the window (#612): past that the page or pop-up scrolls instead.
            // Sized apart from its messages, so that least height is all it asks for.
            tall
              ? "min-h-[max(12rem,45dvh)] flex-1 rounded-lg bg-muted/50 p-2 [contain:size]"
              : "max-h-[45dvh] rounded-lg border border-border p-3 sm:max-h-[min(36rem,60dvh)]",
          )}
        >
          <div ref={list} className="flex flex-col gap-3 pb-6">
            {data?.hasOlder && (
              <Button
                ref={olderButton}
                type="button"
                variant="outline"
                className="min-h-11 self-center"
                // Not disabled while it reads: that would drop the keyboard's place.
                aria-disabled={olderBusy}
                onClick={() => void loadOlder()}
              >
                {olderBusy ? "Loading…" : "Show older messages"}
              </Button>
            )}
            <ol className="flex flex-col">
              {messages.map((m, i) => {
                const before = messages[i - 1];
                const newDay = !before || dayOf(before.createdAt) !== dayOf(m.createdAt);
                // Not past the "new" line: the name is said again there.
                const runs = Boolean(before) && m.id !== firstNew?.id && carriesOn(before, m);
                return (
                  <li
                    key={m.id}
                    className={cn(
                      "flex flex-col gap-1.5",
                      i > 0 && (runs ? "mt-1 [@media(hover:none)]:mt-2" : "mt-2.5"),
                    )}
                  >
                    {newDay && <Divider>{dayOf(m.createdAt)}</Divider>}
                    {m.id === firstNew?.id && (
                      <Divider strong>New since you were last here</Divider>
                    )}
                    {message(m, runs ? before : undefined)}
                  </li>
                );
              })}
            </ol>
          </div>
        </section>
        <div
          aria-live="polite"
          className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center"
        >
          {!atEnd && (
            <Button
              type="button"
              className="pointer-events-auto min-h-11 rounded-full shadow-md"
              variant={fresh.length ? "default" : "outline"}
              onClick={() => {
                const first = fresh[0];
                if (first) {
                  setSeen(newest);
                  setTarget(null);
                  setGoal(first.id);
                } else {
                  toEnd();
                  box.current?.focus({ preventScroll: true });
                }
              }}
            >
              <ArrowDown aria-hidden="true" />
              {fresh.length
                ? `${fresh.length} new message${fresh.length === 1 ? "" : "s"}`
                : "Latest"}
            </Button>
          )}
        </div>
      </div>
      {/* New messages are the current sprint's (#484), whichever is shown (#627). */}
      <form
        ref={form}
        data-replying={replying ? "" : undefined}
        className="flex flex-col gap-2"
        onKeyDown={(e) => {
          // Escape drops the reply, not the pop-up; first it closes a # ! @ list.
          if (e.key !== "Escape" || !replying) return;
          if (document.activeElement?.getAttribute("aria-expanded") === "true") return;
          e.preventDefault();
          e.stopPropagation();
          setReplying(null);
          writeNow();
        }}
        onSubmit={async (e) => {
          e.preventDefault();
          // Not while a file is still uploading (#515 review): its link isn't in yet.
          if (attachNew.busy) return;
          const sent = draft;
          if (!sent.trim() || busy) return;
          const kept = replyKept;
          // Out of the box at once (#628 review): what's written or chosen meanwhile is another
          // message. Back in it if this one fails.
          setDraft("");
          setUnsent(replyKey, "");
          writeNow();
          if (await post(sent.trim(), replying?.id ?? null)) return;
          const key = kept ? answerKey : plainKey;
          setUnsent(key, [sent, unsent.get(key)].filter(Boolean).join("\n\n"));
          if (kept && !unsent.get(replyKey)) setUnsent(replyKey, kept);
        }}
      >
        {replying && (
          <div className="-mb-1 flex items-center gap-2 rounded-lg bg-accent pl-2">
            <Reply aria-hidden="true" className="size-4 shrink-0 text-primary" />
            <div className="min-w-0 flex-1 border-l-2 border-primary py-1 pl-2 text-sm">
              <p className="truncate font-semibold text-accent-foreground">
                Reply to {replying.name}
              </p>
              <p className="truncate text-ink-2">{replying.text}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              className="size-11 shrink-0"
              aria-label="Don't reply: write to the team"
              title="Don't reply"
              onClick={() => {
                setReplying(null);
                writeNow();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        )}
        <label htmlFor={`${id}-new`} className="sr-only">
          {replying
            ? `Reply to ${replying.name}: ${replying.text}`
            : shown === current
              ? "Write to the team"
              : "Write to the team, in the current sprint"}
        </label>
        <RefTextarea
          id={`${id}-new`}
          value={draft}
          onChange={setDraft}
          choices={refTeam.myChoices}
          people={refTeam.peopleChoices}
          groupPath={group}
          maxLength={TEAM_MESSAGE_MAX}
          placeholder={
            shown === current || replying
              ? "A note for everyone: Markdown works, @name tells them"
              : "A note for everyone, in the current sprint"
          }
          // Where room is short, a smaller box to write in, its lists opening upwards (#561).
          compact={tall}
          docked={tall}
          onFiles={attachNew.onFiles}
        />
        {/* Where room is short (#561): Attach, Refine, then Post at the end of one row, as in a
              chat app; what Refine suggests (or an error) goes on a line below (#562 review). */}
        <div
          className={cn(
            "flex flex-wrap items-start gap-2",
            tall && "relative items-center [&>*]:order-4 [&>button]:order-2 [&>span]:order-1",
          )}
        >
          {/* Together, so they stay at the end when the row wraps (#617 review). */}
          <div className={cn("flex items-center gap-2", tall && "!order-3 ml-auto")}>
            {tall && (
              <CharsLeft id={`${id}-new-count`} length={draft.length} max={TEAM_MESSAGE_MAX} />
            )}
            <Button
              type="submit"
              className="min-h-11"
              disabled={busy || attachNew.busy || !draft.trim()}
            >
              {busy ? (
                "Posting…"
              ) : tall ? (
                <>
                  Post<span className="sr-only"> to the team</span>
                </>
              ) : (
                "Post to the team"
              )}
            </Button>
          </div>
          {attachNew.button}
          <RefineText group={group} kind="team" text={draft} ctx={ctx} onUse={setDraft} />
        </div>
      </form>
      {/* Outside the form (#484 review): an answer's error on an earlier sprint is said too. */}
      <p aria-live="polite" className="text-sm text-warn-ink empty:hidden">
        {status}
      </p>
    </section>
  );
}

function Divider({ children, strong }: { children: string; strong?: boolean }) {
  return (
    <p
      className={cn(
        "flex items-center gap-3 text-xs font-semibold before:h-px before:flex-1 after:h-px after:flex-1",
        strong
          ? "text-primary before:bg-primary after:bg-primary"
          : "text-muted-foreground before:bg-border after:bg-border",
      )}
    >
      {children}
    </p>
  );
}

/**
 * One message as a chat bubble (#614): as big as its words, yours on the right, its time in the
 * corner. What you can do with it is in one menu beside it; React and Reply show on hover too.
 */
function Message({
  m,
  remindAt,
  quoted,
  onGo,
  carriesOn: runs,
  group,
  me,
  lead,
  marked,
  author,
  personOf,
  reactions,
  canPin,
  ctx,
  refTeam,
  onChanged,
  onReply,
}: {
  m: TeamMessage;
  /** When your reminder about it comes; null with none. */
  remindAt: string | null;
  /** What it answers (#623): shown above its words, and gone to when pressed. */
  quoted: TeamMessage | "gone" | null;
  onGo: (m: TeamMessage) => void;
  /** It follows one of the same person's: no name or picture again. */
  carriesOn: boolean;
  group: string;
  me: number;
  lead: boolean;
  marked: boolean;
  author: TeamConversation["people"][number] | undefined;
  personOf: (uid: number) => TeamConversation["people"][number] | undefined;
  reactions: readonly string[];
  canPin: boolean;
  ctx: ReturnType<typeof refContext>;
  refTeam: RefTeam;
  onChanged: () => void;
  /** Answers it, in the box at the bottom. */
  onReply: () => void;
}) {
  const id = useId();
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [text, setText] = useState("");
  // Files on an edit (#506).
  const attach = useAttach({
    group,
    text,
    onAttached: (md) => setText((t) => withLine(t, md)),
    // An upload for an edit since left never lands in the next.
    session: mode,
  });
  const [status, setStatus] = useState("");
  const mine = m.author === me;
  const base = `/api/v1/team-conversation/messages/${m.id}`;
  const q = `?group=${encodeURIComponent(group)}`;
  // One request at a time: a double click doesn't post twice.
  const [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setStatus("");
    try {
      await f();
      onChanged();
      return true;
    } catch (err) {
      setStatus((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  // As the standup thread (#223): writing focuses the box; done, focus goes back to the menu.
  const card = useRef<HTMLElement>(null);
  const was = useRef(mode);
  useEffect(() => {
    const el = card.current;
    // Within the messages' own scrolling (#538), so the whole form shows, not just its first line.
    if (mode !== "read" && was.current !== mode) {
      requestAnimationFrame(() => {
        el?.querySelector("form")?.scrollIntoView({ block: "nearest" });
        el?.querySelector("textarea")?.focus({ preventScroll: true });
      });
    }
    if (mode === "read" && was.current !== "read") {
      requestAnimationFrame(() =>
        el?.querySelector<HTMLButtonElement>(`[data-edit-for="${CSS.escape(m.id)}"]`)?.focus(),
      );
    }
    was.current = mode;
  }, [mode, m.id]);
  const name = author?.name ?? "Someone who's left";
  const what = `${mine ? "your" : `${name}'s`} message`;
  // As a standup thread's reactions (#331): grouped by emoji, yours to take back.
  const groups: ReactionGroup<string>[] = m.reactions.map((r) => ({
    emoji: r.emoji,
    authors: r.authors,
    mine: r.authors.includes(me) ? r.emoji : null,
  }));
  const react = (emoji: string, on: boolean) =>
    void act(() => send("PUT", `${base}/reactions${q}`, { emoji, on }));
  // Reactions turned off: the ones there still show, read only (#331 review).
  const off = reactions.length === 0;
  const reactionRow = (inline: boolean) => (
    <Reactions
      groups={groups}
      choices={off ? groups.map((g) => g.emoji) : reactions}
      readOnly={off}
      nameOf={(u) => personOf(u)?.name ?? "someone"}
      what={what}
      busy={busy}
      onAdd={(emoji) => react(emoji, true)}
      onRemove={(emoji) => react(emoji, false)}
      inline={inline}
    />
  );
  const [menu, setMenu] = useState(false);
  /** An item in the menu: does it, and the menu closes. */
  const item = (Icon: LucideIcon, text: string, label: string, run: () => void) => (
    <Button
      type="button"
      variant="ghost"
      className="min-h-11 w-full justify-start gap-2.5 px-3 font-normal"
      aria-label={label}
      disabled={busy}
      onClick={() => {
        setMenu(false);
        run();
      }}
    >
      <Icon aria-hidden="true" className="text-muted-foreground" />
      {text}
    </Button>
  );
  // The menu closing leaves the keyboard in the box below, where the answer is written.
  const replied = useRef(false);
  const reply = () => {
    replied.current = true;
    onReply();
  };
  return (
    <article
      ref={card}
      id={`msg-${m.id}`}
      tabIndex={-1}
      aria-label={`${mine ? "Your" : `${name}'s`} message, ${when(m.createdAt)}`}
      className={cn(
        "group/m flex items-end gap-1 rounded-2xl focus-visible:outline-none",
        mine && "flex-row-reverse",
      )}
    >
      {!mine && (
        <span className="w-7 shrink-0 self-start pt-0.5 max-sm:hidden">
          {!runs && <Avatar name={name} url={author?.avatarUrl ?? null} size={28} />}
        </span>
      )}
      <div
        className={cn(
          "min-w-0 rounded-2xl border px-3 py-1.5 text-[0.9375rem] sm:text-sm",
          mine ? "border-primary/30 bg-accent" : "border-border bg-card",
          // A form takes the whole width.
          mode !== "read" && "flex-1",
          marked && "ring-2 ring-primary/40 ring-offset-1 ring-offset-card",
          "group-focus-visible/m:outline-2 group-focus-visible/m:outline-ring",
        )}
      >
        {!mine && !runs && <p className="text-[0.8125rem] font-semibold text-primary">{name}</p>}
        {quoted === "gone" ? (
          <p className="my-0.5 border-l-2 border-border pl-2 text-[0.8125rem] text-ink-2 italic">
            Answers a deleted message
          </p>
        ) : (
          quoted && (
            <button
              type="button"
              className="relative my-0.5 flex w-full max-w-[68ch] cursor-pointer flex-col rounded-r-md border-l-2 border-primary bg-primary/10 px-2 py-0.5 text-left text-[0.8125rem] before:absolute before:inset-x-0 before:-inset-y-0.5 focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onGo(quoted)}
            >
              <span className="sr-only">Answers, go to message from </span>
              <span className="max-w-full truncate font-semibold text-accent-foreground">
                {personOf(quoted.author)?.name ?? "Someone who's left"}
              </span>
              <span className="max-w-full truncate text-ink-2">
                {reminderExcerpt(quoted.text) || "(no text)"}
              </span>
            </button>
          )
        )}
        {mode === "edit" ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (attach.busy) return;
              if (await act(() => send("PATCH", `${base}${q}`, { text: text.trim() })))
                setMode("read");
            }}
          >
            <label htmlFor={`${id}-edit`} className="sr-only">
              Your message
            </label>
            <RefTextarea
              id={`${id}-edit`}
              value={text}
              onChange={setText}
              choices={refTeam.myChoices}
              people={refTeam.peopleChoices}
              groupPath={group}
              maxLength={TEAM_MESSAGE_MAX}
              onFiles={attach.onFiles}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                className="min-h-11"
                disabled={busy || attach.busy || !text.trim()}
              >
                Save
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => setMode("read")}
              >
                Cancel
              </Button>
              {attach.button}
              <RefineText group={group} kind="team" text={text} ctx={ctx} onUse={setText} />
            </div>
          </form>
        ) : (
          // Short: the time sits at the end of the line. Longer: under it, in the corner.
          <div className="flex flex-wrap items-end gap-x-3">
            <Markdown
              text={m.text}
              ctx={ctx}
              className="max-w-[68ch] min-w-0 flex-[0_1_auto] gap-2 [&_blockquote]:leading-normal [&_li]:leading-normal [&_p]:leading-normal"
            />
            <span className="ml-auto inline-flex items-center gap-1 text-xs whitespace-nowrap text-ink-2">
              {remindAt && (
                <span className="inline-flex items-center gap-1 font-semibold text-primary">
                  <BellRing aria-hidden="true" className="size-3" />
                  <span className="sr-only">Your reminder:</span>
                  {reminderWhen(remindAt)}
                </span>
              )}
              {m.pinned && (
                <>
                  <Pin aria-hidden="true" className="size-3" />
                  <span className="sr-only">Pinned,</span>
                </>
              )}
              <span title={new Date(m.createdAt).toLocaleString("en-GB")}>
                {timeOf(m.createdAt)}
                <Edited at={m.editedAt} />
              </span>
            </span>
          </div>
        )}
        {groups.length > 0 && (
          // Small to look at, 44 px to press.
          <div className="mt-1.5 [&_button]:relative [&_button]:min-h-7 [&_button]:before:absolute [&_button]:before:inset-x-0 [&_button]:before:-inset-y-2">
            {reactionRow(false)}
          </div>
        )}
        {/* Always there, so a screen reader reads what's put in it. */}
        <p aria-live="polite" className={cn("text-sm text-warn-ink", status && "mt-2")}>
          {status}
        </p>
      </div>
      {mode === "read" && (
        <span className={cn("-my-1 flex shrink-0 items-center", !mine && "flex-row-reverse")}>
          {/* With a mouse, the two used most, on hover or focus; touch has them in the menu. */}
          <span className="hidden opacity-0 group-focus-within/m:opacity-100 group-hover/m:opacity-100 has-[[data-state=open]]:opacity-100 sm:[@media(hover:hover)]:flex">
            {groups.length === 0 && reactionRow(true)}
            <IconAction icon={Reply} label={`Reply to ${what}`} hint="Reply" onClick={onReply} />
          </span>
          <Popover open={menu} onOpenChange={setMenu}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-edit-for={m.id}
                aria-label={`More for ${what}`}
                title="More"
                className="h-auto min-h-11 min-w-11 rounded-full px-2.5 text-muted-foreground"
              >
                <Ellipsis aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align={mine ? "end" : "start"}
              className="max-h-(--radix-popover-content-available-height) w-auto max-w-[17.5rem] min-w-60 overflow-y-auto p-1.5"
              aria-label={`What you can do with ${what}`}
              // To a form that just opened, if one did; else back to the button.
              onCloseAutoFocus={(e) => {
                if (was.current !== "read" || replied.current) e.preventDefault();
                replied.current = false;
              }}
            >
              {!off && (
                <ul aria-label="React" className="flex flex-wrap">
                  {reactions.map((emoji) => {
                    const on = groups.some((g) => g.emoji === emoji && g.mine);
                    return (
                      <li key={emoji}>
                        <Button
                          type="button"
                          variant="ghost"
                          aria-pressed={on}
                          aria-label={on ? `Remove your ${emoji}` : `React with ${emoji}`}
                          className={cn("size-11 text-xl", on && "bg-accent")}
                          disabled={busy}
                          onClick={() => {
                            setMenu(false);
                            react(emoji, !on);
                          }}
                        >
                          <span aria-hidden="true">{emoji}</span>
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {item(Reply, "Reply", `Reply to ${what}`, reply)}
              <RemindMe
                group={group}
                item={{ kind: "message", id: m.id }}
                what={what}
                text="Remind me"
              />
              {canPin &&
                item(
                  m.pinned ? PinOff : Pin,
                  m.pinned ? "Unpin" : "Pin for the team",
                  `${m.pinned ? "Unpin" : "Pin"} ${what} for the team`,
                  () => void act(() => send(m.pinned ? "DELETE" : "PUT", `${base}/pin${q}`)),
                )}
              {mine &&
                item(Pencil, "Edit", "Edit your message", () => {
                  setText(m.text);
                  setMode("edit");
                })}
              {(mine || lead) &&
                item(
                  Trash2,
                  "Delete",
                  mine ? "Delete your message" : `Delete ${name}'s message`,
                  () => {
                    if (window.confirm("Delete this message? Answers to it stay."))
                      void act(() => send("DELETE", `${base}${q}`));
                  },
                )}
            </PopoverContent>
          </Popover>
        </span>
      )}
    </article>
  );
}
