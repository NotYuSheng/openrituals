import { PRESENT_NOTES_MAX, type SessionState } from "@openrituals/shared";
import { Pencil } from "lucide-react";
import { useContext, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useAttach, withLine } from "./Attach.js";
import { GitLabUrlContext } from "./GuideLink.js";
import { Markdown, WritePreview } from "./Markdown.js";
import { RefTextarea, refContext } from "./StandupRefs.js";
import { ticketRefChoices } from "./useTicketChoices.js";

type OnPost = (path: string, body: unknown) => Promise<unknown>;

/** Typed and not saved, by session and person: kept while another step is open. */
const unsaved = new Map<string, string>();

const notesOf = (s: SessionState, username: string) =>
  Object.values(s.review.presenting).find(
    (n) => n.username.toLowerCase() === username.toLowerCase(),
  );

function useNotesContext(s: SessionState) {
  const gitlabUrl = useContext(GitLabUrlContext);
  const choices = ticketRefChoices(
    s.tickets.map((t) => ({ ...t, projectPath: t.ref.replace(/#\d+$/, "") })),
    [],
    s.me,
  );
  const ctx = refContext(
    { choices, projects: [], groupPath: s.group, people: s.people.map((p) => p.username) },
    [],
  );
  return { choices, ctx: { ...ctx, gitlabUrl: ctx.gitlabUrl ?? gitlabUrl } };
}

/** Before the session: what you want to say and show on your turn. */
export function MyNotes({ s, q, onPost }: { s: SessionState; q: string; onPost: OnPost }) {
  const id = useId();
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <h4 id={`${id}-h`} className="text-[15px] font-bold">
        Your notes to present
      </h4>
      <p className="text-ink-2">
        What you want to say and show on your turn. They open with your tickets at Each person's
        work, and the team can read them before.
      </p>
      <Notes s={s} q={q} username={s.me} editable startOpen onPost={onPost} />
    </section>
  );
}

/** On someone's turn: their notes and files, before their tickets. Nothing when they wrote none. */
export function PersonNotes({
  s,
  q,
  username,
  present,
  onPost,
}: {
  s: SessionState;
  q: string;
  username: string;
  /** On the shared screen: to read, not to change. */
  present: boolean;
  onPost: OnPost;
}) {
  const id = useId();
  const mine = username.toLowerCase() === s.me.toLowerCase();
  const editable = mine && !present;
  if (!notesOf(s, username) && !editable) return null;
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-lg border border-border bg-surface-faint p-3"
    >
      <h6 id={`${id}-h`} className="font-bold">
        {mine ? "Your notes to present" : "Notes to present"}
      </h6>
      <Notes s={s} q={q} username={username} editable={editable} onPost={onPost} />
    </section>
  );
}

function Notes({
  s,
  q,
  username,
  editable,
  startOpen = false,
  onPost,
}: {
  s: SessionState;
  q: string;
  username: string;
  editable: boolean;
  /** With nothing written yet, the box is open. */
  startOpen?: boolean;
  onPost: OnPost;
}) {
  const key = `${s.group}\n${s.milestone.id}\n${username.toLowerCase()}`;
  const saved = notesOf(s, username)?.text ?? "";
  const { ctx } = useNotesContext(s);
  const [editing, setEditing] = useState(unsaved.has(key));
  const edit = useRef<HTMLButtonElement>(null);
  if (editable && (editing || (startOpen && !saved))) {
    return (
      <Editor
        key={key}
        s={s}
        q={q}
        store={key}
        saved={saved}
        onPost={onPost}
        onClose={
          saved || !startOpen
            ? () => {
                setEditing(false);
                requestAnimationFrame(() => edit.current?.focus());
              }
            : undefined
        }
        onSaved={() => {
          setEditing(false);
          requestAnimationFrame(() => edit.current?.focus());
        }}
      />
    );
  }
  return (
    <>
      {saved && <Markdown text={saved} ctx={ctx} />}
      {editable && (
        <Button
          ref={edit}
          size="sm"
          variant="outline"
          className="min-h-11 self-start"
          onClick={() => setEditing(true)}
        >
          <Pencil aria-hidden="true" />
          {saved ? "Edit your notes" : "Add notes and files"}
        </Button>
      )}
    </>
  );
}

function Editor({
  s,
  q,
  store,
  saved,
  onPost,
  onClose,
  onSaved,
}: {
  s: SessionState;
  q: string;
  /** Where what's typed is kept until it's saved. */
  store: string;
  saved: string;
  onPost: OnPost;
  onClose: (() => void) | undefined;
  onSaved: () => void;
}) {
  const id = useId();
  const [text, setText] = useState(unsaved.get(store) ?? saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { choices, ctx } = useNotesContext(s);
  // The newest text, for a file that finishes uploading while someone types.
  const latest = useRef(text);
  const put = (next: string | ((t: string) => string)) => {
    const v = typeof next === "function" ? next(latest.current) : next;
    latest.current = v;
    if (v === saved) unsaved.delete(store);
    else unsaved.set(store, v);
    setText(v);
  };
  const attach = useAttach({
    group: s.group,
    text,
    onAttached: (md) => put((t) => withLine(t, md)),
    label: "Attach a file",
  });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || attach.busy) return;
        setBusy(true);
        setError("");
        try {
          await onPost(`/api/v1/sessions/review/notes?${q}`, { text: text.trim() });
          unsaved.delete(store);
          onSaved();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Label htmlFor={`${id}-t`} className="sr-only">
        Your notes to present
      </Label>
      <WritePreview value={text} ctx={ctx} label="Your notes to present">
        <RefTextarea
          id={`${id}-t`}
          value={text}
          onChange={put}
          placeholder="What you'll show, what you learned, what to ask the team"
          choices={choices}
          people={s.people}
          groupPath={s.group}
          maxLength={PRESENT_NOTES_MAX}
          onFiles={attach.onFiles}
        />
      </WritePreview>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <Button
          type="submit"
          size="sm"
          className="min-h-11"
          disabled={busy || attach.busy || text.trim() === saved}
        >
          Save your notes
        </Button>
        {onClose && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              unsaved.delete(store);
              onClose();
            }}
          >
            Cancel
          </Button>
        )}
        {attach.button}
      </div>
    </form>
  );
}
