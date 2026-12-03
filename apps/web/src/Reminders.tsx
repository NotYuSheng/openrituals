import { type PushStatus, PushStatusSchema } from "@openrituals/shared";
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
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
    if (s?.subscribed) setTime(s.subscribed.standupTime);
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

  const turnOn = async () => {
    setBusy(true);
    setMessage("");
    try {
      if ((await Notification.requestPermission()) !== "granted") {
        throw new Error("Notifications are blocked for this site; allow them in your browser");
      }
      const reg = await navigator.serviceWorker.ready;
      const key = keyBytes(status.publicKey ?? "");
      let sub = await reg.pushManager.getSubscription();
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
            standupTime: time,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
        ),
      );
      setEndpoint(json.endpoint);
      setMessage(`You'll be reminded at ${time} on days you work, if you haven't posted.`);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    if (!endpoint) return;
    setBusy(true);
    try {
      // The browser's subscription stays: other teams may use it.
      setStatus(
        PushStatusSchema.parse(
          await send("DELETE", `/api/v1/push/subscriptions?${q}`, { endpoint }),
        ),
      );
      setMessage("Reminders off for this team.");
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const on = Boolean(status.subscribed);
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
    >
      <h3 id={`${id}-h`} className="text-base font-bold">
        Reminders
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
        <Button disabled={busy} onClick={turnOn}>
          {on ? "Change reminder" : "Turn on reminders"}
        </Button>
        {on && (
          <Button variant="outline" disabled={busy} onClick={turnOff}>
            Turn off
          </Button>
        )}
      </div>
      <p className="text-sm text-muted-foreground" aria-live="polite">
        {message ||
          (on ? `On, at ${status.subscribed?.standupTime} (${status.subscribed?.timeZone}).` : "")}
      </p>
    </section>
  );
}
