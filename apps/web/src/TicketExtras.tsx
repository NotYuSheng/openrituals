import { ProjectLabelsSchema } from "@openrituals/shared";
import { X } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { fetchParsed } from "./api.js";

/** A scoped label's scope ("type" for type::bug; "a::b" for a::b::c), else null. */
export const labelScope = (name: string) =>
  name.includes("::") ? name.slice(0, name.lastIndexOf("::")) : null;

/**
 * A draft's labels added to those picked (#470 review): one from a scoped set the draft
 * suggests takes that set's place; nothing picked is lost otherwise.
 */
export function mergeLabels(picked: readonly string[], drafted: readonly string[]): string[] {
  const scopes = new Set(drafted.map(labelScope).filter(Boolean));
  const kept = picked.filter((l) => !(labelScope(l) && scopes.has(labelScope(l))));
  return [...new Set([...kept, ...drafted])];
}

/**
 * A new ticket's estimate and labels (#470): filled in by Draft it, changed by hand. Labels are
 * only the project's own in GitLab, picked from a list; never typed, so none is made up.
 */
export function TicketExtras({
  group,
  project,
  estimateDays,
  labels,
  why = "",
  withEstimate = true,
  hide = [],
  onChange,
}: {
  group: string;
  project: string;
  estimateDays: number | null;
  labels: string[];
  /** What a drafted estimate assumes, said under it. */
  why?: string;
  /** Off where the form has its own estimate field. */
  withEstimate?: boolean;
  /** Labels the form sets in its own fields (its priorities), not offered here. */
  hide?: readonly string[];
  onChange: (change: { estimateDays?: number | null; labels?: string[] }) => void;
}) {
  const id = useId();
  const [known, setKnown] = useState<{ name: string; description: string | null }[] | null>(null);
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    let live = true;
    setKnown(null);
    setUnread(false);
    if (!project) return;
    fetchParsed(
      `/api/v1/project-labels?${new URLSearchParams({ group, project })}`,
      (v) => ProjectLabelsSchema.parse(v).labels,
    )
      .then((l) => live && setKnown(l))
      // Couldn't read them (#470 review): said so, and what's picked is kept.
      .catch(() => live && setUnread(true));
    return () => {
      live = false;
    };
  }, [group, project]);
  // Another project: labels it doesn't have go.
  useEffect(() => {
    if (!known) return;
    const keep = labels.filter((l) => known.some((k) => k.name === l));
    if (keep.length !== labels.length) onChange({ labels: keep });
  }, [known, labels, onChange]);
  const [said, setSaid] = useState("");
  // Not one from a scoped set already picked (#470 review): GitLab keeps only one.
  const scopes = new Set(labels.map(labelScope).filter(Boolean));
  const left = (known ?? []).filter(
    (k) =>
      !labels.includes(k.name) &&
      !hide.includes(k.name) &&
      !(labelScope(k.name) && scopes.has(labelScope(k.name))),
  );
  // What's typed, kept as typed ("0." on the way to 0.5); the number goes to the form.
  const [typed, setTyped] = useState(estimateDays === null ? "" : String(estimateDays));
  useEffect(() => {
    setTyped((t) => {
      const n = t === "" ? null : Number(t);
      const same = n !== null && n > 0 ? n === estimateDays : estimateDays === null;
      return same ? t : estimateDays === null ? "" : String(estimateDays);
    });
  }, [estimateDays]);
  return (
    <div className="flex flex-col gap-1.5">
      {withEstimate && (
        <>
          <label htmlFor={`${id}-est`} className="text-xs font-semibold">
            Estimate, in days (optional)
          </label>
          <input
            id={`${id}-est`}
            type="number"
            min={0}
            max={100}
            step={0.5}
            inputMode="decimal"
            className="min-h-11 w-32 rounded-md border border-input bg-card px-2 text-sm"
            value={typed}
            aria-describedby={why ? `${id}-why` : undefined}
            onChange={(e) => {
              setTyped(e.target.value);
              const n = e.target.value === "" ? null : Number(e.target.value);
              onChange({ estimateDays: n !== null && Number.isFinite(n) && n > 0 ? n : null });
            }}
          />
          {why && estimateDays !== null && (
            <p id={`${id}-why`} className="text-xs text-ink-2">
              The draft's estimate assumes: {why}
            </p>
          )}
        </>
      )}
      <span id={`${id}-lh`} className="text-xs font-semibold">
        Labels (optional)
      </span>
      {labels.length > 0 && (
        <ul aria-labelledby={`${id}-lh`} className="flex flex-wrap gap-1.5">
          {labels.map((l) => (
            <li
              key={l}
              className="inline-flex items-center gap-1 rounded-full border border-border bg-muted py-0.5 pr-0.5 pl-2.5 text-xs font-semibold"
            >
              {l}
              <button
                type="button"
                className="inline-flex size-11 items-center justify-center rounded-full hover:bg-card -my-3"
                aria-label={`Remove the label ${l}`}
                onClick={() => {
                  onChange({ labels: labels.filter((x) => x !== l) });
                  setSaid(`Removed ${l}.`);
                }}
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {unread ? (
        <p className="text-xs text-warn-ink">
          {project}'s labels couldn't be read from GitLab; reload to try again.
        </p>
      ) : known === null ? (
        project && <p className="text-xs text-muted-foreground">Reading {project}'s labels…</p>
      ) : known.length === 0 ? (
        <p className="text-xs text-muted-foreground">{project} has no labels to pick from.</p>
      ) : (
        left.length > 0 && (
          <>
            <label htmlFor={`${id}-add`} className="sr-only">
              Add a label
            </label>
            <select
              id={`${id}-add`}
              className="min-h-11 rounded-md border border-input bg-card px-2 text-sm sm:w-72"
              value=""
              onChange={(e) => {
                const l = e.target.value;
                if (!l) return;
                onChange({ labels: [...labels, l] });
                setSaid(`Added ${l}.`);
              }}
            >
              <option value="">Add a label…</option>
              {left.map((k) => (
                <option key={k.name} value={k.name}>
                  {k.name}
                </option>
              ))}
            </select>
          </>
        )
      )}
      <span aria-live="polite" className="sr-only">
        {said}
      </span>
    </div>
  );
}

/** A new ticket's estimate and labels as a form holds them (#470), and what Draft it says. */
export function useTicketExtras() {
  const [estimateDays, setEstimate] = useState<number | null>(null);
  const [labels, setLabels] = useState<string[]>([]);
  const [why, setWhy] = useState("");
  const onChange = useCallback((c: { estimateDays?: number | null; labels?: string[] }) => {
    if (c.estimateDays !== undefined) {
      setEstimate(c.estimateDays);
      setWhy("");
    }
    if (c.labels !== undefined) setLabels(c.labels);
  }, []);
  const onSuggest = useCallback(
    (x: { estimateDays: number | null; estimateWhy: string; labels: string[] }) => {
      // What the draft didn't suggest stays as it was (#470 review).
      if (x.estimateDays !== null) {
        setEstimate(x.estimateDays);
        setWhy(x.estimateWhy);
      }
      setLabels((l) => mergeLabels(l, x.labels));
    },
    [],
  );
  const clear = useCallback(() => {
    setEstimate(null);
    setWhy("");
    setLabels([]);
  }, []);
  return { estimateDays, labels, why, onChange, onSuggest, clear };
}
