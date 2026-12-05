import { linkRefs, type RefContext } from "@openrituals/shared";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/** The bit of a Markdown tree this file touches. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

/** Where references and mentions are left as written. */
const LEAVE = new Set(["link", "linkReference", "inlineCode", "code", "definition"]);

/**
 * Turns #12, !34 and @name in text into links (#112, #134), as LinkedText does, but inside
 * Markdown: never inside code or an existing link.
 */
export function linkRefsInTree(tree: MdNode, ctx: RefContext): void {
  const walk = (node: MdNode) => {
    if (!node.children || LEAVE.has(node.type)) return;
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== "text" || !child.value) {
        walk(child);
        return [child];
      }
      return linkRefs(child.value, ctx).map((p) => {
        const url = p.ref?.url ?? p.mention?.url;
        return url
          ? { type: "link", url, children: [{ type: "text", value: p.text }] }
          : { type: "text", value: p.text };
      });
    });
  };
  walk(tree);
}

const link = "text-primary underline underline-offset-2";

/** Said near a box that takes Markdown. */
export const MARKDOWN_HINT =
  "Markdown works: **bold**, _italics_, - lists, `code`, [links](https://…).";

/**
 * What a standup or reply looks like (#179). Raw HTML is shown as text, links open in a new tab
 * without the page's referrer, headings are bold lines (they'd break the page's outline), and
 * images are links (no images loaded from elsewhere).
 */
const COMPONENTS: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noreferrer noopener" className={link}>
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" ? (
      <a href={src} target="_blank" rel="noreferrer noopener" className={link}>
        {alt || src}
      </a>
    ) : null,
  p: ({ children }) => <p>{children}</p>,
  ul: ({ children }) => <ul className="list-disc pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-5">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="border-l-4 border-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  ),
  code: ({ className, children }) => (
    <code className={cn("rounded bg-muted px-1 py-0.5 font-mono text-[0.9em]", className)}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="overflow-x-auto rounded-md bg-muted p-2 [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="border-collapse text-sm [&_td]:border [&_td]:border-border [&_td]:px-2 [&_th]:border [&_th]:border-border [&_th]:px-2">
        {children}
      </table>
    </div>
  ),
  h1: ({ children }) => <p className="font-semibold">{children}</p>,
  h2: ({ children }) => <p className="font-semibold">{children}</p>,
  h3: ({ children }) => <p className="font-semibold">{children}</p>,
  h4: ({ children }) => <p className="font-semibold">{children}</p>,
  h5: ({ children }) => <p className="font-semibold">{children}</p>,
  h6: ({ children }) => <p className="font-semibold">{children}</p>,
  hr: () => <hr className="border-border" />,
};

/** Standup text as Markdown, with #tickets, !MRs and @people linked (#179). */
export function Markdown({
  text,
  ctx,
  className,
}: {
  text: string;
  ctx: RefContext;
  className?: string;
}): ReactNode {
  return (
    <div className={cn("flex flex-col gap-1.5 break-words", className)}>
      <ReactMarkdown
        remarkPlugins={[
          remarkGfm,
          remarkBreaks,
          () => (tree) => linkRefsInTree(tree as MdNode, ctx),
        ]}
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/**
 * Write and Preview tabs over a box that takes Markdown (#179), like an issue comment: Preview
 * shows it as it will look, with tickets and people linked. The box stays mounted, so switching
 * back keeps the caret and anything typed.
 */
export function WritePreview({
  value,
  ctx,
  label,
  children,
}: {
  value: string;
  ctx: RefContext;
  /** What's being written, for the tabs' name ("Doing next"). */
  label: string;
  /** The box itself. */
  children: ReactNode;
}) {
  const id = useId();
  const [tab, setTab] = useState<"write" | "preview">("write");
  const tabs = ["write", "preview"] as const;
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  // Once it's sent (the box is emptied), back to writing the next one.
  useEffect(() => {
    if (!value) setTab("write");
  }, [value]);
  const pick = (t: (typeof tabs)[number]) => {
    setTab(t);
    refs.current[t]?.focus();
  };
  return (
    <div className="flex flex-col gap-1">
      <div role="tablist" aria-label={`${label}: write or preview`} className="flex gap-1">
        {tabs.map((t) => (
          <button
            key={t}
            ref={(el) => {
              refs.current[t] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-${t}-tab`}
            aria-selected={tab === t}
            aria-controls={`${id}-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => setTab(t)}
            onKeyDown={(e) => {
              // Arrows move between the two tabs, as tabs do.
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                pick(t === "write" ? "preview" : "write");
              }
            }}
            className={cn(
              "min-h-11 rounded-md px-3 text-sm",
              tab === t
                ? "bg-accent font-semibold text-accent-foreground"
                : "text-muted-foreground hover:bg-muted",
            )}
          >
            {t === "write" ? "Write" : "Preview"}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${id}-write`}
        aria-labelledby={`${id}-write-tab`}
        hidden={tab !== "write"}
      >
        {children}
      </div>
      {tab === "preview" && (
        <div
          role="tabpanel"
          id={`${id}-preview`}
          aria-labelledby={`${id}-preview-tab`}
          tabIndex={0}
          className="min-h-16 rounded-md border border-input px-3 py-2 text-sm"
        >
          {value.trim() ? (
            <Markdown text={value} ctx={ctx} />
          ) : (
            <p className="text-muted-foreground">Nothing to preview.</p>
          )}
        </div>
      )}
    </div>
  );
}
