import { IssueDraftSchema, IssueTemplatesSchema } from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useEffect, useId, useState } from "react";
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
  description,
  onFill,
}: {
  group: string;
  /** The project the ticket goes in, e.g. my-team/core. */
  project: string;
  /** What the description holds now, so it's never replaced without asking. */
  description: string;
  onFill: (fill: { title?: string; description: string }) => void;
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
  const replaceOk = () =>
    !description.trim() || window.confirm("Replace what's written in the description?");
  const pick = (name: string) => {
    const t = templates.find((x) => x.name === name);
    if (t && !replaceOk()) return;
    setTemplate(name);
    if (t) onFill({ description: t.content });
  };
  const draft = async () => {
    if (!note.trim() || !replaceOk()) return;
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
      onFill({ title: d.title, description: d.description });
      setSent(d.sent);
      setStatus("Drafted: check it, then save.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const drafting = Boolean(assist?.available && assist.planning);
  if (!templates.length && !drafting) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-dashed border-border p-2.5">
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
            Or tell the assistant what it's about
          </label>
          <textarea
            id={`${id}-note`}
            rows={2}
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
}
