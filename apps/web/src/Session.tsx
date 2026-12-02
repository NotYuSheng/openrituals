import {
  type AgendaItem,
  ApplyResultSchema,
  DECISION_NAMES,
  DECISIONS,
  type Decision,
  GOAL_OUTCOME_NAMES,
  GOAL_OUTCOMES,
  type GoalOutcome,
  HOURS_PER_DAY,
  type Milestone,
  MilestonesResponseSchema,
  OUTCOME_NAMES,
  type SessionState,
  SessionStateSchema,
  type SessionTicket,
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

/** "Tue 8 Dec, 1:30 PM · 2 h" for when the session is held and how long the agenda runs. */
export function scheduleText(scheduledAt: string | null, minutes: number, timeZone?: string) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const length = h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
  if (!scheduledAt) return length;
  const at = new Date(scheduledAt);
  const opts = timeZone ? { timeZone } : {};
  const day = at.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...opts,
  });
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...opts });
  return `${day}, ${time} · ${length}`;
}

/** Seconds as working days, one decimal: "2.5". */
export const days = (sec: number) => `${Math.round((sec / (HOURS_PER_DAY * 3600)) * 10) / 10}`;

/** The decision a row shows: a done ticket stays closed unless the review sends it back. */
export const shownDecision = (
  s: Pick<SessionState, "decisions" | "sendBack">,
  t: SessionTicket,
): Decision | null =>
  t.state === "closed"
    ? s.sendBack.includes(t.ref)
      ? (s.decisions[t.ref] ?? "close")
      : "close" // closed after it was decided on: finished, nothing to carry out
    : (s.decisions[t.ref] ?? null);

/** Decisions that still change something in GitLab. */
export function pendingDecisions(s: Pick<SessionState, "decisions" | "tickets" | "sendBack">) {
  return Object.entries(s.decisions).filter(([ref, d]) => {
    const t = s.tickets.find((x) => x.ref === ref);
    if (!t?.inMilestone) return false;
    return t.state === "open" || (d !== "close" && s.sendBack.includes(ref));
  }).length;
}

/** A datetime-local value (local time) for an ISO time, and back. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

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

  // The browser's time zone, so "went past due" uses the team's own dates.
  const tz = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const q = `group=${g}&milestone=${encodeURIComponent(milestone)}&timeZone=${tz}`;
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
        {s?.lead && !present && (
          <button
            type="button"
            className="hl-report"
            disabled={busy || !s.canWrite}
            onClick={exportIt}
          >
            Export notes to milestone
          </button>
        )}
        <button
          type="button"
          className="hl-report"
          aria-pressed={present}
          onClick={() => setPresent(!present)}
        >
          {present ? "Leave present mode" : "Present"}
        </button>
      </div>
      {s && (
        <Header s={s} busy={busy} onChange={change} status={status} exportedAt={s.exportedAt} />
      )}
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
          <Delivery
            s={s}
            milestones={milestones}
            busy={busy}
            present={present}
            onChange={change}
            onApply={apply}
          />
          {!present && <Notes s={s} busy={busy} onSave={(notes) => change({ notes })} />}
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

/** Title, when it's held, and how the last export went. */
function Header({
  s,
  busy,
  onChange,
  status,
  exportedAt,
}: {
  s: SessionState;
  busy: boolean;
  onChange: (body: unknown) => Promise<boolean>;
  status: string;
  exportedAt: string | null;
}) {
  const id = useId();
  const total = s.agenda.reduce((t, a) => t + a.minutes, 0);
  const [when, setWhen] = useState(toLocalInput(s.scheduledAt));
  useEffect(() => setWhen(toLocalInput(s.scheduledAt)), [s.scheduledAt]);
  return (
    <div className="session-head">
      <h4 className="session-title">{s.milestone.title} session</h4>
      <p className="hl-muted">
        {scheduleText(s.scheduledAt, total)} · review, retro, refinement and planning in one sitting
      </p>
      {s.lead && (
        <div className="av-field session-when">
          <label htmlFor={`${id}-when`}>When</label>
          <input
            id={`${id}-when`}
            type="datetime-local"
            value={when}
            disabled={busy}
            onChange={(e) => setWhen(e.target.value)}
            onBlur={() => {
              const next = when ? new Date(when).toISOString() : null;
              if (next !== s.scheduledAt) void onChange({ scheduledAt: next });
            }}
          />
        </div>
      )}
      <p className="hl-muted" aria-live="polite">
        {status}
        {!status && exportedAt
          ? `Notes last exported ${exportedAt.slice(0, 16).replace("T", " ")}.`
          : ""}
        {s.lead && !s.canWrite
          ? " Exporting needs OpenRituals to have write access to GitLab."
          : ""}
      </p>
    </div>
  );
}

function Delivery({
  s,
  milestones,
  busy,
  present,
  onChange,
  onApply,
}: {
  s: SessionState;
  milestones: Milestone[];
  busy: boolean;
  present: boolean;
  onChange: (body: unknown) => Promise<boolean>;
  onApply: () => void;
}) {
  const id = useId();
  const d = s.delivery;
  const moving = Object.values(s.decisions).filter((x) => x === "move").length;
  const pending = pendingDecisions(s);
  const editable = s.lead && !present;
  const tiles = [
    { v: `${d.delivered} / ${d.planned}`, l: "committed tickets done" },
    { v: `${days(d.plannedSpent)} d`, l: `logged of ${days(d.plannedEstimate)} d estimated` },
    { v: String(moving), l: "moving to the next sprint" },
    { v: String(d.pastDue), l: "went past due" },
  ];
  // Committed tickets first, then ones added during the sprint, then ones taken out.
  const rows = [
    ...s.tickets.filter((t) => t.planned && t.inMilestone),
    ...s.tickets.filter((t) => !t.planned && t.inMilestone),
    ...s.tickets.filter((t) => t.planned && !t.inMilestone),
  ];
  return (
    <section className="plan-step" aria-labelledby="delivery-h">
      <h4 id="delivery-h">Planned vs delivered</h4>
      <p className="hl-muted">
        Built from GitLab.{" "}
        {d.basis === "plan"
          ? "Committed: the plan written to GitLab."
          : "Committed: the milestone's tickets (no plan was written)."}
      </p>
      <ul className="session-tiles">
        {tiles.map((t) => (
          <li key={t.l}>
            <strong>{t.v}</strong>
            <span>{t.l}</span>
          </li>
        ))}
      </ul>
      <Goal s={s} busy={busy} editable={editable} onChange={onChange} />
      <div className="session-table-wrap">
        <table className="session-table">
          <caption className="sr-only">Committed tickets, their outcome and decision</caption>
          <thead>
            <tr>
              <th scope="col">Ticket</th>
              <th scope="col">Owner</th>
              <th scope="col">Est / logged</th>
              <th scope="col">Outcome</th>
              <th scope="col">Decision</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => {
              const decision = shownDecision(s, t);
              return (
                <tr key={t.ref}>
                  <td>
                    <a href={t.webUrl} target="_blank" rel="noreferrer noopener">
                      {t.ref}
                    </a>{" "}
                    {t.title}
                    {!t.planned && <span className="cap-tag">added</span>}
                    {!t.inMilestone && <span className="cap-tag">taken out</span>}
                    {t.pastDue && <span className="cap-tag is-late">past due</span>}
                  </td>
                  <td>{t.assignees.map((a) => a.name).join(", ") || "—"}</td>
                  <td>
                    {days(t.estimate)} / {days(t.spent)} d
                  </td>
                  <td>
                    <span className={`session-outcome is-${t.outcome}`}>
                      {OUTCOME_NAMES[t.outcome]}
                    </span>
                  </td>
                  <td>
                    {!t.inMilestone ? (
                      <span className="hl-muted">—</span>
                    ) : editable ? (
                      <>
                        <label htmlFor={`${id}-${t.ref}`} className="sr-only">
                          Decision for {t.ref}
                        </label>
                        <select
                          id={`${id}-${t.ref}`}
                          disabled={busy}
                          value={decision ?? ""}
                          onChange={(e) => {
                            const v = (e.target.value || null) as Decision | null;
                            // Closing a done ticket is no change: clear the decision instead.
                            const stored = t.state === "closed" && v === "close" ? null : v;
                            void onChange({ decisions: { [t.ref]: stored } });
                          }}
                        >
                          {t.state === "open" && <option value="">Not decided</option>}
                          {DECISIONS.map((dd) => (
                            <option key={dd} value={dd}>
                              {decisionLabel(dd, t, s, milestones)}
                            </option>
                          ))}
                        </select>
                      </>
                    ) : (
                      <span>
                        {decision ? decisionLabel(decision, t, s, milestones) : "Not decided"}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editable && (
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
              disabled={busy || !pending || !s.canWrite}
              onClick={onApply}
            >
              Carry out {pending} decision{pending === 1 ? "" : "s"} in GitLab
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** "Move to Sprint 3" once the next sprint is chosen; reopening noted for done tickets. */
function decisionLabel(
  d: Decision,
  t: SessionTicket,
  s: Pick<SessionState, "nextMilestone">,
  milestones: Milestone[],
) {
  const next = milestones.find((m) => m.id === s.nextMilestone)?.title;
  const name = d === "move" && next ? `Move to ${next}` : DECISION_NAMES[d];
  return t.state === "closed" && d !== "close" ? `Reopen: ${name.toLowerCase()}` : name;
}

/** The sprint goal and how it went (leads pick the outcome). */
function Goal({
  s,
  busy,
  editable,
  onChange,
}: {
  s: SessionState;
  busy: boolean;
  editable: boolean;
  onChange: (body: unknown) => Promise<boolean>;
}) {
  const id = useId();
  const [note, setNote] = useState(s.goalNote);
  useEffect(() => setNote(s.goalNote), [s.goalNote]);
  if (!s.goal) {
    return (
      <p className="session-goal hl-muted">
        No sprint goal: it's set when a plan is written in Planning.
      </p>
    );
  }
  return (
    <div className="session-goal">
      <p>
        <strong>Sprint goal:</strong> {s.goal}
        {s.goalOutcome && (
          <>
            {" "}
            · <strong>{GOAL_OUTCOME_NAMES[s.goalOutcome]}</strong>
          </>
        )}
        {s.goalNote && !editable ? `. ${s.goalNote}` : ""}
      </p>
      {editable && (
        <div className="plan-row-fields">
          <div className="av-field">
            <label htmlFor={`${id}-outcome`}>Goal</label>
            <select
              id={`${id}-outcome`}
              disabled={busy}
              value={s.goalOutcome ?? ""}
              onChange={(e) =>
                onChange({ goalOutcome: (e.target.value || null) as GoalOutcome | null })
              }
            >
              <option value="">Not judged yet</option>
              {GOAL_OUTCOMES.map((o) => (
                <option key={o} value={o}>
                  {GOAL_OUTCOME_NAMES[o][0]?.toUpperCase()}
                  {GOAL_OUTCOME_NAMES[o].slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="av-field session-goal-note">
            <label htmlFor={`${id}-note`}>What happened</label>
            <input
              id={`${id}-note`}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onBlur={() => {
                // The server trims: compare trimmed, and show what was saved.
                const next = note.trim();
                setNote(next);
                if (next !== s.goalNote) void onChange({ goalNote: next });
              }}
            />
          </div>
        </div>
      )}
    </div>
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
