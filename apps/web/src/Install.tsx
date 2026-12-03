import { useEffect, useState } from "react";
import { onOfflineData } from "./offline.js";

/** Says when the page shows data saved for offline use, and when it was saved. */
export function OfflineBanner() {
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => onOfflineData(setSavedAt), []);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  if (online && !savedAt) return null;
  const when =
    savedAt && savedAt !== "unknown"
      ? ` from ${new Date(savedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`
      : "";
  return (
    <p role="status" className="mt-3 rounded-lg bg-amber-soft px-3 py-2.5 text-sm text-amber-ink">
      You're offline. Showing what was last loaded{when}; changes need a connection.
    </p>
  );
}

interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
}

/** iPhone or iPad Safari, not yet installed: it has no install prompt, only Share. */
export const isIosBrowser = (ua: string, standalone: boolean) =>
  /iPad|iPhone|iPod/.test(ua) && !standalone;

/** "Install the app": the browser's prompt where there is one, instructions on iOS. */
export function InstallHint() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true;
  useEffect(() => {
    const keep = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPrompt);
    };
    window.addEventListener("beforeinstallprompt", keep);
    return () => window.removeEventListener("beforeinstallprompt", keep);
  }, []);
  if (standalone) return null;
  if (prompt) {
    return (
      <>
        {" · "}
        <button
          type="button"
          className="min-h-11 text-primary underline underline-offset-2"
          onClick={async () => {
            await prompt.prompt();
            setPrompt(null);
          }}
        >
          Install the app
        </button>
      </>
    );
  }
  if (isIosBrowser(navigator.userAgent, standalone)) {
    return <> · To install: Share, then Add to Home Screen</>;
  }
  return null;
}
