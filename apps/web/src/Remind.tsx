import {
  type Reminder,
  type ReminderItem,
  ReminderSchema,
  RemindersSchema,
  reminderFor,
  reminderPresets,
} from "@openrituals/shared";
import { BellPlus, BellRing } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { fetchParsed, send } from "./api.js";

const CHANGED = "openrituals:reminders";

/** Your reminders (#518), read once for the page and again whenever one is set or cancelled. */
let kept: Promise<Reminder[]> | null = null;

/** Reads them, once for everyone asking; a failure rejects, and the next ask tries again. */
function load(): Promise<Reminder[]> {
  kept ??= fetchParsed("/api/v1/reminders", (v) => RemindersSchema.parse(v).reminders).catch(
    (err: unknown) => {
      kept = null;
      throw err;
    },
  );
  return kept;
}

/** Reads your reminders again, everywhere on the page. */
export function remindersChanged() {
  kept = null;
  window.dispatchEvent(new Event(CHANGED));
}

/** Forgets the reminders read, at sign-out (#519 review): never shown to the next person. */
export function forgetReminders() {
  kept = null;
}

/**
 * Your upcoming reminders, kept fresh across the page: read again when the tab comes back, and
 * one that has come due drops off at once (#519 review), as the worker sends it.
 */
export function useReminders(): Reminder[] | null {
  const [list, setList] = useState<Reminder[] | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    // Only the latest read counts (#519 review); a failed one keeps what was shown, and the
    // next (the tab coming back, a change) tries again.
    let seq = 0;
    const read = () => {
      const n = ++seq;
      load()
        .then((v) => live && n === seq && setList(v))
        .catch(() => undefined);
    };
    const back = () => {
      if (document.visibilityState !== "visible") return;
      kept = null;
      read();
    };
    read();
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    window.addEventListener(CHANGED, read);
    document.addEventListener("visibilitychange", back);
    return () => {
      live = false;
      clearInterval(tick);
      window.removeEventListener(CHANGED, read);
      document.removeEventListener("visibilitychange", back);
    };
  }, []);
  return list && list.filter((r) => Date.parse(r.dueAt) > now);
}

/** When a reminder comes: "today 15:00", "tomorrow 09:00", "Mon 1 Dec, 09:00". */
export function reminderWhen(at: string | Date, now = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(d) - day(now)) / 86_400_000);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  // Up to a year ahead (#519 review): another year says so.
  const date = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `${date}${d.getFullYear() !== now.getFullYear() ? ` ${d.getFullYear()}` : ""}, ${time}`;
}

/** A datetime-local value for a moment, in local time. */
const localValue = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/**
 * Remind me (#518) on an update, a reply or a message: a bell that offers times, or once set,
 * says when, with Cancel. Only you see your reminders.
 */
export function RemindMe({
  group,
  item,
  what,
  text,
}: {
  group: string;
  /** As a line in a menu, with these words beside the icon. */
  text?: string;
  item: ReminderItem;
  /** What it's about, for screen readers: "Sam's update", "Alex's message". */
  what: string;
}) {
  const reminders = useReminders();
  const mine = reminders?.find((r) => reminderFor(r, group, item)) ?? null;
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const set = async (at: Date) => {
    setBusy(true);
    setError(null);
    try {
      ReminderSchema.parse(
        await send("POST", `/api/v1/reminders?group=${encodeURIComponent(group)}`, {
          item,
          dueAt: at.toISOString(),
        }),
      );
      remindersChanged();
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (r: Reminder) => {
    setBusy(true);
    setError(null);
    try {
      await send("DELETE", `/api/v1/reminders/${r.id}`);
      remindersChanged();
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
      // Sent meanwhile, say: show what's there now.
      remindersChanged();
    } finally {
      setBusy(false);
    }
  };
  // In a menu it keeps its line while they're read (#615 review): nothing moves under a click.
  if (reminders === null)
    return text ? (
      <Button
        type="button"
        variant="ghost"
        className="min-h-11 w-full justify-start gap-2.5 px-3 font-normal"
        disabled
      >
        <BellPlus aria-hidden="true" />
        {text}
      </Button>
    ) : null;
  const label = mine
    ? `Reminder about ${what}: ${reminderWhen(mine.dueAt)}`
    : `Remind me about ${what}`;
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setError(null);
          setCustom(localValue(new Date(Date.now() + 24 * 3_600_000)));
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "h-auto min-h-11 rounded-full px-2.5",
            mine ? "text-primary" : "min-w-11 text-muted-foreground",
            text && "w-full justify-start gap-2.5 rounded-md px-3 font-normal",
          )}
          aria-label={label}
          title={label}
        >
          {mine ? <BellRing aria-hidden="true" /> : <BellPlus aria-hidden="true" />}
          {text && <span className="text-foreground">{mine ? "Reminder" : text}</span>}
          {mine && <span className="text-xs font-semibold">{reminderWhen(mine.dueAt)}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-80 flex-col gap-2" aria-labelledby={`${id}-h`}>
        <p id={`${id}-h`} className="font-semibold">
          {mine ? `Reminder ${reminderWhen(mine.dueAt)}` : "Remind me"}
        </p>
        {mine ? (
          <Button
            variant="outline"
            className="min-h-11"
            disabled={busy}
            onClick={() => void cancel(mine)}
          >
            Cancel the reminder
          </Button>
        ) : (
          <>
            <ul className="flex flex-col">
              {reminderPresets(new Date()).map((p) => (
                <li key={p.label}>
                  <Button
                    variant="ghost"
                    className="min-h-11 w-full justify-between gap-3"
                    disabled={busy}
                    onClick={() => void set(p.at)}
                  >
                    {p.label}
                    <span className="text-xs text-muted-foreground">{reminderWhen(p.at)}</span>
                  </Button>
                </li>
              ))}
            </ul>
            <form
              className="flex flex-col gap-1 border-t border-border pt-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (custom) void set(new Date(custom));
              }}
            >
              <label htmlFor={`${id}-at`} className="text-sm">
                Another time
              </label>
              <div className="flex gap-2">
                <input
                  id={`${id}-at`}
                  type="datetime-local"
                  className="min-h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-2"
                  value={custom}
                  min={localValue(new Date())}
                  onChange={(e) => setCustom(e.target.value)}
                />
                <Button type="submit" className="min-h-11" disabled={busy || !custom}>
                  Set
                </Button>
              </div>
            </form>
          </>
        )}
        <p className="text-xs text-muted-foreground">Only you see your reminders.</p>
        {error && (
          <p role="alert" className="text-sm text-warn-ink">
            {error}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
