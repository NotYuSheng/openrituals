import {
  type HolidayCalendar,
  HolidayCalendarsResponseSchema,
  type HolidayImportResult,
  HolidayImportResultSchema,
  type HolidayOff,
  holidayTitle,
  MAX_ICS_BYTES,
} from "@openrituals/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { fetchParsed, send } from "./api.js";
import { SETTINGS_CHANGED } from "./nav.js";
import { SettingsLink } from "./SettingsFields.js";
import { Field } from "./ui.js";

type HandDay = HolidayCalendar["days"][number];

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
  /** The day being added or changed by hand (#599). */
  const [editing, setEditing] = useState<HandDay | "new" | null>(null);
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

  const removeDay = async (d: HandDay) => {
    setBusyId(d.date);
    setStatus("");
    try {
      await send("DELETE", `/api/v1/availability/holidays/${d.date}?${q}`);
      changed(`Removed ${d.name}, ${shortDate(d.date)}.`);
    } catch (err) {
      setStatus((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      aria-labelledby="hc-h"
      className="mt-4 flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h3 id="hc-h" className="text-base font-bold">
          Public holidays
        </h3>
        {lead && (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setEditing("new")}>
              Add a day
            </Button>
            <Button onClick={() => setImporting(true)}>Import holidays</Button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-warn-ink">
          {error}
        </p>
      )}
      {calendars && !calendars.length && (
        <p className="text-sm text-muted-foreground">
          No holiday calendars yet.{" "}
          {lead
            ? "Import one from an .ics address or file, or add days by hand; they apply to this group and every group below it."
            : "A Maintainer or Owner of the group can import one."}
        </p>
      )}
      {calendars && calendars.length > 0 && (
        <ul className="flex flex-col">
          {calendars.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-muted py-2 first:border-0"
            >
              <div className="flex min-w-0 flex-col">
                <strong className="font-semibold">{c.name}</strong>
                <span className="text-sm text-muted-foreground [&_a]:text-primary [&_a]:underline">
                  {c.holidays} day{c.holidays === 1 ? "" : "s"}
                  {c.firstDate &&
                    c.lastDate &&
                    `, ${shortDate(c.firstDate)} – ${shortDate(c.lastDate)}`}
                  {c.group !== group.toLowerCase() && ` · from ${c.group}`}
                  {" · "}
                  {c.source === "hand" ? (
                    "by a lead"
                  ) : c.source === "file" ? (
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
              {c.source === "hand" && (
                <ul className="flex basis-full flex-col">
                  {c.days.map((d) => (
                    <li key={d.date} className="flex flex-wrap items-center gap-x-2 text-sm">
                      <span className="w-28 shrink-0 text-ink-2">{shortDate(d.date)}</span>
                      <span className="min-w-0 flex-1 basis-40">{holidayTitle(d)}</span>
                      {c.editable && (
                        <span className="flex gap-1">
                          <Button
                            variant="ghost"
                            className="min-h-11"
                            onClick={() => setEditing(d)}
                          >
                            Change
                            <span className="sr-only">
                              {" "}
                              {d.name}, {shortDate(d.date)}
                            </span>
                          </Button>
                          <Button
                            variant="ghost"
                            className="min-h-11"
                            disabled={busyId === d.date}
                            onClick={() => void removeDay(d)}
                          >
                            Remove
                            <span className="sr-only">
                              {" "}
                              {d.name}, {shortDate(d.date)}
                            </span>
                          </Button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {c.editable && c.source !== "hand" && (
                <div className="flex flex-wrap gap-2">
                  {c.source === "url" && (
                    <Button variant="outline" disabled={busyId === c.id} onClick={() => refresh(c)}>
                      Refresh<span className="sr-only"> {c.name}</span>
                    </Button>
                  )}
                  {confirming === c.id ? (
                    <>
                      <Button
                        variant="destructive"
                        disabled={busyId === c.id}
                        onClick={() => remove(c)}
                      >
                        Remove {c.name} and its holidays
                      </Button>
                      <Button variant="outline" onClick={() => setConfirming(null)}>
                        Keep
                      </Button>
                    </>
                  ) : (
                    <Button variant="outline" onClick={() => setConfirming(c.id)}>
                      Remove<span className="sr-only"> {c.name}</span>
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {status}
      </p>
      {editing && (
        <DayDialog
          group={group}
          day={editing === "new" ? null : editing}
          taken={(calendars ?? []).flatMap((c) =>
            c.source === "hand" && c.group === group.toLowerCase() ? c.days : [],
          )}
          onClose={(message) => {
            setEditing(null);
            if (message) changed(message);
          }}
        />
      )}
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

const OFF_LABEL: Record<HolidayOff, string> = {
  all: "The whole day",
  pm: "The afternoon (everyone works the morning)",
  am: "The morning (everyone works the afternoon)",
};

/** Adds a day off for everyone by hand, whole or half, or changes one (#599). */
function DayDialog({
  group,
  day,
  taken,
  onClose,
}: {
  group: string;
  day: HandDay | null;
  /** The days there are already: adding on one of their dates replaces it. */
  taken: readonly HandDay[];
  onClose: (message: string | null) => void;
}) {
  const id = useId();
  const [date, setDate] = useState(day?.date ?? "");
  const [name, setName] = useState(day?.name ?? "");
  const [off, setOff] = useState<HolidayOff>(day?.off ?? "all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = `group=${encodeURIComponent(group)}`;
  const replaces = taken.find((d) => d.date === date && d.date !== day?.date);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await send("PUT", `/api/v1/availability/holidays/${date}?${q}`, { name: name.trim(), off });
      // Moved to another date: the old one goes once the new one is there.
      if (day && day.date !== date) {
        try {
          await send("DELETE", `/api/v1/availability/holidays/${day.date}?${q}`);
        } catch (err) {
          // The new one is there: the list is read again and says so (#600 review).
          onClose(
            `Saved ${name.trim()}, ${shortDate(date)}, but ${shortDate(day.date)} couldn't be removed (${(err as Error).message}). Remove it from the list.`,
          );
          return;
        }
      }
      onClose(`Saved ${name.trim()}, ${shortDate(date)}.`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(null)}>
      <DialogContent
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={!busy}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{day ? "Change this day" : "Add a day off for everyone"}</DialogTitle>
          </DialogHeader>
          <DialogDescription>
            It applies to everyone in {group} and every group below it, and comes off their
            available days.
          </DialogDescription>
          <Field label="Date">
            {(fid) => (
              <Input
                id={fid}
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            )}
          </Field>
          <Field label="Name">
            {(fid) => (
              <Input
                id={fid}
                required
                maxLength={200}
                placeholder="New Year's Eve"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">What's off</legend>
            <RadioGroup
              value={off}
              onValueChange={(v) => setOff(v as HolidayOff)}
              className="gap-0"
            >
              {(["all", "pm", "am"] as const).map((x) => (
                <Label
                  key={x}
                  htmlFor={`${id}-${x}`}
                  className="flex min-h-11 cursor-pointer items-center gap-3 font-normal"
                >
                  <RadioGroupItem id={`${id}-${x}`} value={x} />
                  {OFF_LABEL[x]}
                </Label>
              ))}
            </RadioGroup>
          </fieldset>
          {replaces && (
            <p className="text-sm text-amber-ink">
              This replaces {replaces.name}, which is on that date already.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onClose(null)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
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
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent
        onInteractOutside={(e) => e.preventDefault()}
        showCloseButton={!busy}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>Import public holidays</DialogTitle>
          </DialogHeader>
          <DialogDescription>
            Holidays apply to everyone in {group} and every group below it, and come off their
            available days.
          </DialogDescription>
          <Field label="Name">
            {(fid) => (
              <Input
                id={fid}
                value={name}
                required
                maxLength={100}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-medium">From</legend>
            <RadioGroup
              value={source}
              onValueChange={(v) => setSource(v as "url" | "file")}
              className="gap-0"
            >
              {/* The whole 44 px row is the label, so any of it can be tapped. */}
              <Label
                htmlFor={`${id}-url`}
                className="flex min-h-11 cursor-pointer items-center gap-3 font-normal"
              >
                <RadioGroupItem id={`${id}-url`} value="url" />
                An address (https)
              </Label>
              <Label
                htmlFor={`${id}-file`}
                className="flex min-h-11 cursor-pointer items-center gap-3 font-normal"
              >
                <RadioGroupItem id={`${id}-file`} value="file" />A file
              </Label>
            </RadioGroup>
          </fieldset>
          {source === "url" ? (
            <Field label="Calendar address">
              {(fid) => (
                <Input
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
                <Input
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
            <p role="alert" className="text-sm text-warn-ink">
              {error}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Importing…" : "Import"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Singapore (22 days), Company day (1 day)", or "none yet". */
export function holidaySummary(calendars: readonly Pick<HolidayCalendar, "name" | "holidays">[]) {
  return calendars.length
    ? calendars.map((c) => `${c.name} (${c.holidays} day${c.holidays === 1 ? "" : "s"})`).join(", ")
    : "none yet";
}

/**
 * The line about public holidays (#141) on Availability and the Calendar: they count as days off
 * in capacity, and they're managed in Settings → Time off & holidays (#258).
 */
export function HolidaySummary({ group }: { group: string }) {
  const [calendars, setCalendars] = useState<HolidayCalendar[] | null>(null);
  const [failed, setFailed] = useState(false);
  // Calendars changed in Settings (#258): loaded again.
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    const changed = () => setStamp((n) => n + 1);
    window.addEventListener(SETTINGS_CHANGED, changed);
    return () => window.removeEventListener(SETTINGS_CHANGED, changed);
  }, []);
  useEffect(() => {
    let live = true;
    // Another team: nothing of the last one's list may show.
    if (!stamp) setCalendars(null);
    setFailed(false);
    fetchParsed(`/api/v1/availability/holiday-calendars?group=${encodeURIComponent(group)}`, (v) =>
      HolidayCalendarsResponseSchema.parse(v),
    )
      .then((v) => live && setCalendars(v.calendars))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [group, stamp]);
  return (
    <p className="mt-4 rounded-xl border border-border bg-card px-4 py-2 text-sm text-ink-2 [&_a]:text-primary [&_a]:underline">
      <strong className="font-semibold">Public holidays:</strong>{" "}
      {failed
        ? "couldn't be loaded."
        : calendars === null
          ? "loading…"
          : `${holidaySummary(calendars)}. They count for everyone, a half day as half.`}{" "}
      <SettingsLink group={group} section="time-off" className="inline-flex min-h-11 items-center">
        Manage them in Settings
      </SettingsLink>
    </p>
  );
}
