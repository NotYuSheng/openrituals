import {
  type HolidayCalendar,
  HolidayCalendarsResponseSchema,
  type HolidayImportResult,
  HolidayImportResultSchema,
  MAX_ICS_BYTES,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";
import { Field, useModal } from "./ui.js";

const shortDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/** "Imported 12 holidays." plus what was skipped, if anything. */
export function importSummary(r: HolidayImportResult): string {
  const n = r.calendar.holidays;
  const parts = [`Imported ${n} holiday${n === 1 ? "" : "s"} into ${r.calendar.name}.`];
  const { recurring, invalid } = r.skipped;
  if (recurring) {
    parts.push(
      `Skipped ${recurring} repeating event${recurring === 1 ? "" : "s"}: list each date in the file instead.`,
    );
  }
  if (invalid)
    parts.push(`Skipped ${invalid} event${invalid === 1 ? "" : "s"} without a usable date.`);
  return parts.join(" ");
}

/**
 * Public holiday calendars (#18) that apply to the group: its own, and its parent groups',
 * which apply to every team below them. Leads import, refresh and remove the group's own.
 */
export function HolidayCalendars({
  group,
  lead,
  onChange,
}: {
  group: string;
  lead: boolean;
  onChange: () => void;
}) {
  const [calendars, setCalendars] = useState<HolidayCalendar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const seq = useRef(0);
  const q = `group=${encodeURIComponent(group)}`;

  const load = useCallback(() => {
    const n = ++seq.current;
    fetchParsed(`/api/v1/availability/holiday-calendars?${q}`, (v) =>
      HolidayCalendarsResponseSchema.parse(v),
    )
      .then((v) => {
        if (n !== seq.current) return;
        setCalendars(v.calendars);
        setError(null);
      })
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [q]);
  useEffect(load, [load]);

  const changed = (message: string) => {
    setStatus(message);
    load();
    onChange();
  };

  const refresh = async (c: HolidayCalendar) => {
    setBusyId(c.id);
    setStatus("");
    try {
      const r = HolidayImportResultSchema.parse(
        await send("POST", `/api/v1/availability/holiday-calendars/${c.id}/refresh?${q}`),
      );
      changed(importSummary(r));
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (c: HolidayCalendar) => {
    setBusyId(c.id);
    setStatus("");
    try {
      await send("DELETE", `/api/v1/availability/holiday-calendars/${c.id}?${q}`);
      setConfirming(null);
      changed(`Removed ${c.name}.`);
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="hc" aria-labelledby="hc-h">
      <div className="hc-head">
        <h3 id="hc-h">Public holidays</h3>
        {lead && (
          <button type="button" className="av-primary" onClick={() => setImporting(true)}>
            Import holidays
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {calendars && !calendars.length && (
        <p className="hc-empty">
          No holiday calendars yet.{" "}
          {lead
            ? "Import one from an .ics address or file; it applies to this group and every group below it."
            : "A Maintainer or Owner of the group can import one."}
        </p>
      )}
      {calendars && calendars.length > 0 && (
        <ul className="hc-list">
          {calendars.map((c) => (
            <li key={c.id}>
              <div>
                <strong>{c.name}</strong>
                <span className="hc-meta">
                  {c.holidays} day{c.holidays === 1 ? "" : "s"}
                  {c.firstDate &&
                    c.lastDate &&
                    `, ${shortDate(c.firstDate)} – ${shortDate(c.lastDate)}`}
                  {c.group !== group.toLowerCase() && ` · from ${c.group}`}
                  {" · "}
                  {c.source === "file" ? (
                    "uploaded file"
                  ) : c.url ? (
                    <a href={c.url} rel="noreferrer noopener" target="_blank">
                      feed
                    </a>
                  ) : (
                    "feed"
                  )}
                  {` · updated ${shortDate(c.importedAt.slice(0, 10))}`}
                </span>
              </div>
              {c.editable && (
                <div className="hc-actions">
                  {c.source === "url" && (
                    <button type="button" disabled={busyId === c.id} onClick={() => refresh(c)}>
                      Refresh<span className="sr-only"> {c.name}</span>
                    </button>
                  )}
                  {confirming === c.id ? (
                    <>
                      <button
                        type="button"
                        className="av-danger"
                        disabled={busyId === c.id}
                        onClick={() => remove(c)}
                      >
                        Remove {c.name} and its holidays
                      </button>
                      <button type="button" onClick={() => setConfirming(null)}>
                        Keep
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirming(c.id)}>
                      Remove<span className="sr-only"> {c.name}</span>
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="hc-status" aria-live="polite">
        {status}
      </p>
      {importing && (
        <ImportDialog
          group={group}
          onClose={(result) => {
            setImporting(false);
            if (result) changed(importSummary(result));
          }}
        />
      )}
    </section>
  );
}

function ImportDialog({
  group,
  onClose,
}: {
  group: string;
  onClose: (result: HolidayImportResult | null) => void;
}) {
  const id = useId();
  const close = useCallback(() => onClose(null), [onClose]);
  const [name, setName] = useState("Public holidays");
  const [source, setSource] = useState<"url" | "file">("url");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useModal(close, busy);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      let body: { name: string; url?: string; ics?: string };
      if (source === "url") {
        body = { name, url: url.trim() };
      } else {
        if (!file) throw new Error("Choose an .ics file");
        if (file.size > MAX_ICS_BYTES) {
          throw new Error(`That file is larger than ${MAX_ICS_BYTES / 1_000_000} MB`);
        }
        body = { name, ics: await file.text() };
      }
      const r = HolidayImportResultSchema.parse(
        await send(
          "POST",
          `/api/v1/availability/holiday-calendars?group=${encodeURIComponent(group)}`,
          body,
        ),
      );
      onClose(r);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="av-dialog" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>Import public holidays</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="hc-help">
          Holidays apply to everyone in {group} and every group below it, and come off their
          available days.
        </p>
        <Field label="Name">
          {(fid) => (
            <input
              id={fid}
              value={name}
              required
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <fieldset>
          <legend>From</legend>
          <label className="av-radio">
            <input
              type="radio"
              name={`${id}-src`}
              checked={source === "url"}
              onChange={() => setSource("url")}
            />
            An address (https)
          </label>
          <label className="av-radio">
            <input
              type="radio"
              name={`${id}-src`}
              checked={source === "file"}
              onChange={() => setSource("file")}
            />
            A file
          </label>
        </fieldset>
        {source === "url" ? (
          <Field label="Calendar address">
            {(fid) => (
              <input
                id={fid}
                type="url"
                required
                inputMode="url"
                placeholder="https://example.com/holidays.ics"
                pattern="https://.*"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            )}
          </Field>
        ) : (
          <Field label=".ics file">
            {(fid) => (
              <input
                id={fid}
                type="file"
                required
                accept=".ics,text/calendar"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            )}
          </Field>
        )}
        {error && (
          <p role="alert" className="av-error">
            {error}
          </p>
        )}
        <div className="av-actions">
          <button type="submit" className="av-primary" disabled={busy}>
            {busy ? "Importing…" : "Import"}
          </button>
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
