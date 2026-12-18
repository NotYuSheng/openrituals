import {
  ATTACHMENT_KINDS,
  AttachmentSchema,
  type AttachmentStatus,
  AttachmentStatusSchema,
  acceptFor,
  attachmentIds,
  attachmentKind,
  cleanFileName,
  sizeText,
} from "@openrituals/shared";
import { Paperclip } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { fetchParsed } from "./api.js";

/** Each team's attachment status, kept a minute, for the many forms on a page (#506). */
const statusCache = new Map<string, { at: number; status: Promise<AttachmentStatus | null> }>();

const CHANGED = "openrituals:attachment-status";

/**
 * Forgets a team's kept status: after its settings change, or a file is uploaded or deleted.
 * Forms already on the page read it again (#515 review), keeping what's typed in them.
 */
export function forgetAttachmentStatus(group: string) {
  statusCache.delete(group);
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: group }));
}

export function useAttachmentStatus(group: string) {
  const [status, setStatus] = useState<AttachmentStatus | null>(null);
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const changed = (e: Event) => {
      if ((e as CustomEvent<string>).detail === group) setChanges((n) => n + 1);
    };
    window.addEventListener(CHANGED, changed);
    return () => window.removeEventListener(CHANGED, changed);
  }, [group]);
  useEffect(() => {
    void changes;
    let live = true;
    const kept = statusCache.get(group);
    const entry =
      kept && Date.now() - kept.at < 60_000
        ? kept
        : {
            at: Date.now(),
            status: fetchParsed(`/api/v1/attachments?group=${encodeURIComponent(group)}`, (v) =>
              AttachmentStatusSchema.parse(v),
            ).catch(() => {
              statusCache.delete(group);
              return null;
            }),
          };
    statusCache.set(group, entry);
    void entry.status.then((v) => live && setStatus(v));
    return () => {
      live = false;
    };
  }, [group, changes]);
  return status;
}

const MB = 1024 * 1024;

/** Uploads one file to the team; the error message the API gives, else a plain one. */
async function uploadFile(group: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const r = await fetch(`/api/v1/attachments?group=${encodeURIComponent(group)}`, {
    method: "POST",
    body: form,
    credentials: "same-origin",
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.message ?? `The upload failed (${r.status})`);
  return AttachmentSchema.parse(body);
}

/**
 * Attaching files to a text (#506): a button that picks them, and `onFiles` for files pasted or
 * dropped into the box. Each is checked against the team's limits before it's sent, uploaded,
 * and its Markdown added to the text. Nothing shows where attachments are off.
 */
export function useAttach({
  group,
  text,
  onAttached,
  label = "Attach a file",
  session,
  quietLimits = false,
}: {
  group: string;
  /** The text the files go in, to count what it links already. */
  text: string;
  /** Adds the Markdown that links the file. */
  onAttached: (markdown: string) => void;
  label?: string;
  /**
   * What's being written (a reply, an edit of one message): when it changes, an upload still
   * going is dropped (#515 review), not added to the next one.
   */
  session?: unknown;
  /**
   * Where room is short (the team conversation's pop-up, #561): the limits are said to screen
   * readers and on hover, not shown; what happens (an upload, an error) still shows.
   */
  quietLimits?: boolean;
}): {
  button: ReactNode;
  /** A file is still uploading: the form waits before sending (#515 review). */
  busy: boolean;
  /** Files pasted or dropped: into `into` when given (that field), else as onAttached. */
  onFiles: ((files: File[], into?: (markdown: string) => void) => void) | undefined;
} {
  const status = useAttachmentStatus(group);
  const input = useRef<HTMLInputElement>(null);
  // Files still uploading, counted against the files per item (#515 review).
  const [pending, setPending] = useState(0);
  const pendingNow = useRef(0);
  const busy = pending > 0;
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    pendingNow.current = 0;
    setPending(0);
    setMessage("");
  }, [session]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const statusId = useId();
  const limits = status?.limits;
  const linked = attachmentIds(text).length;

  const onFiles = useCallback(
    async (files: File[], into: (markdown: string) => void = onAttached) => {
      if (!limits) return;
      setError(false);
      // Said before sending (#506): count, kind and size.
      const room = limits.maxPerItem - linked - pendingNow.current;
      if (files.length > room) {
        setError(true);
        setMessage(
          room > 0
            ? `You can add ${room} more ${room === 1 ? "file" : "files"} here (at most ${limits.maxPerItem}).`
            : `At most ${limits.maxPerItem} files in one update, reply or message.`,
        );
        return;
      }
      for (const f of files) {
        const name = cleanFileName(f.name || "pasted.png");
        const kind = attachmentKind(name);
        if (!kind || !limits.kinds.includes(kind)) {
          setError(true);
          setMessage(`${name}: this team doesn't take that kind of file.`);
          return;
        }
        if (f.size > limits.maxFileMb * MB) {
          setError(true);
          setMessage(
            `${name} is ${sizeText(f.size)}; files can be at most ${limits.maxFileMb} MB.`,
          );
          return;
        }
      }
      const mine = generation.current;
      const settle = (n: number) => {
        if (generation.current !== mine) return;
        pendingNow.current -= n;
        setPending(pendingNow.current);
      };
      pendingNow.current += files.length;
      setPending(pendingNow.current);
      let left = files.length;
      try {
        for (const f of files) {
          // A pasted screenshot comes as image.png; name it so it's told apart.
          const named =
            f.name && f.name !== "image.png"
              ? f
              : new File(
                  [f],
                  `screenshot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.png`,
                  {
                    type: f.type,
                  },
                );
          setMessage(`Uploading ${named.name}…`);
          const a = await uploadFile(group, named);
          // That reply or edit was closed meanwhile: not added to the next one.
          if (generation.current !== mine) return;
          into(a.markdown);
          left--;
          settle(1);
          setMessage(`Attached ${a.name}.`);
        }
        forgetAttachmentStatus(group);
      } catch (err) {
        if (generation.current !== mine) return;
        setError(true);
        setMessage((err as Error).message);
      } finally {
        settle(left);
      }
    },
    [group, limits, linked, onAttached],
  );

  if (!status?.available || !limits) return { button: null, busy, onFiles: undefined };
  const kinds = limits.kinds.length ? limits.kinds : [...ATTACHMENT_KINDS];
  return {
    busy,
    onFiles: (files, into) => void onFiles(files, into),
    button: (
      <span className="inline-flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept={acceptFor(kinds)}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = "";
            if (files.length) void onFiles(files);
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11"
          disabled={busy}
          aria-describedby={statusId}
          title={`Up to ${limits.maxPerItem} files, ${limits.maxFileMb} MB each; or paste or drop them in the box`}
          onClick={() => input.current?.click()}
        >
          <Paperclip aria-hidden="true" />
          {busy ? "Uploading…" : label}
        </Button>
        <span
          id={statusId}
          role="status"
          className={cn(
            error ? "text-sm text-destructive" : "text-sm text-muted-foreground",
            quietLimits && !message && "sr-only",
          )}
        >
          {/* The limits, said before anything is picked (#506). */}
          {message ||
            `Up to ${limits.maxPerItem} files, ${limits.maxFileMb} MB each; or paste or drop them in`}
        </span>
      </span>
    ),
  };
}

/** Adds a line to a text, on its own line. */
export const withLine = (text: string, line: string) =>
  text && !text.endsWith("\n") ? `${text}\n${line}` : `${text}${line}`;
