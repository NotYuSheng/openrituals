import type { RefContext } from "@openrituals/shared";
import { Download, FileText } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Markdown } from "./Markdown.js";

/** Past this, showing a file would stall the page; it's downloaded instead. */
const MAX_BYTES = 1024 * 1024;

/** A file's text without the settings block (front matter) some tools keep at the top. */
export const withoutFrontMatter = (text: string) =>
  text.replace(
    /^\uFEFF?---[ \t]*\r?\n(?:[\w-]+:.*\r?\n|[ \t#-].*\r?\n|\r?\n)+---[ \t]*(?:\r?\n|$)/,
    "",
  );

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
  if (res.status === 404) return { problem: "This file was deleted." };
  if (res.status === 401) return { problem: "You're signed out. Sign in again to read this file." };
  if (!res.ok) return { problem: "This file couldn't be opened. Close it and try again." };
  const tooBig = { problem: "This file is too large to show here. Download it to read it." };
  if (Number(res.headers.get("content-length")) > MAX_BYTES) {
    await res.body?.cancel();
    return tooBig;
  }
  const body = await res.blob();
  return body.size > MAX_BYTES ? tooBig : { text: withoutFrontMatter(await body.text()) };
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
          // Room to press it (44px) without making its line taller.
          className="relative inline-flex max-w-full items-center gap-1 text-left text-primary underline underline-offset-2 before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-['']"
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
        <Markdown
          file
          text={shown.text}
          // A bare #12 in a file means what the file names, not the tickets picked beside it.
          ctx={{ ...(ctx ?? NO_REFS), defaultProject: null }}
        />
      ) : (
        <p className="text-muted-foreground">This file is empty.</p>
      )}
    </section>
  );
}
