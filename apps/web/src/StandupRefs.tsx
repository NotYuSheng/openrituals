import {
  linkRefs,
  pickedProjects,
  type RefContext,
  STANDUP_TEXT_MAX,
  shortRef,
} from "@openrituals/shared";
import {
  type ClipboardEvent,
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { CharLimit } from "@/components/ui/char-limit";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { RefTitleText } from "./RefTitle.js";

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

/**
 * What references in someone's standup resolve against (#112): the group's projects (the same
 * list the server uses for chat posts) and the poster's own picked tickets, never the viewer's.
 */
export function refContext(
  team: {
    choices: readonly RefChoice[];
    projects: readonly string[];
    groupPath: string;
    /** Team members' usernames, so @mentions link (#134). */
    people?: readonly string[];
  },
  tickets: readonly string[],
): RefContext {
  return {
    gitlabUrl: gitlabBase(team.choices),
    projects: [...new Set([...team.projects, ...team.choices.map((c) => c.projectPath)])],
    groupPath: team.groupPath,
    ...pickedProjects(tickets),
    people: team.people ?? [],
  };
}

/** Standup text with #12, !34, core#12 and @name as links to GitLab. */
export function LinkedText({ text, ctx }: { text: string; ctx: RefContext }) {
  return (
    <>
      {linkRefs(text, ctx).map((p, i) =>
        p.ref || p.mention ? (
          // Parts are positional and never reordered.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <Fragment key={i}>
            <a
              href={p.ref?.url ?? p.mention?.url}
              target="_blank"
              rel="noreferrer noopener"
              className="text-primary underline underline-offset-2"
            >
              {p.text}
            </a>
            {/* A ticket's title after its number (#221). */}
            {p.ref && (
              <RefTitleText
                group={ctx.groupPath}
                refText={`${p.ref.projectPath}${p.ref.kind === "mr" ? "!" : "#"}${p.ref.iid}`}
              />
            )}
          </Fragment>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: positional text parts
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** Someone a standup can @mention (#186). */
export interface PersonChoice {
  username: string;
  name: string;
}

/** The `#query`, `!query` or `@query` being typed just before the caret, if any. */
export function typedRef(text: string, caret: number) {
  const m = /(^|[\s(])([#!@])([\w.-]*)$/.exec(text.slice(0, caret));
  if (!m) return null;
  return {
    kind: m[2] === "!" ? "mr" : m[2] === "@" ? "person" : "issue",
    query: m[3] ?? "",
    start: caret - (m[3] ?? "").length - 1,
  } as const;
}

/** One suggestion in the list, whatever its kind. */
interface Suggestion {
  key: string;
  /** What picking it writes. */
  insert: string;
  label: string;
  detail: string;
  /** What, typed in full, picks it with Tab: the number, or the username. */
  exact: string;
  /** A ticket's reference is code-like; a person's name isn't. */
  mono: boolean;
}

/**
 * People matching what's typed after @ (#186): username or name starting with it first, then
 * containing it; alphabetical within each.
 */
export function peopleMatching(people: readonly PersonChoice[], query: string): PersonChoice[] {
  const q = query.toLowerCase();
  const rank = (p: PersonChoice) =>
    !q || p.username.toLowerCase().startsWith(q) || p.name.toLowerCase().startsWith(q)
      ? 0
      : p.username.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)
        ? 1
        : 2;
  return people
    .filter((p) => rank(p) < 2)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

const MAX_SHOWN = 8;

/**
 * A standup field that suggests issues after `#` and merge requests after `!` (#112), as an
 * ARIA 1.2 combobox: arrows choose and Enter picks (otherwise Enter is a new line), Tab picks a
 * single exact number, Escape closes; typing on just carries on.
 */
export function RefTextarea({
  id,
  value,
  onChange,
  placeholder,
  choices,
  groupPath,
  describedBy,
  required = false,
  maxLength = STANDUP_TEXT_MAX,
  people = [],
  compact = false,
  docked = false,
  onFiles,
}: {
  /** Files pasted or dropped in (#506): uploaded and linked, where attachments are on. */
  onFiles?: ((files: File[]) => void) | undefined;
  /** Who @ suggests (#186); the team's people. */
  people?: readonly PersonChoice[];
  /** A shorter box, for a comment or reply. */
  compact?: boolean;
  /**
   * At the foot of a panel that doesn't grow (the team conversation, #562 review): the box grows
   * to a third of the window at most, then scrolls, and the # ! @ list opens above it.
   * Whoever docks it shows the count, as `<id>-count` (#616): here it would take a row.
   */
  docked?: boolean;
  /** The API's limit for this field (#179: notes take more). */
  maxLength?: number;
  id: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string | undefined;
  choices: readonly RefChoice[];
  groupPath: string;
  describedBy?: string | undefined;
  /** Announced as required (#157). */
  required?: boolean;
}) {
  const listId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [typed, setTyped] = useState<ReturnType<typeof typedRef>>(null);
  const [active, setActive] = useState(0);
  /** Whether the person chose a suggestion with the arrows; else Enter is a new line. */
  const [chosen, setChosen] = useState(false);
  /** Where the caret goes once a picked reference is in the value. */
  const caretAfter = useRef<number | null>(null);
  // Before the browser paints (so before the next keystroke), not a frame later.
  useLayoutEffect(() => {
    if (caretAfter.current === null || !box.current) return;
    box.current.setSelectionRange(caretAfter.current, caretAfter.current);
    caretAfter.current = null;
  }, [value]);

  const q = typed?.query.toLowerCase() ?? "";
  const iid = (c: RefChoice) => c.ref.slice(c.ref.search(/[#!]\d+$/) + 1);
  // Best first: the exact number typed, then numbers starting with it, then title matches;
  // yours before others; lower numbers first. A fixed order, so Enter is predictable.
  const rank = (c: RefChoice) => (iid(c) === q ? 0 : q && iid(c).startsWith(q) ? 1 : 2);
  const matches: Suggestion[] = !typed
    ? []
    : typed.kind === "person"
      ? peopleMatching(people, q)
          .slice(0, MAX_SHOWN)
          .map((p) => ({
            key: p.username,
            insert: `@${p.username} `,
            label: p.name,
            detail: `@${p.username}`,
            exact: p.username.toLowerCase(),
            mono: false,
          }))
      : choices
          .filter((c) => c.kind === typed.kind)
          .filter((c) => !q || iid(c).startsWith(q) || c.title.toLowerCase().includes(q))
          .sort(
            (a, b) =>
              rank(a) - rank(b) ||
              Number(b.mine) - Number(a.mine) ||
              Number(iid(a)) - Number(iid(b)),
          )
          .slice(0, MAX_SHOWN)
          .map((c) => ({
            key: c.ref,
            insert: `${shortRef(c.ref, groupPath)} `,
            label: shortRef(c.ref, groupPath),
            detail: c.title,
            exact: iid(c),
            mono: true,
          }));
  // Enter picks only what the person chose with the arrows (else it's a new line); Tab also
  // takes the one suggestion with exactly what was typed, if there's just one.
  const exact = q ? matches.filter((c) => c.exact === q) : [];
  const pickFor = (key: string) =>
    chosen ? matches[active] : key === "Tab" && exact.length === 1 ? exact[0] : undefined;
  const open = matches.length > 0;
  // In a scrolling panel (the team conversation, #538) they'd open past its edge.
  useEffect(() => {
    const list = open ? document.getElementById(listId) : null;
    if (list?.closest("[data-scroll-panel]")) list.scrollIntoView({ block: "nearest" });
  }, [open, listId]);

  const look = (el: HTMLTextAreaElement) => {
    const next = typedRef(el.value, el.selectionStart);
    // Same reference still being typed: keep the place in the list.
    if (next?.start !== typed?.start || next?.kind !== typed?.kind) {
      setActive(0);
      setChosen(false);
    }
    setTyped(next);
  };
  const pick = (c: Suggestion) => {
    const el = box.current;
    if (!el || !typed) return;
    const insert = c.insert;
    const caret = el.selectionStart;
    // The caret left the reference being typed: don't splice text that isn't there any more.
    if (caret <= typed.start) {
      setTyped(null);
      return;
    }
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
      setActive((a) =>
        chosen ? (a + step + matches.length) % matches.length : step > 0 ? 0 : matches.length - 1,
      );
      setChosen(true);
    } else if (e.key === "Enter" || e.key === "Tab") {
      const c = pickFor(e.key);
      if (c) {
        e.preventDefault();
        pick(c);
      } else {
        // Nothing chosen: Enter is a new line and Tab moves on, as in any field.
        setTyped(null);
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setTyped(null);
    }
  };

  return (
    <>
      <div className="relative">
        <Textarea
          noCount
          ref={box}
          id={id}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && chosen ? `${listId}-${active}` : undefined}
          aria-describedby={[describedBy, `${id}-count`].filter(Boolean).join(" ")}
          aria-required={required || undefined}
          value={value}
          maxLength={maxLength}
          {...(onFiles && {
            onPaste: (e: ClipboardEvent<HTMLTextAreaElement>) => {
              const files = [...e.clipboardData.files];
              if (files.length === 0) return;
              e.preventDefault();
              onFiles(files);
            },
            onDragOver: (e: DragEvent<HTMLTextAreaElement>) => {
              if (e.dataTransfer.types.includes("Files")) e.preventDefault();
            },
            onDrop: (e: DragEvent<HTMLTextAreaElement>) => {
              const files = [...e.dataTransfer.files];
              if (files.length === 0) return;
              e.preventDefault();
              onFiles(files);
            },
          })}
          rows={compact ? 2 : 4}
          placeholder={placeholder}
          onChange={(e) => {
            onChange(e.target.value);
            look(e.target);
          }}
          onKeyDown={onKeyDown}
          onClick={(e) => look(e.currentTarget)}
          // Caret moves by arrows, Home or End re-read what's being typed (or close the list).
          onSelect={(e) => look(e.currentTarget)}
          onBlur={() => setTyped(null)}
          // The kit textarea grows with its text; start it tall enough to write a few lines.
          className={cn(
            "bg-card text-sm",
            // Docked under a conversation: one line until there's more to write (#612).
            docked ? "min-h-11" : compact ? "min-h-16" : "min-h-36",
            docked && "max-h-[30dvh] overflow-y-auto",
          )}
        />
        <ul
          id={listId}
          role="listbox"
          aria-label={
            typed?.kind === "mr" ? "Merge requests" : typed?.kind === "person" ? "People" : "Issues"
          }
          hidden={!open}
          className={cn(
            "absolute inset-x-0 z-20 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-md",
            docked ? "bottom-full mb-1 max-h-[min(18rem,40dvh)]" : "top-full mt-1 max-h-72",
          )}
        >
          {matches.map((c, i) => (
            // A listbox option is chosen by pointer as well as by keys; focus stays in the field.
            // biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled on the combobox
            <li
              key={c.key}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={chosen && i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(c)}
              className={cn(
                "flex min-h-11 cursor-pointer flex-col justify-center rounded-sm px-2 py-1",
                chosen && i === active && "bg-accent text-accent-foreground",
              )}
            >
              <span className={c.mono ? "font-mono text-xs" : "text-sm font-semibold"}>
                {c.label}
              </span>
              <span className="truncate text-[13px]">{c.detail}</span>
            </li>
          ))}
        </ul>
      </div>
      {/* Below the wrapper, so the suggestions open right under the field (#504 review). */}
      {!docked && <CharLimit id={`${id}-count`} length={value.length} max={maxLength} />}
    </>
  );
}
