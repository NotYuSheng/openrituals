import {
  type TeamConversation,
  TeamConversationSchema,
  type TeamMessage,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { fetchParsed, send } from "./api.js";
import { Markdown } from "./Markdown.js";
import { type PersonChoice, type RefChoice, RefTextarea, refContext } from "./StandupRefs.js";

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
  me,
  lead,
  refTeam,
}: {
  group: string;
  milestone: string | null;
  me: number;
  lead: boolean;
  refTeam: RefTeam;
}) {
  const id = useId();
  const [data, setData] = useState<TeamConversation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  // From a notification's link (?message=): shown and marked.
  const [target] = useState(() => new URLSearchParams(window.location.search).get("message"));
  const load = useCallback(() => {
    const q = new URLSearchParams({ group, ...(milestone && { milestone }) });
    fetchParsed(`/api/v1/team-conversation?${q}`, (v) => TeamConversationSchema.parse(v))
      .then((v) => {
        setData(v);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [group, milestone]);
  useEffect(load, [load]);
  useEffect(() => {
    if (target && data)
      document.getElementById(`msg-${target}`)?.scrollIntoView({ block: "center" });
  }, [target, data]);

  const post = async (text: string, replyTo: string | null) => {
    setBusy(true);
    setStatus("");
    try {
      await send("POST", `/api/v1/team-conversation/messages?group=${encodeURIComponent(group)}`, {
        text,
        milestone,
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
      {error && (
        <p role="alert" className="text-warn-ink">
          Team conversation: {error}
        </p>
      )}
      {data && top.length === 0 && (
        <p className="text-muted-foreground">Nothing yet this sprint.</p>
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
                marked={m.id === target}
                author={person(m.author)}
                personOf={person}
                reactions={data?.reactions ?? []}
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
                        marked={a.id === target}
                        author={person(a.author)}
                        personOf={person}
                        reactions={data?.reactions ?? []}
                        ctx={ctx}
                        refTeam={refTeam}
                        onChanged={load}
                        onReply={(text) => post(text, m.id)}
                      />
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ol>
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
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
          maxLength={5000}
          placeholder="A note for everyone: Markdown works, @name tells them"
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="min-h-11" disabled={busy || !draft.trim()}>
            {busy ? "Posting…" : "Post to the team"}
          </Button>
          <span aria-live="polite" className="text-sm text-warn-ink">
            {status}
          </span>
        </div>
      </form>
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
  ctx: ReturnType<typeof refContext>;
  refTeam: RefTeam;
  onChanged: () => void;
  onReply: (text: string) => Promise<boolean>;
}) {
  const id = useId();
  const [mode, setMode] = useState<"read" | "reply" | "edit">("read");
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const mine = m.author === me;
  const base = `/api/v1/team-conversation/messages/${m.id}`;
  const q = `?group=${encodeURIComponent(group)}`;
  const act = async (f: () => Promise<unknown>) => {
    setStatus("");
    try {
      await f();
      onChanged();
      return true;
    } catch (err) {
      setStatus((err as Error).message);
      return false;
    }
  };
  const name = author?.name ?? "Someone who's left";
  return (
    <article
      id={`msg-${m.id}`}
      aria-label={`${name}, ${when(m.createdAt)}`}
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border border-border p-3",
        marked && "border-primary ring-2 ring-primary/30",
      )}
    >
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Avatar name={name} url={author?.avatarUrl ?? null} size={24} />
        <strong>{name}</strong>
        <span className="text-muted-foreground">
          {when(m.createdAt)}
          {m.editedAt ? " · edited" : ""}
        </span>
      </p>
      {mode === "edit" ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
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
            maxLength={5000}
          />
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={!text.trim()}>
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
          </div>
        </form>
      ) : (
        <Markdown text={m.text} ctx={ctx} />
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {reactions.map((emoji) => {
          const by = m.reactions.find((r) => r.emoji === emoji)?.authors ?? [];
          const minePressed = by.includes(me);
          if (!by.length && !minePressed) return null;
          return (
            <Button
              key={emoji}
              type="button"
              variant="outline"
              aria-pressed={minePressed}
              title={by.map((u) => personOf(u)?.name ?? "someone").join(", ")}
              className={cn("min-h-11 px-2.5", minePressed && "border-primary bg-accent")}
              onClick={() =>
                act(() => send("PUT", `${base}/reactions${q}`, { emoji, on: !minePressed }))
              }
            >
              {emoji} {by.length}
              <span className="sr-only">
                {minePressed ? ", yours: take it back" : `, react ${emoji}`}
              </span>
            </Button>
          );
        })}
        <label htmlFor={`${id}-react`} className="sr-only">
          React to {name}'s message
        </label>
        <select
          id={`${id}-react`}
          className="h-11 rounded-md border border-input bg-card px-2 text-sm"
          value=""
          onChange={(e) => {
            const emoji = e.target.value;
            if (emoji) act(() => send("PUT", `${base}/reactions${q}`, { emoji, on: true }));
          }}
        >
          <option value="">React…</option>
          {reactions.map((emoji) => (
            <option key={emoji} value={emoji}>
              {emoji}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11"
          onClick={() => {
            setText("");
            setMode("reply");
          }}
        >
          Reply<span className="sr-only"> to {name}</span>
        </Button>
        {mine && (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            onClick={() => {
              setText(m.text);
              setMode("edit");
            }}
          >
            Edit<span className="sr-only"> your message</span>
          </Button>
        )}
        {(mine || lead) && (
          <Button
            type="button"
            variant="ghost"
            className="min-h-11"
            onClick={() => {
              if (window.confirm("Delete this message? Answers to it stay."))
                act(() => send("DELETE", `${base}${q}`));
            }}
          >
            Delete<span className="sr-only"> {mine ? "your" : `${name}'s`} message</span>
          </Button>
        )}
      </div>
      {mode === "reply" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (text.trim() && (await onReply(text.trim()))) setMode("read");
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
            maxLength={5000}
            compact
          />
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={!text.trim()}>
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
          </div>
        </form>
      )}
      <p aria-live="polite" className="text-sm text-warn-ink">
        {status}
      </p>
    </article>
  );
}
