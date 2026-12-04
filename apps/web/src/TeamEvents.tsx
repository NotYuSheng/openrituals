import { MAX_TEAM_EVENT_DAYS, type TeamEvent, TeamEventSchema } from "@openrituals/shared";
import { useId, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { send } from "./api.js";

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
  onClose,
}: {
  group: string;
  /** The event to change or read; none to add one. */
  event: TeamEvent | null;
  /** A new event's first day. */
  defaultDate: string;
  /** Called with true when something was saved or removed. */
  onClose: (changed: boolean) => void;
}) {
  const id = useId();
  const readOnly = event !== null && !event.editable;
  const [title, setTitle] = useState(event?.title ?? "");
  const [startDate, setStart] = useState(event?.startDate ?? defaultDate);
  const [endDate, setEnd] = useState(event?.endDate ?? defaultDate);
  const [note, setNote] = useState(event?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const q = `group=${encodeURIComponent(group)}`;

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onClose(true);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      const body = { title, startDate, endDate, note: note.trim() || null };
      TeamEventSchema.parse(
        event
          ? await send("PUT", `/api/v1/calendar/events/${event.id}?${q}`, body)
          : await send("POST", `/api/v1/calendar/events?${q}`, body),
      );
    });
  const remove = () =>
    event && run(() => send("DELETE", `/api/v1/calendar/events/${event.id}?${q}`));

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose(false)}>
      {/* Read-only has its own Close button, so no second one in the corner. */}
      <DialogContent showCloseButton={!busy && !readOnly} className="sm:max-w-lg">
        {readOnly && event ? (
          <>
            <DialogHeader>
              <DialogTitle>{event.title}</DialogTitle>
              <DialogDescription>
                {eventDates(event.startDate, event.endDate)} · added by {event.createdBy.name}
              </DialogDescription>
            </DialogHeader>
            {event.note && <p className="whitespace-pre-line">{event.note}</p>}
            <p className="text-sm text-muted-foreground">
              Its author or a Maintainer or Owner can change it.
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
                    setStart(e.target.value);
                    if (e.target.value > endDate) setEnd(e.target.value);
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
                  aria-describedby={`${id}-end-hint`}
                  value={endDate}
                  onChange={(e) => setEnd(e.target.value)}
                />
                <span id={`${id}-end-hint`} className="text-xs text-muted-foreground">
                  The same day for a one-day event; up to {MAX_TEAM_EVENT_DAYS} days.
                </span>
              </div>
            </div>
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
