import {
  CommitResultSchema,
  isSpike,
  type Milestone,
  MilestonesResponseSchema,
  type PlanItemInput,
  type PlanLoad,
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayMonth = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

/** "16–18 Dec", "24 Dec" or "30 Dec–2 Jan". */
export function rangeText(start: string, end: string) {
  if (start === end) return dayMonth(start);
  if (start.slice(0, 7) === end.slice(0, 7))
    return `${Number(start.slice(8, 10))}–${dayMonth(end)}`;
  return `${dayMonth(start)}–${dayMonth(end)}`;
}

const OFF_NAMES: Record<PlanLoad["timeOff"][number]["kind"], string> = {
  leave: "off",
  exam: "exams",
  study: "study",
  in_lieu: "off in lieu",
  training: "training",
  other: "away",
};

/** "9 working days · exams 16–18 Dec", "7 working days · 3 days a week · off 24 Dec". */
export function availabilityText(p: Pick<PlanLoad, "availableDays" | "daysPerWeek" | "timeOff">) {
  if (p.availableDays === null) return "no sprint dates";
  const parts = [`${p.availableDays} working day${p.availableDays === 1 ? "" : "s"}`];
  if (p.daysPerWeek < 5) parts.push(`${p.daysPerWeek} day${p.daysPerWeek === 1 ? "" : "s"} a week`);
  for (const t of p.timeOff) {
    const half = t.portion === "am" ? " (morning)" : t.portion === "pm" ? " (afternoon)" : "";
    parts.push(`${OFF_NAMES[t.kind]} ${rangeText(t.startDate, t.endDate)}${half}`);
  }
  return parts.join(" · ");
}

/** Rounded up to a tenth, ignoring float noise (9.3 − 9 is 0.3, not 0.4). */
const upToTenth = (x: number) => Math.ceil(Math.round(x * 1000) / 100) / 10;

/** "7 of 9 d committed (78%) · under the 80% line", or how much to move out when over. */
export function loadText(
  p: Pick<PlanLoad, "availableDays" | "plannedDays" | "load">,
  limit: number,
) {
  if (p.availableDays === null || p.load === null) return `${p.plannedDays} d committed`;
  if (p.load >= 999) return `${p.plannedDays} d committed, no working days`;
  const head = `${p.plannedDays} of ${p.availableDays} d committed (${pct(p.load)})`;
  if (p.load <= limit) return `${head} · under the ${pct(limit)} line`;
  if (p.load > 1) {
    const out = upToTenth(p.plannedDays - p.availableDays);
    return `${head} · over capacity: move ${out} d out`;
  }
  const out = upToTenth(p.plannedDays - p.availableDays * limit);
  return `${head} · over the ${pct(limit)} line: move ${out} d out`;
}

/** "Mon 14 Dec – Fri 8 Jan · 4 weeks · 18 working days after public holidays". */
export function sprintText(
  m: Pick<Milestone, "startDate" | "dueDate">,
  workingDays: number | null,
) {
  if (!m.startDate || !m.dueDate) return "No dates on this milestone";
  const day = (d: string) =>
    new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const span =
    (Date.parse(`${m.dueDate}T12:00:00Z`) - Date.parse(`${m.startDate}T12:00:00Z`)) / 86_400_000 +
    1;
  const weeks = Math.round(span / 7);
  const parts = [
    `${day(m.startDate)} – ${day(m.dueDate)}`,
    `${weeks} week${weeks === 1 ? "" : "s"}`,
  ];
  if (workingDays !== null) parts.push(`${workingDays} working days after public holidays`);
  return parts.join(" · ");
}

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
  // The preview of GitLab changes shows once the lead asks to review them.
  const [reviewing, setReviewing] = useState(false);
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
    setReviewing(false);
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
      spikeCapDays: data.checks.spikeCapDays,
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
              dropFirst: false,
            },
          ]
        : items.filter((i) => i.ref !== t.ref),
    );
  /** Plans a ticket for someone (or nobody), adding it to the plan if needed. */
  const assign = (ref: string, username: string | null) => {
    const assignees = username ? [username] : [];
    if (items.some((i) => i.ref === ref)) return update(ref, { assignees });
    const t = tickets.get(ref);
    if (!t) return;
    setItems([
      ...items,
      { ref, assignees, startDate: t.startDate, dueDate: t.dueDate, dropFirst: false },
    ]);
  };

  const planned = new Set(items.map((i) => i.ref));
  const ready = (data?.candidates ?? []).filter((t) => !planned.has(t.ref) && t.remaining > 0);
  const unrefined = (data?.candidates ?? []).filter((t) => !planned.has(t.ref) && !t.remaining);
  const days = (sec: number) => Math.round((sec / 3600 / (data?.hoursPerDay ?? 8)) * 10) / 10;
  const nameOf = (u: string) => data?.checks.people.find((p) => p.username === u)?.name ?? u;
  // Steps done so far, for the progress row.
  const steps = checks
    ? [
        { label: "Goal", done: goal.trim() !== "" },
        { label: "Capacity", done: checks.noAvailability.length === 0 },
        { label: "Pick tickets", done: items.length > 0 },
        {
          label: "Assign & dates",
          done: items.length > 0 && !checks.undated.length && !checks.unassigned.length,
        },
        { label: "Drop order", done: items.length > 0 && checks.noDropFirst.length === 0 },
        { label: "Write to GitLab", done: data?.status === "committed" && changes.length === 0 },
      ]
    : [];
  const current = steps.findIndex((x) => !x.done);
  const people = data?.checks.people ?? [];
  const cards = [
    ...people.map((p) => ({ key: p.username, person: p as PlanLoad | null })),
    { key: "", person: null },
  ];

  return (
    <section aria-labelledby="plan-h" className="plan">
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
      <h3 id="plan-h" className="plan-title">
        {data ? `Plan ${data.milestone.title}` : "Plan a sprint"}
      </h3>
      {planError && <p role="alert">{planError}</p>}
      {!data && !planError && <p>Loading the plan…</p>}
      {data && checks && (
        <>
          <p className="hl-muted">{sprintText(data.milestone, data.workingDays)}</p>
          <ol className="plan-steps" aria-label="Steps">
            {steps.map((x, i) => (
              <li
                key={x.label}
                className={x.done ? "is-done" : i === current ? "is-now" : ""}
                aria-current={i === current ? "step" : undefined}
              >
                <span className="plan-step-n" aria-hidden="true">
                  {x.done ? "✓" : i + 1}
                </span>
                {x.label}
                {x.done && <span className="sr-only"> (done)</span>}
              </li>
            ))}
          </ol>
          {data.status === "committed" && (
            <p className="su-offnote">
              Written to GitLab {data.committedAt?.slice(0, 10)}
              {data.overrideReason ? `, going ahead because: ${data.overrideReason}` : ""}. Changes
              from here are a new draft.
            </p>
          )}
          {!lead && <p className="hl-muted">Only Maintainers and Owners can change the plan.</p>}
          <div className="av-field plan-goal">
            <label htmlFor="plan-goal">Sprint goal</label>
            <input
              id="plan-goal"
              maxLength={1000}
              value={goal}
              disabled={!lead}
              placeholder="What this sprint is for, in a sentence"
              onChange={(e) => setGoal(e.target.value)}
            />
          </div>

          <div className="plan-board">
            <section className="plan-backlog" aria-labelledby="plan-ready-h">
              <h4 id="plan-ready-h">
                Ready backlog <span className="hl-muted">refined, with estimates</span>
              </h4>
              {data.backlogTruncated && (
                <p className="hl-muted">
                  The backlog has more open tickets than are listed; planned ones always show.
                </p>
              )}
              {ready.length === 0 && <p className="hl-muted">Nothing estimated left to plan.</p>}
              <ul className="plan-cards">
                {ready.map((t) => (
                  <BacklogCard
                    key={t.ref}
                    t={t}
                    est={`${days(t.remaining)} d`}
                    people={people}
                    lead={lead}
                    onAssign={(u) => assign(t.ref, u)}
                  />
                ))}
              </ul>
              {lead && <p className="hl-muted">Drag a ticket onto a person to assign it.</p>}
              {unrefined.length > 0 && (
                <details className="plan-unrefined">
                  <summary>Not estimated yet ({unrefined.length})</summary>
                  <ul className="plan-cards">
                    {unrefined.map((t) => (
                      <BacklogCard
                        key={t.ref}
                        t={t}
                        est="no estimate"
                        people={people}
                        lead={lead}
                        onAssign={(u) => assign(t.ref, u)}
                      />
                    ))}
                  </ul>
                </details>
              )}
            </section>

            <div className="plan-people">
              {cards.map(({ key, person }) => {
                const inTeam = (u: string) => people.some((p) => p.username === u);
                // Tickets with nobody in the team on them go in the last column, so none is lost.
                const mine = items.filter((i) =>
                  person ? i.assignees.includes(person.username) : !i.assignees.some(inTeam),
                );
                if (!person && mine.length === 0) return null;
                const load = person && checks.people.find((x) => x.username === person.username);
                return (
                  <section
                    key={key || "nobody"}
                    className="plan-person"
                    aria-label={person ? person.name : "Not assigned to anyone in the team"}
                    onDragOver={(e) => lead && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const ref = e.dataTransfer.getData("text/plain");
                      if (lead && ref) assign(ref, person?.username ?? null);
                    }}
                  >
                    <div className="plan-person-head">
                      <span className="plan-avatar" aria-hidden="true">
                        {(person?.name ?? "?").slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <strong>
                          {person ? person.name : "Not assigned to anyone in the team"}
                        </strong>
                        {person && (
                          <span className="hl-muted plan-avail">{availabilityText(person)}</span>
                        )}
                      </div>
                    </div>
                    {load && (
                      <>
                        <LoadBar load={load.load} limit={checks.limit} />
                        <p className={load.over ? "cap-over plan-load" : "hl-muted plan-load"}>
                          {loadText(load, checks.limit)}
                        </p>
                      </>
                    )}
                    <ul className="plan-cards">
                      {mine.map((item) => {
                        const t = tickets.get(item.ref);
                        const lastOfMine =
                          person &&
                          items.filter((i) => i.assignees.includes(person.username)).at(-1)?.ref ===
                            item.ref;
                        return (
                          <PlannedCard
                            key={item.ref}
                            item={item}
                            ticket={t}
                            est={t?.remaining ? `${days(t.remaining)} d` : "no estimate"}
                            spikeCap={data.checks.spikeCapDays}
                            overCap={checks.spikesOverCap.includes(item.ref)}
                            suggestDropFirst={Boolean(lastOfMine)}
                            people={people}
                            lead={lead}
                            onChange={(patch) => update(item.ref, patch)}
                            onRemove={() => t && toggle(t, false)}
                          />
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </div>
          </div>

          <section className="plan-step" aria-labelledby="plan-order-h">
            <h4 id="plan-order-h">Drop order</h4>
            <p className="hl-muted">
              Most important first. If the sprint runs short, tickets marked "drop first" go, then
              the last ones here.
            </p>
            {items.length === 0 && <p className="hl-muted">Plan some tickets first.</p>}
            <ol className="plan-items">
              {items.map((item, index) => (
                <PlanRow
                  key={item.ref}
                  item={item}
                  ticket={tickets.get(item.ref)}
                  people={data.checks.people}
                  first={index === 0}
                  last={index === items.length - 1}
                  lead={lead}
                  onMove={(by) => setItems(move(items, index, by))}
                />
              ))}
            </ol>
          </section>

          <section className="plan-step" aria-labelledby="plan-write-h">
            <h4 id="plan-write-h">Before closing planning</h4>
            <ul className="plan-checks">
              <Check ok={goal.trim() !== ""} text="Sprint goal set" />
              <Check
                ok={checks.noAvailability.length === 0}
                text={
                  checks.noAvailability.length === 0
                    ? "Availability entered for everyone"
                    : `No working pattern entered for ${checks.noAvailability.map(nameOf).join(", ")}`
                }
              />
              {checks.people.some((p) => p.over) ? (
                checks.people
                  .filter((p) => p.over)
                  .map((p) => (
                    <Check
                      key={p.username}
                      ok={false}
                      text={
                        (p.load ?? 0) > 1
                          ? `${p.name} over capacity`
                          : `${p.name} over the ${pct(checks.limit)} line`
                      }
                    />
                  ))
              ) : (
                <Check ok text={`Everyone under the ${pct(checks.limit)} line`} />
              )}
              <Check
                ok={checks.undated.length === 0}
                text={
                  checks.undated.length === 0
                    ? "Every planned ticket has dates"
                    : `${checks.undated.length} ticket${checks.undated.length === 1 ? "" : "s"} without dates`
                }
              />
              {checks.noDropFirst.map((u) => (
                <Check key={u} ok={false} text={`${nameOf(u)} has no "drop first" ticket yet`} />
              ))}
              {checks.spikesOverCap.length > 0 && (
                <Check
                  ok={false}
                  text={`Spikes over the ${checks.spikeCapDays} d cap: ${checks.spikesOverCap.join(", ")}`}
                />
              )}
              {checks.unassigned.length > 0 && (
                <Check ok={false} text={`Unassigned: ${checks.unassigned.join(", ")}`} />
              )}
              {checks.unestimated.length > 0 && (
                <Check ok={false} text={`No estimate: ${checks.unestimated.join(", ")}`} />
              )}
            </ul>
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
            {reviewing && (
              <>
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
              </>
            )}
            {lead && (
              <div className="su-post">
                <button type="button" onClick={save} disabled={busy || !dirty}>
                  Save plan
                </button>
                {!reviewing ? (
                  <button
                    type="button"
                    className="av-primary"
                    onClick={() => setReviewing(true)}
                    disabled={busy || changes.length === 0}
                  >
                    Review {changes.length} change{changes.length === 1 ? "" : "s"}, then write to
                    GitLab
                  </button>
                ) : (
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
                )}
                <span aria-live="polite" className="hl-muted">
                  {status}
                  {dirty && !status && reviewing ? "Save the plan before writing it." : ""}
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

function Check({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className={ok ? "is-ok" : "is-warn"}>
      <span aria-hidden="true">{ok ? "✓" : "!"}</span>
      <span className="sr-only">{ok ? "Done: " : "To fix: "}</span>
      {text}
    </li>
  );
}

/** A backlog ticket: drag it onto a person, or pick one from its menu. */
function BacklogCard({
  t,
  est,
  people,
  lead,
  onAssign,
}: {
  t: PlanTicket;
  est: string;
  people: readonly { username: string; name: string }[];
  lead: boolean;
  onAssign: (username: string | null) => void;
}) {
  const id = useId();
  return (
    <li
      className="plan-card"
      draggable={lead}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", t.ref)}
    >
      <div className="plan-card-head">
        <span className="hl-muted">
          {t.ref} · {t.type}
        </span>
        <span className="plan-est">{est}</span>
      </div>
      <a href={t.webUrl} target="_blank" rel="noreferrer noopener">
        {t.title}
      </a>
      <div className="plan-badges">
        {t.carryOver && <span className="plan-badge">Carry-over</span>}
        {t.inSprint && <span className="plan-badge">In this sprint</span>}
      </div>
      {lead && (
        <div className="plan-assign">
          <label htmlFor={`${id}-for`} className="sr-only">
            Plan {t.ref} for
          </label>
          <select
            id={`${id}-for`}
            value="-"
            onChange={(e) => e.target.value !== "-" && onAssign(e.target.value || null)}
          >
            <option value="-">Plan for…</option>
            {people.map((p) => (
              <option key={p.username} value={p.username}>
                {p.name}
              </option>
            ))}
            <option value="">Nobody yet</option>
          </select>
        </div>
      )}
    </li>
  );
}

/** A planned ticket in someone's column: badges, dates, drop-first mark. */
function PlannedCard({
  item,
  ticket,
  est,
  spikeCap,
  overCap,
  suggestDropFirst,
  people,
  lead,
  onChange,
  onRemove,
}: {
  item: PlanItemInput;
  ticket: PlanTicket | undefined;
  est: string;
  spikeCap: number | null;
  overCap: boolean;
  suggestDropFirst: boolean;
  people: readonly { username: string; name: string }[];
  lead: boolean;
  onChange: (patch: Partial<PlanItemInput>) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const undated = !item.startDate || !item.dueDate;
  return (
    <li className={`plan-card ${undated ? "is-missing" : ""}`}>
      <div className="plan-card-head">
        <strong>{item.ref}</strong>
        <span className="plan-est">{est}</span>
      </div>
      <span>{ticket?.title}</span>
      <div className="plan-badges">
        {item.dropFirst && <span className="plan-badge is-drop">Drop first</span>}
        {undated && <span className="plan-badge is-warn">Needs dates</span>}
        {ticket?.carryOver && <span className="plan-badge">Carry-over</span>}
        {ticket && isSpike(ticket) && spikeCap !== null && (
          <span className={`plan-badge ${overCap ? "is-warn" : ""}`}>
            Spike · {spikeCap} d cap{overCap ? ": over" : ""}
          </span>
        )}
        {ticket && !isSpike(ticket) && <span className="plan-badge is-type">{ticket.type}</span>}
      </div>
      <div className="plan-row-fields">
        <div className="av-field">
          <label htmlFor={`${id}-start`}>Start</label>
          <input
            id={`${id}-start`}
            type="date"
            disabled={!lead}
            value={item.startDate ?? ""}
            onChange={(e) => onChange({ startDate: e.target.value || null })}
          />
        </div>
        <div className="av-field">
          <label htmlFor={`${id}-due`}>Due</label>
          <input
            id={`${id}-due`}
            type="date"
            disabled={!lead}
            value={item.dueDate ?? ""}
            onChange={(e) => onChange({ dueDate: e.target.value || null })}
          />
        </div>
      </div>
      {lead && (
        <div className="plan-card-actions">
          <label htmlFor={`${id}-who`} className="sr-only">
            Assignee of {item.ref}
          </label>
          <select
            id={`${id}-who`}
            value={item.assignees.length === 1 ? item.assignees[0] : "-"}
            onChange={(e) => {
              if (e.target.value !== "-")
                onChange({ assignees: e.target.value ? [e.target.value] : [] });
            }}
          >
            {item.assignees.length > 1 && <option value="-">{item.assignees.join(" and ")}</option>}
            {item.assignees.length === 1 &&
              !people.some((p) => p.username === item.assignees[0]) && (
                <option value={item.assignees[0]}>{item.assignees[0]} (outside the group)</option>
              )}
            <option value="">Nobody</option>
            {people.map((p) => (
              <option key={p.username} value={p.username}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-pressed={item.dropFirst}
            className={!item.dropFirst && suggestDropFirst ? "is-suggested" : ""}
            onClick={() => onChange({ dropFirst: !item.dropFirst })}
          >
            {item.dropFirst ? "Drop first ✓" : "Drop first"}
            <span className="sr-only"> {item.ref}</span>
          </button>
          <button type="button" onClick={onRemove}>
            Take out<span className="sr-only"> {item.ref}</span>
          </button>
        </div>
      )}
    </li>
  );
}

/** A row in the drop order: move it up or down; several assignees can be kept here. */
function PlanRow({
  item,
  ticket,
  people,
  first,
  last,
  lead,
  onMove,
}: {
  item: PlanItemInput;
  ticket: PlanTicket | undefined;
  people: readonly { username: string; name: string }[];
  first: boolean;
  last: boolean;
  lead: boolean;
  onMove: (by: -1 | 1) => void;
}) {
  const names = item.assignees
    .map((u) => people.find((p) => p.username === u)?.name ?? `${u} (outside the group)`)
    .join(" and ");
  return (
    <li className="plan-row">
      <div className="plan-row-head">
        <strong>{item.ref}</strong> <span>{ticket?.title}</span>
        <span className="hl-muted"> · {names || "nobody"}</span>
        {item.dropFirst && <span className="plan-badge is-drop">Drop first</span>}
        {lead && (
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
        )}
      </div>
    </li>
  );
}
