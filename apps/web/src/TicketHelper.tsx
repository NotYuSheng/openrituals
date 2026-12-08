import { IssueDraftSchema, IssueTemplatesSchema } from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { SentToModel, useAssist } from "./Assist.js";
import { fetchParsed, send } from "./api.js";

/**
 * Starting a new ticket (#438): from one of the project's GitLab issue templates, and (with the
 * team's planning assistance) drafted from a short note to follow it. Fills the form's title and
 * description; nothing is created until the form is saved.
 */
export function TicketHelper({
  group,
  project,
  title = "",
  description,
  maxLength = 20000,
  onFill,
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
        }),
      );
      const cut = fill({ title: d.title, description: d.description });
      setSent(d.sent);
      setStatus(
        cut
          ? `Drafted, and cut to ${maxLength} characters: check it, then save.`
          : "Drafted: check it, then save.",
      );
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drafting = Boolean(assist?.available && assist.planning);
  if (!templates.length && !drafting) return children ? <>{children}</> : null;
  const helper = (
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
          />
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
    // Side by side from a width that leaves the form room (#455), wherever it's used.
    <div className="@container">
      <div className="grid gap-3 @3xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {helper}
        <div className="flex min-w-0 flex-col gap-1.5">{children}</div>
      </div>
    </div>
  );
}
