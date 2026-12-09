import {
  type AssistStatus,
  COLUMN_NAMES,
  RETRO_COLUMNS,
  RETRO_PROMPTS,
  type RetroColumn,
  type RetroNotes,
  RetroNotesSchema,
  withoutEmptyParts,
} from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit } from "@/components/ui/char-limit";
import { Label } from "@/components/ui/label";
import { SentToModel } from "./Assist.js";
import { send } from "./api.js";
import { COLUMN_LOOK } from "./retroLook.js";

type Draft = { id: string; column: RetroColumn; text: string };

/**
 * Help writing your own retro notes (#237). With the team's assistance on for retros, drafts
 * from your own sprint (your standups, your tickets): yours alone to edit, add as a card or
 * discard; nothing is posted until you add it. Without it, a nudge for each column.
 */
export function RetroHelp({
  group,
  retro,
  assist,
  onAdd,
}: {
  group: string;
  retro: string;
  /** The team's assistance, fetched once for the Write phase (#277). */
  assist: AssistStatus | null;
  /** Adds a card as the person; true when it was added. */
  onAdd: (column: RetroColumn, text: string) => Promise<boolean>;
}) {
  const id = useId();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const on = assist?.available && assist.retros;

  const draft = async () => {
    setBusy(true);
    setStatus("");
    try {
      const r: RetroNotes = RetroNotesSchema.parse(
        await send(
          "POST",
          `/api/v1/assist/retro/notes?group=${encodeURIComponent(group)}&retro=${encodeURIComponent(retro)}`,
          {},
        ),
      );
      const next = RETRO_COLUMNS.flatMap((column) =>
        r[column].map((text, i) => ({ id: `${column}-${Date.now()}-${i}`, column, text })),
      );
      // Added to what's there: drafts being edited are never thrown away.
      setDrafts((x) => [...x, ...next]);
      setSent(r.sent);
      setStatus(next.length ? "Drafts below: only you see them." : "Nothing to suggest this time.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const drop = (d: Draft) => setDrafts((x) => x.filter((y) => y.id !== d.id));

  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3 text-sm"
    >
      <h4 id={`${id}-h`} className="font-semibold">
        Not sure what to write?
      </h4>
      <div className="grid gap-2 sm:grid-cols-3">
        {RETRO_COLUMNS.map((c) => (
          <div key={c}>
            <span className={`font-semibold ${COLUMN_LOOK[c].ink}`}>{COLUMN_NAMES[c]}</span>
            <ul className="list-disc pl-5 text-ink-2">
              {RETRO_PROMPTS[c].map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {on && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="min-h-11" disabled={busy} onClick={draft}>
            <Sparkles aria-hidden="true" />
            {busy ? "Drafting…" : "Help me write my notes"}
          </Button>
          <span className="text-muted-foreground">
            From your own standups and tickets this sprint; only you see the drafts.
          </span>
        </div>
      )}
      <p aria-live="polite" className="text-muted-foreground">
        {status}
      </p>
      {drafts.length > 0 && (
        <ul className="flex flex-col gap-2">
          {drafts.map((d) => (
            <DraftRow
              key={d.id}
              d={d}
              onChange={(text) =>
                setDrafts((x) => x.map((y) => (y.id === d.id ? { ...y, text } : y)))
              }
              onAdd={async () => {
                // An empty So what or Now what isn't added as a bare label (#286).
                const card = withoutEmptyParts(d.text);
                if (card && (await onAdd(d.column, card))) drop(d);
              }}
              onDiscard={() => drop(d)}
            />
          ))}
        </ul>
      )}
      {sent && <SentToModel sent={sent} model={assist?.model ?? null} />}
    </section>
  );
}

function DraftRow({
  d,
  onChange,
  onAdd,
  onDiscard,
}: {
  d: Draft;
  onChange: (text: string) => void;
  onAdd: () => Promise<void>;
  onDiscard: () => void;
}) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-dashed border-input p-2.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        Draft for{" "}
        <span className={`font-semibold ${COLUMN_LOOK[d.column].ink}`}>
          {COLUMN_NAMES[d.column]}
        </span>
      </Label>
      <textarea
        id={id}
        rows={4}
        maxLength={500}
        className="rounded-md border border-input bg-card px-2.5 py-2 text-sm"
        value={d.text}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-count`}
        data-full={d.text.length >= 500 || undefined}
      />
      <CharLimit id={`${id}-count`} length={d.text.length} max={500} />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          className="min-h-11"
          disabled={adding || !d.text.trim()}
          onClick={() => {
            setAdding(true);
            void onAdd().finally(() => setAdding(false));
          }}
        >
          Add to {COLUMN_NAMES[d.column]}
        </Button>
        <Button size="sm" variant="ghost" className="min-h-11" onClick={onDiscard}>
          Discard
        </Button>
      </div>
    </li>
  );
}
