import {
  type AvailabilityResponse,
  AvailabilityResponseSchema,
  type HealthPerson,
  type HealthResponse,
  HealthResponseSchema,
  type Milestone,
  MilestonesResponseSchema,
  type RagLevel,
  RagReportedSchema,
  toDays,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import { dayStrip, healthSummary, LEVEL_LABEL, type StripDay, stripLabel } from "./healthLayout.js";
import { localToday } from "./Roadmap.js";
import { TeamSettingsDialog } from "./TeamSettings.js";
import { Field, useModal } from "./ui.js";

type Load<T> =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ok"; value: T }
  | { kind: "error"; message: string };

const fmt = (d: number) => String(Math.round(d * 10) / 10);

/** Health (#21): the mid-sprint check on one screen. */
export function HealthPage({ group, myId }: { group: string; myId: number }) {
  const [milestones, setMilestones] = useState<Load<Milestone[]>>({ kind: "idle" });
  const [milestone, setMilestone] = useState("");
  const [health, setHealth] = useState<Load<HealthResponse>>({ kind: "idle" });
  // Keyed by the health it belongs to, so a strip is never drawn from another sprint's days.
  const [availability, setAvailability] = useState<{
    key: string;
    data: AvailabilityResponse | null;
  } | null>(null);
  const [reporting, setReporting] = useState<HealthPerson | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [editingSettings, setEditingSettings] = useState(false);

  // Leads can change the team's thresholds and status labels.
  useEffect(() => {
    if (!group) return;
    let live = true;
    setCanEdit(false);
    fetchParsed(`/api/v1/team-settings?group=${encodeURIComponent(group)}`, (v) =>
      Boolean((v as { editable?: unknown }).editable),
    )
      .then((e) => live && setCanEdit(e))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [group]);
  const seq = useRef(0);

  useEffect(() => {
    if (!group) return;
    let live = true;
    // Anything still loading belongs to the previous group.
    seq.current++;
    setMilestones({ kind: "loading" });
    setMilestone("");
    setHealth({ kind: "idle" });
    setAvailability(null);
    fetchParsed(`/api/v1/milestones?group=${encodeURIComponent(group)}`, (v) =>
      MilestonesResponseSchema.parse(v),
    )
      .then((v) => {
        if (!live) return;
        setMilestones({ kind: "ok", value: v.milestones });
        const first = v.milestones.find((m) => m.state === "active") ?? v.milestones[0];
        setMilestone(first?.id ?? "");
      })
      .catch((err: Error) => live && setMilestones({ kind: "error", message: err.message }));
    return () => {
      live = false;
    };
  }, [group]);

  const load = useCallback(() => {
    if (!group || !milestone) return;
    const n = ++seq.current;
    const today = localToday();
    const key = `${group}\n${milestone}`;
    setHealth((h) =>
      h.kind === "ok" && h.value.milestone.id === milestone ? h : { kind: "loading" },
    );
    const q = new URLSearchParams({ group, milestone, today });
    fetchParsed(`/api/v1/health?${q}`, (v) => HealthResponseSchema.parse(v))
      .then(async (value) => {
        if (n !== seq.current) return;
        setHealth({ kind: "ok", value });
        // The days-left strip needs each day's availability, from today to the due date.
        const from = value.range && (today > value.range.from ? today : value.range.from);
        if (value.range && from && from <= value.range.to) {
          const a = await fetchParsed(
            `/api/v1/availability?${new URLSearchParams({ group, from, to: value.range.to })}`,
            (v) => AvailabilityResponseSchema.parse(v),
          ).catch(() => null);
          if (n === seq.current) setAvailability({ key, data: a });
        } else if (n === seq.current) {
          setAvailability({ key, data: null });
        }
      })
      .catch(
        (err: Error) => n === seq.current && setHealth({ kind: "error", message: err.message }),
      );
  }, [group, milestone]);
  useEffect(load, [load]);

  return (
    <section aria-labelledby="health-h" style={{ marginTop: 32 }}>
      <h2 id="health-h" style={{ fontSize: 20 }}>
        Health
      </h2>
      {!group && <p>Choose a GitLab group above.</p>}
      {milestones.kind === "loading" && <p>Loading milestones…</p>}
      {milestones.kind === "error" && <p role="alert">{milestones.message}</p>}
      {milestones.kind === "ok" && milestones.value.length === 0 && (
        <p>This group has no milestones yet.</p>
      )}
      {milestones.kind === "ok" && milestones.value.length > 0 && (
        <div className="av-field" style={{ maxWidth: 320 }}>
          <label htmlFor="health-milestone">Milestone</label>
          <select
            id="health-milestone"
            value={milestone}
            onChange={(e) => setMilestone(e.target.value)}
            style={{ minHeight: 44 }}
          >
            {milestones.value.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
                {m.state === "closed" ? " (closed)" : ""}
              </option>
            ))}
          </select>
        </div>
      )}

      {health.kind === "loading" && <p>Checking the sprint…</p>}
      {health.kind === "error" && <p role="alert">{health.message}</p>}
      {health.kind === "ok" && (
        <>
          <TeamBanner
            health={health.value}
            onSettings={canEdit ? () => setEditingSettings(true) : null}
          />
          <People
            health={health.value}
            availability={
              availability?.key === `${group}\n${health.value.milestone.id}`
                ? availability.data
                : null
            }
            myId={myId}
            onReport={setReporting}
          />
          <NeedsAttention health={health.value} />
        </>
      )}
      {editingSettings && health.kind === "ok" && (
        <TeamSettingsDialog
          group={group}
          settings={health.value.settings}
          onClose={(saved) => {
            setEditingSettings(false);
            if (saved) load();
          }}
        />
      )}
      {reporting && health.kind === "ok" && (
        <ReportDialog
          group={group}
          milestone={health.value.milestone.id}
          person={reporting}
          onClose={(saved) => {
            setReporting(null);
            if (saved) load();
          }}
        />
      )}
    </section>
  );
}

function Chip({ level, prefix }: { level: RagLevel; prefix?: string }) {
  return (
    <span className={`rag rag-${level}`}>
      {prefix}
      {LEVEL_LABEL[level]}
    </span>
  );
}

function TeamBanner({
  health,
  onSettings,
}: {
  health: HealthResponse;
  onSettings: (() => void) | null;
}) {
  const [copied, setCopied] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(healthSummary(health));
      setCopied("Summary copied. Paste it into your standup thread.");
    } catch {
      setCopied("Couldn't copy; your browser blocked the clipboard.");
    }
  };
  return (
    <div className={`hl-banner rag-edge-${health.team.level}`}>
      <div>
        <p className="hl-banner-title">
          {health.milestone.title}: <Chip level={health.team.level} />
        </p>
        {health.team.reasons.length ? (
          <ul className="hl-reasons">
            {health.team.reasons.map((r) => (
              <li key={r.rule}>{r.message}</li>
            ))}
          </ul>
        ) : (
          <p className="hl-muted">Nothing past due, and the work fits the days left.</p>
        )}
        {health.truncated && (
          <p className="hl-muted">This milestone has more tickets than OpenRituals reads.</p>
        )}
      </div>
      <div className="hl-copy">
        <span className="hl-copy-buttons">
          {onSettings && (
            <button type="button" onClick={onSettings}>
              Team settings
            </button>
          )}
          <button type="button" className="av-primary" onClick={copy}>
            Copy summary
          </button>
        </span>
        <span aria-live="polite" className="hl-muted">
          {copied}
        </span>
      </div>
    </div>
  );
}

function People({
  health,
  availability,
  myId,
  onReport,
}: {
  health: HealthResponse;
  availability: AvailabilityResponse | null;
  myId: number;
  onReport: (p: HealthPerson) => void;
}) {
  const people = health.people.filter((p) => p.inGroup);
  // One scale for every bar, so lengths compare across people.
  const scale = Math.max(1, ...people.map((p) => Math.max(toDays(p.remaining), p.daysLeft ?? 0)));
  const from =
    health.range && (health.today > health.range.from ? health.today : health.range.from);
  return (
    <section aria-labelledby="hl-people-h">
      <h3 id="hl-people-h" className="hl-h">
        People
      </h3>
      <ul className="hl-people">
        {people.map((p) => {
          const strip: StripDay[] =
            availability && health.range && from && p.gitlabUserId !== null
              ? dayStrip(availability, p.gitlabUserId, from, health.range.to)
              : [];
          return (
            <li key={p.username} className="hl-person">
              <div className="hl-person-head">
                <strong>{p.name}</strong>
                <span className="hl-levels">
                  {p.reported ? (
                    <Chip level={p.reported.level} prefix="Says " />
                  ) : (
                    <span className="hl-muted">Not reported</span>
                  )}
                  <Chip level={p.level} prefix="Tickets say " />
                </span>
                {p.gitlabUserId === myId && (
                  <button type="button" className="hl-report" onClick={() => onReport(p)}>
                    {p.reported ? "Change my report" : "Report my status"}
                  </button>
                )}
              </div>
              {p.reported?.note && <p className="hl-note">“{p.reported.note}”</p>}
              {p.reasons.length > 0 && (
                <ul className="hl-reasons">
                  {p.reasons.map((r) => (
                    <li key={r.rule}>{r.message}</li>
                  ))}
                </ul>
              )}
              {p.daysLeft !== null && (
                <CapacityBars work={toDays(p.remaining)} left={p.daysLeft} scale={scale} />
              )}
              {strip.length > 0 && <Strip days={strip} />}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Remaining work against days left, on a shared scale, with the numbers in text. */
function CapacityBars({ work, left, scale }: { work: number; left: number; scale: number }) {
  const pct = (d: number) => `${Math.min(100, (d / scale) * 100)}%`;
  const over = work > left;
  return (
    <div className="hl-bars">
      <div className="hl-bar-row">
        <span className="hl-bar-label">Days left</span>
        <span className="hl-track">
          <span className="hl-fill hl-fill-left" style={{ width: pct(left) }} />
        </span>
        <span className="hl-bar-num">{fmt(left)}</span>
      </div>
      <div className="hl-bar-row">
        <span className="hl-bar-label">Work left</span>
        <span className="hl-track">
          <span
            className={`hl-fill ${over ? "hl-fill-over" : "hl-fill-work"}`}
            style={{ width: pct(work) }}
          />
        </span>
        <span className="hl-bar-num">
          {fmt(work)}
          {over && <span className="sr-only"> (more than the days left)</span>}
        </span>
      </div>
    </div>
  );
}

function Strip({ days }: { days: StripDay[] }) {
  return (
    <div className="hl-strip" role="img" aria-label={stripLabel(days)}>
      {days.map((d) => (
        <span
          key={d.date}
          title={`${d.weekday} ${Number(d.date.slice(8))}: ${
            d.holiday ? "holiday" : d.available === 1 ? "working" : d.available ? "half day" : "off"
          }`}
          className={[
            "hl-day",
            d.available === 1 && "is-full",
            d.available === 0.5 && "is-half",
            d.holiday && "is-holiday",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {d.weekday[0]}
        </span>
      ))}
    </div>
  );
}

function NeedsAttention({ health }: { health: HealthResponse }) {
  return (
    <section aria-labelledby="hl-needs-h">
      <h3 id="hl-needs-h" className="hl-h">
        Needs attention
      </h3>
      {health.tickets.length === 0 ? (
        <p className="hl-muted">No open tickets are late, blocked or at risk.</p>
      ) : (
        <div className="cap-scroll">
          <table className="cap-table hl-table">
            <thead>
              <tr>
                <th scope="col">Ticket</th>
                <th scope="col">Who</th>
                <th scope="col">Status</th>
                <th scope="col">Why</th>
                <th scope="col">Suggested fix</th>
              </tr>
            </thead>
            <tbody>
              {health.tickets.map((t) => (
                <tr key={t.ref}>
                  <th scope="row">
                    <a href={t.webUrl} target="_blank" rel="noreferrer noopener">
                      {t.ref}
                    </a>
                    <span className="hl-ticket-title">{t.title}</span>
                  </th>
                  <td>{t.assignees.map((a) => a.name).join(", ") || "Unassigned"}</td>
                  <td>
                    <Chip level={t.level} />
                  </td>
                  <td>{t.reasons.map((r) => r.message).join("; ")}</td>
                  <td>{t.fix}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ReportDialog({
  group,
  milestone,
  person,
  onClose,
}: {
  group: string;
  milestone: string;
  person: HealthPerson;
  onClose: (saved: boolean) => void;
}) {
  const id = useId();
  const close = useCallback(() => onClose(false), [onClose]);
  const [level, setLevel] = useState<RagLevel>(person.reported?.level ?? person.level);
  const [note, setNote] = useState(person.reported?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useModal(close, busy);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      RagReportedSchema.parse(
        await send("PUT", `/api/v1/health/report?${new URLSearchParams({ group, milestone })}`, {
          level,
          note,
        }),
      );
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <dialog ref={ref} className="av-dialog" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>How is your sprint going?</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <p className="hl-muted">
          The tickets say <strong>{LEVEL_LABEL[person.level]}</strong>
          {person.reasons.length ? `: ${person.reasons.map((r) => r.message).join("; ")}` : ""}.
        </p>
        <fieldset>
          <legend>Your status</legend>
          {(["green", "amber", "red"] as const).map((l) => (
            <label key={l} className="av-radio">
              <input
                type="radio"
                name={`${id}-level`}
                checked={level === l}
                onChange={() => setLevel(l)}
              />
              {LEVEL_LABEL[l]}
            </label>
          ))}
        </fieldset>
        <Field label="Note (optional)">
          {(fid) => (
            <input
              id={fid}
              value={note}
              maxLength={280}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>
        {error && (
          <p role="alert" className="av-error">
            {error}
          </p>
        )}
        <div className="av-actions">
          <button type="submit" className="av-primary" disabled={busy}>
            Save
          </button>
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
