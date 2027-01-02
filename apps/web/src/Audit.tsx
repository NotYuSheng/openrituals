import {
  AUDIT_OUTCOMES,
  type AuditOutcome,
  type AuditResponse,
  AuditResponseSchema,
} from "@openrituals/shared";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchParsed } from "./api.js";

const OUTCOME_NAME: Record<AuditOutcome, string> = {
  done: "Done",
  drafted: "Drafted",
  refused: "Refused",
  failed: "Failed",
};

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

export interface AuditFilters {
  made: "" | "agents" | "people";
  person: string;
  outcome: "" | AuditOutcome;
  from: string;
  to: string;
}

/** Midnight at the start of a YYYY-MM-DD day, in the viewer's time zone. */
const localDayStart = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
};

/** The audit API's query for a team and filters, without the format. */
export function auditQuery(group: string, f: AuditFilters): URLSearchParams {
  const q = new URLSearchParams({ group });
  if (f.made) q.set("made", f.made);
  if (f.person.trim()) q.set("person", f.person.trim());
  if (f.outcome) q.set("outcome", f.outcome);
  // Days in the viewer's time zone, as the list shows times: from the start of From to the
  // end of To.
  if (f.from) q.set("from", localDayStart(f.from).toISOString());
  if (f.to) {
    const end = localDayStart(f.to);
    end.setDate(end.getDate() + 1);
    q.set("to", end.toISOString());
  }
  return q;
}

const SELECT = "h-11 rounded-md border border-input bg-card px-2 text-sm";

/** Team → Audit log (#32): every write by people and their agents; leads see the team's. */
export function AuditPage({ group }: { group: string }) {
  const id = useId();
  const [filters, setFilters] = useState<AuditFilters>({
    made: "",
    person: "",
    outcome: "",
    from: "",
    to: "",
  });
  const [data, setData] = useState<AuditResponse | null>(null);
  /** The filters `data` (and its `next`) came from: older pages only ever follow them. */
  const [dataQuery, setDataQuery] = useState("");
  /** Who leads can filter by: asked for once per team, as it rarely changes. */
  const [people, setPeople] = useState<AuditResponse["people"]>([]);
  const [error, setError] = useState<string | null>(null);
  const query = auditQuery(group, filters).toString();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const queryRef = useRef(query);
  queryRef.current = query;
  const [loaded, setLoaded] = useState("");
  /** The next page, after what's shown (#207). */
  const loadOlder = async () => {
    // Only for the filters the list shows: a change waits for its own first page.
    if (!data?.next || dataQuery !== query) return;
    const asked = query;
    setLoadingOlder(true);
    try {
      const more = await fetchParsed(
        `/api/v1/audit?${asked}&cursor=${encodeURIComponent(data.next)}`,
        (v) => AuditResponseSchema.parse(v),
      );
      // The filters changed meanwhile: this page belongs to the old list.
      if (queryRef.current !== asked) return;
      setData((d) => (d ? { ...more, entries: [...d.entries, ...more.entries] } : d));
      setLoaded(
        `Loaded ${more.entries.length} older ${more.entries.length === 1 ? "entry" : "entries"}.`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => {
    let live = true;
    setError(null);
    // A short wait, so stepping through dates doesn't ask on every change.
    const t = setTimeout(() => {
      fetchParsed(`/api/v1/audit?${query}`, (v) => AuditResponseSchema.parse(v))
        .then((v) => {
          if (!live) return;
          setData(v);
          setDataQuery(query);
        })
        .catch((err: Error) => live && setError(err.message));
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  useEffect(() => {
    let live = true;
    setPeople([]);
    // Entries before 1970: none, just the list.
    const q = new URLSearchParams({ group, people: "true", to: new Date(0).toISOString() });
    fetchParsed(`/api/v1/audit?${q}`, (v) => AuditResponseSchema.parse(v))
      .then((v) => live && setPeople(v.people))
      .catch(() => undefined); // the filter then lists nobody
    return () => {
      live = false;
    };
  }, [group]);

  const set = <K extends keyof AuditFilters>(k: K, v: AuditFilters[K]) =>
    setFilters((f) => ({ ...f, [k]: v }));

  return (
    <section aria-labelledby={`${id}-h`} className="flex flex-col gap-4 py-2">
      <div>
        <h2 id={`${id}-h`} className="text-[26px] font-bold">
          Audit log
        </h2>
        <p className="text-muted-foreground">
          {data?.lead
            ? "Every change made in this team through OpenRituals, by people and their agents. Who wrote or voted on a retro card isn't shown, except your own, and choosing a person or who made a change leaves those entries out."
            : "Every change you and your agents made in this team through OpenRituals. Leads see everyone's."}
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4"
        onSubmit={(e) => e.preventDefault()}
        aria-label="Filter the audit log"
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-made`}>Made by</Label>
          <select
            id={`${id}-made`}
            className={SELECT}
            value={filters.made}
            onChange={(e) => set("made", e.target.value as AuditFilters["made"])}
          >
            <option value="">People and agents</option>
            <option value="agents">Agents only</option>
            <option value="people">People only (in a browser)</option>
          </select>
        </div>
        {data?.lead && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-person`}>Person</Label>
            <select
              id={`${id}-person`}
              className={SELECT}
              value={filters.person}
              onChange={(e) => set("person", e.target.value)}
            >
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p.username} value={p.username}>
                  {p.name} (@{p.username})
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-outcome`}>Outcome</Label>
          <select
            id={`${id}-outcome`}
            className={SELECT}
            value={filters.outcome}
            onChange={(e) => set("outcome", e.target.value as AuditFilters["outcome"])}
          >
            <option value="">Any</option>
            {AUDIT_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {OUTCOME_NAME[o]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-from`}>From</Label>
          <Input
            id={`${id}-from`}
            type="date"
            value={filters.from}
            onChange={(e) => set("from", e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-to`}>To</Label>
          <Input
            id={`${id}-to`}
            type="date"
            value={filters.to}
            onChange={(e) => set("to", e.target.value)}
          />
        </div>
        <a
          href={`/api/v1/audit?${query}&format=csv`}
          download
          className="inline-flex min-h-11 items-center rounded-md border border-input bg-card px-3 text-sm font-medium text-primary underline-offset-2 hover:underline"
        >
          Export CSV
        </a>
      </form>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {!data && !error && <p className="text-muted-foreground">Loading…</p>}
      {data && data.entries.length === 0 && (
        <p className="text-muted-foreground">Nothing recorded that matches.</p>
      )}
      {data && data.entries.length > 0 && (
        <ul
          aria-label="Audit entries, newest first"
          className="flex flex-col rounded-xl border border-border bg-card px-4"
        >
          {data.entries.map((e) => (
            <li
              key={e.id}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-muted py-2.5 text-sm last:border-0"
            >
              <span className="w-36 flex-none text-muted-foreground">
                <time dateTime={e.at}>{when(e.at)}</time>
              </span>
              <span className="w-40 flex-none font-semibold">
                {e.username ?? (
                  <span
                    className="font-normal text-muted-foreground"
                    title="Retro cards can be anonymous, so the log doesn't say who wrote one"
                  >
                    Not shown (retro)
                  </span>
                )}
                {e.agent && (
                  <span className="font-normal text-muted-foreground"> via {e.agent}</span>
                )}
              </span>
              <span className="min-w-0 flex-[1_1_260px]">
                {e.action}
                {e.detail && <span className="text-muted-foreground"> · {e.detail}</span>}
                <span className="block font-mono text-xs text-muted-foreground">
                  {e.method} {e.path}
                </span>
              </span>
              <span
                className={
                  e.outcome === "done"
                    ? "font-semibold"
                    : e.outcome === "drafted"
                      ? "font-semibold text-primary"
                      : "font-semibold text-warn-ink"
                }
              >
                {OUTCOME_NAME[e.outcome]}
                <span className="font-normal text-muted-foreground"> ({e.status})</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {data?.next && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-start"
          disabled={loadingOlder || dataQuery !== query}
          onClick={() => void loadOlder()}
        >
          {loadingOlder ? "Loading…" : "Load older entries"}
        </Button>
      )}
      <p aria-live="polite" className="sr-only">
        {loaded}
      </p>
    </section>
  );
}
