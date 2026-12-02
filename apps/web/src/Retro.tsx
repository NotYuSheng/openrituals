import {
  COLUMN_NAMES,
  type Milestone,
  MilestonesResponseSchema,
  PHASE_NAMES,
  RETRO_COLUMNS,
  RETRO_PHASES,
  type Retro,
  type RetroCard,
  type RetroColumn,
  RetroListSchema,
  type RetroPhase,
  type RetroState,
  RetroStateSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";

/** Seconds left on a timer, or null when there's none. */
export function secondsLeft(endsAt: string | null, now: number): number | null {
  if (!endsAt) return null;
  return Math.max(0, Math.round((Date.parse(endsAt) - now) / 1000));
}

export const clockText = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Group heads with the cards grouped under them, most votes first once they're counted. */
export function grouped(cards: readonly RetroCard[], column: RetroColumn) {
  const heads = cards.filter((c) => c.column === column && !c.groupedUnder);
  const total = (c: RetroCard) =>
    (c.votes ?? 0) +
    cards.filter((x) => x.groupedUnder === c.id).reduce((t, x) => t + (x.votes ?? 0), 0);
  const counted = cards.some((c) => c.votes !== null);
  const list = heads.map((head) => ({
    head,
    children: cards.filter((c) => c.groupedUnder === head.id),
    votes: counted ? total(head) : null,
  }));
  return counted ? list.sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0)) : list;
}

/** Rituals → Retro (#27). */
export function RetroSection({ group }: { group: string }) {
  const [retros, setRetros] = useState<Retro[] | null>(null);
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [lead, setLead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const g = encodeURIComponent(group);

  const load = useCallback(() => {
    fetchParsed(`/api/v1/retros?group=${g}`, (v) => RetroListSchema.parse(v))
      .then((v) => {
        setRetros(v.retros);
        setOpen((current) => current ?? v.retros[0]?.id ?? null);
      })
      .catch((err: Error) => setError(err.message));
  }, [g]);

  useEffect(() => {
    load();
    fetchParsed(`/api/v1/milestones?group=${g}`, (v) => MilestonesResponseSchema.parse(v))
      .then((v) => setMilestones(v.milestones))
      .catch(() => undefined);
    fetchParsed(`/api/v1/team-settings?group=${g}`, (v) =>
      Boolean((v as { editable?: boolean }).editable),
    )
      .then(setLead)
      .catch(() => undefined);
  }, [g, load]);

  const start = async (milestone: string) => {
    try {
      const s = RetroStateSchema.parse(
        await send("POST", `/api/v1/retros?group=${g}`, { milestone }),
      );
      setOpen(s.retro.id);
      load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (error) return <p role="alert">{error}</p>;
  if (!retros) return <p>Loading retros…</p>;
  return (
    <section aria-labelledby="retro-h">
      <h3 id="retro-h" className="hl-h">
        Retro
      </h3>
      <div className="av-controls">
        {retros.length > 0 && (
          <label className="cal-person">
            <span>Retro</span>
            <select value={open ?? ""} onChange={(e) => setOpen(e.target.value)}>
              {retros.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.milestone.title} · {PHASE_NAMES[r.phase]}
                </option>
              ))}
            </select>
          </label>
        )}
        {lead && <StartRetro milestones={milestones} retros={retros} onStart={start} />}
      </div>
      {retros.length === 0 && (
        <p className="hl-muted">
          No retros yet.
          {lead ? " Start one for a sprint." : " A Maintainer or Owner can start one."}
        </p>
      )}
      {open && <Board key={open} group={group} id={open} />}
    </section>
  );
}

function StartRetro({
  milestones,
  retros,
  onStart,
}: {
  milestones: Milestone[];
  retros: Retro[];
  onStart: (milestone: string) => void;
}) {
  const id = useId();
  const fresh = milestones.filter((m) => !retros.some((r) => r.milestone.id === m.id));
  const [pick, setPick] = useState("");
  // A milestone that got its retro drops out of the list; don't keep sending it.
  const chosen = fresh.some((m) => m.id === pick) ? pick : (fresh[0]?.id ?? "");
  if (!fresh.length) return null;
  return (
    <span className="cal-person">
      <label htmlFor={id}>New retro for</label>
      <select id={id} value={chosen} onChange={(e) => setPick(e.target.value)}>
        {fresh.map((m) => (
          <option key={m.id} value={m.id}>
            {m.title}
          </option>
        ))}
      </select>
      <button type="button" className="hl-report" onClick={() => onStart(chosen)}>
        Start
      </button>
    </span>
  );
}

function Board({ group, id }: { group: string; id: string }) {
  const [s, setS] = useState<RetroState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  // A change in flight: votes are relative to the state shown, so one at a time.
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const g = encodeURIComponent(group);
  const base = `/api/v1/retros/${id}`;

  const reload = useCallback(() => {
    const n = ++seq.current;
    fetchParsed(`${base}?group=${g}`, (v) => RetroStateSchema.parse(v))
      .then((v) => n === seq.current && setS(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [base, g]);

  // Live: the server says when the retro changed; read it again then.
  useEffect(() => {
    reload();
    const events = new EventSource(`${base}/events?group=${g}`);
    events.addEventListener("changed", () => reload());
    return () => events.close();
  }, [base, g, reload]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  /** A change through the API; its answer is the new state. */
  const act = async (method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) => {
    setError(null);
    setBusy(true);
    try {
      const n = ++seq.current;
      const v = RetroStateSchema.parse(await send(method, `${base}${path}?group=${g}`, body));
      if (n === seq.current) setS(v);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!s) return error ? <p role="alert">{error}</p> : <p>Loading the retro…</p>;
  const phaseIndex = RETRO_PHASES.indexOf(s.retro.phase);
  const left = secondsLeft(s.retro.timerEndsAt, now);
  const go = (phase: RetroPhase) => act("PATCH", "", { phase });

  return (
    <div className="retro">
      <ol className="retro-phases" aria-label="Phases">
        {RETRO_PHASES.map((p, i) => (
          <li
            key={p}
            className={i === phaseIndex ? "is-now" : i < phaseIndex ? "is-past" : ""}
            aria-current={i === phaseIndex ? "step" : undefined}
          >
            {PHASE_NAMES[p]}
          </li>
        ))}
      </ol>
      <div className="retro-bar">
        {left !== null && (
          <span
            className={`retro-timer ${left === 0 ? "is-up" : ""}`}
            role="timer"
            aria-label="Time left"
          >
            {left === 0 ? "Time's up" : clockText(left)}
          </span>
        )}
        {s.lead && (
          <span className="hc-actions">
            {phaseIndex > 0 && (
              <button type="button" onClick={() => go(RETRO_PHASES[phaseIndex - 1] as RetroPhase)}>
                ← {PHASE_NAMES[RETRO_PHASES[phaseIndex - 1] as RetroPhase]}
              </button>
            )}
            {phaseIndex < RETRO_PHASES.length - 1 && (
              <button
                type="button"
                className="av-primary"
                onClick={() => go(RETRO_PHASES[phaseIndex + 1] as RetroPhase)}
              >
                {PHASE_NAMES[RETRO_PHASES[phaseIndex + 1] as RetroPhase]} →
              </button>
            )}
            <button type="button" onClick={() => act("PATCH", "", { timerMinutes: 5 })}>
              5 min timer
            </button>
            <label className="retro-toggle">
              <input
                type="checkbox"
                checked={s.retro.hideAuthors}
                disabled={busy}
                onChange={(e) => {
                  const hide = e.target.checked;
                  if (
                    !hide &&
                    !window.confirm(
                      "Show authors? Everyone will see names on cards written from now on. Cards written while authors were hidden stay anonymous.",
                    )
                  )
                    return;
                  void act("PATCH", "", { hideAuthors: hide });
                }}
              />
              Hide authors
            </label>
            {left !== null && (
              <button type="button" onClick={() => act("PATCH", "", { timerMinutes: 0 })}>
                Stop timer
              </button>
            )}
          </span>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!s.retro.hideAuthors && (
        <p className="retro-note" role="status">
          Authors are shown: cards written while they're shown carry their author's name. Cards
          written while authors were hidden stay anonymous.
        </p>
      )}

      {s.retro.phase === "last_actions" && <LastActions s={s} />}
      {s.retro.phase === "write" && <Write s={s} act={act} />}
      {(s.retro.phase === "vote" || s.retro.phase === "actions" || s.retro.phase === "done") && (
        <Columns s={s} act={act} busy={busy} />
      )}
      {(s.retro.phase === "actions" || s.retro.phase === "done") && (
        <Actions s={s} group={group} act={act} busy={busy} />
      )}
    </div>
  );
}

/** A change; true when it went through (callers keep typed text otherwise). */
type Act = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
) => Promise<boolean>;

function LastActions({ s }: { s: RetroState }) {
  return (
    <section className="plan-step" aria-labelledby="ra-last-h">
      <h4 id="ra-last-h">Actions from the last retro</h4>
      {s.lastActions.length === 0 ? (
        <p className="hl-muted">None: this is the team's first retro, or it agreed no actions.</p>
      ) : (
        <ul className="hl-reasons">
          {s.lastActions.map((a) => (
            <li key={a.id}>
              {a.text}
              {a.owner ? ` (${a.owner})` : ""}
              {a.dueDate && ` · ${dueText(a.dueDate)}`}
              {a.issue && (
                <>
                  {" · "}
                  <a href={a.issue.url} target="_blank" rel="noreferrer noopener">
                    {a.issue.ref}
                  </a>{" "}
                  <strong>
                    {a.issue.state === "closed"
                      ? "done"
                      : a.issue.state === "open"
                        ? overdue(a.dueDate, today())
                          ? "overdue"
                          : "still open"
                        : ""}
                  </strong>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Write({ s, act }: { s: RetroState; act: Act }) {
  const [factColumn, setFactColumn] = useState<RetroColumn>("change");
  return (
    <>
      <p className="hl-muted">
        {s.retro.hideAuthors ? "Cards are anonymous." : "New cards show their author."} Others'
        cards appear when voting starts; {s.writers}{" "}
        {s.writers === 1 ? "person has" : "people have"} added some so far.
      </p>
      <div className="retro-cols">
        {RETRO_COLUMNS.map((col) => (
          <section key={col} className="retro-col" aria-labelledby={`col-${col}`}>
            <h4 id={`col-${col}`}>{COLUMN_NAMES[col]}</h4>
            <NewCard
              column={col}
              onAdd={(text) =>
                act("POST", "/cards", { column: col, text, named: !s.retro.hideAuthors })
              }
            />
            <ul className="retro-cards">
              {s.cards
                .filter((c) => c.column === col)
                .map((c) =>
                  c.mine ? (
                    <MyCard key={c.id} card={c} act={act} />
                  ) : (
                    <li key={c.id} className="retro-card is-hidden">
                      Someone's card
                    </li>
                  ),
                )}
            </ul>
          </section>
        ))}
      </div>
      {s.facts.length > 0 && (
        <section className="plan-step" aria-labelledby="facts-h">
          <h4 id="facts-h">From this sprint's data</h4>
          <label className="cal-person">
            <span>Add to</span>
            <select
              value={factColumn}
              onChange={(e) => setFactColumn(e.target.value as RetroColumn)}
            >
              {RETRO_COLUMNS.map((c) => (
                <option key={c} value={c}>
                  {COLUMN_NAMES[c]}
                </option>
              ))}
            </select>
          </label>
          <ul className="plan-pick">
            {s.facts.map((f) => (
              <li key={f} className="retro-fact">
                <span>{f}</span>
                <button
                  type="button"
                  onClick={() =>
                    act("POST", "/cards", {
                      column: factColumn,
                      text: f,
                      fact: true,
                      named: !s.retro.hideAuthors,
                    })
                  }
                >
                  Add as a card
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function NewCard({
  column,
  onAdd,
}: {
  column: RetroColumn;
  onAdd: (text: string) => Promise<boolean>;
}) {
  const id = useId();
  const [text, setText] = useState("");
  return (
    <form
      className="retro-new"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim()) return;
        if (await onAdd(text.trim())) setText("");
      }}
    >
      <label htmlFor={id} className="sr-only">
        New {COLUMN_NAMES[column]} card
      </label>
      <textarea
        id={id}
        rows={2}
        maxLength={500}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button type="submit">Add</button>
    </form>
  );
}

function MyCard({ card, act }: { card: RetroCard; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(card.text);
  return (
    <li className="retro-card is-mine">
      {editing ? (
        <form
          className="retro-new"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act("PATCH", `/cards/${card.id}`, { text })) setEditing(false);
          }}
        >
          <label className="sr-only" htmlFor={`edit-${card.id}`}>
            Edit card
          </label>
          <textarea
            id={`edit-${card.id}`}
            rows={2}
            maxLength={500}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit">Save</button>
        </form>
      ) : (
        <>
          <span>{card.text}</span>
          {card.fact && <span className="cap-tag">fact</span>}
          <span className="retro-card-actions">
            <button type="button" onClick={() => setEditing(true)}>
              Edit
            </button>
            <button type="button" onClick={() => act("DELETE", `/cards/${card.id}`)}>
              Remove
            </button>
          </span>
        </>
      )}
    </li>
  );
}

function Columns({ s, act, busy }: { s: RetroState; act: Act; busy: boolean }) {
  const voting = s.retro.phase === "vote";
  return (
    <>
      {voting && (
        <p className="hl-muted">{s.votesLeft} of 3 votes left. Totals show when voting ends.</p>
      )}
      <div className="retro-cols">
        {RETRO_COLUMNS.map((col) => (
          <section key={col} className="retro-col" aria-labelledby={`vcol-${col}`}>
            <h4 id={`vcol-${col}`}>{COLUMN_NAMES[col]}</h4>
            <ul className="retro-cards">
              {grouped(s.cards, col).map(({ head, children, votes }) => (
                <li key={head.id} className="retro-card">
                  <span>{head.text}</span>
                  {head.fact && <span className="cap-tag">fact</span>}
                  {head.author && <span className="retro-author">{head.author}</span>}
                  {children.length > 0 && (
                    <ul className="retro-children">
                      {children.map((c) => (
                        <li key={c.id}>
                          {c.text}
                          {c.author && <span className="retro-author">{c.author}</span>}
                          {s.lead && voting && (
                            <button
                              type="button"
                              className="su-link"
                              onClick={() => act("PATCH", `/cards/${c.id}`, { groupedUnder: null })}
                            >
                              Ungroup
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <span className="retro-card-actions">
                    {votes !== null && (
                      <strong>
                        {votes} vote{votes === 1 ? "" : "s"}
                      </strong>
                    )}
                    {voting && (
                      <>
                        <button
                          type="button"
                          aria-label={`Remove a vote from: ${head.text}`}
                          disabled={busy || head.myVotes === 0}
                          onClick={() =>
                            act("PUT", `/cards/${head.id}/votes`, { votes: head.myVotes - 1 })
                          }
                        >
                          −
                        </button>
                        <span aria-label="Your votes">{head.myVotes}</span>
                        <button
                          type="button"
                          aria-label={`Vote for: ${head.text}`}
                          disabled={busy || s.votesLeft === 0}
                          onClick={() =>
                            act("PUT", `/cards/${head.id}/votes`, { votes: head.myVotes + 1 })
                          }
                        >
                          +
                        </button>
                      </>
                    )}
                    {s.lead && voting && (
                      <GroupWith
                        card={head}
                        options={s.cards.filter((c) => !c.groupedUnder && c.id !== head.id)}
                        act={act}
                      />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}

function GroupWith({ card, options, act }: { card: RetroCard; options: RetroCard[]; act: Act }) {
  const id = useId();
  if (!options.length) return null;
  return (
    <>
      <label htmlFor={id} className="sr-only">
        Group "{card.text}" with
      </label>
      <select
        id={id}
        value=""
        onChange={(e) =>
          e.target.value && act("PATCH", `/cards/${card.id}`, { groupedUnder: e.target.value })
        }
      >
        <option value="">Group with…</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.text.slice(0, 60)}
          </option>
        ))}
      </select>
    </>
  );
}

function Actions({
  s,
  group,
  act,
  busy,
}: {
  s: RetroState;
  group: string;
  act: Act;
  busy: boolean;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [owner, setOwner] = useState<string | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [project, setProject] = useState(`${group}/`);
  const proposing = s.retro.phase === "actions";
  return (
    <section className="plan-step" aria-labelledby={`${id}-h`}>
      <h4 id={`${id}-h`}>Actions</h4>
      <p className="hl-muted">
        Each action becomes a GitLab issue with an owner and a due date, and comes back at the next
        retro.
      </p>
      {s.actions.length === 0 && <p className="hl-muted">No actions yet.</p>}
      <ul className="hl-people">
        {s.actions.map((a) => (
          <li key={a.id} className="hl-person">
            <div className="hl-person-head">
              <strong>{a.text}</strong>
              {s.lead && a.status === "proposed" ? (
                <ActionFields
                  people={s.people}
                  owner={a.owner}
                  dueDate={a.dueDate}
                  label={a.text}
                  saved
                  onChange={(change) => act("PATCH", `/actions/${a.id}`, change)}
                />
              ) : (
                <span className="hl-muted">
                  {[nameOf(s.people, a.owner), a.dueDate && dueText(a.dueDate)]
                    .filter(Boolean)
                    .join(" · ") || "No owner"}
                </span>
              )}
              {a.issue ? (
                <a href={a.issue.url} target="_blank" rel="noreferrer noopener">
                  {a.issue.ref}
                </a>
              ) : (
                <span className="hl-muted">proposed</span>
              )}
              {s.lead && a.status === "proposed" && (
                <span className="hc-actions">
                  <button
                    type="button"
                    disabled={busy || !s.canWrite}
                    onClick={() =>
                      act("POST", `/actions/${a.id}/approve`, { project: project.trim() })
                    }
                  >
                    Approve: create the issue
                  </button>
                  <button type="button" onClick={() => act("DELETE", `/actions/${a.id}`)}>
                    Drop
                  </button>
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {s.lead && s.actions.some((a) => a.status === "proposed") && (
        <div className="av-field" style={{ maxWidth: 360 }}>
          <label htmlFor={`${id}-project`}>Create issues in project</label>
          <input
            id={`${id}-project`}
            className="retro-project"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          />
          {!s.canWrite && (
            <span className="hl-muted">
              Creating issues needs OpenRituals to have write access to GitLab.
            </span>
          )}
        </div>
      )}
      {proposing && (
        <form
          className="retro-new retro-propose"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!text.trim()) return;
            if (await act("POST", "/actions", { text: text.trim(), owner, dueDate })) {
              setText("");
              setOwner(null);
              setDueDate(null);
            }
          }}
        >
          <label htmlFor={`${id}-new`}>Propose an action</label>
          <input
            id={`${id}-new`}
            maxLength={250}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <ActionFields
            people={s.people}
            owner={owner}
            dueDate={dueDate}
            label="the new action"
            onChange={(change) => {
              if (change.owner !== undefined) setOwner(change.owner);
              if (change.dueDate !== undefined) setDueDate(change.dueDate);
              return Promise.resolve(true);
            }}
          />
          <button type="submit">Propose</button>
        </form>
      )}
    </section>
  );
}

const nameOf = (people: RetroState["people"], username: string | null) =>
  username ? (people.find((p) => p.username === username)?.name ?? username) : null;

/** Today's date in this browser, YYYY-MM-DD. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** "by 14 Dec" for a YYYY-MM-DD date. */
export function dueText(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  const when = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return `by ${when.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
}

/** Past its due date (and still open). */
export const overdue = (dueDate: string | null, onDay: string) =>
  dueDate !== null && dueDate < onDay;

/** Owner and due date of an action, as two labelled fields. */
function ActionFields({
  people,
  owner,
  dueDate,
  label,
  saved,
  onChange,
}: {
  people: RetroState["people"];
  owner: string | null;
  dueDate: string | null;
  label: string;
  /** Changes go to the server: the date is sent when the field is left, not per keystroke. */
  saved?: boolean;
  onChange: (change: { owner?: string | null; dueDate?: string | null }) => Promise<boolean>;
}) {
  const id = useId();
  const [due, setDue] = useState(dueDate ?? "");
  // Follow changes from elsewhere (another lead, a reload).
  useEffect(() => setDue(dueDate ?? ""), [dueDate]);
  // An owner who has left the team still shows, rather than "No owner".
  const options =
    owner && !people.some((p) => p.username === owner)
      ? [...people, { username: owner, name: `${owner} (not in the team)` }]
      : people;
  return (
    <span className="retro-action-fields">
      <label htmlFor={`${id}-owner`} className="sr-only">
        Owner of {label}
      </label>
      <select
        id={`${id}-owner`}
        value={owner ?? ""}
        onChange={(e) => void onChange({ owner: e.target.value || null })}
      >
        <option value="">No owner</option>
        {options.map((p) => (
          <option key={p.username} value={p.username}>
            {p.name}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-due`} className="sr-only">
        Due date of {label}
      </label>
      <input
        id={`${id}-due`}
        type="date"
        value={due}
        onChange={(e) => {
          setDue(e.target.value);
          if (!saved) void onChange({ dueDate: e.target.value || null });
        }}
        onBlur={(e) => {
          if (!saved) return;
          // A half-typed date reads as empty: put the saved one back rather than clear it.
          if (e.target.validity.badInput) return setDue(dueDate ?? "");
          const next = e.target.value || null;
          if (next !== dueDate) void onChange({ dueDate: next });
        }}
      />
    </span>
  );
}
