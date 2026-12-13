import {
  TEAM_MESSAGE_MAX,
  type TeamConversation,
  TeamConversationSchema,
  type TeamMessage,
} from "@openrituals/shared";
import { Pencil, Pin, PinOff, Reply, Trash2 } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RefineText } from "./Assist.js";
import { useAttach, withLine } from "./Attach.js";
import { fetchParsed, send } from "./api.js";
import { IconAction } from "./IconAction.js";
import { Markdown } from "./Markdown.js";
import { PinnedStrip } from "./Pinned.js";
import { RemindMe } from "./Remind.js";
import { type ReactionGroup, Reactions } from "./StandupReactions.js";
import { type PersonChoice, type RefChoice, RefTextarea, refContext } from "./StandupRefs.js";
import { Edited, ThreadCard } from "./StandupThread.js";
import { useCatchUp } from "./sync.js";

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

/**
 * The team conversation (#323): messages to the whole team, outside anyone's standup, for the
 * sprint. Answers sit under the message they answer; @mentions are told.
 */
export function TeamConversationPanel({
  group,
  milestone,
  current = milestone,
  title = null,
  me,
  lead,
  refTeam,
  page,
  active = true,
  note = null,
}: {
  group: string;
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
  me: number;
  lead: boolean;
  refTeam: RefTeam;
}) {
  const id = useId();
  const [data, setData] = useState<TeamConversation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  // Files on a new message (#506).
  const attachNew = useAttach({
    group,
    text: draft,
    onAttached: (md) => setDraft((t) => withLine(t, md)),
  });
  const [busy, setBusy] = useState(false);
  // A pinned message gone to (#520): scrolled to, focused and marked for a moment, once shown.
  const [pinBusy, setPinBusy] = useState(false);
  const [goal, setGoal] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  // From a notification's link (?message=): shown and marked, in whichever sprint it's in.
  const [target, setTarget] = useState(() =>
    new URLSearchParams(window.location.search).get("message"),
  );
  // The sprint shown: this one, or the linked message's.
  const [shown, setShown] = useState<string | null>(milestone);
  // Another day's sprint (#484): its messages, without remounting, so a draft below is kept.
  const was = useRef(milestone);
  useEffect(() => {
    if (was.current === milestone) return;
    was.current = milestone;
    setTarget(null);
    setData(null);
    setShown(milestone);
  }, [milestone]);
  const scrolled = useRef(false);
  // The sprint shown now: a reply for one shown before is dropped (#484 review).
  const shownNow = useRef(shown);
  shownNow.current = shown;
  // On Today and Standup it stays mounted (#495): a notification's link opening the page is
  // read again, so the message is still scrolled to and marked.
  const seenPage = useRef(page);
  useEffect(() => {
    if (seenPage.current === page) return;
    seenPage.current = page;
    const linked = new URLSearchParams(window.location.search).get("message");
    if (!linked) return;
    scrolled.current = false;
    setTarget(linked);
  }, [page]);
  const load = useCallback(() => {
    const q = new URLSearchParams({ group, ...(shown && { milestone: shown }) });
    fetchParsed(`/api/v1/team-conversation?${q}`, (v) => TeamConversationSchema.parse(v))
      .then(async (v) => {
        if (shownNow.current !== shown) return;
        // A linked message from another sprint: show that sprint's conversation instead.
        if (target && !scrolled.current && !v.messages.some((m) => m.id === target)) {
          const all = await fetchParsed(
            `/api/v1/team-conversation?${new URLSearchParams({ group })}`,
            (x) => TeamConversationSchema.parse(x),
          );
          const found = all.messages.find((m) => m.id === target);
          if (found?.milestone && found.milestone !== shown) {
            setShown(found.milestone);
            return;
          }
        }
        setData(v);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [group, shown, target]);
  useEffect(load, [load]);
  // Others' new messages (#495): read again when its page is shown and as open pages catch up.
  const activeNow = useRef(active);
  activeNow.current = active;
  useCatchUp(() => {
    if (activeNow.current) load();
  });
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) load();
    wasActive.current = active;
  }, [active, load]);
  // Scrolled to once, and the link's request cleared, so later changes don't jump back.
  useEffect(() => {
    if (!target || !data || scrolled.current) return;
    const el = document.getElementById(`msg-${target}`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    scrolled.current = true;
    const url = new URL(window.location.href);
    url.searchParams.delete("message");
    window.history.replaceState(window.history.state, "", url);
  }, [target, data]);

  useEffect(() => {
    if (!goal || !data) return;
    const el = document.getElementById(`msg-${goal}`);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
    const t = setTimeout(() => setGoal(null), 2500);
    return () => clearTimeout(t);
  }, [goal, data]);

  const post = async (text: string, replyTo: string | null) => {
    setBusy(true);
    setStatus("");
    try {
      await send("POST", `/api/v1/team-conversation/messages?group=${encodeURIComponent(group)}`, {
        text,
        milestone: shown,
        replyTo,
      });
      load();
      return true;
    } catch (err) {
      setStatus((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const top = (data?.messages ?? []).filter(
    (m) => !m.replyTo || !data?.messages.some((x) => x.id === m.replyTo),
  );
  const answers = (m: TeamMessage) => (data?.messages ?? []).filter((x) => x.replyTo === m.id);
  const person = (uid: number) => data?.people.find((p) => p.gitlabUserId === uid);
  const ctx = refContext(refTeam, []);

  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 id={`${id}-h`} className="text-lg font-bold">
          Team conversation
        </h3>
        <span className="text-sm text-muted-foreground">
          To the whole team, outside anyone's standup; @mention someone to tell them
        </span>
      </div>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {error && (
        <p role="alert" className="text-warn-ink">
          Team conversation: {error}
        </p>
      )}
      {data && (
        <PinnedStrip
          pinned={data.pinned}
          personOf={person}
          canPin={data.canPin}
          busy={pinBusy}
          onGo={(m) => {
            // In another sprint (#521 review): that sprint's shown, straight from the pin.
            // Always the pin's own sprint (#521 review), even while another is still loading.
            if (m.milestone && m.milestone !== shown) setShown(m.milestone);
            setGoal(m.id);
          }}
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
      {shown === milestone && milestone !== current && (
        <p className="text-sm text-muted-foreground">
          {title ?? "An earlier sprint"}'s conversation, from the day shown. You can answer and
          react here; a new message goes to the current sprint's conversation.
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
              setTarget(null);
              setShown(milestone);
            }}
          >
            Back to this sprint
          </Button>
        </p>
      )}
      {data && top.length === 0 && (
        <p className="text-muted-foreground">
          {shown === current ? "Nothing yet this sprint." : "Nothing was written in this sprint."}
        </p>
      )}
      {top.length > 0 && (
        <ol className="flex flex-col gap-3">
          {top.map((m) => (
            <li key={m.id} className="flex flex-col gap-2">
              <Message
                m={m}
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
                onReply={(text) => post(text, m.id)}
              />
              {answers(m).length > 0 && (
                <ol
                  aria-label="Answers"
                  className="ml-6 flex flex-col gap-2 border-l-2 border-muted pl-3"
                >
                  {answers(m).map((a) => (
                    <li key={a.id}>
                      <Message
                        m={a}
                        group={group}
                        me={me}
                        lead={lead}
                        marked={a.id === target || a.id === goal}
                        author={person(a.author)}
                        personOf={person}
                        reactions={data?.reactions ?? []}
                        canPin={data?.canPin ?? false}
                        ctx={ctx}
                        refTeam={refTeam}
                        onChanged={load}
                        onReply={(text) => post(text, a.id)}
                      />
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ol>
      )}
      {/* New messages are the current sprint's (#484); an earlier one is answered, not added to. */}
      {shown === current && (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            // Not while a file is still uploading (#515 review): its link isn't in yet.
            if (attachNew.busy) return;
            if (draft.trim() && (await post(draft.trim(), null))) setDraft("");
          }}
        >
          <label htmlFor={`${id}-new`} className="text-sm font-semibold">
            Write to the team
          </label>
          <RefTextarea
            id={`${id}-new`}
            value={draft}
            onChange={setDraft}
            choices={refTeam.myChoices}
            people={refTeam.peopleChoices}
            groupPath={group}
            maxLength={TEAM_MESSAGE_MAX}
            placeholder="A note for everyone: Markdown works, @name tells them"
            onFiles={attachNew.onFiles}
          />
          <div className="flex flex-wrap items-start gap-2">
            <Button
              type="submit"
              className="min-h-11"
              disabled={busy || attachNew.busy || !draft.trim()}
            >
              {busy ? "Posting…" : "Post to the team"}
            </Button>
            {attachNew.button}
            <RefineText group={group} kind="team" text={draft} ctx={ctx} onUse={setDraft} />
          </div>
        </form>
      )}
      {/* Outside the form (#484 review): an answer's error on an earlier sprint is said too. */}
      <p aria-live="polite" className="text-sm text-warn-ink empty:hidden">
        {status}
      </p>
    </section>
  );
}

function Message({
  m,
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
  onReply: (text: string) => Promise<boolean>;
}) {
  const id = useId();
  const [mode, setMode] = useState<"read" | "reply" | "edit">("read");
  const [text, setText] = useState("");
  // Files on an edit or a reply (#506): the box shown is the one they go in.
  const attach = useAttach({
    group,
    text,
    onAttached: (md) => setText((t) => withLine(t, md)),
    // A reply and an edit share the box: an upload for one never lands in the other.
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
  // As the standup thread (#223): editing focuses the box; done, focus goes back to Edit.
  const card = useRef<HTMLDivElement>(null);
  const was = useRef(mode);
  useEffect(() => {
    const el = card.current;
    if (mode === "edit") requestAnimationFrame(() => el?.querySelector("textarea")?.focus());
    else if (was.current === "edit") {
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
  return (
    <div
      ref={card}
      className={cn(
        "rounded-lg",
        marked && "ring-2 ring-primary/40 ring-offset-2 ring-offset-card",
      )}
    >
      <ThreadCard
        domId={`msg-${m.id}`}
        person={{ gitlabUserId: m.author, name, avatarUrl: author?.avatarUrl ?? null }}
        label={`${mine ? "Your" : `${name}'s`} message, ${when(m.createdAt)}`}
        meta={
          <>
            <span title={new Date(m.createdAt).toLocaleString("en-GB")}>{when(m.createdAt)}</span>
            <Edited at={m.editedAt} />
            {m.pinned && (
              <span className="ml-2 inline-flex items-center gap-1 text-muted-foreground">
                <Pin aria-hidden="true" className="size-3.5" />
                Pinned
              </span>
            )}
          </>
        }
        actions={
          mode !== "edit" && (
            <>
              {groups.length === 0 && reactionRow(true)}
              <RemindMe group={group} item={{ kind: "message", id: m.id }} what={what} />
              {canPin && (
                <IconAction
                  icon={m.pinned ? PinOff : Pin}
                  label={`${m.pinned ? "Unpin" : "Pin"} ${what} for the team`}
                  hint={m.pinned ? "Unpin" : "Pin for the team"}
                  disabled={busy}
                  onClick={() =>
                    void act(() => send(m.pinned ? "DELETE" : "PUT", `${base}/pin${q}`))
                  }
                />
              )}
              <IconAction
                icon={Reply}
                label={`Reply to ${what}`}
                onClick={() => {
                  setText("");
                  setMode("reply");
                }}
              />
              {mine && (
                <IconAction
                  icon={Pencil}
                  label="Edit your message"
                  editFor={m.id}
                  onClick={() => {
                    setText(m.text);
                    setMode("edit");
                  }}
                />
              )}
              {(mine || lead) && (
                <IconAction
                  icon={Trash2}
                  label={mine ? "Delete your message" : `Delete ${name}'s message`}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("Delete this message? Answers to it stay."))
                      void act(() => send("DELETE", `${base}${q}`));
                  }}
                />
              )}
            </>
          )
        }
        footer={groups.length > 0 && reactionRow(false)}
      >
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
          <Markdown text={m.text} ctx={ctx} className="text-ink-2" />
        )}
        {mode === "reply" && (
          <form
            className="mt-3 flex flex-col gap-2 border-t border-muted pt-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!text.trim() || busy || attach.busy) return;
              setBusy(true);
              const ok = await onReply(text.trim());
              setBusy(false);
              if (ok) setMode("read");
            }}
          >
            <label htmlFor={`${id}-reply`} className="text-sm font-semibold">
              Reply to {name}
            </label>
            <RefTextarea
              id={`${id}-reply`}
              value={text}
              onChange={setText}
              choices={refTeam.myChoices}
              people={refTeam.peopleChoices}
              groupPath={group}
              maxLength={TEAM_MESSAGE_MAX}
              compact
              onFiles={attach.onFiles}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                className="min-h-11"
                disabled={busy || attach.busy || !text.trim()}
              >
                Reply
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
        )}
        {/* Always there, so a screen reader reads what's put in it. */}
        <p aria-live="polite" className={cn("text-sm text-warn-ink", status && "mt-2")}>
          {status}
        </p>
      </ThreadCard>
    </div>
  );
}
