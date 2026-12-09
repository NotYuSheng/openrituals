import { type PushStatus, PushStatusSchema } from "@openrituals/shared";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchParsed, send } from "./api.js";
import { isIosBrowser } from "./Install.js";
import { SettingsLink } from "./SettingsFields.js";

/** A VAPID public key (base64url) as the bytes pushManager.subscribe wants. */
export function keyBytes(base64url: string): Uint8Array {
  const padded = base64url
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const raw = atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Same bytes: a subscription made with another server key can't be used with this one. */
export function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

const supported = () =>
  typeof navigator !== "undefined" && "serviceWorker" in navigator && "PushManager" in window;

const PUSH_CHANGED = "openrituals:push-changed";

/** Push for this browser and team (#29, #173): its status, and saving what it gets. */
export function usePush(group: string) {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [time, setTime] = useState("09:30");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const q = `group=${encodeURIComponent(group)}`;

  const load = useCallback(async () => {
    if (!supported()) return;
    // A locked-down browser can refuse the lookup (#497 review): taken as no subscription.
    const sub = await navigator.serviceWorker
      .getRegistration()
      .then((reg) => reg?.pushManager.getSubscription())
      .catch(() => undefined);
    setEndpoint(sub?.endpoint ?? null);
    const s = await fetchParsed(
      `/api/v1/push?${q}${sub ? `&endpoint=${encodeURIComponent(sub.endpoint)}` : ""}`,
      (v) => PushStatusSchema.parse(v),
    ).catch(() => null);
    setStatus(s);
    if (s?.subscribed?.standupTime) setTime(s.subscribed.standupTime);
  }, [q]);
  useEffect(() => {
    void load();
  }, [load]);
  // Today's banner and Settings each use this (#497 review): a save by one is read by the
  // other, so neither writes back what it showed before.
  useEffect(() => {
    const changed = (e: Event) => {
      if ((e as CustomEvent<string>).detail === group) void load();
    };
    window.addEventListener(PUSH_CHANGED, changed);
    return () => window.removeEventListener(PUSH_CHANGED, changed);
  }, [group, load]);

  /**
   * Saves what this browser gets for the team: the reminder (a time, or none) and pushed
   * notifications (#173). Neither: unsubscribes.
   */
  const save = async (
    standupTime: string | null,
    activity: boolean,
    done: string,
    /** Switching something off: no permission or new subscription is needed. */
    turningOff = false,
  ): Promise<boolean> => {
    setBusy(true);
    setMessage("");
    try {
      if (!standupTime && !activity) {
        // Turned off on purpose: Today doesn't offer it again here (#497 review).
        hideOffer(group);
        if (endpoint) {
          setStatus(
            PushStatusSchema.parse(
              await send("DELETE", `/api/v1/push/subscriptions?${q}`, { endpoint }),
            ),
          );
        }
        setMessage(done);
        return true;
      }
      const reg = await navigator.serviceWorker.ready;
      const key = keyBytes(status?.publicKey ?? "");
      let sub = await reg.pushManager.getSubscription();
      // Turning one off with the other still on: the browser's subscription as it is, even if
      // notifications have since been blocked (so this can still be changed).
      if (turningOff && sub) {
        const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
        setStatus(
          PushStatusSchema.parse(
            await send("POST", `/api/v1/push/subscriptions?${q}`, {
              subscription: { endpoint: json.endpoint, keys: json.keys },
              standupTime,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              activity,
            }),
          ),
        );
        setMessage(done);
        return true;
      }
      if ((await Notification.requestPermission()) !== "granted") {
        throw new Error("Notifications are blocked for this site; allow them in your browser");
      }
      // The server's key changed (new VAPID keys): the old subscription can't be used.
      if (sub && !sameKey(sub.options.applicationServerKey, key)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key as BufferSource,
      });
      const json = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      setStatus(
        PushStatusSchema.parse(
          await send("POST", `/api/v1/push/subscriptions?${q}`, {
            subscription: { endpoint: json.endpoint, keys: json.keys },
            standupTime,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            activity,
          }),
        ),
      );
      setEndpoint(json.endpoint);
      setMessage(done);
      return true;
    } catch (err) {
      setMessage((err as Error).message);
      return false;
    } finally {
      setBusy(false);
      window.dispatchEvent(new CustomEvent(PUSH_CHANGED, { detail: group }));
    }
  };

  return { status, setStatus, endpoint, time, setTime, message, busy, save };
}

/** Whether push can work in this browser: none on an iPhone or iPad until installed. */
export function pushPossible(): boolean {
  if (!supported()) return false;
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true;
  return !isIosBrowser(navigator.userAgent, standalone);
}

/** Settings → Your standups (#29): "remind me to post my standup", per browser and team. */
export function ReminderSetting({ group }: { group: string }) {
  const id = useId();
  const { status, time, setTime, message, busy, save } = usePush(group);
  if (!status?.available) return null;
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true;
  if (isIosBrowser(navigator.userAgent, standalone)) {
    return (
      <p className="text-sm text-muted-foreground">
        To get standup reminders on an iPhone or iPad, install the app first (Share, then Add to
        Home Screen).
      </p>
    );
  }
  if (!supported()) return null;

  const reminderOn = Boolean(status.subscribed?.standupTime);
  const activityOn = Boolean(status.subscribed?.activity);
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <h3 id={`${id}-h`} className="text-base font-bold">
        Reminders and notifications
      </h3>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-time`}>Remind me to post my standup at</Label>
          <Input
            id={`${id}-time`}
            type="time"
            className="w-36 bg-card"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </div>
        <Button
          // A time is needed to be reminded at.
          disabled={busy || !time}
          onClick={() =>
            void save(
              time,
              activityOn,
              `You'll be reminded at ${time} on days you work, if you haven't posted.`,
            )
          }
        >
          {reminderOn ? "Change reminder" : "Turn on reminders"}
        </Button>
        {reminderOn && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void save(null, activityOn, "Reminders off for this team.", true)}
          >
            Turn off
          </Button>
        )}
      </div>
      {/* Notifications pushed here too (#173): replies, mentions, reactions, late standups. */}
      <div className="flex min-h-11 items-center gap-2">
        <Checkbox
          id={`${id}-activity`}
          checked={activityOn}
          disabled={busy}
          onCheckedChange={(v) =>
            void save(
              reminderOn ? (status.subscribed?.standupTime ?? null) : null,
              v === true,
              v === true
                ? "Your notifications will come to this browser too."
                : "Notifications won't come to this browser.",
              v !== true,
            )
          }
        />
        <Label htmlFor={`${id}-activity`} className="leading-snug font-normal">
          Also send my notifications to this browser: replies, mentions, reactions and late standups
        </Label>
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {message ||
          (reminderOn
            ? `Reminder on, at ${status.subscribed?.standupTime} (${status.subscribed?.timeZone}).`
            : "")}
      </p>
    </section>
  );
}

/** "HH:MM" less some minutes; null before midnight (the day before isn't that day's). */
function minus(time: string, minutes: number): string | null {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const t = h * 60 + m - minutes;
  if (t < 0) return null;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** A time zone's offset from UTC on a day, in minutes. */
function offsetOf(timeZone: string, now = new Date()): number | null {
  try {
    const at = new Date(now.toLocaleString("en-US", { timeZone }));
    const utc = new Date(now.toLocaleString("en-US", { timeZone: "UTC" }));
    return Math.round((at.getTime() - utc.getTime()) / 60000);
  } catch {
    return null;
  }
}

/**
 * Whether two zone names keep the same clock all year (#497 review): their offsets match in
 * January and July, so Asia/Calcutta is Asia/Kolkata, but London isn't Abidjan.
 */
function sameZone(a: string, b: string): boolean {
  const year = new Date().getUTCFullYear();
  return [0, 6].every((month) => {
    const day = new Date(Date.UTC(year, month, 1, 12));
    const x = offsetOf(a, day);
    return x !== null && x === offsetOf(b, day);
  });
}

/**
 * The reminder's time when turned on from Today (#497): the team's usual standup time, else
 * half an hour before its posting deadline (whichever is earlier when both are set, so it's
 * never after the deadline), else 09:30. The team's times are in its time zone: used only
 * when that's this browser's too (or the team has none).
 */
export function suggestedReminder(
  team: { time: string | null; postBy: string | null; timeZone: string | null },
  here = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  if (team.timeZone && team.timeZone !== here && !sameZone(team.timeZone, here)) return "09:30";
  const before = team.postBy ? minus(team.postBy, 30) : null;
  const options = [team.time, before].filter((t): t is string => Boolean(t));
  if (options.length) return options.sort()[0] as string;
  return "09:30";
}

const HIDDEN_PREFIX = "openrituals:reminder-offer:";
const hiddenKey = (group: string) => `${HIDDEN_PREFIX}${group}`;

/** Today won't offer reminders for the team on this browser (#497). */
function hideOffer(group: string) {
  try {
    localStorage.setItem(hiddenKey(group), "1");
  } catch {
    // Private mode: hidden for this visit only.
  }
}

/** On sign-out (#497 review): the next person on this browser is offered them again. */
export function forgetReminderOffers() {
  try {
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(HIDDEN_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
    // Nothing kept.
  }
}

/**
 * Today (#497): offers the standup reminder and notifications in this browser, in one click
 * (a browser asks its permission only after one), until turned on or dismissed here.
 */
export function ReminderOffer({ group, time }: { group: string; time: string }) {
  const id = useId();
  const { status, message, busy, save } = usePush(group);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(hiddenKey(group)) === "1";
    } catch {
      return false;
    }
  });
  // What just happened, said once in place of the offer.
  const [after, setAfter] = useState<"on" | "dismissed" | null>(null);
  const blocked = typeof Notification !== "undefined" && Notification.permission === "denied";
  const later = (
    <>
      You can turn them on any time in{" "}
      <SettingsLink group={group} section="you">
        Settings → Your standups
      </SettingsLink>
      .
    </>
  );
  const dismiss = () => {
    hideOffer(group);
    setHidden(true);
    setAfter("dismissed");
  };
  if (after) {
    return (
      <p role="status" className="rounded-xl border border-border bg-card px-4 py-3 text-sm">
        {after === "on" ? message : <>Reminder offer hidden on this browser. {later}</>}
      </p>
    );
  }
  if (hidden || !status?.available || status.subscribed || !pushPossible()) return null;
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-card p-4"
    >
      <h3 id={`${id}-h`} className="text-base font-bold">
        Get a reminder to post your standup
      </h3>
      {blocked ? (
        <p className="text-sm text-ink-2">
          Notifications are blocked for this site, so reminders can't reach this browser. To get
          them, allow notifications for this site in your browser's settings. {later}
        </p>
      ) : (
        <p className="text-sm text-ink-2">
          A notification in this browser at {time} on days you work, if you haven't posted yet.
          Replies, mentions and late standups come here too. You can change the time in Settings →
          Your standups.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!blocked && (
          <Button
            className="min-h-11"
            disabled={busy}
            onClick={async () => {
              const ok = await save(
                time,
                true,
                `Reminders on: at ${time} on days you work, if you haven't posted, and your notifications come here too.`,
              );
              if (ok) setAfter("on");
            }}
          >
            Turn on
          </Button>
        )}
        <Button variant="outline" className="min-h-11" disabled={busy} onClick={dismiss}>
          Dismiss
        </Button>
      </div>
      {message && (
        <p role="alert" className="text-sm text-warn-ink">
          {message}
        </p>
      )}
    </section>
  );
}
