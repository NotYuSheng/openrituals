import {
  ESTIMATE_MAX,
  type EstimateSuggestions,
  EstimateSuggestionsSchema,
  EstimatesResultSchema,
  type RefineTicket,
} from "@openrituals/shared";
import { Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { SentToModel } from "./Assist.js";
import { send } from "./api.js";

type Row = { ref: string; title: string; days: string; reason: string; keep: boolean };

/**
 * Estimates for every ticket in refinement without one, at once (#341): the model suggests, a
 * lead keeps and edits, and Apply sets the kept ones in GitLab.
 */
export function EstimateSuggest({
  q,
  tickets,
  canApply,
  model,
  onApplied,
}: {
  /** The refinement's query (group and milestone). */
  q: string;
  /** Refinement's tickets without an estimate. */
  tickets: readonly RefineTicket[];
  /** A lead whose GitLab sign-in can write. */
  canApply: boolean;
  model: string | null;
  onApplied: () => void;
}) {
  const id = useId();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [sent, setSent] = useState("");
  const [busy, setBusy] = useState<"suggest" | "apply" | null>(null);
  const [status, setStatus] = useState("");
  if (!tickets.length) return null;
  // At most this many a time; the rest after (#341).
  const asked = tickets.slice(0, ESTIMATE_MAX);

  const suggest = async () => {
    setBusy("suggest");
    setStatus("");
    try {
      const r: EstimateSuggestions = EstimateSuggestionsSchema.parse(
        await send("POST", `/api/v1/assist/estimates?${q}`, {
          refs: asked.map((t) => t.ref),
        }),
      );
      setRows(
        r.estimates.map((e) => ({
          ref: e.ref,
          title: tickets.find((t) => t.ref === e.ref)?.title ?? "",
          days: String(e.days),
          reason: e.reason,
          keep: true,
        })),
      );
      setSent(r.sent);
      const missed = asked.length - r.estimates.length;
      const later = tickets.length - asked.length;
      setStatus(
        [
          missed > 0 ? `No suggestion for ${missed}: estimate those yourself.` : "",
          later > 0
            ? `Only the first ${asked.length} were asked about; suggest again for the rest.`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // What GitLab takes: from an hour to 60 days. Others are marked, not sent.
  const inRange = (d: string) => Number(d) >= 0.125 && Number(d) <= 60;
  const kept = (rows ?? []).filter((r) => r.keep && inRange(r.days));
  const outOfRange = (rows ?? []).filter((r) => r.keep && !inRange(r.days));
  const apply = async () => {
    setBusy("apply");
    setStatus("");
    try {
      const { results } = EstimatesResultSchema.parse(
        await send("POST", `/api/v1/sessions/refinement/estimates?${q}`, {
          estimates: kept.map((r) => ({ ref: r.ref, days: Number(r.days) })),
        }),
      );
      const failed = results.filter((r) => !r.ok);
      setStatus(
        failed.length
          ? `${results.length - failed.length} set; not set: ${failed.map((f) => `${f.ref} (${f.error})`).join(", ")}`
          : `${results.length} estimate${results.length === 1 ? "" : "s"} set in GitLab.`,
      );
      // The ones set leave the table, so trying again never sends them twice.
      const done = new Set(results.filter((r) => r.ok).map((r) => r.ref));
      const left = (rows ?? []).filter((r) => !done.has(r.ref));
      setRows(left.length ? left : null);
      onApplied();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const set = (ref: string, patch: Partial<Row>) =>
    setRows((rows ?? []).map((r) => (r.ref === ref ? { ...r, ...patch } : r)));

  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
    >
      <h4 id={`${id}-h`} className="flex items-center gap-1.5 text-sm font-semibold">
        <Sparkles className="size-4" aria-hidden="true" />
        Estimates
        <span className="font-normal text-muted-foreground">(suggestions; you decide)</span>
      </h4>
      {!rows && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            className="min-h-11"
            disabled={busy !== null}
            onClick={() => void suggest()}
          >
            {busy === "suggest"
              ? "Thinking…"
              : tickets.length > asked.length
                ? `Suggest estimates for the first ${asked.length} of ${tickets.length} without one`
                : `Suggest estimates for the ${tickets.length} without one`}
          </Button>
          <span className="text-sm text-muted-foreground">
            From each ticket and how long this sprint's finished ones took.
          </span>
        </div>
      )}
      {rows && rows.length > 0 && (
        <>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-sm [&_td]:border-t [&_td]:border-[#eef0f3] [&_td]:px-2 [&_td]:py-2 [&_td]:align-top [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left">
              <thead>
                <tr className="text-xs text-muted-foreground uppercase">
                  <th scope="col">Keep</th>
                  <th scope="col">Ticket</th>
                  <th scope="col">Days</th>
                  <th scope="col">Why</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.ref}>
                    <td>
                      {/* The whole 44px cell is the target. */}
                      <label className="flex size-11 cursor-pointer items-center justify-center">
                        <input
                          type="checkbox"
                          className="size-5"
                          aria-label={`Keep the estimate for ${r.ref}`}
                          checked={r.keep}
                          onChange={(e) => set(r.ref, { keep: e.target.checked })}
                        />
                      </label>
                    </td>
                    <td>
                      <strong>{r.ref}</strong> {r.title}
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0.5}
                        max={60}
                        step={0.5}
                        aria-label={`Days for ${r.ref}`}
                        className="h-11 w-20 rounded-md border border-input bg-card px-2"
                        aria-invalid={(r.keep && !inRange(r.days)) || undefined}
                        value={r.days}
                        onChange={(e) => set(r.ref, { days: e.target.value })}
                      />
                    </td>
                    <td className="text-ink-2">{r.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {outOfRange.length > 0 && (
              <span className="text-sm text-warn-ink">
                {outOfRange.map((r) => r.ref).join(", ")}: between 0.125 and 60 days, or untick it.
              </span>
            )}
            {canApply ? (
              <Button
                className="min-h-11"
                disabled={busy !== null || kept.length === 0}
                onClick={() => void apply()}
              >
                {busy === "apply"
                  ? "Setting…"
                  : `Set ${kept.length} estimate${kept.length === 1 ? "" : "s"} in GitLab`}
              </Button>
            ) : (
              <span className="text-sm text-muted-foreground">
                A Maintainer or Owner with write access sets them.
              </span>
            )}
            <Button
              variant="outline"
              className="min-h-11"
              disabled={busy !== null}
              onClick={() => setRows(null)}
            >
              Discard
            </Button>
          </div>
          <SentToModel sent={sent} model={model} />
        </>
      )}
      <p aria-live="polite" className="text-sm text-ink-2">
        {status}
      </p>
    </section>
  );
}
