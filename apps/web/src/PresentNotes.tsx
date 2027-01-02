import {
  PRESENT_NOTES_MAX,
  type PresentNotes,
  type SessionState,
  SessionStateSchema,
} from "@openrituals/shared";
import { Pencil } from "lucide-react";
import { useContext, useId, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useAttach, withLine } from "./Attach.js";
import { GitLabUrlContext } from "./GuideLink.js";
import { Markdown, WritePreview } from "./Markdown.js";
import { RefTextarea, refContext } from "./StandupRefs.js";
import { ticketRefChoices } from "./useTicketChoices.js";

type OnPost = (path: string, body: unknown) => Promise<unknown>;

interface Draft {
  text: string;
  /** When the notes it was written from were saved; null for none. */
  from: string | null;
}

/**
 * Typed and not saved, by session and person. One for the page: both steps show the same box, and
 * it's kept while another step is open.
 */
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();
function setDraft(key: string, draft: Draft | null) {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  for (const l of listeners) l();
}
const listen = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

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
  const saved = notesOf(s, username);
  const { ctx } = useNotesContext(s);
  const draft = useSyncExternalStore(listen, () => drafts.get(key));
  const edit = useRef<HTMLButtonElement>(null);
  if (editable && (draft || (startOpen && !saved))) {
    return (
      <Editor
        key={key}
        s={s}
        q={q}
        draftKey={key}
        draft={draft ?? { text: "", from: null }}
        saved={saved}
        cancellable={Boolean(draft)}
        onPost={onPost}
        onClosed={() => requestAnimationFrame(() => edit.current?.focus())}
      />
    );
  }
  return (
    <>
      {saved && <Markdown text={saved.text} ctx={ctx} />}
      {editable && (
        <Button
          ref={edit}
          size="sm"
          variant="outline"
          className="min-h-11 self-start"
          onClick={() => setDraft(key, { text: saved?.text ?? "", from: saved?.at ?? null })}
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
  draftKey,
  draft,
  saved,
  cancellable,
  onPost,
  onClosed,
}: {
  s: SessionState;
  q: string;
  draftKey: string;
  draft: Draft;
  saved: PresentNotes | undefined;
  cancellable: boolean;
  onPost: OnPost;
  onClosed: () => void;
}) {
  const id = useId();
  const { text } = draft;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { choices, ctx } = useNotesContext(s);
  // From the newest draft, for a file that finishes uploading while someone types.
  const put = (next: string | ((t: string) => string)) => {
    const now = drafts.get(draftKey) ?? draft;
    setDraft(draftKey, { ...now, text: typeof next === "function" ? next(now.text) : next });
  };
  const attach = useAttach({
    group: s.group,
    text,
    onAttached: (md) => put((t) => withLine(t, md)),
    label: "Attach a file",
  });
  // Saved from another tab or device since this was started: theirs to choose, never overwritten.
  const changed = !busy && (saved?.at ?? null) !== draft.from;
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || attach.busy || changed) return;
        setBusy(true);
        setError("");
        try {
          const raw = await onPost(`/api/v1/sessions/review/notes?${q}`, {
            text: text.trim(),
            replaces: draft.from,
          });
          const now = drafts.get(draftKey);
          if (now && now.text !== text) {
            // Typed while it was saving: kept, on top of what's just been saved.
            const at = notesOf(SessionStateSchema.parse(raw), s.me)?.at ?? null;
            setDraft(draftKey, { ...now, from: at });
          } else {
            setDraft(draftKey, null);
            onClosed();
          }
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
      {changed && (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-lg border border-border bg-surface-faint p-3"
        >
          <p className="font-semibold">
            {saved
              ? "Your notes were saved somewhere else since you started this. They now say:"
              : "Your notes were removed somewhere else since you started this."}
          </p>
          {saved && <Markdown text={saved.text} ctx={ctx} />}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11"
              onClick={() => {
                setError("");
                setDraft(draftKey, { text, from: saved?.at ?? null });
              }}
            >
              Keep what I'm writing
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11"
              disabled={attach.busy}
              onClick={() => {
                setDraft(draftKey, null);
                onClosed();
              }}
            >
              {saved ? "Use the saved notes" : "Leave them removed"}
            </Button>
          </div>
        </div>
      )}
      {error && !changed && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <Button
          type="submit"
          size="sm"
          className="min-h-11"
          disabled={busy || attach.busy || changed || text.trim() === (saved?.text ?? "")}
        >
          Save your notes
        </Button>
        {cancellable && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11"
            // A file on its way would bring back what was cancelled.
            disabled={busy || attach.busy}
            onClick={() => {
              setDraft(draftKey, null);
              onClosed();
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
