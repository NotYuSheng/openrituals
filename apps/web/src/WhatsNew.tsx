import { type WhatsNew as WhatsNewList, WhatsNewSchema } from "@openrituals/shared";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchParsed, send } from "./api.js";

/** Opens the full What's new list from anywhere (#511): the avatar menu, Notifications. */
export const OPEN_WHATS_NEW = "openrituals:whats-new";
/** Fired when the list changes, so every view of it keeps up. */
const CHANGED = "openrituals:whats-new-changed";

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** What's new, and marking it seen up to the newest (#511). */
export function useWhatsNew() {
  const [list, setList] = useState<WhatsNewList | null>(null);
  const load = useCallback(() => {
    fetchParsed(`/api/v1/whats-new?today=${localToday()}`, (v) => WhatsNewSchema.parse(v))
      .then(setList)
      .catch(() => setList(null));
  }, []);
  useEffect(() => {
    load();
    window.addEventListener(CHANGED, load);
    return () => window.removeEventListener(CHANGED, load);
  }, [load]);
  const markSeen = useCallback(async () => {
    const top = list?.entries[0];
    if (!top) return;
    setList(WhatsNewSchema.parse(await send("POST", "/api/v1/whats-new/seen", { upTo: top.id })));
    window.dispatchEvent(new Event(CHANGED));
  }, [list]);
  return { list, markSeen };
}

const dateText = (d: string) =>
  new Date(`${d}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

/** Entries as a list, the unseen ones marked. */
export function WhatsNewEntries({ entries }: { entries: WhatsNewList["entries"] }) {
  return (
    <ul className="flex flex-col gap-3">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="font-semibold">{e.title}</span>
            {!e.seen && (
              <span className="rounded bg-primary px-1.5 text-xs font-semibold text-primary-foreground">
                New
              </span>
            )}
          </span>
          <span className="text-xs text-muted-foreground">
            {dateText(e.date)} · {e.area}
          </span>
          <span className="text-sm leading-relaxed">{e.text}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The What's new panel (#511): opens by itself once per visit when there's something unseen,
 * showing just that; opened from a link, it shows everything. Got it marks all seen, on every
 * device.
 */
export function WhatsNewPanel() {
  const { list, markSeen } = useWhatsNew();
  const [open, setOpen] = useState<"unseen" | "all" | null>(null);
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    if (!offered && list && list.unseen > 0) {
      setOffered(true);
      setOpen("unseen");
    }
  }, [list, offered]);
  useEffect(() => {
    const show = () => setOpen("all");
    window.addEventListener(OPEN_WHATS_NEW, show);
    return () => window.removeEventListener(OPEN_WHATS_NEW, show);
  }, []);
  if (!list) return null;
  const shown = open === "unseen" ? list.entries.filter((e) => !e.seen) : list.entries;
  const close = () => {
    setOpen(null);
    if (list.unseen > 0) void markSeen().catch(() => {});
  };
  return (
    <Dialog open={open !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>What's new</DialogTitle>
          <DialogDescription>
            {open === "unseen"
              ? `${shown.length} ${shown.length === 1 ? "change" : "changes"} since you were last here.`
              : "Changes to OpenRituals, newest first."}
          </DialogDescription>
        </DialogHeader>
        <WhatsNewEntries entries={shown} />
        <DialogFooter className="gap-2">
          {open === "unseen" && list.entries.length > shown.length && (
            <Button variant="outline" className="min-h-11" onClick={() => setOpen("all")}>
              See everything
            </Button>
          )}
          <Button className="min-h-11" onClick={close}>
            Got it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
