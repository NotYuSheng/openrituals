import { type NextRituals, NextRitualsSchema } from "@openrituals/shared";
import { useEffect, useState } from "react";
import { fetchParsed } from "./api.js";
import { localToday } from "./Roadmap.js";

const longDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/** "Next retro: Sprint 5 · Fri 12 Dec (every 2 sprints)." */
export function nextRitualText(name: string, next: NextRituals["retro"]): string {
  if (!next) return `No sprint is planned for the next ${name} yet.`;
  const every = next.every === 1 ? "every sprint" : `every ${next.every} sprints`;
  return `Next ${name}: ${next.milestone.title} · ${longDay(next.date)} (${every}).`;
}

/** On Retro and Sprint session (#133): when the next one is due, by the team's cadence. */
export function NextRitualLine({
  group,
  kind,
  version = "",
}: {
  group: string;
  kind: "retro" | "session" | "refinement";
  /** Changes when the page's own state does (a retro opened, a session run). */
  version?: string;
}) {
  const [next, setNext] = useState<NextRituals | null>(null);
  // Asked again after any in-app navigation, so a cadence changed in Settings shows.
  const [visits, setVisits] = useState(0);
  useEffect(() => {
    const onPop = () => setVisits((n) => n + 1);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    let live = true;
    setNext(null);
    const q = new URLSearchParams({ group, today: localToday() });
    fetchParsed(`/api/v1/rituals/next?${q}`, (v) => NextRitualsSchema.parse(v))
      .then((v) => live && setNext(v))
      .catch(() => undefined); // a help; the page works without it
    return () => {
      live = false;
    };
  }, [group, version, visits]);
  if (!next) return null;
  // A team without a refinement meeting (#358) has nothing to say here; one with a meeting but
  // no sprint planned for it hears so, as for the retro and session.
  if (kind === "refinement" && next.refinementDay === "none") return null;
  const name = { retro: "retro", session: "sprint session", refinement: "refinement meeting" }[
    kind
  ];
  return <p className="text-sm text-muted-foreground">{nextRitualText(name, next[kind])}</p>;
}
