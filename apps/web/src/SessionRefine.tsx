import {
  HOURS_PER_DAY,
  READY_CHECK_NAMES,
  type ReadyCheck,
  type Refinement,
  RefinementSchema,
  type RefineTicket,
  RefineTicketSchema,
} from "@openrituals/shared";
import { Check, Lightbulb, MessageSquarePlus, Pencil, Plus, RefreshCw, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { CharLimit } from "@/components/ui/char-limit";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { useAssist } from "./Assist.js";
import { fetchParsed, send } from "./api.js";
import { SuggestAll, TicketEstimate, useEstimates } from "./EstimateSuggest.js";
import { NewIssueForm, RefineEditForm } from "./RefineEdit.js";

const CARD = "rounded-xl border border-border bg-card";

/** Each check, short, beside its tick or cross. */
const CHECK_LABEL: Record<ReadyCheck, string> = {
  why: "Says why",
  criteria: "Acceptance criteria",
  estimate: "Estimate",
  priority: "Priority",
};

/**
 * Backlog refinement (#238): the tickets proposed for the next sprint, in the lead's order,
 * and those flagged in the review, each against what the team counts as ready. It's the team's
 * work before the session (#349): anyone in the team marks them ready (the team's Ready label),
 * adds notes as comments, fixes what an issue lacks and creates the ones that don't exist yet.
 */
export function RefinePanel({
  q,
  present,
  active,
  reloadKey,
}: {
  q: string;
  present: boolean;
  /** Refinement is the running part: the tickets are checked without being asked. */
  active: boolean;
  /** Changes when what refinement looks at may have (flags, the next sprint). */
  reloadKey: string;
}) {
  const id = useId();
  const [r, setR] = useState<Refinement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [making, setMaking] = useState(false);
  /** A ticket as GitLab has it after a change; a new one goes at the end. */
  const put = (after: RefineTicket, said: string) => {
    setR(
      (r) =>
        r && {
          ...r,
          tickets: r.tickets.some((x) => x.ref === after.ref)
            ? r.tickets.map((x) => (x.ref === after.ref ? { ...after, hints: x.hints } : x))
            : [...r.tickets, after],
        },
    );
    setStatus(said);
  };
  // Planning assistance (#341): estimates suggested for the tickets without one.
  const assist = useAssist(new URLSearchParams(q).get("group") ?? "");

  // Each ticket is read from GitLab as the person, so only when wanted: refinement running,
  // or asked for; then again when the flags or the next sprint change.
  const [wanted, setWanted] = useState(active);
  useEffect(() => {
    if (active) setWanted(true);
  }, [active]);
  const load = useCallback(() => {
    setError(null);
    setWanted(true);
    fetchParsed(`/api/v1/sessions/refinement?${q}`, (v) => RefinementSchema.parse(v))
      .then(setR)
      .catch((err: Error) => setError(err.message));
  }, [q]);
  useEffect(() => {
    if (wanted) load();
  }, [wanted, load, reloadKey]);
  // Suggested estimates, per ticket (#380): set ones reload the tickets.
  const est = useEstimates(q, load);

  const mark = async (t: RefineTicket, ready: boolean) => {
    setBusy(true);
    setStatus("");
    try {
      const after = RefineTicketSchema.parse(
        await send("POST", `/api/v1/sessions/refinement/ready?${q}`, { ref: t.ref, ready }),
      );
      // Marking changes its label, not its size or wording: its hints stay (#295).
      setR(
        (r) =>
          r && {
            ...r,
            tickets: r.tickets.map((x) => (x.ref === after.ref ? { ...after, hints: x.hints } : x)),
          },
      );
      setStatus(`${t.ref} marked ${ready ? "ready" : "not ready"}.`);
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const note = async (t: RefineTicket, text: string) => {
    setBusy(true);
    setStatus("");
    try {
      await send("POST", `/api/v1/sessions/refinement/note?${q}`, { ref: t.ref, text });
      setStatus(`Commented on ${t.ref}.`);
      return true;
    } catch (err) {
      setStatus((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  // An assignee's word on an estimate someone else set (#408): kept here, then the list reloads.
  const confirmEstimate = async (t: RefineTicket) => {
    setBusy(true);
    setStatus("");
    try {
      await send("POST", `/api/v1/sessions/refinement/confirm-estimate?${q}`, {
        ref: t.ref,
        // The estimate shown: one changed meanwhile is refused, never confirmed unseen.
        seconds: t.estimate,
      });
      setStatus(`${t.ref}: estimate confirmed.`);
      load();
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const readyCount = r?.tickets.filter((t) => t.ready).length ?? 0;
  // With planning assistance (#341): the open tickets without one, for a lead, and (#392) each
  // assignee for their own.
  const mineT = (t: RefineTicket) =>
    Boolean(r?.me) && t.assignees.some((a) => a.username.toLowerCase() === r?.me.toLowerCase());
  const estimating = Boolean(assist?.available && assist.planning && r);
  const unestimated = r?.tickets.filter((t) => t.estimate === 0 && t.state === "open") ?? [];
  const backlogCount = r?.tickets.filter((t) => t.inBacklog).length ?? 0;
  return (
    <section
      aria-labelledby={`${id}-h`}
      className={cn(CARD, "flex flex-col gap-3 p-4", present && "text-lg")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={`${id}-h`} className="text-lg font-bold">
          Backlog refinement
        </h4>
        {r && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto min-h-11"
            disabled={busy}
            onClick={load}
          >
            <RefreshCw aria-hidden="true" />
            Check again
          </Button>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!r && !error && !wanted && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-muted-foreground">
            Checks the tickets proposed for the next sprint, those flagged in the review, and (when
            your team sorts issues) the ones in the backlog.
          </p>
          <Button variant="outline" className="min-h-11" onClick={load}>
            Check the tickets
          </Button>
        </div>
      )}
      {!r && !error && wanted && (
        <p className="text-sm text-muted-foreground">Checking the tickets…</p>
      )}
      {r && (
        <>
          <p className="text-sm text-ink-2">
            {r.next
              ? `Proposed for ${r.next.title}${r.order === "plan" ? ", in its plan's order" : ""}, then those flagged in the review${backlogCount ? ", then the backlog's" : ""}. ${readyCount} of ${r.tickets.length} ready.`
              : `No next sprint yet: create its milestone to see what's proposed. Flagged tickets${backlogCount ? " and the backlog's" : ""} show here meanwhile.`}
          </p>
          {/* Estimates suggested per ticket (#380); all at once from here. */}
          {estimating && (
            <SuggestAll
              e={est}
              tickets={unestimated}
              model={assist?.model ?? null}
              canAll={r.lead}
            />
          )}
          {r.tickets.length === 0 && (
            <p className="text-sm text-muted-foreground">
              Nothing proposed, flagged or in the backlog yet. Planning sorts issues into the
              backlog when your team has a backlog label (Settings → Sprints).
            </p>
          )}
          {!present && !making && (
            <Button
              variant="outline"
              className="min-h-11 self-start"
              disabled={!r.canWrite}
              onClick={() => setMaking(true)}
            >
              <Plus aria-hidden="true" />
              New issue
            </Button>
          )}
          {!present && making && (
            <NewIssueForm
              r={r}
              q={q}
              onMade={(t, said) => {
                put(t, said);
                setMaking(false);
              }}
              onCancel={() => setMaking(false)}
            />
          )}
          <ul className="flex flex-col gap-2">
            {r.tickets.map((t) => (
              <RefineRow
                key={t.ref}
                t={t}
                r={r}
                q={q}
                onSaved={put}
                urlOf={(ref) => r.tickets.find((x) => x.ref === ref)?.webUrl ?? null}
                lead={!present}
                canWrite={r.canWrite}
                busy={busy}
                onMark={(ready) => void mark(t, ready)}
                onNote={(text) => note(t, text)}
                estimate={
                  estimating && unestimated.includes(t) && (r.lead || mineT(t)) ? (
                    <TicketEstimate
                      t={t}
                      e={est}
                      canSet={r.canWrite}
                      mine={mineT(t)}
                      model={assist?.model ?? null}
                    />
                  ) : t.estimateToConfirm ? (
                    // Set by someone else (#408): its assignee says whether they can meet it.
                    <EstimateToConfirm
                      t={t}
                      mine={mineT(t)}
                      busy={busy}
                      onConfirm={() => void confirmEstimate(t)}
                    />
                  ) : null
                }
              />
            ))}
          </ul>
          {r.unread.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Couldn't read {r.unread.join(", ")}, so they aren't checked.
            </p>
          )}
          {r.truncated && (
            <p className="text-sm text-muted-foreground">
              Only the first 50 proposed are checked; refine the rest in GitLab.
            </p>
          )}
          {r.backlogNote && <p className="text-sm text-muted-foreground">{r.backlogNote}</p>}
          {!present && !r.canWrite && (
            <p className="text-xs text-muted-foreground">Writing to GitLab needs the api scope.</p>
          )}
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {status}
          </p>
        </>
      )}
    </section>
  );
}

function RefineRow({
  t,
  r,
  q,
  onSaved,
  urlOf,
  lead,
  canWrite,
  busy,
  onMark,
  onNote,
  estimate,
}: {
  t: RefineTicket;
  r: Refinement;
  q: string;
  onSaved: (t: RefineTicket, said: string) => void;
  /** Another listed ticket's address, to link it from a hint. */
  urlOf: (ref: string) => string | null;
  lead: boolean;
  canWrite: boolean;
  busy: boolean;
  onMark: (ready: boolean) => void;
  onNote: (text: string) => Promise<boolean>;
  /** Its suggested estimate (#380), for a lead, when it has none. */
  estimate: ReactNode;
}) {
  const id = useId();
  const [writing, setWriting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  return (
    <li className="flex flex-col gap-1.5 rounded-lg bg-muted/50 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <a
          href={t.webUrl}
          target="_blank"
          rel="noreferrer noopener"
          className="font-semibold text-primary underline"
        >
          {t.ref} {t.title}
        </a>
        {t.flagged && (
          <span className="rounded bg-warn-soft px-1.5 text-xs font-semibold text-warn-ink">
            flagged in review
          </span>
        )}
        {/* In the backlog to refine (#339), rather than proposed for the next sprint. */}
        {!t.proposed && t.inBacklog && (
          <span className="rounded bg-accent px-1.5 text-xs text-accent-foreground">
            in the backlog
          </span>
        )}
        {!t.proposed && !t.inBacklog && (
          <span className="rounded bg-muted px-1.5 text-xs text-ink-2">not proposed</span>
        )}
        <span
          className={cn(
            "rounded px-1.5 text-xs font-semibold",
            t.ready ? "bg-ok-soft text-ok-ink" : "bg-muted text-ink-2",
          )}
        >
          {t.ready ? "Ready" : "Not ready"}
        </span>
      </div>
      {t.checks.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm" aria-label={`${t.ref} checks`}>
          {t.checks.map((c) => (
            <li key={c.check} className="flex items-center gap-1">
              {c.ok ? (
                <Check aria-hidden="true" className="size-4 text-ok-ink" />
              ) : (
                <X aria-hidden="true" className="size-4 text-warn-ink" />
              )}
              <span className={c.ok ? undefined : "font-semibold text-warn-ink"}>
                {CHECK_LABEL[c.check]}
                <span className="sr-only">{c.ok ? ": yes" : ": missing"}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {t.missing.length > 0 && (
        <p className="text-sm text-ink-2">
          Still needs {t.missing.map((m) => READY_CHECK_NAMES[m]).join(", ")}.
        </p>
      )}
      {/* Advice beside the Ready checks (#295): never blocks the ticket. */}
      {t.hints.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm" aria-label={`${t.ref} hints`}>
          {t.hints.map((h) => (
            <li key={h.kind} className="flex items-start gap-1.5 text-amber-ink">
              <Lightbulb aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>
                {h.text}
                {h.refs.length > 0 && (
                  <>
                    {" ("}
                    {h.refs.map((r, i) => {
                      // Short when it's in the same group as this ticket; whole otherwise.
                      const sameGroup = r.split("/")[0] === t.ref.split("/")[0];
                      const name = sameGroup ? (r.split("/").at(-1) ?? r) : r;
                      const url = urlOf(r);
                      return (
                        <span key={r}>
                          {i > 0 && ", "}
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="text-primary underline"
                            >
                              {name}
                              <span className="sr-only"> (opens GitLab in a new tab)</span>
                            </a>
                          ) : (
                            name
                          )}
                        </span>
                      );
                    })}
                    {")"}
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {lead && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant={t.ready ? "outline" : "default"}
            className="min-h-11"
            disabled={busy || !canWrite}
            onClick={() => onMark(!t.ready)}
          >
            {t.ready ? "Mark not ready" : "Mark ready"}
            <span className="sr-only"> {t.ref}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11"
            aria-expanded={writing}
            disabled={!canWrite}
            onClick={() => setWriting(!writing)}
          >
            <MessageSquarePlus aria-hidden="true" />
            Add a note<span className="sr-only"> to {t.ref}</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11"
            aria-expanded={editing}
            disabled={!canWrite}
            onClick={() => setEditing(!editing)}
          >
            <Pencil aria-hidden="true" />
            Edit<span className="sr-only"> {t.ref}</span>
          </Button>
        </div>
      )}
      {estimate}
      {lead && editing && (
        <RefineEditForm
          t={t}
          r={r}
          q={q}
          onSaved={(after, said) => {
            onSaved(after, said);
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      )}
      {lead && writing && (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void onNote(text.trim()).then((ok) => {
              if (ok) {
                setText("");
                setWriting(false);
              }
            });
          }}
        >
          <Label htmlFor={`${id}-n`} className="text-sm">
            Note or action, as a comment on {t.ref}
          </Label>
          <textarea
            id={`${id}-n`}
            rows={2}
            maxLength={5000}
            className="rounded-md border border-input bg-card px-2.5 py-2 text-sm"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-describedby={`${id}-n-count`}
            data-full={text.length >= 5000 || undefined}
          />
          <CharLimit id={`${id}-n-count`} length={text.length} max={5000} />
          <Button
            type="submit"
            size="sm"
            className="min-h-11 self-start"
            disabled={busy || !text.trim()}
          >
            Comment
          </Button>
        </form>
      )}
    </li>
  );
}

/** "2 days", "1 day", "0.5 days", from seconds of 8-hour days. */
const daysOf = (seconds: number) => {
  const d = Math.round((seconds / (HOURS_PER_DAY * 3600)) * 100) / 100;
  return `${d} ${d === 1 ? "day" : "days"}`;
};

/**
 * An estimate set by someone who isn't the ticket's assignee (#408): who set it, and for the
 * assignee, Confirm, their word that they can meet it.
 */
function EstimateToConfirm({
  t,
  mine,
  busy,
  onConfirm,
}: {
  t: RefineTicket;
  mine: boolean;
  busy: boolean;
  onConfirm: () => void;
}) {
  const who = t.assignees.map((a) => a.name).join(" and ");
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-warn-ink bg-warn-soft px-2.5 py-1.5 text-sm text-warn-ink">
      <span className="min-w-0 flex-1">
        Estimate {daysOf(t.estimate)} set by {t.estimateBy?.name ?? "someone else"}:{" "}
        {mine ? "yours to confirm, if you can meet it." : `${who} to confirm.`}
      </span>
      {mine && (
        <Button size="sm" className="min-h-11" disabled={busy} onClick={onConfirm}>
          Confirm {daysOf(t.estimate)}
          <span className="sr-only"> for {t.ref}</span>
        </Button>
      )}
    </div>
  );
}
