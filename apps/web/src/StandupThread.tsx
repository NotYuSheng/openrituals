import {
  hasBlockers,
  helpLabel,
  STANDUP_NOTES_MAX,
  STANDUP_REPLY_MAX,
  STANDUP_TEXT_MAX,
  type StandupEntry,
  type StandupResponse,
  StandupSchema,
  taggedTickets,
  tagWords,
  zonedNow,
} from "@openrituals/shared";
import { Eye, EyeOff, HandHelping, OctagonAlert, Pencil, Reply, Trash2, X } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { RefineText } from "./Assist.js";
import { useAttach, withLine } from "./Attach.js";
import { Avatar } from "./Avatar.js";
import { send } from "./api.js";
import { IconAction } from "./IconAction.js";
import { MARKDOWN_HINT, Markdown, WritePreview } from "./Markdown.js";
import { RemindMe } from "./Remind.js";
import { reactionGroups } from "./StandupReactions.js";
import {
  LinkedText,
  type PersonChoice,
  type RefChoice,
  RefTextarea,
  type refContext,
} from "./StandupRefs.js";
import { deleteReply, deleteStandup, useConversation } from "./StandupResponses.js";
import { useTicketChoices } from "./useTicketChoices.js";

type Entry = NonNullable<StandupEntry["entry"]>;
type Ctx = ReturnType<typeof refContext>;

const RAG = {
  green: { name: "Green", tone: "bg-ok-soft text-ok-ink" },
  amber: { name: "Amber", tone: "bg-amber-faint text-amber-ink" },
  red: { name: "Red", tone: "bg-danger-soft text-destructive" },
} as const;

/** "10:56", or "Mon 7 Dec, 10:56" when it isn't on the update's own day. */
export function stamp(iso: string, day: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (local === day) return time;
  return `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
}

/**
 * Who has seen an update and when (#193): "Jordan at 14:40", or "Alex on Tue 8 Dec at 09:05"
 * when it wasn't the update's own day.
 */
export function seenWhen(at: string, day: string, timeZone?: string | null): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  // Which day it was, in the team's time zone when it has one, so every viewer reads the same.
  const sameDay = timeZone ? zonedNow(timeZone, d).date === day : stamp(at, day) === time;
  if (sameDay) return `at ${time}`;
  const date = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `on ${date} at ${time}`;
}

/** The whole time, for a title (hover) and screen readers. */
const full = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });

/** How many of a conversation's latest replies and events show at first (#207). */
export const THREAD_SHOWN = 20;

/** Things that happen in a thread, in order: replies as cards, offers of help as events. */
export function threadItems(responses: readonly StandupResponse[]): StandupResponse[] {
  return responses
    .filter((r) => r.kind === "reply" || r.kind === "help")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The first line of a comment, plain and short, for a reply's quote (#206). */
export function quoteLine(text: string, n = 90): string {
  // Each line made plain first, so a code fence or a lone "**" isn't taken for the first line.
  const plain = (l: string) =>
    l
      .replace(/^[>#\-*+\s]+/, "")
      .replace(/[*`~]/g, "")
      // Underscores as emphasis only, not inside words (user_id stays).
      .replace(/(^|\W)_+|_+(?=\W|$)/g, "$1")
      .trim();
  const line = text.split("\n").map(plain).find(Boolean) ?? "";
  // Cut by characters, never inside an emoji.
  const chars = Array.from(line);
  return chars.length > n ? `${chars.slice(0, n - 1).join("")}…` : line;
}

/** The DOM id of a reply's card, for its quotes to move to (#206). */
const cardId = (id: string) => `reply-${id}`;

/**
 * What a reply answers (#206), above its text: who, and the first line. Activating it moves to
 * that comment; a deleted one says so.
 */
function ReplyQuote({
  original,
  name,
  onGo,
}: {
  original: StandupResponse | null;
  name: (who: number) => string;
  onGo: (id: string) => void;
}) {
  const box = "mb-2 flex items-start gap-1.5 border-l-2 border-border pl-2 text-sm";
  if (!original) {
    return (
      <p className={cn(box, "text-muted-foreground italic")}>
        <Reply aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        Replying to a comment that has been deleted
      </p>
    );
  }
  return (
    <a
      href={`#${cardId(original.id)}`}
      className={cn(box, "min-h-11 text-muted-foreground no-underline hover:text-foreground")}
      onClick={(e) => {
        e.preventDefault();
        onGo(original.id);
      }}
    >
      <Reply aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">
        <span className="sr-only">In reply to </span>
        <strong className="font-semibold">{name(original.author)}</strong>
        <span aria-hidden="true">: </span>
        <span className="sr-only">, who wrote: </span>
        <span className="break-words">{quoteLine(original.text)}</span>
        <span className="sr-only"> (go to that comment)</span>
      </span>
    </a>
  );
}

/**
 * A post in a conversation: the author's avatar beside a card with a header bar, like an issue.
 * The standup thread's, and the team conversation's (#331).
 */
export function ThreadCard({
  domId,
  person,
  label,
  meta,
  badge,
  actions,
  footer,
  children,
  mine = false,
}: {
  person: { gitlabUserId: number; name: string; avatarUrl?: string | null };
  /**
   * Your own, set apart as in a chat app (#548): on the other side, tinted, named "You" and
   * without your picture; others' keep theirs. Not by colour alone: the side and "You" say it.
   */
  mine?: boolean;
  /** What the card is, for screen readers ("Sam's update", "Jordan's reply"). */
  label: string;
  meta: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  /** Its id in the page, so a reply's quote can move to it (#206). */
  domId?: string;
}) {
  return (
    <article
      id={domId}
      tabIndex={domId ? -1 : undefined}
      aria-label={label}
      className={cn(
        "flex gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-primary",
        mine && "ml-8 sm:ml-16",
      )}
    >
      {!mine && (
        <span className="hidden pt-1 sm:block">
          <Avatar name={person.name} url={person.avatarUrl ?? null} size={36} />
        </span>
      )}
      <div
        className={cn(
          "min-w-0 flex-1 rounded-lg border",
          mine ? "border-primary/40 bg-accent/60" : "border-border bg-card",
        )}
      >
        <header
          className={cn(
            "flex flex-wrap items-center gap-x-2 rounded-t-lg border-b px-3 text-sm",
            // The buttons are 44 px already: no space of its own beside them (#612), but some when
            // they wrap under the name on a phone, or there turn out to be none.
            actions ? "min-h-9 pt-1.5 sm:pt-0" : "py-1.5",
            mine ? "border-primary/25 bg-accent" : "border-border bg-muted/60",
          )}
        >
          {!mine && (
            <span className="sm:hidden">
              <Avatar name={person.name} url={person.avatarUrl ?? null} size={22} />
            </span>
          )}
          <strong className="font-semibold">{mine ? "You" : person.name}</strong>
          <span className="text-muted-foreground">{meta}</span>
          {badge}
          {actions && <span className="ml-auto flex flex-wrap items-center">{actions}</span>}
        </header>
        <div className="px-3 py-3">{children}</div>
        {footer && <div className="border-t border-muted px-3 py-1.5">{footer}</div>}
      </div>
    </article>
  );
}

/** "· edited", with when on hover and for screen readers. */
export function Edited({ at }: { at: string | null }) {
  if (!at) return null;
  return (
    <span title={`Edited ${full(at)}`}>
      {" · edited"}
      <span className="sr-only"> {full(at)}</span>
    </span>
  );
}

/** A small text button in a card's header (Undo on an offer of help). */
function HeaderButton({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-auto min-h-11 px-2 text-sm text-primary"
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/** Saves an edit; says what the API said when it's refused. */
function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onSaved();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save, setError };
}

/** The update's own fields, editable by its author (#178). */
function UpdateEditor({
  entry,
  group,
  ctx,
  choices,
  people,
  onDone,
  onSaved,
}: {
  entry: Entry;
  group: string;
  ctx: Ctx;
  choices: readonly RefChoice[];
  people: readonly PersonChoice[];
  onDone: () => void;
  onSaved: () => void;
}) {
  const id = useId();
  const [done, setDone] = useState(entry.done);
  const [next, setNext] = useState(entry.next);
  const [blockers, setBlockers] = useState(entry.blockers);
  const [notes, setNotes] = useState(entry.notes);
  // Files (#506): the button adds to Notes; pasted or dropped, to that field.
  const attachText = useAttach({
    group,
    text: `${done} ${next} ${blockers} ${notes}`,
    onAttached: (md) => setNotes((t) => withLine(t, md)),
  });
  const { busy, error, save } = useSave(onSaved);
  const fields: [string, string, Dispatch<SetStateAction<string>>][] = [
    ["Done since last update", done, setDone],
    ["Doing next", next, setNext],
    [helpLabel(entry.rag), blockers, setBlockers],
    ["Notes (optional)", notes, setNotes],
  ];
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        // Not while a file is still uploading (#515 review): its link isn't in yet.
        if (attachText.busy) return;
        void save(() =>
          send(
            "PATCH",
            `/api/v1/standups/mine/text?${new URLSearchParams({ group, date: entry.date })}`,
            { done, next, blockers, notes },
          ).then((v) => StandupSchema.parse(v)),
        ).then((ok) => ok && onDone());
      }}
    >
      <p className="-mb-1 text-sm text-muted-foreground">{MARKDOWN_HINT}</p>
      {fields.map(([label, value, set], i) => (
        <div key={label} className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-${i}`} className="font-semibold">
            {label}
          </Label>
          <WritePreview value={value} ctx={ctx} label={label}>
            <RefTextarea
              id={`${id}-${i}`}
              value={value}
              onChange={set}
              choices={choices}
              people={people}
              groupPath={group}
              // Notes take more than the three fields (#179).
              maxLength={i === 3 ? STANDUP_NOTES_MAX : STANDUP_TEXT_MAX}
              onFiles={
                attachText.onFiles &&
                ((files) => attachText.onFiles?.(files, (md) => set((t) => withLine(t, md))))
              }
            />
          </WritePreview>
        </div>
      ))}
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className="min-h-11" disabled={busy || attachText.busy}>
          Save changes
        </Button>
        <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={onDone}>
          Cancel
        </Button>
        {attachText.button}
      </div>
    </form>
  );
}

/** A reply's text, or a box to change it (#178). */
function ReplyEditor({
  reply,
  group,
  ctx,
  choices,
  people,
  onDone,
  onSaved,
}: {
  reply: StandupResponse;
  group: string;
  ctx: Ctx;
  choices: readonly RefChoice[];
  people: readonly PersonChoice[];
  onDone: () => void;
  onSaved: () => void;
}) {
  const id = useId();
  const [text, setText] = useState(reply.text);
  const attach = useAttach({
    group,
    text,
    onAttached: (md) => setText((t) => withLine(t, md)),
  });
  const { busy, error, save } = useSave(onSaved);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim() || attach.busy) return;
        void save(() =>
          send(
            "PATCH",
            `/api/v1/standups/responses/${reply.id}?group=${encodeURIComponent(group)}`,
            { text },
          ),
        ).then((ok) => ok && onDone());
      }}
    >
      <Label htmlFor={id} className="sr-only">
        Your reply
      </Label>
      <WritePreview value={text} ctx={ctx} label="Your reply">
        <RefTextarea
          id={id}
          value={text}
          maxLength={STANDUP_REPLY_MAX}
          compact
          onChange={setText}
          choices={choices}
          people={people}
          groupPath={group}
          onFiles={attach.onFiles}
        />
      </WritePreview>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="sm"
          className="min-h-11"
          disabled={busy || attach.busy || !text.trim()}
        >
          Save changes
        </Button>
        <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={onDone}>
          Cancel
        </Button>
        {attach.button}
        <RefineText group={group} kind="reply" text={text} ctx={ctx} onUse={setText} />
      </div>
    </form>
  );
}

/**
 * One update as a thread (#178): the update as its own card, each reply as a card below it,
 * offers of help as small events between them, who has seen it, and a comment box at the end.
 * Authors edit their update and replies in place.
 */
export function UpdateThread({
  data,
  entry,
  group,
  ctx,
  onChanged,
}: {
  data: StandupEntry;
  entry: Entry;
  group: string;
  ctx: Ctx;
  onChanged: () => void;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const c = useConversation({ feed: data, group, entry, onChanged, onPage: true, root });
  const [editing, setEditingState] = useState<string | null>(null);
  // Done editing: focus goes back to that card's Edit button, not to the page (#223).
  const lastEdited = useRef<string | null>(null);
  const setEditing = (v: string | null) => {
    if (v === null) lastEdited.current = editing;
    setEditingState(v);
  };
  useEffect(() => {
    if (editing !== null || !lastEdited.current) return;
    const id = lastEdited.current;
    lastEdited.current = null;
    root.current?.querySelector<HTMLButtonElement>(`[data-edit-for="${CSS.escape(id)}"]`)?.focus();
  }, [editing]);
  const [text, setText] = useState("");
  const [offerHelp, setOfferHelp] = useState(true);
  // Files on a comment (#506).
  const attach = useAttach({
    group,
    text,
    onAttached: (md) => setText((t) => withLine(t, md)),
  });
  // The comment being answered (#206), shown above the box until sent or cancelled.
  // By id, so it reads the comment as it is now (edited, or gone).
  const [answeringId, setAnswering] = useState<string | null>(null);
  const [replyNotice, setReplyNotice] = useState("");
  // A quote's comment that's among the earlier ones: shown, then moved to.
  const [goTo, setGoTo] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const removeUpdate = async () => {
    setDeleteError(null);
    setDeleting(true);
    try {
      if (await deleteStandup(window.confirm.bind(window), group, entry.date)) onChanged();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Couldn't delete your update");
    } finally {
      setDeleting(false);
    }
  };
  const name = (who: number) => data.people.find((p) => p.gitlabUserId === who)?.name ?? "Someone";
  const person = (who: number) => {
    const p = data.people.find((x) => x.gitlabUserId === who);
    return { gitlabUserId: who, name: p?.name ?? "Someone", avatarUrl: p?.avatarUrl ?? null };
  };
  const me = person(c.me);
  // A long conversation shows its latest; the rest on request (#207).
  const [showAll, setShowAll] = useState(false);
  const items = threadItems(c.all);
  const earlier = showAll ? 0 : Math.max(0, items.length - THREAD_SHOWN);
  const shownItems = items.slice(earlier);
  const byId = new Map(c.all.map((r) => [r.id, r]));
  // Moving to a quoted comment (#206): shown first if it's among the earlier ones, then focused.
  const go = (target: string) => {
    if (!shownItems.some((r) => r.id === target)) setShowAll(true);
    setGoTo(target);
  };
  useEffect(() => {
    if (!goTo) return;
    const el = root.current?.querySelector<HTMLElement>(`#${CSS.escape(cardId(goTo))}`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.focus({ preventScroll: true });
    setGoTo(null);
  });
  const answering = answeringId ? (byId.get(answeringId) ?? null) : null;
  // The comment being answered went (deleted elsewhere): said, and the reply goes to the update.
  useEffect(() => {
    if (answeringId && !byId.has(answeringId)) {
      setAnswering(null);
      setReplyNotice("The comment you were answering was deleted; your reply goes to the update.");
    }
  });
  const textBox = useRef<HTMLDivElement>(null);
  const focusBox = () =>
    requestAnimationFrame(() => textBox.current?.querySelector("textarea")?.focus());
  const answer = (r: StandupResponse) => {
    setAnswering(r.id);
    setReplyNotice("");
    // Straight to the box, to write (on its Write tab: it starts afresh for each reply).
    focusBox();
  };
  const boxLabel = answering
    ? `Reply to ${answering.author === c.me ? "your" : `${name(answering.author)}'s`} comment`
    : c.mine
      ? "Add a comment"
      : `Reply to ${data.person.name}`;
  // What #, ! and @ suggest in every box here (#186).
  const choices = useTicketChoices(
    group,
    data.people.find((p) => p.gitlabUserId === c.me)?.username ?? null,
  );
  // Whose update, for Remind me (#518).
  const ownerUsername =
    data.people.find((p) => p.gitlabUserId === entry.gitlabUserId)?.username ?? null;
  const people = data.people
    .filter((p) => p.gitlabUserId !== c.me)
    .map((p) => ({ username: p.username, name: p.name }));
  // With reactions, they get a row under the card; without, the add button sits in its header.
  const reacted = (on: string | null) => reactionGroups(c.all, on, c.me).length > 0;
  // A blocker is shown first, in a box of its own (#564); "None" stays a plain field.
  const blocked = hasBlockers(entry.blockers);
  const fields = (
    [
      ["Done", entry.done],
      ["Next", entry.next],
      [helpLabel(entry.rag), blocked ? "" : entry.blockers],
      ["Notes", entry.notes],
    ] as const
  ).filter(
    // A part marked not on a ticket (#491) shows, its mark with it, even with no text.
    ([label, t]) =>
      t ||
      (label === "Done" && entry.noTicket?.includes("done")) ||
      (label === "Next" && entry.noTicket?.includes("next")),
  );

  return (
    <div ref={root} className="flex flex-col gap-4">
      {deleteError && (
        <p role="alert" className="text-sm text-warn-ink">
          {deleteError}
        </p>
      )}
      <ol aria-label="Conversation" className="flex flex-col gap-4">
        <li>
          <ThreadCard
            person={data.person}
            label={`${c.mine ? "Your" : `${data.person.name}'s`} update`}
            meta={
              <>
                posted {stamp(entry.postedAt ?? entry.updatedAt, entry.date)}
                <Edited at={entry.editedAt} />
              </>
            }
            badge={
              entry.rag && (
                <span
                  className={cn(
                    "rounded-full px-2 py-0.5 text-xs font-semibold",
                    RAG[entry.rag].tone,
                  )}
                >
                  {RAG[entry.rag].name}
                  <span className="sr-only"> (due dates)</span>
                </span>
              )
            }
            actions={
              <>
                {!reacted(null) && c.reactionsOn(null, `${c.owner} update`, true)}
                {ownerUsername && (
                  <RemindMe
                    group={group}
                    item={{ kind: "update", username: ownerUsername, date: entry.date }}
                    what={`${c.owner} update`}
                  />
                )}
                {c.mine && editing !== "update" && (
                  <span className="flex gap-1">
                    <IconAction
                      icon={Pencil}
                      label="Edit your update"
                      onClick={() => setEditing("update")}
                      editFor="update"
                    />
                    <IconAction
                      icon={Trash2}
                      label="Delete your update"
                      onClick={() => void removeUpdate()}
                      disabled={deleting}
                    />
                  </span>
                )}
              </>
            }
            footer={reacted(null) && c.reactionsOn(null, `${c.owner} update`)}
          >
            {editing === "update" ? (
              <UpdateEditor
                entry={entry}
                group={group}
                ctx={ctx}
                choices={choices}
                people={people}
                onDone={() => setEditing(null)}
                onSaved={onChanged}
              />
            ) : (
              <div className="flex flex-col gap-3">
                {entry.tickets.length > 0 && (
                  <p className="font-mono text-sm text-accent-foreground">
                    {/* Each with its tags (#404): last update, doing next, or both. */}
                    <LinkedText
                      text={taggedTickets(entry)
                        .map((t) => (tagWords(t) ? `${t.ref} (${tagWords(t)})` : t.ref))
                        .join(", ")}
                      ctx={ctx}
                    />
                  </p>
                )}
                <dl className="flex flex-col gap-2">
                  {blocked && (
                    // The dt and dd straight inside the group, as a dl wants (#564 review).
                    <div
                      className={cn(
                        "flex flex-col gap-1 rounded-lg border-2 border-l-8 p-3",
                        entry.rag === "amber"
                          ? "border-amber bg-amber-faint"
                          : "border-destructive bg-danger-soft",
                      )}
                    >
                      <dt
                        className={cn(
                          "flex items-center gap-2 font-bold",
                          entry.rag === "amber" ? "text-amber-ink" : "text-destructive",
                        )}
                      >
                        <OctagonAlert className="size-5 shrink-0" aria-hidden="true" />
                        {entry.rag === "amber" || entry.rag === "red"
                          ? "Blocked: what would help"
                          : "Blocked"}
                      </dt>
                      <dd className="pl-7 text-foreground">
                        <Markdown text={entry.blockers} ctx={ctx} />
                      </dd>
                    </div>
                  )}
                  {fields.map(([label, t]) => (
                    <div key={label}>
                      <dt className="font-semibold">
                        {label}
                        {/* Said to be not on a ticket (#491). */}
                        {((label === "Done" && entry.noTicket?.includes("done")) ||
                          (label === "Next" && entry.noTicket?.includes("next"))) && (
                          <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-ink-2">
                            Not on a ticket
                          </span>
                        )}
                      </dt>
                      {t && (
                        <dd className="text-ink-2">
                          <Markdown text={t} ctx={ctx} />
                        </dd>
                      )}
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </ThreadCard>
        </li>
        {c.asking && c.helping.length === 0 && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-sm text-amber-ink sm:pl-12">
            <span className="flex items-center gap-2">
              <HandHelping className="size-4" aria-hidden="true" />
              Nobody has offered to help yet.
            </span>
            {/* The answer beside the question (#569), not only under the reply box. */}
            {!c.mine && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                disabled={c.busy}
                // The line goes once it's saved: focus to the reply box, not the page's top.
                onClick={() => void c.add("help").then((ok) => ok && focusBox())}
              >
                <HandHelping aria-hidden="true" />
                I'll help
              </Button>
            )}
          </li>
        )}
        {earlier > 0 && (
          <li className="pl-1 sm:pl-12">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setShowAll(true)}
            >
              Show {earlier} earlier
            </Button>
          </li>
        )}
        {shownItems.map((r) =>
          r.kind === "help" ? (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-2 pl-1 text-sm text-muted-foreground sm:pl-12"
            >
              <HandHelping className="size-4 text-ok-ink" aria-hidden="true" />
              <span>
                <strong className="text-foreground">{name(r.author)}</strong> offered to help ·{" "}
                <span title={full(r.createdAt)}>{stamp(r.createdAt, entry.date)}</span>
              </span>
              {r.author === c.me && (
                <HeaderButton disabled={c.busy} onClick={() => void c.remove(r)}>
                  Undo<span className="sr-only"> your offer to help</span>
                </HeaderButton>
              )}
            </li>
          ) : (
            <li key={r.id}>
              <ThreadCard
                domId={cardId(r.id)}
                person={person(r.author)}
                label={`${r.author === c.me ? "Your" : `${name(r.author)}'s`} reply`}
                meta={
                  <>
                    <span title={full(r.createdAt)}>{stamp(r.createdAt, entry.date)}</span>
                    <Edited at={r.editedAt} />
                  </>
                }
                actions={
                  <>
                    {!reacted(r.id) && c.reactionsOn(r.id, c.what(r), true)}
                    <RemindMe
                      group={group}
                      item={{ kind: "response", id: r.id }}
                      what={c.what(r)}
                    />
                    {editing !== r.id && (
                      <IconAction
                        icon={Reply}
                        label={`Reply to ${r.author === c.me ? "your" : `${name(r.author)}'s`} comment`}
                        onClick={() => answer(r)}
                      />
                    )}
                    {r.author === c.me && editing !== r.id && (
                      <span className="flex gap-1">
                        <IconAction
                          icon={Pencil}
                          label="Edit your reply"
                          onClick={() => setEditing(r.id)}
                          editFor={r.id}
                        />
                        <IconAction
                          icon={Trash2}
                          label="Delete your reply"
                          disabled={c.busy}
                          onClick={() =>
                            void deleteReply(window.confirm.bind(window), () => c.remove(r))
                          }
                        />
                      </span>
                    )}
                  </>
                }
                footer={reacted(r.id) && c.reactionsOn(r.id, c.what(r))}
              >
                {editing === r.id ? (
                  <ReplyEditor
                    reply={r}
                    group={group}
                    ctx={ctx}
                    choices={choices}
                    people={people}
                    onDone={() => setEditing(null)}
                    onSaved={onChanged}
                  />
                ) : (
                  <>
                    {r.replyTo && (
                      <ReplyQuote original={byId.get(r.replyTo) ?? null} name={name} onGo={go} />
                    )}
                    <Markdown text={r.text} ctx={ctx} className="text-ink-2" />
                  </>
                )}
              </ThreadCard>
            </li>
          ),
        )}
        {c.receipts !== "off" && c.seen.length > 0 && (
          <li className="flex items-center gap-2 pl-1 text-sm text-muted-foreground sm:pl-12">
            <Eye className="size-4" aria-hidden="true" />
            <span>
              Seen by{" "}
              {c.seen.map((r, i) => (
                <span key={r.id}>
                  {i > 0 && ", "}
                  {name(r.author)}{" "}
                  <time dateTime={r.createdAt} title={full(r.createdAt)}>
                    <span aria-hidden="true">
                      {seenWhen(r.createdAt, entry.date, data.conversation.timeZone)}
                    </span>
                    <span className="sr-only">{full(r.createdAt)}</span>
                  </time>
                </span>
              ))}
            </span>
          </li>
        )}
      </ol>

      <section aria-labelledby={`${id}-comment`} className="flex gap-3">
        <span className="hidden pt-1 sm:block">
          <Avatar name={me.name} url={me.avatarUrl} size={36} />
        </span>
        <form
          className="flex min-w-0 flex-1 flex-col gap-2 rounded-lg border border-border bg-card p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim() || attach.busy) return;
            // A comment answered that has gone since: the reply goes to the update instead.
            const to = answering?.id ?? null;
            // Replying to an ask is usually helping with it (#569): ticked, the reply says so too,
            // in one request (one notification). Not when answering someone else's comment.
            const helpToo = offerHelp && !to && !c.mine && c.asking && !c.myHelp;
            void c.add("reply", text, null, to, helpToo).then((ok) => {
              // Refused: the comment may have gone meanwhile; reading the thread again shows it.
              if (!ok) {
                if (to) onChanged();
                return;
              }
              setText("");
              setAnswering(null);
              setReplyNotice("");
            });
          }}
        >
          <Label id={`${id}-comment`} htmlFor={`${id}-text`} className="font-semibold">
            {boxLabel}
          </Label>
          {replyNotice && (
            <p role="status" className="text-sm text-muted-foreground">
              {replyNotice}
            </p>
          )}
          {answering && (
            <div className="flex items-start gap-2 rounded-md bg-muted/60 px-2 py-1.5 text-sm">
              <Reply aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 text-muted-foreground">
                <strong className="font-semibold text-foreground">{name(answering.author)}</strong>:{" "}
                {quoteLine(answering.text)}
              </span>
              <IconAction
                icon={X}
                label={`Cancel the reply to ${name(answering.author)}'s comment`}
                onClick={() => {
                  setAnswering(null);
                  // The button goes with the quote: focus goes to the box, not the page.
                  focusBox();
                }}
              />
            </div>
          )}
          <WritePreview
            // Starting or ending a reply to a comment opens the Write tab, to type.
            key={answeringId ?? "update"}
            value={text}
            ctx={ctx}
            label={boxLabel}
          >
            <div ref={textBox} className="contents">
              <RefTextarea
                id={`${id}-text`}
                value={text}
                maxLength={STANDUP_REPLY_MAX}
                compact
                placeholder="Type # for an issue, ! for a merge request, @ for someone. Markdown works."
                onChange={setText}
                choices={choices}
                people={people}
                groupPath={group}
                onFiles={attach.onFiles}
              />
            </div>
          </WritePreview>
          {c.error && (
            <p role="alert" className="text-sm text-warn-ink">
              {c.error}
            </p>
          )}
          {!c.mine && c.asking && !c.myHelp && !answering && (
            <div className="flex items-center gap-2">
              <Checkbox
                id={`${id}-help`}
                checked={offerHelp}
                onCheckedChange={(v) => setOfferHelp(v === true)}
              />
              {/* The whole row is the target: 44 px tall. */}
              <Label htmlFor={`${id}-help`} className="min-h-11 flex-1 font-normal">
                I'm helping with this (shown as I'll help)
              </Label>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {attach.button}
            {/* Not while the line above offers it (#569 review): one I'll help at a time. */}
            {!c.mine && (c.myHelp || (c.asking && c.helping.length > 0)) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                aria-pressed={Boolean(c.myHelp)}
                disabled={c.busy}
                onClick={() => {
                  // Taken back: the reply box doesn't offer it again by itself (#569 review).
                  if (c.myHelp) setOfferHelp(false);
                  void (c.myHelp ? c.remove(c.myHelp) : c.add("help"));
                }}
              >
                {c.myHelp ? "Helping (undo)" : "I'll help"}
              </Button>
            )}
            {!c.mine && c.seenToggle && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                disabled={c.busy}
                onClick={c.toggleSeen}
              >
                {/* As in email: the action says what it will do (#193). */}
                {c.mySeen ? (
                  <>
                    <EyeOff aria-hidden="true" />
                    Mark as unseen
                  </>
                ) : (
                  <>
                    <Eye aria-hidden="true" />
                    Mark as seen
                  </>
                )}
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              className="ml-auto min-h-11"
              disabled={c.busy || attach.busy || !text.trim()}
            >
              Comment
            </Button>
            {/* After Comment (#508 review): its suggestion opens below the row's actions. */}
            <RefineText group={group} kind="reply" text={text} ctx={ctx} onUse={setText} />
          </div>
        </form>
      </section>
    </div>
  );
}
