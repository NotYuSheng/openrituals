import { useCallback, useEffect, useState } from "react";

/** Pages that exist so far; the rest of the tab bar is "soon". */
export type Page = "today" | "sprint" | "health" | "rituals" | "team";

export const PAGE_PATH: Record<Page, string> = {
  today: "/today",
  sprint: "/",
  health: "/health",
  rituals: "/rituals",
  team: "/team",
};

export function pageOf(pathname: string): Page {
  const path = pathname.replace(/\/+$/, "");
  const found = (Object.keys(PAGE_PATH) as Page[]).find(
    (p) => p !== "sprint" && PAGE_PATH[p] === path,
  );
  return found ?? "sprint";
}

/** The group in ?group=, or the instance default. */
export function readGroup(search: string, fallback: string | null): string {
  return new URLSearchParams(search).get("group")?.trim() || fallback || "";
}

/** A link to a page that keeps only the chosen group; page-specific params stay behind. */
export function pageHref(page: Page, group: string): string {
  return group ? `${PAGE_PATH[page]}?${new URLSearchParams({ group })}` : PAGE_PATH[page];
}

/** Replaces ?group= in the current URL, keeping the page's other params. */
export function setGroupInUrl(group: string) {
  const q = new URLSearchParams(window.location.search);
  if (group) q.set("group", group);
  else q.delete("group");
  const search = q.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
  );
}

/** The current page, following back/forward; `go` navigates without a reload. */
export function usePage(): [Page, (page: Page, group: string) => void] {
  const [page, setPage] = useState<Page>(() => pageOf(window.location.pathname));
  useEffect(() => {
    const onPop = () => setPage(pageOf(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((next: Page, group: string) => {
    window.history.pushState(null, "", pageHref(next, group));
    setPage(next);
    window.scrollTo(0, 0);
  }, []);
  return [page, go];
}
