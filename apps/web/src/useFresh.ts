import { useEffect, useRef } from "react";
import { serverNow } from "./api.js";

/** The server asks GitLab again at most this often for someone; sooner, it gives its copy. */
const GAP_MS = 10_500;

/** How long to wait before GitLab would really be asked again: 0 when it can be now. */
export const freshIn = (last: number | undefined, now: number): number =>
  last === undefined ? 0 : Math.max(0, last + GAP_MS - now);

/**
 * Whether an answer is a copy from before it was asked for, and so may miss a change just made;
 * then, how long until asking gets a new one. 0: it's new, or the server couldn't get a newer
 * one (asking again at once wouldn't help). Times are the server's; they're to the second.
 */
export const askAgainIn = (syncedAt: number, asked: number, now: number): number =>
  syncedAt >= asked - 1_500 ? 0 : freshIn(syncedAt, now);

/**
 * Keeps a page as GitLab has it (#582): runs `read` once what's kept is showing, and again on
 * coming back to the page or the tab, as people go to GitLab to change things and come back.
 * `view` names what's shown, or is null while there's nothing to keep up (still loading, or the
 * page is hidden). `read` is quiet: it changes nothing when it fails, and gives when the answer
 * it showed was read from GitLab (null for none). Any page may have read it just before, so a
 * copy from before it was asked for is read once more when the server's gap has passed.
 */
export function useFresh(view: string | null, read: () => Promise<string | null>) {
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (view === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    let reading = false;
    let again = false;
    const run = async () => {
      clearTimeout(timer);
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      const asked = serverNow();
      const at = await latest.current().catch(() => null);
      reading = false;
      if (!live) return;
      const wait = at === null ? 0 : askAgainIn(Date.parse(at), asked, serverNow());
      // Back again while it was read: this answer may be from before, so once more, in time.
      const more = again && at !== null ? freshIn(Date.parse(at), serverNow()) : 0;
      again = false;
      const next = Math.max(wait, more);
      if (next) timer = setTimeout(run, next);
    };
    const seen = () => {
      if (document.visibilityState === "visible") void run();
    };
    void run();
    document.addEventListener("visibilitychange", seen);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [view]);
}
