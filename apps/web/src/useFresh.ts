import { useEffect, useRef } from "react";

/** The server asks GitLab again at most this often for someone; sooner, it gives its copy. */
const GAP_MS = 10_500;

/** How long to wait before GitLab would really be asked again: 0 when it can be now. */
export const freshIn = (last: number | undefined, now: number): number =>
  last === undefined ? 0 : Math.max(0, last + GAP_MS - now);

/**
 * Keeps a page as GitLab has it (#582): runs `read` once what's kept is showing, and again on
 * coming back to the page or the tab, as people go to GitLab to change things and come back.
 * `view` names what's shown, or is null while there's nothing to keep up (still loading, or the
 * page is hidden). `read` is quiet: it changes nothing when it fails, and says whether it read.
 */
export function useFresh(view: string | null, read: () => Promise<boolean>) {
  const latest = useRef(read);
  latest.current = read;
  const last = useRef(new Map<string, number>());
  useEffect(() => {
    if (view === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    let reading = false;
    let again = false;
    const run = () => {
      clearTimeout(timer);
      const wait = freshIn(last.current.get(view), Date.now());
      if (wait) {
        timer = setTimeout(run, wait);
        return;
      }
      reading = true;
      void latest.current().then((ok) => {
        reading = false;
        if (ok) last.current.set(view, Date.now());
        // Back again while it was read: the answer may be from before, so once more, in time.
        if (live && again) run();
        again = false;
      });
    };
    const seen = () => {
      if (document.visibilityState !== "visible") return;
      if (reading) again = true;
      else run();
    };
    run();
    document.addEventListener("visibilitychange", seen);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [view]);
}
