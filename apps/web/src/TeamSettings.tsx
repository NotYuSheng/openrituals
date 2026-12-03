import {
  STATUS_NAMES,
  type StatusLabels,
  type TeamSettings,
  TeamSettingsSchema,
  TICKET_STATUSES,
} from "@openrituals/shared";
import { useCallback, useId, useState } from "react";
import { send } from "./api.js";
import { Field, useModal } from "./ui.js";

/** "a, b , c" → ["a", "b", "c"]: labels can contain spaces but not commas. */
export const splitLabels = (text: string) =>
  text
    .split(",")
    .map((l) => l.trim())
    .filter(Boolean);

/** Team settings (#20, #23) for leads: RAG thresholds and which labels mean which status. */
export function TeamSettingsDialog({
  group,
  settings,
  onClose,
}: {
  group: string;
  settings: TeamSettings;
  onClose: (saved: boolean) => void;
}) {
  const id = useId();
  const close = useCallback(() => onClose(false), [onClose]);
  const [rag, setRag] = useState(settings.rag);
  const [labels, setLabels] = useState<Record<keyof StatusLabels, string>>(
    () =>
      Object.fromEntries(
        TICKET_STATUSES.map((s) => [s, settings.statusLabels[s].join(", ")]),
      ) as Record<keyof StatusLabels, string>,
  );
  // Planning: load limit as a percentage; spike cap in days, blank for none.
  const savedPct = String(Math.round(settings.planning.loadLimit * 1000) / 10);
  const [limitPct, setLimitPct] = useState(savedPct);
  const [spikeCap, setSpikeCap] = useState(
    settings.planning.spikeCapDays === null ? "" : String(settings.planning.spikeCapDays),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useModal(close, busy);

  const num = (key: "amberOverdueTickets" | "amberLoad" | "redLoad") => (v: string) =>
    setRag({ ...rag, [key]: Number(v) });

  const save = async () => {
    const pctValue = Number(limitPct);
    const limitChanged = limitPct.trim() !== savedPct;
    if (limitChanged && (!limitPct.trim() || pctValue < 10 || pctValue > 200)) {
      setError("The load limit must be between 10% and 200%");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const statusLabels = Object.fromEntries(
        TICKET_STATUSES.map((s) => [s, splitLabels(labels[s])]),
      );
      await send("PATCH", `/api/v1/team-settings?group=${encodeURIComponent(group)}`, {
        rag,
        statusLabels,
        planning: {
          // Only when changed, so saving other settings never rounds the stored limit.
          ...(limitChanged && { loadLimit: pctValue / 100 }),
          spikeCapDays: spikeCap.trim() === "" ? null : Number(spikeCap),
        },
      }).then((v) => TeamSettingsSchema.parse((v as { settings: unknown }).settings));
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="av-dialog" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>Team settings</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className="ts-group">
          <legend>When the tickets say amber or red</legend>
          <Field label="Amber once this many tickets are past due">
            {(fid) => (
              <input
                id={fid}
                type="number"
                min={1}
                max={100}
                step={1}
                required
                value={rag.amberOverdueTickets}
                onChange={(e) => num("amberOverdueTickets")(e.target.value)}
              />
            )}
          </Field>
          <Field label="Amber when work left is over (× days left)">
            {(fid) => (
              <input
                id={fid}
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                required
                value={rag.amberLoad}
                onChange={(e) => num("amberLoad")(e.target.value)}
              />
            )}
          </Field>
          <Field label="Red when work left is over (× days left)">
            {(fid) => (
              <input
                id={fid}
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                required
                value={rag.redLoad}
                onChange={(e) => num("redLoad")(e.target.value)}
              />
            )}
          </Field>
          <label className="av-check">
            <input
              type="checkbox"
              checked={rag.redUnfit}
              onChange={(e) => setRag({ ...rag, redUnfit: e.target.checked })}
            />
            Red when a ticket can't be finished before it's due
          </label>
          <label className="av-check">
            <input
              type="checkbox"
              checked={rag.redBlocked}
              onChange={(e) => setRag({ ...rag, redBlocked: e.target.checked })}
            />
            Red when a ticket is blocked
          </label>
        </fieldset>
        <fieldset className="ts-group">
          <legend>Planning</legend>
          <Field label="Warn when someone is planned past this share of their days (%)">
            {(fid) => (
              <input
                id={fid}
                type="number"
                min={10}
                max={200}
                value={limitPct}
                onChange={(e) => setLimitPct(e.target.value)}
              />
            )}
          </Field>
          <Field label="Longest a spike may be estimated at (days; blank for no cap)">
            {(fid) => (
              <input
                id={fid}
                type="number"
                min={0.5}
                max={30}
                step={0.5}
                value={spikeCap}
                onChange={(e) => setSpikeCap(e.target.value)}
              />
            )}
          </Field>
        </fieldset>
        <fieldset className="ts-group">
          <legend>Status labels (comma-separated, any case)</legend>
          {TICKET_STATUSES.map((s) => (
            <Field key={s} label={STATUS_NAMES[s]}>
              {(fid) => (
                <input
                  id={fid}
                  value={labels[s]}
                  onChange={(e) => setLabels({ ...labels, [s]: e.target.value })}
                />
              )}
            </Field>
          ))}
          <p className="hl-muted">
            GitLab Free lets a ticket carry two of these at once; Health flags tickets that do.
          </p>
        </fieldset>
        {error && (
          <p role="alert" className="av-error">
            {error}
          </p>
        )}
        <div className="av-actions">
          <button type="submit" className="av-primary" disabled={busy}>
            Save
          </button>
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
