import { IssueDraftSchema, IssueTemplatesSchema } from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit } from "@/components/ui/char-limit";
import { cn } from "@/lib/utils";
import { SentToModel, useAssist } from "./Assist.js";
import { fetchParsed, send } from "./api.js";

/**
 * Starting a new ticket (#438): from one of the project's GitLab issue templates, and (with the
 * team's planning assistance) drafted from a short note to follow it. Fills the form's title and
 * description; nothing is created until the form is saved.
 */
/** What a draft suggested beyond the text (#470 review), as its status says it. */
const suggested = (d: { estimateDays: number | null; labels: string[] }) =>
  d.estimateDays !== null && d.labels.length
    ? ", with an estimate and labels"
    : d.estimateDays !== null
      ? ", with an estimate"
      : d.labels.length
        ? ", with labels"
        : "";

export function TicketHelper({
  group,
  project,
  title = "",
  description,
  maxLength = 20000,
  onFill,
  onSuggest,
  milestone = null,
  reset,
  children,
}: {
  group: string;
  /** The project the ticket goes in, e.g. my-team/core. */
  project: string;
  /** What the title holds now: a draft fills it too, so it's asked about first. */
  title?: string;
  /** What the description holds now, so it's never replaced without asking. */
  description: string;
  /** The longest description the form takes: filled text is cut to it, and said so. */
  maxLength?: number;
  onFill: (fill: { title?: string; description: string }) => void;
  /** A draft's estimate and labels (#470), for the form's own fields. */
  onSuggest?: (s: { estimateDays: number | null; estimateWhy: string; labels: string[] }) => void;
  /** The sprint whose finished tickets calibrate the draft's estimate (#470). */
  milestone?: string | null;
  /** Changed after a ticket is made: the helper starts afresh (no template or note left). */
  reset?: unknown;
  /**
   * The ticket's own form (#455): shown beside the helper where there's room, so the note and
   * the ticket it drafts are seen together; under it on a narrow screen. Alone without a helper.
   */
  children?: ReactNode;
}) {
  const id = useId();
  const assist = useAssist(group);
  const [templates, setTemplates] = useState<{ name: string; content: string }[]>([]);
  const [template, setTemplate] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  // Another project: its own templates.
  useEffect(() => {
    let live = true;
    setTemplates([]);
    setTemplate("");
    if (!project) return;
    fetchParsed(
      `/api/v1/issue-templates?${new URLSearchParams({ group, project })}`,
      (v) => IssueTemplatesSchema.parse(v).templates,
    )
      .then((t) => live && setTemplates(t))
      .catch(() => undefined); // templates are a help, not a must
    return () => {
      live = false;
    };
  }, [group, project]);
  // What was last filled in: still as filled, it's not the person's writing to ask about.
  const [filled, setFilled] = useState<{ title: string; description: string } | null>(null);
  // Afresh after each ticket (#438 review), without remounting the form beside it (#461 review).
  const lastReset = useRef(reset);
  useEffect(() => {
    if (Object.is(lastReset.current, reset)) return;
    lastReset.current = reset;
    setTemplate("");
    setNote("");
    setStatus("");
    setSent(null);
    setFilled(null);
  }, [reset]);
  const written = (withTitle: boolean) =>
    (description.trim() !== "" && description !== filled?.description) ||
    (withTitle && title.trim() !== "" && title !== filled?.title);
  const replaceOk = (withTitle: boolean) =>
    !written(withTitle) ||
    window.confirm(
      withTitle && title.trim() && title !== filled?.title
        ? "Replace the title and description you've written?"
        : "Replace what's written in the description?",
    );
  const fill = (f: { title?: string; description: string }) => {
    const cut = f.description.length > maxLength;
    const d = cut ? f.description.slice(0, maxLength) : f.description;
    setFilled({ title: f.title ?? title, description: d });
    onFill({ ...(f.title !== undefined && { title: f.title }), description: d });
    return cut;
  };
  const pick = (name: string) => {
    const t = templates.find((x) => x.name === name);
    if (t && !replaceOk(false)) return;
    setTemplate(name);
    if (t && fill({ description: t.content })) {
      setStatus(`The template was cut to ${maxLength} characters, as long as this form takes.`);
    }
  };
  const draft = async () => {
    if (!note.trim() || !replaceOk(true)) return;
    setBusy(true);
    setStatus("");
    try {
      const d = IssueDraftSchema.parse(
        await send("POST", `/api/v1/assist/issue-draft?${new URLSearchParams({ group })}`, {
          project,
          template: template || null,
          note: note.trim(),
          milestone,
        }),
      );
      const cut = fill({ title: d.title, description: d.description });
      onSuggest?.({ estimateDays: d.estimateDays, estimateWhy: d.estimateWhy, labels: d.labels });
      setSent(d.sent);
      setStatus(
        cut
          ? `Drafted, and cut to ${maxLength} characters: check it, then save.`
          : `Drafted${onSuggest ? suggested(d) : ""}: check it, then save.`,
      );
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drafting = Boolean(assist?.available && assist.planning);
  const shown = templates.length > 0 || drafting;
  const helper = !shown ? null : (
    <div className="flex flex-col gap-1.5 self-start rounded-lg border border-dashed border-border p-2.5">
      {templates.length > 0 && (
        <>
          <label htmlFor={`${id}-tpl`} className="text-xs font-semibold">
            Template
          </label>
          <select
            id={`${id}-tpl`}
            value={template}
            onChange={(e) => pick(e.target.value)}
            className="min-h-11 rounded-md border border-input bg-card px-2 text-sm"
          >
            <option value="">None</option>
            {templates.map((t) => (
              <option key={t.name} value={t.name}>
                {t.name}
              </option>
            ))}
          </select>
        </>
      )}
      {drafting && (
        <>
          <label htmlFor={`${id}-note`} className="text-xs font-semibold">
            {templates.length > 0
              ? "Or tell the assistant what it's about"
              : "Tell the assistant what it's about"}
          </label>
          <textarea
            id={`${id}-note`}
            rows={children ? 4 : 2}
            maxLength={2000}
            value={note}
            placeholder="A sentence or two: what happened, or what's needed"
            onChange={(e) => setNote(e.target.value)}
            className="rounded-md border border-input bg-card px-2 py-1.5 text-sm"
            aria-describedby={`${id}-note-count`}
            data-full={note.length >= 2000 || undefined}
          />
          <CharLimit id={`${id}-note-count`} length={note.length} max={2000} />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy || !note.trim()}
              onClick={() => void draft()}
            >
              <Sparkles aria-hidden="true" />
              {busy ? "Drafting…" : template ? `Draft it as a ${template}` : "Draft it"}
            </Button>
            <span aria-live="polite" className="text-xs text-ink-2">
              {status}
            </span>
          </div>
          {sent && <SentToModel sent={sent} model={assist?.model ?? null} />}
        </>
      )}
    </div>
  );
  if (!children) return helper;
  return (
    // Side by side from a width that leaves the form room (#455), wherever it's used. The form
    // keeps its place in the tree whether the helper shows or not, so nothing in it remounts
    // (and loses focus) when templates or the assistant arrive (#461 review).
    <div className="@container">
      <div className={cn("grid gap-3", shown && "@3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]")}>
        {helper}
        {/* Its own container, so the form's fields can split by the column's width. */}
        <div className="@container flex min-w-0 flex-col gap-1.5">{children}</div>
      </div>
    </div>
  );
}
