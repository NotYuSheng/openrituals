import { type SessionState, type TeamReadiness, TeamReadinessSchema } from "@openrituals/shared";
import { Check, ExternalLink, Minus } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { openPage, type Page, pageHref } from "./nav.js";
import { localToday } from "./Roadmap.js";
import { longDay } from "./Today.js";

/** A session agenda part's own page (#293); a team's own parts have none. */
const PART_PAGE: Record<string, Page> = {
  review: "review",
  retro: "retro",
  refine: "refine",
  plan: "planning",
};

/**
 * Who's ready for the next ritual (#406): each person's Get ready items ticked, their retro
 * cards and today's standup, from stored data alone.
 */
export function TeamReadinessCard({ group }: { group: string }) {
  const id = useId();
  const [r, setR] = useState<TeamReadiness | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!group) return;
    let live = true;
    const q = new URLSearchParams({
      group,
      today: localToday(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    fetchParsed(`/api/v1/prep/team?${q}`, (v) => TeamReadinessSchema.parse(v))
      .then((v) => live && setR(v))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [group]);
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <h3 id={`${id}-h`} className="text-[15px] font-bold">
        Before the session: who's ready
      </h3>
      {error && <p className="text-warn-ink">{error}</p>}
      {!r && !error && <p className="text-muted-foreground">Checking…</p>}
      {r && !r.ritual && <p className="text-muted-foreground">No retro or session is planned.</p>}
      {r?.ritual && (
        <>
          <p className="text-muted-foreground">
            For the {r.ritual.name.toLowerCase()} on {longDay(r.ritual.date)} (
            {r.ritual.milestone.title}). Ticked items are what each person ticked on Get ready; ones
            a check found done show there.
          </p>
          <ul className="flex flex-col divide-y divide-border">
            {r.people.map((p) => {
              const all = p.items > 0 && p.ticked === p.items;
              return (
                <li key={p.username} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                  <span className="flex min-w-40 flex-1 items-center gap-2">
                    <Avatar name={p.name} url={p.avatarUrl} size={28} />
                    <span className="font-semibold">{p.name}</span>
                  </span>
                  <span className={all ? "font-semibold text-ok-ink" : "text-ink-2"}>
                    {p.items ? `${p.ticked} of ${p.items} ticked` : "No items"}
                  </span>
                  {p.cards !== null && (
                    <span className="text-ink-2">
                      {p.cards === 1 ? "1 retro card" : `${p.cards} retro cards`}
                    </span>
                  )}
                  <span className="flex items-center gap-1 text-ink-2">
                    {p.standup ? (
                      <Check aria-hidden="true" className="size-4 text-ok-ink" />
                    ) : (
                      <Minus aria-hidden="true" className="size-4" />
                    )}
                    {p.standup ? "Standup posted today" : "No standup today"}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/** Each agenda part's own page (#406): the session runs from here, the work is done there. */
export function PartPages({ s, group }: { s: SessionState; group: string }) {
  const id = useId();
  const parts = s.agenda.filter((a) => PART_PAGE[a.id]);
  if (!parts.length) return null;
  return (
    <section
      aria-labelledby={`${id}-h`}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 text-sm"
    >
      <h3 id={`${id}-h`} className="text-[15px] font-bold">
        In the session: each part's page
      </h3>
      <p className="text-muted-foreground">
        Run the agenda here; each part's work is on its own page.
      </p>
      <ul className="flex flex-wrap gap-2">
        {parts.map((a, n) => {
          const page = PART_PAGE[a.id] as Page;
          const now = s.agenda[s.current]?.id === a.id;
          return (
            <li key={a.id}>
              <a
                href={pageHref(page, group)}
                onClick={(e) => {
                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  e.preventDefault();
                  openPage(page, group);
                }}
                className={
                  now
                    ? "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-primary bg-primary px-3 font-semibold text-primary-foreground no-underline"
                    : "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-input bg-card px-3 no-underline"
                }
              >
                {n + 1}. {a.title}
                {now && <span className="sr-only"> (now)</span>}
                <ExternalLink aria-hidden="true" className="size-3.5" />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
