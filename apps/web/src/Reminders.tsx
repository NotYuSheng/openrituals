import { type PushStatus, PushStatusSchema } from "@openrituals/shared";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchParsed, send } from "./api.js";
import { isIosBrowser } from "./Install.js";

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

/** Today (#29): "remind me to post my standup", per browser and team, opt-in. */
export function ReminderSetting({ group }: { group: string }) {
  const id = useId();
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [time, setTime] = useState("09:30");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const q = `group=${encodeURIComponent(group)}`;

  const load = useCallback(async () => {
    if (!supported()) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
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
  ) => {
    setBusy(true);
    setMessage("");
    try {
      if (!standupTime && !activity) {
        if (endpoint) {
          setStatus(
            PushStatusSchema.parse(
              await send("DELETE", `/api/v1/push/subscriptions?${q}`, { endpoint }),
            ),
          );
        }
        setMessage(done);
        return;
      }
      const reg = await navigator.serviceWorker.ready;
      const key = keyBytes(status.publicKey ?? "");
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
        return;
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
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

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
