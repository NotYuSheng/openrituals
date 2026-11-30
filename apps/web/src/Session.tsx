import {
  type AgendaItem,
  ApplyResultSchema,
  DECISION_NAMES,
  DECISIONS,
  type Decision,
  type Milestone,
  MilestonesResponseSchema,
  type SessionState,
  SessionStateSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import { clockText } from "./Retro.js";
import { localToday } from "./Roadmap.js";
import { currentSprint } from "./standupLayout.js";

/** Seconds left in the running agenda item; negative once it overruns. */
export function itemSecondsLeft(
  s: Pick<SessionState, "agenda" | "current" | "itemStartedAt">,
  now: number,
) {
  const item = s.agenda[s.current];
  if (!item || !s.itemStartedAt) return null;
  return Math.round(item.minutes * 60 - (now - Date.parse(s.itemStartedAt)) / 1000);
}

export const leftText = (s: number) => (s >= 0 ? clockText(s) : `${clockText(-s)} over`);

/** Rituals → Session (#28): review, retro, refinement and planning from one agenda. */
export function SessionSection({ group }: { group: string }) {
  const [milestones, setMilestones] = useState<Milestone[] | null>(null);
  const [milestone, setMilestone] = useState("");
  const [s, setS] = useState<SessionState | null>(null);
  // Milestones failing to load replaces the view; a session failing to load doesn't.
  const [error, setError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [present, setPresent] = useState(false);
  const [now, setNow] = useState(Date.now());
  const seq = useRef(0);
  const g = encodeURIComponent(group);

  useEffect(() => {
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => {
        setMilestones(v.milestones);
        setMilestone(currentSprint(v.milestones, localToday())?.id ?? v.milestones[0]?.id ?? "");
      })
      .catch((err: Error) => setError(err.message));
  }, [g]);

  const q = `group=${g}&milestone=${encodeURIComponent(milestone)}`;
  const reload = useCallback(() => {
    if (!milestone) return;
    const n = ++seq.current;
    fetchParsed(`/api/v1/sessions?${q}`, (v) => SessionStateSchema.parse(v))
      .then((v) => n === seq.current && setS(v))
      .catch((err: Error) => n === seq.current && setSessionError(err.message));
  }, [milestone, q]);
  useEffect(() => {
    setS(null);
    setSessionError(null);
    setStatus("");
    reload();
  }, [reload]);

  // Every screen follows the session: a present screen moves when the lead moves on.
  useEffect(() => {
    const t = setInterval(reload, 15_000);
    return () => clearInterval(t);
  }, [reload]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** A change through the API; returns whether it went through. */
  const change = async (body: unknown) => {
    setBusy(true);
    setSessionError(null);
    try {
      const n = ++seq.current;
      const v = SessionStateSchema.parse(await send("PATCH", `/api/v1/sessions?${q}`, body));
      if (n === seq.current) setS(v);
      return true;
    } catch (err) {
      setSessionError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    setStatus("");
    try {
      const r = ApplyResultSchema.parse(await send("POST", `/api/v1/sessions/apply?${q}`));
      const bad = r.results.filter((x) => !x.ok);
      setStatus(
        bad.length
          ? `Done, except: ${bad.map((x) => `${x.ref} (${x.error})`).join("; ")}`
          : `Carried out ${r.results.length} decision${r.results.length === 1 ? "" : "s"} in GitLab.`,
      );
      reload();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const exportIt = async () => {
    setBusy(true);
    setStatus("");
    try {
      const n = ++seq.current;
      const v = SessionStateSchema.parse(await send("POST", `/api/v1/sessions/export?${q}`));
      if (n === seq.current) setS(v);
      setStatus("Summary written to the milestone's description.");
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p role="alert">{error}</p>;
  if (!milestones) return <p>Loading milestones…</p>;
  if (!milestones.length) return <p>This group has no milestones yet.</p>;

  const left = s ? itemSecondsLeft(s, now) : null;
  const item = s?.agenda[s.current];

  return (
    <section aria-labelledby="session-h" className={present ? "session is-present" : "session"}>
      <h3 id="session-h" className="hl-h">
        Sprint session
      </h3>
      <div className="av-controls">
        <label className="cal-person">
          <span>Milestone</span>
          <select value={milestone} onChange={(e) => setMilestone(e.target.value)}>
            {milestones.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="hl-report"
          aria-pressed={present}
          onClick={() => setPresent(!present)}
        >
          {present ? "Leave present mode" : "Present"}
        </button>
      </div>
      {sessionError && <p role="alert">{sessionError}</p>}
      {!s && !sessionError && <p>Loading the session…</p>}
      {s && (
        <>
          <div className="session-now" aria-live="polite">
            {item ? (
              <>
                <span className="session-item">{item.title}</span>
                {left !== null && (
                  <span className={`retro-timer ${left < 0 ? "is-up" : ""}`} role="timer">
                    {leftText(left)}
                  </span>
                )}
              </>
            ) : (
              <span className="hl-muted">Not started</span>
            )}
          </div>
          <Agenda s={s} busy={busy} present={present} onChange={change} />
          <Delivery s={s} />
          {!present && (
            <>
              <Decisions
                s={s}
                milestones={milestones}
                busy={busy}
                onChange={change}
                onApply={apply}
              />
              <Notes s={s} busy={busy} onSave={(notes) => change({ notes })} />
              {s.lead && (
                <div className="su-post">
                  <button
                    type="button"
                    className="av-primary"
                    disabled={busy || !s.canWrite}
                    onClick={exportIt}
                  >
                    Write the summary to the milestone
                  </button>
                  <span className="hl-muted" aria-live="polite">
                    {status}
                    {!status && s.exportedAt
                      ? `Last written ${s.exportedAt.slice(0, 16).replace("T", " ")}.`
                      : ""}
                    {!s.canWrite
                      ? " Writing needs OpenRituals to have write access to GitLab."
                      : ""}
                  </span>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

function Agenda({
  s,
  busy,
  present,
  onChange,
}: {
  s: SessionState;
  busy: boolean;
  present: boolean;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<AgendaItem[]>(s.agenda);

  const total = s.agenda.reduce((t, a) => t + a.minutes, 0);
  // Leads can run the agenda while presenting; editing it waits until they stop.
  const canRun = s.lead;
  return (
    <section className="plan-step" aria-labelledby="agenda-h">
      <h4 id="agenda-h">Agenda · {total} min</h4>
      {!editing && (
        <ol className="session-agenda">
          {s.agenda.map((a, i) => (
            <li
              key={a.id}
              className={i === s.current ? "is-now" : i < s.current ? "is-past" : ""}
              aria-current={i === s.current ? "step" : undefined}
            >
              <span>{a.title}</span>
              <span className="hl-muted">{a.minutes} min</span>
              {canRun && i !== s.current && (
                <button type="button" disabled={busy} onClick={() => onChange({ current: i })}>
                  Start<span className="sr-only"> {a.title}</span>
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {editing && (
        <ol className="session-agenda">
          {draft.map((a, i) => (
            <li key={a.id}>
              <label className="sr-only" htmlFor={`ag-t-${a.id}`}>
                Item {i + 1}
              </label>
              <input
                id={`ag-t-${a.id}`}
                value={a.title}
                maxLength={100}
                onChange={(e) =>
                  setDraft(draft.map((x) => (x.id === a.id ? { ...x, title: e.target.value } : x)))
                }
              />
              <label className="sr-only" htmlFor={`ag-m-${a.id}`}>
                Minutes for item {i + 1}
              </label>
              <input
                id={`ag-m-${a.id}`}
                type="number"
                min={1}
                max={240}
                value={a.minutes}
                onChange={(e) =>
                  setDraft(
                    draft.map((x) =>
                      x.id === a.id ? { ...x, minutes: Number(e.target.value) } : x,
                    ),
                  )
                }
              />
              <button type="button" onClick={() => setDraft(draft.filter((x) => x.id !== a.id))}>
                Remove<span className="sr-only"> {a.title}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {canRun && (
        <div className="hc-actions">
          {!editing && s.current >= 0 && s.current < s.agenda.length - 1 && (
            <button
              type="button"
              className="av-primary"
              disabled={busy}
              onClick={() => onChange({ current: s.current + 1 })}
            >
              Next: {s.agenda[s.current + 1]?.title}
            </button>
          )}
          {!editing && s.current >= 0 && (
            <button type="button" disabled={busy} onClick={() => onChange({ current: -1 })}>
              Stop
            </button>
          )}
          {editing ? (
            <>
              <button
                type="button"
                onClick={() =>
                  setDraft([...draft, { id: `item-${Date.now()}`, title: "New item", minutes: 10 }])
                }
              >
                Add item
              </button>
              <button
                type="button"
                className="av-primary"
                disabled={busy}
                onClick={async () => {
                  if (await onChange({ agenda: draft, current: -1 })) setEditing(false);
                }}
              >
                Save agenda
              </button>
              <button type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            </>
          ) : present ? null : (
            <button
              type="button"
              onClick={() => {
                // Start from the agenda as saved now; later saves elsewhere don't reset it.
                setDraft(s.agenda);
                setEditing(true);
              }}
            >
              Edit agenda
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function Delivery({ s }: { s: SessionState }) {
  const d = s.delivery;
  const delivered = s.tickets.filter((t) => t.planned && t.state === "closed");
  const notDelivered = s.tickets.filter((t) => t.planned && t.state === "open" && t.inMilestone);
  const added = s.tickets.filter((t) => !t.planned && t.inMilestone);
  const dropped = s.tickets.filter((t) => t.planned && !t.inMilestone);
  const list = (title: string, items: typeof s.tickets) =>
    items.length > 0 && (
      <div>
        <h5 className="plan-sub">
          {title} ({items.length})
        </h5>
        <ul className="hl-reasons">
          {items.map((t) => (
            <li key={t.ref}>
              <a href={t.webUrl} target="_blank" rel="noreferrer noopener">
                {t.ref}
              </a>{" "}
              {t.title}
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <section className="plan-step" aria-labelledby="delivery-h">
      <h4 id="delivery-h">Planned vs delivered</h4>
      <p className="session-big">
        <strong>
          {d.delivered} of {d.planned}
        </strong>{" "}
        planned tickets delivered
        {d.added ? `, plus ${d.addedDelivered} of ${d.added} added` : ""}
      </p>
      <p className="hl-muted">
        {d.basis === "plan"
          ? "Planned: the plan written to GitLab."
          : "Planned: the milestone's tickets (no plan was written)."}
      </p>
      {list("Delivered", delivered)}
      {list("Not delivered", notDelivered)}
      {list("Added during the sprint", added)}
      {list("Taken out of the sprint", dropped)}
    </section>
  );
}

function Decisions({
  s,
  milestones,
  busy,
  onChange,
  onApply,
}: {
  s: SessionState;
  milestones: Milestone[];
  busy: boolean;
  onChange: (body: unknown) => Promise<boolean>;
  onApply: () => void;
}) {
  const id = useId();
  if (!s.unfinished.length) return null;
  const count = Object.keys(s.decisions).length;
  return (
    <section className="plan-step" aria-labelledby={`${id}-h`}>
      <h4 id={`${id}-h`}>Unfinished tickets</h4>
      <ul className="plan-items">
        {s.unfinished.map((ref) => {
          const t = s.tickets.find((x) => x.ref === ref);
          return (
            <li key={ref} className="plan-row">
              <div className="plan-row-head">
                <strong>{ref}</strong> <span>{t?.title}</span>
              </div>
              <div className="plan-row-fields">
                <div className="av-field">
                  <label htmlFor={`${id}-${ref}`}>Decision</label>
                  <select
                    id={`${id}-${ref}`}
                    disabled={!s.lead || busy}
                    value={s.decisions[ref] ?? ""}
                    onChange={(e) =>
                      onChange({
                        decisions: { [ref]: (e.target.value || null) as Decision | null },
                      })
                    }
                  >
                    <option value="">Not decided</option>
                    {DECISIONS.map((dd) => (
                      <option key={dd} value={dd}>
                        {DECISION_NAMES[dd]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {s.lead && (
        <div className="plan-row-fields">
          <div className="av-field">
            <label htmlFor={`${id}-next`}>Next sprint (for "move")</label>
            <select
              id={`${id}-next`}
              disabled={busy}
              value={s.nextMilestone ?? ""}
              onChange={(e) => onChange({ nextMilestone: e.target.value || null })}
            >
              <option value="">Choose…</option>
              {milestones
                .filter((m) => m.id !== s.milestone.id)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
            </select>
          </div>
          <div className="su-post">
            <button
              type="button"
              className="av-primary"
              disabled={busy || !count || !s.canWrite}
              onClick={onApply}
            >
              Carry out {count} decision{count === 1 ? "" : "s"} in GitLab
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Notes({
  s,
  busy,
  onSave,
}: {
  s: SessionState;
  busy: boolean;
  onSave: (notes: string) => Promise<boolean>;
}) {
  const [notes, setNotes] = useState(s.notes);
  useEffect(() => setNotes(s.notes), [s.notes]);
  return (
    <section className="plan-step" aria-labelledby="notes-h">
      <h4 id="notes-h">Notes</h4>
      {s.lead ? (
        <>
          <label htmlFor="session-notes" className="sr-only">
            Session notes
          </label>
          <textarea
            id="session-notes"
            rows={5}
            maxLength={10000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <div className="su-post">
            <button
              type="button"
              disabled={busy || notes === s.notes}
              onClick={() => onSave(notes)}
            >
              Save notes
            </button>
          </div>
        </>
      ) : (
        <p className="session-notes">{s.notes || "No notes yet."}</p>
      )}
    </section>
  );
}
