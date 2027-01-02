import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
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

/**
 * The browser's offer to install, made once as the app opens: kept from then (#621), so it's still
 * there whenever Settings is opened.
 */
let offer: InstallPrompt | null = null;
const offerListeners = new Set<() => void>();
const setOffer = (o: InstallPrompt | null) => {
  offer = o;
  for (const l of offerListeners) l();
};
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    setOffer(e as InstallPrompt);
  });
  window.addEventListener("appinstalled", () => setOffer(null));
}
/** The offer kept, if there is one. */
export const installOffer = () => offer;
const onOffer = (l: () => void) => {
  offerListeners.add(l);
  return () => {
    offerListeners.delete(l);
  };
};

/** "Install the app": the browser's prompt where there is one, instructions on iOS. */
export function InstallApp() {
  const prompt = useSyncExternalStore(onOffer, installOffer, installOffer);
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true;
  if (standalone) return null;
  if (prompt) {
    return (
      <Button
        type="button"
        variant="outline"
        className="min-h-11 self-start"
        // Each offer works once: gone as it's used, whatever comes of it (#622 review).
        onClick={() => {
          setOffer(null);
          prompt.prompt().catch(() => undefined);
        }}
      >
        Install the app
      </Button>
    );
  }
  if (isIosBrowser(navigator.userAgent, standalone)) {
    return (
      <p className="text-sm text-muted-foreground">
        To install the app: Share, then Add to Home Screen.
      </p>
    );
  }
  return null;
}
