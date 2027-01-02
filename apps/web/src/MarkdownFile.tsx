import type { RefContext } from "@openrituals/shared";
import { Download, FileText } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Markdown } from "./Markdown.js";

/** Past this, laying the page out would hold the browser up for seconds; it's downloaded instead. */
const MAX_BYTES = 200 * 1024;

/**
 * A file's text without the settings block (front matter) some tools keep at the top: from a
 * first line of --- with a "key:" under it, to the next ---. Anything else is left as written.
 */
export function withoutFrontMatter(text: string): string {
  const lines = text.split("\n");
  const rule = (l: string | undefined) => l !== undefined && /^---\s*$/.test(l);
  if (!rule(lines[0]) || !/^[\w-]+:(\s|$)/.test(lines[1] ?? "")) return text;
  const end = lines.findIndex((l, i) => i > 0 && rule(l));
  return end < 0 ? text : lines.slice(end + 1).join("\n");
}

/** A file's text; some Windows tools write UTF-16, and say so in the first bytes. */
export function decodeFile(bytes: Uint8Array): string {
  const utf16 =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : null;
  return new TextDecoder(utf16 ?? "utf-8").decode(bytes);
}

const NO_REFS: RefContext = {
  gitlabUrl: null,
  projects: [],
  groupPath: null,
  defaultProject: null,
};

type Shown = { text: string } | { problem: string } | null;

async function read(href: string, signal: AbortSignal): Promise<Shown> {
  const res = await fetch(href, { credentials: "same-origin", signal });
  if (res.status === 410)
    return { problem: "This file has expired: the team keeps files for a set time." };
  if (res.status === 404) return { problem: "This file was deleted, or you can't see it." };
  if (res.status === 401) return { problem: "You're signed out. Sign in again to read this file." };
  if (res.status === 403) return { problem: "Only the team's people can open this file." };
  if (!res.ok) return { problem: "This file couldn't be opened. Close it and try again." };
  const tooBig = { problem: "This file is too large to show here. Download it to read it." };
  if (Number(res.headers.get("content-length")) > MAX_BYTES) {
    await res.body?.cancel();
    return tooBig;
  }
  const body = await res.blob();
  return body.size > MAX_BYTES
    ? tooBig
    : { text: withoutFrontMatter(decodeFile(new Uint8Array(await body.arrayBuffer()))) };
}

/** An attached Markdown file: its name, which opens it formatted, to read or to present. */
export function MarkdownFile({
  href,
  name,
  ctx,
  children,
}: {
  href: string;
  name: string;
  ctx: RefContext | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 max-w-full items-center gap-1 text-left text-primary underline underline-offset-2"
        >
          <FileText className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{children}</span>
        </button>
      </DialogTrigger>
      <DialogContent
        className="flex h-[calc(100dvh-2rem)] flex-col gap-0 p-0 sm:max-w-[min(72rem,calc(100%-2rem))]"
        // What's behind it (a message, a form) never hears keys or presses meant for the file.
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border py-2 pr-14 pl-4 sm:pl-6">
          <DialogTitle className="min-w-0 flex-1 leading-snug break-words">{name}</DialogTitle>
          <DialogDescription className="sr-only">An attached file, to read here</DialogDescription>
          <Button asChild variant="outline" size="sm" className="min-h-11">
            <a href={href}>
              <Download aria-hidden="true" />
              Download
            </a>
          </Button>
        </div>
        <FileBody href={href} name={name} ctx={ctx} />
      </DialogContent>
    </Dialog>
  );
}

function FileBody({ href, name, ctx }: { href: string; name: string; ctx: RefContext | null }) {
  const [shown, setShown] = useState<Shown>(null);
  // As it was when opened: the page behind may draw itself every second (a session's timer).
  const [opened] = useState(ctx ?? NO_REFS);
  const text = shown && "text" in shown ? shown.text : "";
  const page = useMemo(
    () => (
      // A bare #12 in a file means what the file names, not the tickets picked beside it.
      <Markdown
        file
        text={text}
        ctx={{ ...opened, defaultProject: null, pickedManyProjects: false }}
      />
    ),
    [text, opened],
  );
  useEffect(() => {
    const stop = new AbortController();
    read(href, stop.signal)
      .catch((): Shown => ({ problem: "This file couldn't be opened. Check your connection." }))
      .then((s) => {
        if (!stop.signal.aborted) setShown(s);
      });
    return () => stop.abort();
  }, [href]);
  return (
    <section
      aria-label={name}
      tabIndex={0}
      className="min-h-0 flex-1 overflow-y-auto rounded-b-lg px-4 -outline-offset-2 py-5 text-base sm:px-10 sm:text-lg"
    >
      {!shown ? (
        <p role="status" className="text-muted-foreground">
          Opening the file…
        </p>
      ) : "problem" in shown ? (
        <p role="alert">{shown.problem}</p>
      ) : shown.text.trim() ? (
        page
      ) : (
        <p className="text-muted-foreground">This file is empty.</p>
      )}
    </section>
  );
}
