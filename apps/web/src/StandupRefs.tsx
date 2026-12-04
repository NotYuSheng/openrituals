import { linkRefs, type RefContext, sharedProject, shortRef } from "@openrituals/shared";
import { type KeyboardEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/** Something a standup can mention: an issue (#) or a merge request (!). */
export interface RefChoice {
  ref: string;
  projectPath: string;
  title: string;
  webUrl: string;
  kind: "issue" | "mr";
  /** The person's own (assigned, or written), listed first. */
  mine: boolean;
}

/** GitLab's address, from any item's web URL (…/my-team/core/-/issues/1 → its origin part). */
function gitlabBase(choices: readonly RefChoice[]): string | null {
  for (const c of choices) {
    const at = c.webUrl.indexOf(`/${c.projectPath}/-/`);
    if (at > 0) return c.webUrl.slice(0, at);
  }
  return null;
}

/** What references in someone's standup resolve against (#112). */
export function refContext(choices: readonly RefChoice[], tickets: readonly string[]): RefContext {
  return {
    gitlabUrl: gitlabBase(choices),
    projects: [...new Set(choices.map((c) => c.projectPath))],
    defaultProject: sharedProject(tickets),
  };
}

/** Standup text with #12, !34 and core#12 as links to GitLab. */
export function LinkedText({ text, ctx }: { text: string; ctx: RefContext }) {
  return (
    <>
      {linkRefs(text, ctx).map((p, i) =>
        p.ref ? (
          <a
            // Parts are positional and never reordered.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            key={i}
            href={p.ref.url}
            target="_blank"
            rel="noreferrer noopener"
            className="text-primary underline underline-offset-2"
          >
            {p.text}
          </a>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional text parts
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** The `#query` or `!query` being typed just before the caret, if any. */
function typedRef(text: string, caret: number) {
  const m = /(^|[\s(])([#!])([\w-]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  return {
    kind: m[2] === "!" ? "mr" : "issue",
    query: m[3] ?? "",
    start: caret - (m[3] ?? "").length - 1,
  } as const;
}

const MAX_SHOWN = 8;

/**
 * A standup field that suggests issues after `#` and merge requests after `!` (#112), as an
 * ARIA 1.2 combobox: arrows move, Enter or Tab picks, Escape closes; typing on just carries on.
 */
export function RefTextarea({
  id,
  value,
  onChange,
  placeholder,
  choices,
  groupPath,
  describedBy,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string | undefined;
  choices: readonly RefChoice[];
  groupPath: string;
  describedBy?: string | undefined;
}) {
  const listId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [typed, setTyped] = useState<ReturnType<typeof typedRef>>(null);
  const [active, setActive] = useState(0);
  /** Where the caret goes once a picked reference is in the value. */
  const caretAfter = useRef<number | null>(null);
  // Before the browser paints (so before the next keystroke), not a frame later.
  useLayoutEffect(() => {
    if (caretAfter.current === null || !box.current) return;
    box.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  }, [value]);

  const q = typed?.query.toLowerCase() ?? "";
  const matches = typed
    ? choices
        .filter((c) => c.kind === typed.kind)
        .filter(
          (c) =>
            !q ||
            c.ref.slice(c.ref.search(/[#!]\d+$/) + 1).startsWith(q) ||
            c.title.toLowerCase().includes(q),
        )
        .sort((a, b) => Number(b.mine) - Number(a.mine))
        .slice(0, MAX_SHOWN)
    : [];
  const open = matches.length > 0;

  const look = (el: HTMLTextAreaElement) => {
    setTyped(typedRef(el.value, el.selectionStart));
    setActive(0);
  };
  const pick = (c: RefChoice) => {
    const el = box.current;
    if (!el || !typed) return;
    const insert = `${shortRef(c.ref, groupPath)} `;
    const caret = el.selectionStart;
    const next = value.slice(0, typed.start) + insert + value.slice(caret);
    caretAfter.current = typed.start + insert.length;
    onChange(next);
    setTyped(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (a + step + matches.length) % matches.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      const c = matches[active];
      if (c) {
        e.preventDefault();
        pick(c);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setTyped(null);
    }
  };

  return (
    <div className="relative">
      <Textarea
        ref={box}
        id={id}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-describedby={describedBy}
        value={value}
        maxLength={2000}
        rows={4}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          look(e.target);
        }}
        onKeyDown={onKeyDown}
        onClick={(e) => look(e.currentTarget)}
        onBlur={() => setTyped(null)}
        className="bg-card text-sm"
      />
      <ul
        id={listId}
        role="listbox"
        aria-label={typed?.kind === "mr" ? "Merge requests" : "Issues"}
        hidden={!open}
        className="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-md"
      >
        {matches.map((c, i) => (
          // A listbox option is chosen by pointer as well as by keys; focus stays in the field.
          // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the combobox
          <li
            key={c.ref}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(c)}
            className={cn(
              "flex min-h-11 cursor-pointer flex-col justify-center rounded-sm px-2 py-1",
              i === active && "bg-accent text-accent-foreground",
            )}
          >
            <span className="font-mono text-xs">{shortRef(c.ref, groupPath)}</span>
            <span className="truncate text-[13px]">{c.title}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
