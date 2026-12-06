import {
  type Milestone,
  type PlanningResponse,
  PlanningResponseSchema,
  shortRef,
  TeamSettingsSchema,
} from "@openrituals/shared";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { fetchParsed, send } from "./api.js";
import { IconAction } from "./IconAction.js";
import { moved, nextSummary, whatsNext } from "./whatsNext.js";

/**
 * Review → What's next (#305): the product goal, the next sprint's proposed tickets in priority
 * order with their estimates and readiness, and the line where they stop fitting the team's
 * capacity. A lead reorders them; the order is the next sprint's plan order (nothing goes to
 * GitLab), which Refinement and Planning follow.
 */
export function WhatsNext({
  group,
  next,
  lead,
  present,
  reloadKey,
}: {
  group: string;
  /** The sprint after the one reviewed (the server's, as Refinement's); null when there's none. */
  next: Pick<Milestone, "id" | "title"> | null;
  lead: boolean;
  present: boolean;
  /** Changes when the next sprint's tickets may have (decisions carried out). */
  reloadKey: string;
}) {
  const id = useId();
  const [plan, setPlan] = useState<PlanningResponse | null>(null);
  const [goal, setGoal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const g = encodeURIComponent(group);
  const q = next ? `group=${g}&milestone=${encodeURIComponent(next.id)}` : "";
  // Only the latest load counts: another sprint's slower answer never shows under this one.
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setPlan(null);
    setError(null);
    if (!q) return;
    fetchParsed(`/api/v1/plans?${q}`, (v) => PlanningResponseSchema.parse(v))
      .then((v) => n === seq.current && setPlan(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [q]);
  useEffect(load, [load, reloadKey]);
  useEffect(() => {
    fetchParsed(`/api/v1/team-settings?group=${g}`, (v) =>
      TeamSettingsSchema.parse((v as { settings: unknown }).settings),
    )
      .then((s) => setGoal(s.planning.productGoal))
      .catch(() => setGoal(null));
  }, [g]);

  const view = plan ? whatsNext(plan) : null;
  const move = async (from: number, by: -1 | 1) => {
    if (!plan || !view || busy) return;
    // A committed plan goes back to draft when its order changes: say so first.
    if (
      plan.status === "committed" &&
      !window.confirm(
        `${next?.title}'s plan is committed. Changing its order puts it back to draft until it's committed again in Planning. Go ahead?`,
      )
    ) {
      return;
    }
    const order = moved(
      view.rows.map((r) => r.ref),
      from,
      by,
    );
    setBusy(true);
    setStatus("");
    try {
      // Only the order changes: read the plan as it is now, so changes made in Planning
      // meanwhile (assignees, dates, tickets added) stand.
      const fresh = await fetchParsed(`/api/v1/plans?${q}`, (v) => PlanningResponseSchema.parse(v));
      const byRef = new Map(fresh.items.map((i) => [i.ref, i]));
      const ranked = order.flatMap((ref) => {
        const saved = byRef.get(ref);
        if (saved) return [saved];
        // Not in the plan yet (the milestone's order): it joins as it is.
        const c = fresh.candidates.find((x) => x.ref === ref && x.inSprint);
        return c
          ? [
              {
                ref,
                assignees: c.assignees.map((a) => a.username),
                startDate: c.startDate,
                dueDate: c.dueDate,
                dropFirst: false,
              },
            ]
          : [];
      });
      // Anything planned meanwhile that this list didn't have keeps its place at the end.
      const rest = fresh.items.filter((i) => !order.includes(i.ref));
      setPlan(
        PlanningResponseSchema.parse(
          await send("PUT", `/api/v1/plans?${q}`, {
            goal: fresh.goal,
            items: [...ranked, ...rest],
          }),
        ),
      );
      const moving = view.rows[from];
      setStatus(
        `${moving ? shortRef(moving.ref, group) : "Ticket"} moved ${by < 0 ? "up" : "down"}.`,
      );
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const firstOver = view ? view.rows.findIndex((r) => !r.fits) : -1;
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      <h4 id={`${id}-h`} className="text-xl font-bold">
        What's next
      </h4>
      <p className="text-sm text-ink-2">
        With stakeholders: what matters most next, with each ticket's size and the team's capacity
        in front of everyone. The order is the next sprint's priority; Planning commits to what
        fits.
      </p>
      <p className="text-sm">
        <strong>Product goal:</strong>{" "}
        {goal ? (
          goal
        ) : (
          <span className="text-muted-foreground">not set yet (Settings → Sprints)</span>
        )}
      </p>
      {!next && (
        <p className="text-sm text-muted-foreground">
          No next sprint yet: create its milestone to see what's proposed for it.
        </p>
      )}
      {next && error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {next && !plan && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
      {view && plan && (
        <>
          {plan.status === "committed" && (
            <p className="text-sm text-ink-2">
              {next?.title}'s plan is committed; reordering puts it back to draft.
            </p>
          )}
          {plan.goal && (
            <p className="text-sm">
              <strong>Draft goal for {next?.title}:</strong> {plan.goal}
            </p>
          )}
          <p className="text-sm">
            {view.capacity !== null ? (
              <>
                About <strong>{view.capacity} days</strong> of work fit {next?.title} (people's
                available days at the team's {Math.round(plan.checks.limit * 100)}% load limit).
              </>
            ) : (
              "Nobody's available days are known yet, so there's no capacity line."
            )}
          </p>
          {view.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing proposed for {next?.title} yet: add tickets to its milestone, or plan it.
            </p>
          ) : (
            <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {view.rows.map((r, i) => (
                <li key={r.ref} className="flex flex-col">
                  {i === firstOver && (
                    <p className="border-y-2 border-dashed border-warn bg-warn-soft px-3 py-1 text-xs font-semibold text-warn-ink">
                      Capacity line: below here doesn't fit {next?.title}
                    </p>
                  )}
                  <div
                    className={
                      r.fits
                        ? "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                        : "flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-muted-foreground"
                    }
                  >
                    <span className="w-6 text-sm tabular-nums text-ink-2">{i + 1}.</span>
                    <a
                      href={r.webUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex min-h-11 items-center font-mono text-xs text-primary"
                    >
                      {shortRef(r.ref, group)}
                      <span className="sr-only"> (opens GitLab in a new tab)</span>
                    </a>
                    <span className="min-w-0 flex-1 basis-40">{r.title}</span>
                    <span className="text-xs tabular-nums">
                      {r.estimated ? `${r.days} d` : "no estimate"} · {r.total} d so far
                    </span>
                    <span
                      className={
                        r.ready
                          ? "rounded-full bg-ok-soft px-2 py-0.5 text-xs font-semibold text-ok-ink"
                          : "rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-ink-2"
                      }
                    >
                      {r.ready ? "Ready" : "Not ready"}
                    </span>
                    {r.fits ? null : <span className="sr-only">: doesn't fit</span>}
                    {lead && !present && (
                      <span className="flex">
                        {/* Still focusable when unavailable, so focus stays with the row. */}
                        <IconAction
                          icon={ArrowUp}
                          label={`Move ${shortRef(r.ref, group)} up`}
                          softDisabled={busy || i === 0}
                          onClick={() => void move(i, -1)}
                        />
                        <IconAction
                          icon={ArrowDown}
                          label={`Move ${shortRef(r.ref, group)} down`}
                          softDisabled={busy || i === view.rows.length - 1}
                          onClick={() => void move(i, 1)}
                        />
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
          {!present && next && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  const text = nextSummary({
                    next: next.title,
                    productGoal: goal,
                    rows: view.rows,
                    capacity: view.capacity,
                    shortRef: (r) => shortRef(r, group),
                    order: view.order,
                  });
                  // Over plain http (not localhost) there's no clipboard: say so, don't fail.
                  if (!navigator.clipboard?.writeText) {
                    setStatus("Couldn't copy: the clipboard needs a secure (https) address.");
                    return;
                  }
                  navigator.clipboard
                    .writeText(text)
                    .then(() =>
                      setStatus(
                        "Copied: send it to stakeholders who couldn't come, for their say.",
                      ),
                    )
                    .catch(() => setStatus("Couldn't copy; your browser blocked the clipboard."));
                }}
              >
                Copy what's next for stakeholders
              </Button>
            </div>
          )}
          {view.order === "milestone" && view.rows.length > 0 && (
            <p className="text-xs text-muted-foreground">
              In the milestone's order until a lead orders them; ordering saves it as the plan's.
            </p>
          )}
        </>
      )}
      <p aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
        {status}
      </p>
    </section>
  );
}
