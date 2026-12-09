import {
  MAX_TIME_OFF_TYPES,
  TIME_OFF_COLOURS,
  TIME_OFF_PATTERNS,
  type TimeOffColour,
  type TimeOffPattern,
  type TimeOffType,
  type TimeOffTypesResponse,
  TimeOffTypesResponseSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchParsed, send } from "./api.js";
import { TypeSwatch, typeStyle } from "./timeOffLook.js";

const COLOUR_NAMES: Record<TimeOffColour, string> = {
  grey: "Grey",
  steel: "Steel",
  slate: "Slate",
  purple: "Purple",
  lilac: "Lilac",
  blue: "Blue",
  teal: "Teal",
  green: "Green",
  amber: "Amber",
  rose: "Rose",
};
const PATTERN_NAMES: Record<TimeOffPattern, string> = {
  solid: "Solid",
  hatched: "Hatched",
  crossed: "Crossed",
  dotted: "Dotted",
  dashed: "Dashed outline",
  outline: "Outline",
};
const SELECT = "h-11 rounded-md border border-input bg-card px-2 text-sm";

/** Settings → Time-off types (#95): the organisation's types, edited by its leads. */
export function TimeOffTypesCard({ group }: { group: string }) {
  const [data, setData] = useState<TimeOffTypesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const seq = useRef(0);
  const q = `group=${encodeURIComponent(group)}`;
  const load = useCallback(() => {
    const n = ++seq.current;
    setError(null);
    fetchParsed(`/api/v1/availability/time-off-types?${q}`, (v) =>
      TimeOffTypesResponseSchema.parse(v),
    )
      .then((v) => n === seq.current && setData(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [q]);
  useEffect(load, [load]);

  return (
    <section
      aria-labelledby="types-h"
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-card p-4"
    >
      <h3 id="types-h" className="font-bold">
        Time-off types
      </h3>
      <p className="text-[13px] text-muted-foreground">
        What people can mark as time off in Availability. Shared by every team in the organisation;
        each has a mark and pattern, so it never depends on colour alone.
      </p>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {!data && !error && <p className="text-muted-foreground">Loading…</p>}
      {data && (
        <>
          <ul className="flex flex-col gap-2">
            {data.types.map((t) => (
              <li key={t.id} className="flex items-center gap-2.5">
                <TypeSwatch type={t} className="h-7 w-9 text-xs" />
                <span>{t.name}</span>
              </li>
            ))}
          </ul>
          {data.editable ? (
            <Button variant="outline" className="self-start" onClick={() => setEditing(true)}>
              Edit time-off types
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">
              Maintainers and Owners of the top-level group can change these.
            </p>
          )}
        </>
      )}
      {editing && data && (
        <TypesDialog
          group={group}
          types={data.types}
          onClose={(saved) => {
            setEditing(false);
            if (saved) setData({ types: saved, editable: true });
          }}
        />
      )}
    </section>
  );
}

type Draft = Omit<TimeOffType, "id"> & { id?: string; key: string };

function TypesDialog({
  group,
  types,
  onClose,
}: {
  group: string;
  types: TimeOffType[];
  onClose: (saved: TimeOffType[] | null) => void;
}) {
  const id = useId();
  const [rows, setRows] = useState<Draft[]>(() => types.map((t) => ({ ...t, key: t.id })));
  const [reassign, setReassign] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const kept = rows.filter((r) => r.id);
  const removed = types.filter((t) => !rows.some((r) => r.id === t.id));
  // A chosen target that was itself removed since falls back to the first kept type.
  const target = (from: string) => {
    const chosen = reassign[from];
    return chosen && kept.some((k) => k.id === chosen) ? chosen : kept[0]?.id;
  };
  const nextKey = useRef(0);
  const change = (key: string, patch: Partial<Draft>) =>
    setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Every removed type gets a target; the server only moves time off that exists.
      const res = TimeOffTypesResponseSchema.parse(
        await send(
          "PUT",
          `/api/v1/availability/time-off-types?group=${encodeURIComponent(group)}`,
          {
            types: rows.map(({ key: _key, ...r }) => r),
            reassign: Object.fromEntries(
              removed.flatMap((t) => {
                const to = target(t.id);
                return to ? [[t.id, to]] : [];
              }),
            ),
          },
        ),
      );
      onClose(res.types);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(null)}>
      <DialogContent
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={!busy}
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>Time-off types</DialogTitle>
            <DialogDescription>
              Name each type, give it a one- or two-character mark for the calendar cells, and pick
              a colour and pattern.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-3">
            {rows.map((r, i) => (
              <li
                key={r.key}
                className="flex flex-wrap items-end gap-2 border-b border-muted pb-3 last:border-0"
              >
                <span
                  aria-hidden="true"
                  style={typeStyle(r)}
                  className="flex size-11 flex-none items-center justify-center rounded-md text-[11px] font-bold"
                >
                  {r.mark}
                </span>
                <div className="flex min-w-0 flex-[1_1_160px] flex-col gap-1">
                  <Label htmlFor={`${id}-name-${r.key}`}>Name</Label>
                  <Input
                    noCount
                    id={`${id}-name-${r.key}`}
                    required
                    maxLength={40}
                    value={r.name}
                    onChange={(e) => change(r.key, { name: e.target.value })}
                  />
                </div>
                <div className="flex w-16 flex-col gap-1">
                  <Label htmlFor={`${id}-mark-${r.key}`}>Mark</Label>
                  <Input
                    id={`${id}-mark-${r.key}`}
                    required
                    maxLength={2}
                    value={r.mark}
                    onChange={(e) => change(r.key, { mark: e.target.value })}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${id}-colour-${r.key}`}>Colour</Label>
                  <select
                    id={`${id}-colour-${r.key}`}
                    className={SELECT}
                    value={r.colour}
                    onChange={(e) => change(r.key, { colour: e.target.value as TimeOffColour })}
                  >
                    {(Object.keys(TIME_OFF_COLOURS) as TimeOffColour[]).map((c) => (
                      <option key={c} value={c}>
                        {COLOUR_NAMES[c]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${id}-pattern-${r.key}`}>Pattern</Label>
                  <select
                    id={`${id}-pattern-${r.key}`}
                    className={SELECT}
                    value={r.pattern}
                    onChange={(e) => change(r.key, { pattern: e.target.value as TimeOffPattern })}
                  >
                    {TIME_OFF_PATTERNS.map((p) => (
                      <option key={p} value={p}>
                        {PATTERN_NAMES[p]}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={rows.length === 1}
                  onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
                >
                  Remove<span className="sr-only"> {r.name || `type ${i + 1}`}</span>
                </Button>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={rows.length >= MAX_TIME_OFF_TYPES}
            onClick={() =>
              setRows([
                ...rows,
                {
                  key: `new-${nextKey.current++}`,
                  name: "",
                  mark: "",
                  colour: "blue",
                  pattern: "solid",
                },
              ])
            }
          >
            Add a type
          </Button>

          {removed.length > 0 && kept.length > 0 && (
            <fieldset className="flex flex-col gap-2 rounded-lg border border-border p-3">
              <legend className="px-1 text-sm font-semibold">Time off of removed types</legend>
              {removed.map((t) => (
                <div key={t.id} className="flex flex-wrap items-center gap-2">
                  <Label htmlFor={`${id}-move-${t.id}`} className="font-normal">
                    {t.name}: move its time off to
                  </Label>
                  <select
                    id={`${id}-move-${t.id}`}
                    className={SELECT}
                    value={target(t.id)}
                    onChange={(e) => setReassign({ ...reassign, [t.id]: e.target.value })}
                  >
                    {kept.map((k) => (
                      <option key={k.key} value={k.id}>
                        {k.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </fieldset>
          )}
          {removed.length > 0 && kept.length === 0 && (
            <p className="text-sm text-warn-ink">
              Keep at least one existing type, so time off of removed types has somewhere to go.
            </p>
          )}

          {error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onClose(null)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || (removed.length > 0 && kept.length === 0)}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
