import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** Within this many pixels of the end counts as at the end. */
const NEAR = 24;

/**
 * Keeps a scrolling list of messages where its reader is (#538): at the newest when they're at the
 * end, else on the message they're reading, whatever is loaded above it, arrives below it or
 * changes height. Messages are found by their `msg-` id.
 */
export function useMessageScroll(
  box: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  /** Changes whenever the messages do. */
  messages: unknown,
) {
  const stick = useRef(true);
  const place = useRef<{ id: string; top: number; scroll: number } | null>(null);
  const [atEnd, setAtEnd] = useState(true);

  const remember = useCallback(() => {
    const el = box.current;
    // Nothing to measure while its page is hidden.
    if (!el?.clientHeight) return;
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll<HTMLElement>("[id^='msg-']")].find(
      // A folded answer has no place.
      (m) => m.getClientRects().length > 0 && m.getBoundingClientRect().bottom > top,
    );
    place.current = first
      ? { id: first.id, top: first.getBoundingClientRect().top - top, scroll: el.scrollTop }
      : null;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
    setAtEnd(stick.current);
  }, [box]);

  const settle = useCallback(() => {
    const el = box.current;
    if (!el?.clientHeight) return;
    // Someone answering or editing in the list keeps their box where it is, even at the end.
    const busy = document.activeElement !== el && el.contains(document.activeElement);
    const was = place.current;
    if (stick.current && !busy) el.scrollTop = el.scrollHeight;
    // Scrolled since (not by this): that's the new place, not one to go back from.
    else if (was && was.scroll === el.scrollTop) {
      const m = document.getElementById(was.id);
      if (m && el.contains(m)) {
        el.scrollTop += m.getBoundingClientRect().top - el.getBoundingClientRect().top - was.top;
      }
    }
    remember();
  }, [box, remember]);

  useLayoutEffect(settle, [settle, messages]);

  // Pictures loading, a thread opening, the page being shown again.
  useEffect(() => {
    if (!list.current || !box.current) return;
    const seen = new ResizeObserver(settle);
    seen.observe(list.current);
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [box, list, settle]);

  return {
    atEnd,
    onScroll: remember,
    /** To the end, and kept there as messages arrive. */
    toEnd: useCallback(() => {
      stick.current = true;
      if (box.current) box.current.scrollTop = box.current.scrollHeight;
      remember();
    }, [box, remember]),
    /** Whatever is shown next opens at its newest message. */
    restart: useCallback(() => {
      stick.current = true;
      place.current = null;
      setAtEnd(true);
    }, []),
    /** Shows a message in the middle; false when it isn't there. */
    reveal: useCallback(
      (id: string) => {
        const m = document.getElementById(`msg-${id}`);
        if (!m) return null;
        m.scrollIntoView({ block: "center" });
        remember();
        return m;
      },
      [remember],
    ),
  };
}
