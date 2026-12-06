import {
  type Milestone,
  type PlanningResponse,
  PlanningResponseSchema,
  shortRef,
  TeamSettingsSchema,
} from "@openrituals/shared";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { fetchParsed, send } from "./api.js";
import { IconAction } from "./IconAction.js";
import { moved, whatsNext } from "./whatsNext.js";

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
}: {
  group: string;
  /** The sprint after the one reviewed; null when there isn't one yet. */
  next: Pick<Milestone, "id" | "title"> | null;
  lead: boolean;
  present: boolean;
}) {
  const id = useId();
  const [plan, setPlan] = useState<PlanningResponse | null>(null);
  const [goal, setGoal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const g = encodeURIComponent(group);
  const q = next ? `group=${g}&milestone=${encodeURIComponent(next.id)}` : "";
  const load = useCallback(() => {
    if (!next) return;
    fetchParsed(`/api/v1/plans?${q}`, (v) => PlanningResponseSchema.parse(v))
      .then((v) => {
        setPlan(v);
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  }, [next, q]);
  useEffect(load, [load]);
  useEffect(() => {
    fetchParsed(`/api/v1/team-settings?group=${g}`, (v) =>
      TeamSettingsSchema.parse((v as { settings: unknown }).settings),
    )
      .then((s) => setGoal(s.planning.productGoal))
      .catch(() => setGoal(null));
  }, [g]);

  const view = plan ? whatsNext(plan) : null;
  const move = async (from: number, by: -1 | 1) => {
    if (!plan || !view) return;
    const order = moved(
      view.rows.map((r) => r.ref),
      from,
      by,
    );
    // The plan's items, in the new order; tickets not yet in the plan join it as they are.
    const byRef = new Map(plan.items.map((i) => [i.ref, i]));
    const items = order.map((ref) => {
      const saved = byRef.get(ref);
      if (saved) return saved;
      const c = plan.candidates.find((x) => x.ref === ref);
      return {
        ref,
        assignees: c?.assignees.map((a) => a.username) ?? [],
        startDate: c?.startDate ?? null,
        dueDate: c?.dueDate ?? null,
        dropFirst: false,
      };
    });
    setBusy(true);
    setStatus("");
    try {
      setPlan(
        PlanningResponseSchema.parse(
          await send("PUT", `/api/v1/plans?${q}`, { goal: plan.goal, items }),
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
                      {r.days ? `${r.days} d` : "no estimate"} · {r.total} d so far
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
                        <IconAction
                          icon={ArrowUp}
                          label={`Move ${shortRef(r.ref, group)} up`}
                          disabled={busy || i === 0}
                          onClick={() => void move(i, -1)}
                        />
                        <IconAction
                          icon={ArrowDown}
                          label={`Move ${shortRef(r.ref, group)} down`}
                          disabled={busy || i === view.rows.length - 1}
                          onClick={() => void move(i, 1)}
                        />
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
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
