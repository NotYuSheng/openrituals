import {
  phaseName,
  phaseWhen,
  type RetroOrder,
  type RetroVoting,
  retroPhases,
} from "@openrituals/shared";
import { useCallback, useEffect, useState } from "react";

/**
 * Pages (#69): three sections (Sprint, Rituals, Team), listed in the sidebar (#88), plus
 * Today (the phone's home). Old paths and ?view= links still open the right page.
 */
export type Page =
  | "today"
  | "roadmap"
  | "health"
  | "calendar"
  | "standup"
  | "prep"
  | "refine"
  | "review"
  | "planning"
  | "retro"
  | "session"
  | "availability"
  | "settings"
  | "audit"
  | "inbox"
  | "conversation"
  | "update";

export type Section = "sprint" | "rituals" | "team";

export const PAGE_PATH: Record<Page, string> = {
  today: "/today",
  roadmap: "/",
  health: "/health",
  calendar: "/calendar",
  standup: "/rituals/standup",
  prep: "/rituals/prep",
  refine: "/rituals/refinement",
  review: "/rituals/review",
  planning: "/rituals/planning",
  retro: "/rituals/retro",
  session: "/rituals",
  // Before the session (#415); /team, its old home, still opens it.
  availability: "/rituals/availability",
  settings: "/team/settings",
  audit: "/team/audit",
  inbox: "/inbox",
  conversation: "/conversation",
  update: "/rituals/standup/update",
};

export const PAGE_NAME: Record<Page, string> = {
  today: "Today",
  roadmap: "Roadmap",
  health: "Health",
  calendar: "Calendar",
  standup: "Standup",
  prep: "Get ready",
  refine: "Refinement",
  review: "Review",
  planning: "Planning",
  retro: "Retro",
  session: "Sprint session",
  availability: "Availability",
  settings: "Settings",
  audit: "Audit log",
  inbox: "Inbox",
  conversation: "Team conversation",
  update: "Standup update",
};

export const SECTIONS: { id: Section; name: string; pages: Page[] }[] = [
  { id: "sprint", name: "Sprint", pages: ["roadmap", "health", "calendar", "conversation"] },
  {
    id: "rituals",
    name: "Rituals",
    pages: ["standup", "prep", "availability", "refine", "retro", "session", "review", "planning"],
  },
  // Availability is entered before the sprint session (#415), so it's listed with the rituals.
  { id: "team", name: "Team", pages: ["settings", "audit"] },
];

/** A session agenda part's own page (#293); a team's own parts have none. */
export const PART_PAGE = new Map<string, Page>([
  ["review", "review"],
  ["retro", "retro"],
  ["refine", "refine"],
  ["plan", "planning"],
]);

/**
 * The Rituals pages in groups (#293): every day; before the sprint session (getting ready, and
 * refinement and the retro when the team's agenda doesn't hold them); and the session, then its
 * parts in the agenda's order. Without the agenda (not loaded), the default agenda's.
 */
export function ritualGroups(
  agenda: readonly string[] | null,
  /**
   * How the team's retros go (#374, #345): written first, the retro is in both groups. The
   * team's setting, which new retros follow; one already open keeps its own order.
   */
  retro: { order: RetroOrder; voting: RetroVoting } = {
    order: "last_actions_first",
    voting: "dots",
  },
): { id: string; name: string; pages: Page[]; hints: Partial<Record<Page, string>> }[] {
  // Not loaded: the default agenda's (#357).
  const ids = agenda ?? ["review", "retro", "plan"];
  const inSession: Page[] = [];
  for (const id of ids) {
    // A Map: a team's own part named "constructor" or "toString" is just another part.
    const p = PART_PAGE.get(id);
    // Refinement in the session is the Review's (#428).
    const page = p === "refine" ? "review" : p;
    if (page && !inSession.includes(page)) inSession.push(page);
  }
  const retroInSession = inSession.includes("retro");
  const writeFirst = retro.order === "write_first";
  // The retro's steps in the session, by the names its page gives them (#378).
  const retroSteps = retroPhases(retro.order, retro.voting)
    .filter((p) => p !== "done" && phaseWhen(p, retro.order) === "session")
    .map((p) => phaseName(p, retro.voting))
    .join(", ");
  const before: Page[] = [
    "prep",
    // Entered before the session, so planning can count on it (#415).
    "availability",
    // Your tickets' recommendations, before the session (#417); the rest of it is in it.
    "review",
    // Refinement is the Review's before-the-session step (#428), not a page of its own.
    ...(["retro"] as Page[]).filter((p) => !inSession.includes(p) || (p === "retro" && writeFirst)),
  ];
  // Review and planning always belong with the session, in it or not.
  const after = (["review", "planning"] as Page[]).filter((p) => !inSession.includes(p));
  // What you do on each, where it's listed (#378).
  return [
    { id: "daily", name: "Every day", pages: ["standup"], hints: { standup: "Post your update" } },
    {
      id: "before",
      name: "Before the session",
      pages: before,
      hints: {
        prep: "Your checklist",
        availability: "Your days off and working pattern",
        review: "Your tickets, and the next sprint's",
        retro: retroInSession ? "Write your retro cards" : "The retro, held before the session",
      },
    },
    {
      id: "session",
      name: "In the session",
      pages: ["session", ...inSession, ...after],
      hints: {
        session: "Runs the agenda",
        review: "Demo and decide on tickets",
        retro: retroSteps,
        planning: "Next sprint's goal and tickets",
      },
    },
  ];
}

/** The section a page belongs to; Today belongs to none. */
export const sectionOf = (page: Page): Section | null =>
  // One update's page (#162) belongs with the standups, though it isn't listed itself.
  page === "update" ? "rituals" : (SECTIONS.find((s) => s.pages.includes(page))?.id ?? null);

/** Where a section's link goes. */
export const SECTION_HOME: Record<Section, Page> = {
  sprint: "roadmap",
  rituals: "standup",
  team: "settings",
};

/** The page for a path and query, including links from before the sections existed. */
export function pageOf(pathname: string, search = ""): Page {
  const path = pathname.replace(/\/+$/, "") || "/";
  const view = new URLSearchParams(search).get("view");
  if ((path === "/" || path === "/sprint") && view === "plan") return "planning";
  if (path === "/rituals" && view === "retro") return "retro";
  if (path === "/team" && view === "calendar") return "calendar";
  if (path === "/sprint") return "roadmap";
  if (path === "/rituals/session") return "session";
  if (path === "/team") return "availability";
  // A link to a message on Today or Standup, from before the conversation had its page (#557).
  if (
    (path === "/today" || path === "/rituals/standup") &&
    new URLSearchParams(search).get("message")
  )
    return "conversation";
  // Notifications are part of the Inbox (#554).
  if (path === "/notifications") return "inbox";
  const found = (Object.keys(PAGE_PATH) as Page[]).find((p) => PAGE_PATH[p] === path);
  return found ?? "roadmap";
}

/** The group in ?group=, or the instance default. */
export function readGroup(search: string, fallback: string | null): string {
  return new URLSearchParams(search).get("group")?.trim() || fallback || "";
}

/**
 * A link to a page that keeps only the chosen group (page-specific params stay behind), plus
 * any params given for that page, such as the sprint to open.
 */
export function pageHref(page: Page, group: string, params: Record<string, string> = {}): string {
  const q = new URLSearchParams({ ...(group && { group }), ...params }).toString();
  return q ? `${PAGE_PATH[page]}?${q}` : PAGE_PATH[page];
}

/**
 * A one-off request in the address for this page, such as ?milestone= from an Inbox link: read
 * when the page is opened with it (also by in-app navigation), and ignored on other pages.
 * `done` forgets it and takes it out of the address, so it applies once: later back/forward or
 * a choice made on the page isn't overridden.
 */
export function useUrlRequest(name: string, page: Page): [string | null, () => void] {
  const read = useCallback(
    () =>
      pageOf(window.location.pathname, window.location.search) === page
        ? new URLSearchParams(window.location.search).get(name)
        : null,
    [name, page],
  );
  const [wanted, setWanted] = useState<string | null>(read);
  useEffect(() => {
    const onPop = () => {
      const next = read();
      if (next) setWanted(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [read]);
  const done = useCallback(() => {
    setWanted(null);
    const q = new URLSearchParams(window.location.search);
    if (pageOf(window.location.pathname, window.location.search) !== page || !q.has(name)) return;
    q.delete(name);
    const search = q.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
    );
  }, [name, page]);
  return [wanted, done];
}

/** Replaces ?group= in the current URL, keeping the page's other params. */
export function setGroupInUrl(group: string) {
  const q = new URLSearchParams(window.location.search);
  if (group) q.set("group", group);
  else q.delete("group");
  // Someone's roadmap (#585) is one team's: it doesn't follow to another.
  q.delete("only");
  const search = q.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
  );
}

/**
 * Opens a page in place from anywhere (no reload, so forms elsewhere keep their drafts):
 * usePage follows popstate, so this is the same as its `go`.
 */
export function openPage(page: Page, group: string, params: Record<string, string> = {}) {
  window.history.pushState(null, "", pageHref(page, group, params));
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

/**
 * The address landed on, as a page (#428): an old Refinement address becomes the Review's
 * Refine step, its address replaced, keeping the team and sprint it asked for.
 */
export function landedPage(): Page {
  const moved = conversationAddress(window.location.pathname, window.location.search);
  if (moved) {
    window.history.replaceState(window.history.state, "", moved);
    return "conversation";
  }
  const to = refineAddress(window.location.pathname, window.location.search);
  if (!to) return pageOf(window.location.pathname, window.location.search);
  window.history.replaceState(null, "", to);
  return "review";
}

/**
 * Where an old link to a message on Today or Standup goes now (#557): the conversation's own
 * page, so a reload, Back or a copied address still opens it. Null for any other address.
 */
export function conversationAddress(pathname: string, search: string): string | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === PAGE_PATH.conversation || pageOf(pathname, search) !== "conversation") return null;
  const q = new URLSearchParams(search);
  return pageHref("conversation", q.get("group") ?? "", { message: q.get("message") as string });
}

/** Where an old Refinement address goes now (#428), or null for any other address. */
export function refineAddress(pathname: string, search: string): string | null {
  if (pageOf(pathname, search) !== "refine") return null;
  const q = new URLSearchParams(search);
  return pageHref("review", q.get("group") ?? "", {
    step: "refine",
    ...(q.get("milestone") && { milestone: q.get("milestone") as string }),
  });
}

/** The current page, following back/forward; `go` navigates without a reload. */
export function usePage(): [Page, (page: Page, group: string) => void] {
  const [page, setPage] = useState<Page>(landedPage);
  useEffect(() => {
    const onPop = () => setPage(landedPage());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const go = useCallback((next: Page, group: string) => {
    window.history.pushState(null, "", pageHref(next, group));
    setPage(landedPage());
    window.scrollTo(0, 0);
  }, []);
  return [page, go];
}

/**
 * Something on screen with unsaved changes (Settings, #258) can ask before the app moves away:
 * `mayLeave` asks it (it confirms, and drops its changes if you go on); true when nothing asks.
 */
let leaveGuard: (() => boolean) | null = null;
export function setLeaveGuard(guard: (() => boolean) | null) {
  leaveGuard = guard;
}
export const mayLeave = (): boolean => (leaveGuard ? leaveGuard() : true);

/** Team settings were saved somewhere (#258): pages that show them load them again. */
export const SETTINGS_CHANGED = "openrituals:settings";

/**
 * A page listed both before and in the session (the retro, the Review) says which its open
 * step belongs to (#426), so the sidebar marks that group's link.
 */
type When = "before" | "session";
let stepWhenNow: Partial<Record<Page, When>> = {};
const stepWhenListeners = new Set<() => void>();

/**
 * Says the open step's group, or (undefined) that the page has closed. Kept, so a sidebar drawn
 * later (the phone's drawer, a remount) starts from it.
 */
export function sayStepWhen(page: Page, when: When | undefined) {
  if (stepWhenNow[page] === when) return;
  const next = { ...stepWhenNow };
  if (when) next[page] = when;
  else delete next[page];
  stepWhenNow = next;
  for (const l of stepWhenListeners) l();
}

/** For useSyncExternalStore: what each page has said. */
export const stepWhenStore = {
  subscribe(l: () => void) {
    stepWhenListeners.add(l);
    return () => stepWhenListeners.delete(l);
  },
  get: () => stepWhenNow,
};

/**
 * Whether a link to a page is the one marked current (#426): when the page has said its open
 * step's group and is listed in it, that group's link; otherwise the first link to it.
 */
export function marksCurrent(m: {
  said: When | undefined;
  /** The groups the page is listed in. */
  listedIn: readonly string[];
  /** This link's group. */
  group: string | undefined;
  /** No link to the page has been drawn before this one. */
  first: boolean;
}): boolean {
  if (m.said && m.group && m.listedIn.includes(m.said)) return m.group === m.said;
  return m.first;
}
export const settingsChanged = () => window.dispatchEvent(new Event(SETTINGS_CHANGED));
