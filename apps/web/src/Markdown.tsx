import {
  isAttachmentLink,
  linkRefs,
  markdownFileName,
  type RefContext,
  refContextFor,
} from "@openrituals/shared";
import { Paperclip } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { MarkdownFile } from "./MarkdownFile.js";
import { RefTitleText } from "./RefTitle.js";

/** The bit of a Markdown tree this file touches. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: { hProperties?: Record<string, string> };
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
        if (!url) return { type: "text", value: p.text };
        // A ticket's link carries its full reference, so its title can follow it (#221).
        const full = p.ref && `${p.ref.projectPath}${p.ref.kind === "mr" ? "!" : "#"}${p.ref.iid}`;
        return {
          type: "link",
          url,
          children: [{ type: "text", value: p.text }],
          ...(full && { data: { hProperties: { dataRef: full } } }),
        };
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
/** A heading sits closer to what it introduces than to what's above it (#509 review). */
const HEADING = "-mb-1.5 font-semibold";

/**
 * An image attached here (#506): a thumbnail that opens full size. Only the app's own files show
 * as images; one that's gone (expired, deleted) says so.
 */
function AttachedImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Paperclip className="size-4" aria-hidden="true" />
        {alt || "File"}: expired or deleted
      </span>
    );
  }
  return (
    <a href={src} target="_blank" rel="noopener" className="inline-block">
      <img
        src={src}
        alt={alt ? `${alt} (opens full size)` : "Attached image (opens full size)"}
        loading="lazy"
        onError={() => setFailed(true)}
        className="max-h-60 max-w-full rounded-md border border-border object-contain"
      />
    </a>
  );
}

const COMPONENTS: Components = {
  // In-page links (footnotes) stay in the tab and keep their ids; others open a new tab.
  a: ({ href, children, node: _, ...rest }) => {
    if (href?.startsWith("#")) {
      return (
        <a href={href} {...rest} className={link}>
          {children}
        </a>
      );
    }
    // An attached Markdown file (#637) opens in the app, to read or present.
    const file = href && markdownFileName(href);
    if (file) {
      return (
        <FileFor href={href} name={file}>
          {children}
        </FileFor>
      );
    }
    // Any other file attached here (#506): a paperclip and its name; it downloads.
    if (href && isAttachmentLink(href)) {
      return (
        <a href={href} className={cn(link, "inline-flex items-center gap-1")}>
          <Paperclip className="size-4 shrink-0" aria-hidden="true" />
          {children}
        </a>
      );
    }
    const ref = (rest as { "data-ref"?: string })["data-ref"];
    return (
      <>
        <a href={href} target="_blank" rel="noreferrer noopener" className={link}>
          {children}
        </a>
        {ref && <TitleFor refText={ref} />}
      </>
    );
  },
  img: ({ src, alt }) =>
    typeof src === "string" && isAttachmentLink(src) ? (
      // Keyed by its source (#515 review): another file in its place loads afresh.
      <AttachedImage key={src} src={src} alt={alt ?? ""} />
    ) : typeof src === "string" ? (
      <a href={src} target="_blank" rel="noreferrer noopener" className={link}>
        {alt || src}
      </a>
    ) : null,
  p: ({ children }) => <p>{children}</p>,
  // A checklist has its own marks, not bullets.
  ul: ({ children, className }) => (
    <ul
      className={
        className?.includes("contains-task-list") ? "flex flex-col gap-0.5" : "list-disc pl-5"
      }
    >
      {children}
    </ul>
  ),
  // A checklist item says whether it's done, in words for screen readers (not a dead checkbox).
  input: ({ checked, type }) =>
    type === "checkbox" ? (
      <span className="mr-1.5 inline-block w-4 text-center" title={checked ? "Done" : "To do"}>
        <span aria-hidden="true">{checked ? "☑" : "☐"}</span>
        <span className="sr-only">{checked ? "Done: " : "To do: "}</span>
      </span>
    ) : null,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal pl-5">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-3 border-l-4 border-border pl-3 text-muted-foreground">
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
  h1: ({ children }) => <p className={HEADING}>{children}</p>,
  // The footnotes' own heading is for screen readers only (it carries sr-only); keep it so.
  h2: ({ children, className, id }) => (
    <p id={id} className={cn(HEADING, className)}>
      {children}
    </p>
  ),
  h3: ({ children }) => <p className={HEADING}>{children}</p>,
  h4: ({ children }) => <p className={HEADING}>{children}</p>,
  h5: ({ children }) => <p className={HEADING}>{children}</p>,
  h6: ({ children }) => <p className={HEADING}>{children}</p>,
  hr: () => <hr className="border-border" />,
};

/** A file's own headings, under the reading view's title. */
const FILE_HEADING = "font-bold leading-snug";

/**
 * A whole file (#637) rather than a few lines someone typed: real headings, in sizes, and links
 * that only work where the file came from (other files, its own sections) as plain text.
 */
const FILE_COMPONENTS: Components = {
  ...COMPONENTS,
  a: (props) => {
    const { href, children, className, node: _, ...rest } = props;
    if ("data-footnote-ref" in props || "data-footnote-backref" in props) {
      return (
        <a
          href={href}
          {...rest}
          className={link}
          onClick={(e) => {
            // Moved to here, not by the address: a changed address closes some panels behind it.
            e.preventDefault();
            const to = document.getElementById(decodeURIComponent(href?.slice(1) ?? ""));
            if (to && to.tabIndex < 0) to.tabIndex = -1;
            to?.scrollIntoView({ block: "center" });
            to?.focus({ preventScroll: true });
          }}
        >
          {children}
        </a>
      );
    }
    if (!(href && (/^(https?:|mailto:)/i.test(href) || isAttachmentLink(href)))) {
      return <span className={className}>{children}</span>;
    }
    const A = COMPONENTS.a as (p: typeof props) => ReactNode;
    return A(props);
  },
  img: (props) => {
    const src = typeof props.src === "string" ? props.src : "";
    if (!/^https?:/i.test(src) && !isAttachmentLink(src)) {
      return <span className="text-muted-foreground">[Image: {props.alt || src}]</span>;
    }
    const Img = COMPONENTS.img as (p: typeof props) => ReactNode;
    return Img(props);
  },
  table: ({ children }) => (
    // Focusable, so a wide table can be scrolled by keyboard.
    <section aria-label="Table" tabIndex={0} className="overflow-x-auto">
      <table className="w-full border-collapse [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-1.5 [&_td]:align-top [&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left">
        {children}
      </table>
    </section>
  ),
  h1: ({ children }) => <h3 className={cn(FILE_HEADING, "text-[1.6em]")}>{children}</h3>,
  h2: ({ children, className, id }) => (
    <h4 id={id} className={cn(FILE_HEADING, "mt-3 text-[1.3em]", className)}>
      {children}
    </h4>
  ),
  h3: ({ children }) => <h5 className={cn(FILE_HEADING, "mt-2 text-[1.12em]")}>{children}</h5>,
  h4: ({ children }) => <h6 className={cn(FILE_HEADING, "mt-1")}>{children}</h6>,
  h5: ({ children }) => <h6 className={FILE_HEADING}>{children}</h6>,
  h6: ({ children }) => <h6 className={FILE_HEADING}>{children}</h6>,
};

/** HTML in a file stays text (never run), but a <br> is a line break and a comment is left out. */
export function tidyHtmlInTree(tree: MdNode): void {
  if (!tree.children) return;
  tree.children = tree.children.flatMap((child): MdNode[] => {
    if (child.type !== "html") {
      tidyHtmlInTree(child);
      return [child];
    }
    const value = (child.value ?? "").replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!value) return [];
    return /^<br\s*\/?>$/i.test(value) ? [{ type: "break" }] : [{ ...child, value }];
  });
}

/** What the text around a reference or a file is linked with (#221). */
const RefCtx = createContext<RefContext | null>(null);
function TitleFor({ refText }: { refText: string }) {
  return <RefTitleText group={useContext(RefCtx)?.groupPath ?? null} refText={refText} />;
}
function FileFor({ href, name, children }: { href: string; name: string; children: ReactNode }) {
  const ctx = useContext(RefCtx);
  // Keyed by its link: another file in its place starts closed and is read afresh.
  return (
    <MarkdownFile key={href} href={href} name={name} ctx={ctx}>
      {children}
    </MarkdownFile>
  );
}

/** Standup text as Markdown, with #tickets, !MRs and @people linked (#179). */
export function Markdown({
  text,
  ctx,
  className,
  file = false,
}: {
  text: string;
  ctx: RefContext;
  className?: string;
  /** A whole file (#637), not a few lines typed in a box. */
  file?: boolean;
}): ReactNode {
  // Footnote ids are this block's own, so two updates on a page never jump into each other.
  const prefix = `${useId().replace(/:/g, "")}-`;
  return (
    // Room between paragraphs, lists and quotes (#509: 6px ran them together).
    // Line height on the prose only (#509 review): code keeps its own, and a caller's text size
    // can't drop it. Paragraphs inside a list item are spaced as at the top level.
    <div
      className={cn(
        "flex flex-col gap-3 break-words [&_blockquote]:leading-relaxed [&_li]:leading-relaxed [&_li>ol]:mt-1 [&_li>p+*]:mt-3 [&_li>ul]:mt-1 [&_p]:leading-relaxed",
        className,
      )}
    >
      <RefCtx.Provider value={ctx}>
        <ReactMarkdown
          remarkPlugins={[
            // Only ~~two~~ strikes through: people write "~2h" to mean about.
            [remarkGfm, { singleTilde: false }],
            // A file's lines are wrapped by its editor; in a box, a new line is meant.
            file ? () => (tree) => tidyHtmlInTree(tree as MdNode) : remarkBreaks,
            // A bare #12 means the project the whole text names (#528), not just its piece.
            () => (tree) => linkRefsInTree(tree as MdNode, refContextFor(text, ctx)),
          ]}
          remarkRehypeOptions={{ clobberPrefix: prefix }}
          components={file ? FILE_COMPONENTS : COMPONENTS}
        >
          {text}
        </ReactMarkdown>
      </RefCtx.Provider>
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
  writeSignal,
}: {
  value: string;
  ctx: RefContext;
  /** What's being written, for the tabs' name ("Doing next"). */
  label: string;
  /** Changes when the box needs to be on show (text put in it to carry on writing, #343). */
  writeSignal?: number;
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
  useEffect(() => {
    if (writeSignal) setTab("write");
  }, [writeSignal]);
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
      {/* Always there (the tab names it); only drawn while it's chosen. */}
      <div
        role="tabpanel"
        id={`${id}-preview`}
        aria-labelledby={`${id}-preview-tab`}
        hidden={tab !== "preview"}
        tabIndex={0}
        className="min-h-16 rounded-md border border-input px-3 py-2 text-sm"
      >
        {tab === "preview" &&
          (value.trim() ? (
            <Markdown text={value} ctx={ctx} />
          ) : (
            <p className="text-muted-foreground">Nothing to preview.</p>
          ))}
      </div>
    </div>
  );
}
