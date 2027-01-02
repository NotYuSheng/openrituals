import {
  MAX_TEAM_EVENT_DAYS,
  type Portion,
  type TeamEvent,
  TeamEventSchema,
} from "@openrituals/shared";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { Textarea } from "@/components/ui/textarea";
import { send } from "./api.js";
import { settingsChanged } from "./nav.js";

const PORTIONS: Record<Portion, string> = {
  full: "All day",
  am: "Morning",
  pm: "Afternoon",
};

/** "Thu 10 Dec", or "Thu 10 – Fri 11 Dec". */
export function eventDates(start: string, end: string): string {
  const fmt = (d: string, o: Intl.DateTimeFormatOptions) =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { ...o, timeZone: "UTC" });
  if (start === end) return fmt(start, { weekday: "short", day: "numeric", month: "short" });
  return `${fmt(start, { weekday: "short", day: "numeric", month: "short" })} – ${fmt(end, {
    weekday: "short",
    day: "numeric",
    month: "short",
  })}`;
}

/**
 * Add, change or read a team event (#111). Anyone in the team adds one; its author or a lead
 * changes it; everyone else sees it read-only, with its note.
 */
export function TeamEventDialog({
  group,
  event,
  defaultDate,
  lead,
  onClose,
}: {
  group: string;
  /** A lead can say nobody works during it (#601). */
  lead: boolean;
  /** The event to change or read; none to add one. */
  event: TeamEvent | null;
  /** A new event's first day. */
  defaultDate: string;
  /** Called with whether something was saved or removed, and whether it was removed. */
  onClose: (changed: boolean, removed?: boolean) => void;
}) {
  const id = useId();
  const readOnly = event !== null && !event.editable;
  const [title, setTitle] = useState(event?.title ?? "");
  const [startDate, setStart] = useState(event?.startDate ?? defaultDate);
  const [endDate, setEnd] = useState(event?.endDate ?? defaultDate);
  const [note, setNote] = useState(event?.note ?? "");
  const [portion, setPortion] = useState<Portion>(event?.portion ?? "full");
  const [nobodyWorks, setNobodyWorks] = useState(event?.nobodyWorks ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = `group=${encodeURIComponent(group)}`;

  const run = async (work: () => Promise<unknown>, removed = false) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      // Everyone's days changed (#601): Today, Health and the rest read them again.
      if (nobodyWorks || event?.nobodyWorks) settingsChanged();
      onClose(true, removed);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const body = {
        title,
        startDate,
        endDate,
        note: note.trim() || null,
        portion,
        ...(lead && { nobodyWorks }),
      };
      TeamEventSchema.parse(
        event
          ? await send("PUT", `/api/v1/calendar/events/${event.id}?${q}`, body)
          : await send("POST", `/api/v1/calendar/events?${q}`, body),
      );
    });
  const remove = () => {
    // Removing is for everyone and can't be undone: ask first, as Retro does.
    if (!event || !window.confirm(`Remove "${event.title}" from the team's calendar?`)) return;
    return run(() => send("DELETE", `/api/v1/calendar/events/${event.id}?${q}`), true);
  };
  /** The last day an event starting `d` may have. */
  const lastAllowed = (d: string) => {
    const t = Date.parse(`${d}T00:00:00Z`);
    return Number.isNaN(t)
      ? undefined
      : new Date(t + (MAX_TEAM_EVENT_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      {/* Read-only has its own Close button, so no second one in the corner. */}
      <DialogContent
        showCloseButton={!busy && !readOnly}
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        {readOnly && event ? (
          <>
            <DialogHeader>
              <DialogTitle>{event.title}</DialogTitle>
              <DialogDescription>
                {eventDates(event.startDate, event.endDate)}
                {event.portion !== "full" && `, ${PORTIONS[event.portion].toLowerCase()}`} · added
                by {event.createdBy.name}
              </DialogDescription>
            </DialogHeader>
            {event.note && <p className="whitespace-pre-line">{event.note}</p>}
            {event.nobodyWorks && (
              <p>Nobody works during it: it counts as time off for everyone.</p>
            )}
            <p className="text-sm text-muted-foreground">
              {event.nobodyWorks
                ? "A Maintainer or Owner can change it."
                : "Its author or a Maintainer or Owner can change it."}
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => onClose(false)}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <DialogHeader>
              <DialogTitle>{event ? "Change event" : "Add a team event"}</DialogTitle>
              <DialogDescription>
                A release, a demo, an offsite: on the team's Calendar and in its feeds. The note
                stays in OpenRituals.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-title`}>Title</Label>
              <Input
                id={`${id}-title`}
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-start`}>First day</Label>
                <Input
                  id={`${id}-start`}
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => {
                    const start = e.target.value;
                    setStart(start);
                    // Keep the last day on or after the first, and within the longest event.
                    const latest = lastAllowed(start);
                    if (start > endDate) setEnd(start);
                    else if (latest && endDate > latest) setEnd(latest);
                  }}
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${id}-end`}>Last day</Label>
                <Input
                  id={`${id}-end`}
                  type="date"
                  required
                  min={startDate}
                  max={lastAllowed(startDate)}
                  aria-describedby={`${id}-end-hint`}
                  value={endDate}
                  onChange={(e) => setEnd(e.target.value)}
                />
                <span id={`${id}-end-hint`} className="text-xs text-muted-foreground">
                  The same day for a one-day event; up to {MAX_TEAM_EVENT_DAYS} days.
                </span>
              </div>
            </div>
            <fieldset className="flex flex-col gap-1">
              <legend id={`${id}-when`} className="text-sm font-medium">
                {startDate === endDate ? "When" : "When, each day"}
              </legend>
              <RadioGroup
                aria-labelledby={`${id}-when`}
                value={portion}
                onValueChange={(v) => setPortion(v as Portion)}
                className="flex flex-wrap gap-x-6 gap-y-0"
              >
                {(["full", "am", "pm"] as const).map((x) => (
                  <Label
                    key={x}
                    htmlFor={`${id}-${x}`}
                    className="flex min-h-11 cursor-pointer items-center gap-2 font-normal"
                  >
                    <RadioGroupItem id={`${id}-${x}`} value={x} />
                    {PORTIONS[x]}
                  </Label>
                ))}
              </RadioGroup>
            </fieldset>
            {lead && (
              <div className="flex flex-col">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={`${id}-off`}
                    checked={nobodyWorks}
                    aria-describedby={`${id}-off-hint`}
                    onCheckedChange={(v) => setNobodyWorks(v === true)}
                  />
                  <Label htmlFor={`${id}-off`} className="min-h-11 flex-1 font-normal">
                    Nobody works during this
                  </Label>
                </div>
                <span id={`${id}-off-hint`} className="pl-6 text-xs text-muted-foreground">
                  It comes off everyone's available days in this team, like a public holiday.
                </span>
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${id}-note`}>Note (optional)</Label>
              <Textarea
                id={`${id}-note`}
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-warn-ink">
                {error}
              </p>
            )}
            <DialogFooter className="gap-2">
              {event && (
                <Button
                  type="button"
                  variant="outline"
                  className="sm:mr-auto"
                  disabled={busy}
                  onClick={() => void remove()}
                >
                  Remove event
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onClose(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Saving…" : event ? "Save" : "Add event"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
