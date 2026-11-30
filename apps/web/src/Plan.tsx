import {
  CommitResultSchema,
  type Milestone,
  MilestonesResponseSchema,
  type PlanItemInput,
  type PlanningResponse,
  PlanningResponseSchema,
  type PlanTicket,
  planChanges,
  planChecks,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import { localToday } from "./Roadmap.js";

/** The milestone to plan: the next one to start, else the one running now. */
export function nextSprint<
  M extends { state: string; startDate: string | null; dueDate: string | null },
>(milestones: readonly M[], today: string): M | null {
  const active = milestones.filter((m) => m.state === "active");
  const upcoming = active
    .filter((m) => m.startDate && m.startDate > today)
    .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""));
  return (
    upcoming[0] ??
    active.find((m) => m.startDate && m.dueDate && m.startDate <= today && today <= m.dueDate) ??
    active[0] ??
    null
  );
}

/** Moves an item up (-1) or down (+1) in the list. */
export function move<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const to = index + by;
  if (to < 0 || to >= list.length) return [...list];
  const out = [...list];
  [out[index], out[to]] = [out[to] as T, out[index] as T];
  return out;
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

/** Sprint → Plan (#26): goal, capacity, tickets, assignees and dates, order, write to GitLab. */
export function PlanView({ group }: { group: string }) {
  const today = localToday();
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  const [milestone, setMilestone] = useState("");
  const [data, setData] = useState<PlanningResponse | null>(null);
  const [goal, setGoal] = useState("");
  const [items, setItems] = useState<PlanItemInput[]>([]);
  const [lead, setLead] = useState(false);
  // A failure to list milestones replaces the view; a failure to load one plan doesn't.
  const [error, setError] = useState<string | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [results, setResults] = useState<
    { ref: string; ok: boolean; error: string | null }[] | null
  >(null);
  const seq = useRef(0);
  const g = encodeURIComponent(group);

  useEffect(() => {
    let live = true;
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        if (!live) return;
        setMilestones(v.milestones);
        setMilestone(nextSprint(v.milestones, today)?.id ?? "");
      })
      .catch((err: Error) => live && setError(err.message));
    fetchParsed(`/api/v1/team-settings?group=${g}`, (v) =>
      Boolean((v as { editable?: boolean }).editable),
    )
      .then((e) => live && setLead(e))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [g, today]);

  const accept = useCallback((v: PlanningResponse) => {
    setData(v);
    setGoal(v.goal);
    setItems(v.items);
  }, []);

  useEffect(() => {
    if (!milestone) return;
    const n = ++seq.current;
    setData(null);
    setResults(null);
    setStatus("");
    setPlanError(null);
    const q = new URLSearchParams({ group, milestone, today });
    fetchParsed(`/api/v1/plans?${q}`, (v) => PlanningResponseSchema.parse(v))
      .then((v) => n === seq.current && accept(v))
      .catch((err: Error) => n === seq.current && setPlanError(err.message));
  }, [group, milestone, today, accept]);

  if (error) return <p role="alert">{error}</p>;
  if (!milestones) return <p>Loading milestones…</p>;
  if (!milestones.length) return <p>This group has no milestones to plan.</p>;

  const q = new URLSearchParams({ group, milestone, today });
  const tickets = new Map((data?.candidates ?? []).map((t) => [t.ref, t]));
  // Live: the same checks and preview the server makes, as you edit.
  const checks =
    data &&
    planChecks({
      items,
      tickets,
      people: data.checks.people,
      limit: data.checks.limit,
      hoursPerDay: data.hoursPerDay,
    });
  const changes = data ? planChanges(items, tickets) : [];
  const dirty =
    data !== null && (goal !== data.goal || JSON.stringify(items) !== JSON.stringify(data.items));

  const save = async () => {
    setBusy(true);
    setStatus("");
    try {
      accept(
        PlanningResponseSchema.parse(await send("PUT", `/api/v1/plans?${q}`, { goal, items })),
      );
      setStatus("Plan saved. Nothing has been written to GitLab yet.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const write = async () => {
    setBusy(true);
    setStatus("");
    try {
      const r = CommitResultSchema.parse(
        await send(
          "POST",
          `/api/v1/plans/commit?${q}`,
          checks?.ok ? {} : { overrideReason: reason },
        ),
      );
      setResults(r.results);
      setStatus(
        r.committed
          ? "Written to GitLab."
          : r.results.every((x) => x.ok)
            ? "Written to GitLab, but the plan changed meanwhile, so it stays a draft."
            : "Some changes couldn't be written; see below.",
      );
    } catch (err) {
      setStatus((err as Error).message);
      setBusy(false);
      return;
    }
    // Reload apart from the write, so a failed reload never hides that the write worked.
    const n = ++seq.current;
    try {
      const v = await fetchParsed(`/api/v1/plans?${q}`, (x) => PlanningResponseSchema.parse(x));
      if (n === seq.current) accept(v);
    } catch {
      if (n === seq.current) {
        setPlanError("Written, but the plan couldn't be reloaded; refresh the page");
      }
    } finally {
      setBusy(false);
    }
  };

  const update = (ref: string, patch: Partial<PlanItemInput>) =>
    setItems(items.map((i) => (i.ref === ref ? { ...i, ...patch } : i)));
  const toggle = (t: PlanTicket, on: boolean) =>
    setItems(
      on
        ? [
            ...items,
            {
              ref: t.ref,
              assignees: t.assignees.map((a) => a.username),
              startDate: t.startDate,
              dueDate: t.dueDate,
            },
          ]
        : items.filter((i) => i.ref !== t.ref),
    );

  return (
    <section aria-labelledby="plan-h" className="plan">
      <h3 id="plan-h" className="sr-only">
        Plan a sprint
      </h3>
      <div className="av-field" style={{ maxWidth: 320 }}>
        <label htmlFor="plan-milestone">Milestone to plan</label>
        <select
          id="plan-milestone"
          value={milestone}
          onChange={(e) => setMilestone(e.target.value)}
          style={{ minHeight: 44 }}
        >
          {milestones.map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}
              {m.startDate ? ` (${m.startDate} → ${m.dueDate ?? "?"})` : ""}
            </option>
          ))}
        </select>
      </div>
      {planError && <p role="alert">{planError}</p>}
      {!data && !planError && <p>Loading the plan…</p>}
      {data && checks && (
        <>
          {data.status === "committed" && (
            <p className="su-offnote">
              Written to GitLab {data.committedAt?.slice(0, 10)}
              {data.overrideReason ? `, going ahead because: ${data.overrideReason}` : ""}. Changes
              from here are a new draft.
            </p>
          )}
          {!lead && <p className="hl-muted">Only Maintainers and Owners can change the plan.</p>}
          <fieldset className="plan-step" disabled={!lead}>
            <legend>1. Goal</legend>
            <label htmlFor="plan-goal" className="sr-only">
              Sprint goal
            </label>
            <textarea
              id="plan-goal"
              rows={2}
              maxLength={1000}
              value={goal}
              placeholder="What this sprint is for, in a sentence"
              onChange={(e) => setGoal(e.target.value)}
            />
          </fieldset>

          <section className="plan-step" aria-labelledby="plan-cap-h">
            <h4 id="plan-cap-h">2. Capacity</h4>
            <ul className="plan-loads">
              {checks.people.map((p) => (
                <li key={p.username}>
                  <span className="plan-name">{p.name}</span>
                  <LoadBar load={p.load} limit={checks.limit} />
                  <span className={p.over ? "cap-over" : "hl-muted"}>
                    {p.availableDays === null
                      ? "no sprint dates"
                      : `${p.plannedDays} of ${p.availableDays} days (${p.load === null ? "–" : p.load >= 999 ? "no days" : pct(p.load)})${p.over ? `: over ${pct(checks.limit)}` : ""}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <fieldset className="plan-step" disabled={!lead}>
            <legend>3. Pick tickets</legend>
            {data.backlogTruncated && (
              <p className="hl-muted">
                The backlog has more open tickets than are listed here; planned ones always show.
              </p>
            )}
            <ul className="plan-pick">
              {data.candidates.map((t) => (
                <li key={t.ref}>
                  <label className="av-check">
                    <input
                      type="checkbox"
                      checked={items.some((i) => i.ref === t.ref)}
                      onChange={(e) => toggle(t, e.target.checked)}
                    />
                    <span>
                      <strong>{t.ref}</strong> {t.title}{" "}
                      <span className="hl-muted">
                        · {t.inSprint ? "in this sprint" : "backlog"} ·{" "}
                        {t.remaining
                          ? `${Math.round((t.remaining / 3600 / data.hoursPerDay) * 10) / 10} d`
                          : "no estimate"}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>

          <fieldset className="plan-step" disabled={!lead}>
            <legend>4–5. Assign, set dates and order (the last are dropped first)</legend>
            {items.length === 0 && <p className="hl-muted">Pick some tickets first.</p>}
            <ol className="plan-items">
              {items.map((item, index) => (
                <PlanRow
                  key={item.ref}
                  item={item}
                  ticket={tickets.get(item.ref)}
                  people={data.checks.people}
                  first={index === 0}
                  last={index === items.length - 1}
                  onChange={(patch) => update(item.ref, patch)}
                  onMove={(by) => setItems(move(items, index, by))}
                />
              ))}
            </ol>
          </fieldset>

          <section className="plan-step" aria-labelledby="plan-write-h">
            <h4 id="plan-write-h">6. Write to GitLab</h4>
            {!checks.ok && (
              <ul className="hl-reasons">
                {checks.undated.length > 0 && <li>No dates yet: {checks.undated.join(", ")}</li>}
                {checks.people
                  .filter((p) => p.over)
                  .map((p) => (
                    <li key={p.username}>
                      {p.name} is over {pct(checks.limit)} of their days
                    </li>
                  ))}
              </ul>
            )}
            {checks.unassigned.length > 0 && (
              <p className="hl-muted">Unassigned: {checks.unassigned.join(", ")}</p>
            )}
            {checks.unestimated.length > 0 && (
              <p className="hl-muted">No estimate: {checks.unestimated.join(", ")}</p>
            )}
            <h5 className="plan-sub">What would change in GitLab</h5>
            {changes.length === 0 ? (
              <p className="hl-muted">Nothing: GitLab already matches the plan.</p>
            ) : (
              <div className="cap-scroll">
                <table className="cap-table hl-table">
                  <thead>
                    <tr>
                      <th scope="col">Ticket</th>
                      <th scope="col">Change</th>
                      <th scope="col">From</th>
                      <th scope="col">To</th>
                    </tr>
                  </thead>
                  <tbody>
                    {changes.map((c) => (
                      <tr key={`${c.ref}:${c.kind}`}>
                        <th scope="row">
                          {c.ref}
                          <span className="hl-ticket-title">{c.title}</span>
                        </th>
                        <td>{CHANGE_NAME[c.kind]}</td>
                        <td>{c.from}</td>
                        <td>{c.to}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {lead && !checks.ok && (
              <div className="av-field su-text">
                <label htmlFor="plan-reason">Why go ahead anyway? (needed to write)</label>
                <textarea
                  id="plan-reason"
                  rows={2}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
            )}
            {lead && (
              <div className="su-post">
                <button type="button" onClick={save} disabled={busy || !dirty}>
                  Save plan
                </button>
                <button
                  type="button"
                  className="av-primary"
                  onClick={write}
                  disabled={
                    busy ||
                    dirty ||
                    !data.canWrite ||
                    changes.length === 0 ||
                    (!checks.ok && !reason.trim())
                  }
                >
                  Write {changes.length} change{changes.length === 1 ? "" : "s"} to GitLab
                </button>
                <span aria-live="polite" className="hl-muted">
                  {status}
                  {dirty && !status ? "Save the plan before writing it." : ""}
                  {!data.canWrite
                    ? " Writing needs OpenRituals to have write access to GitLab."
                    : ""}
                </span>
              </div>
            )}
            {results && (
              <ul className="hl-reasons">
                {results.map((r) => (
                  <li key={r.ref}>
                    {r.ref}: {r.ok ? "written" : `not written (${r.error})`}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}

const CHANGE_NAME = {
  add: "Add to sprint",
  remove: "Take out of sprint",
  assignee: "Assignee",
  dates: "Dates",
} as const;

/** Planned work against available days, with a mark at the limit. */
function LoadBar({ load, limit }: { load: number | null; limit: number }) {
  if (load === null) return <span className="plan-bar" aria-hidden="true" />;
  // The bar shows up to 150%; the limit mark sits at its share of that.
  const scale = 1.5;
  return (
    <span className="plan-bar" aria-hidden="true">
      <span
        className={`plan-fill ${load > limit ? "is-over" : ""}`}
        style={{ width: `${Math.min(100, (load / scale) * 100)}%` }}
      />
      <span className="plan-limit" style={{ left: `${(limit / scale) * 100}%` }} />
    </span>
  );
}

function PlanRow({
  item,
  ticket,
  people,
  first,
  last,
  onChange,
  onMove,
}: {
  item: PlanItemInput;
  ticket: PlanTicket | undefined;
  people: readonly { username: string; name: string }[];
  first: boolean;
  last: boolean;
  onChange: (patch: Partial<PlanItemInput>) => void;
  onMove: (by: -1 | 1) => void;
}) {
  const id = useId();
  const key = [...item.assignees].sort().join(",");
  const several = item.assignees.length > 1;
  return (
    <li className="plan-row">
      <div className="plan-row-head">
        <strong>{item.ref}</strong> <span>{ticket?.title}</span>
        <span className="plan-move">
          <button
            type="button"
            disabled={first}
            onClick={() => onMove(-1)}
            aria-label={`Move ${item.ref} up`}
          >
            ↑
          </button>
          <button
            type="button"
            disabled={last}
            onClick={() => onMove(1)}
            aria-label={`Move ${item.ref} down`}
          >
            ↓
          </button>
        </span>
      </div>
      <div className="plan-row-fields">
        <div className="av-field">
          <label htmlFor={`${id}-who`}>Assignee</label>
          <select
            id={`${id}-who`}
            value={several ? key : (item.assignees[0] ?? "")}
            onChange={(e) =>
              onChange({ assignees: e.target.value ? e.target.value.split(",") : [] })
            }
          >
            {several && <option value={key}>{item.assignees.join(" and ")}</option>}
            <option value="">Nobody</option>
            {people.map((p) => (
              <option key={p.username} value={p.username}>
                {p.name}
              </option>
            ))}
            {!several &&
              item.assignees[0] &&
              !people.some((p) => p.username === item.assignees[0]) && (
                <option value={item.assignees[0]}>{item.assignees[0]} (outside the group)</option>
              )}
          </select>
        </div>
        <div className="av-field">
          <label htmlFor={`${id}-start`}>Start</label>
          <input
            id={`${id}-start`}
            type="date"
            value={item.startDate ?? ""}
            onChange={(e) => onChange({ startDate: e.target.value || null })}
          />
        </div>
        <div className="av-field">
          <label htmlFor={`${id}-due`}>Due</label>
          <input
            id={`${id}-due`}
            type="date"
            value={item.dueDate ?? ""}
            onChange={(e) => onChange({ dueDate: e.target.value || null })}
          />
        </div>
      </div>
    </li>
  );
}
