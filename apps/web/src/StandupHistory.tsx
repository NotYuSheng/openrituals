import { type StandupHistory, StandupHistorySchema } from "@openrituals/shared";
import { useEffect, useState } from "react";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { SETTINGS_CHANGED } from "./nav.js";
import { localToday } from "./Roadmap.js";

/** "Mon 23 Nov": a sprint can span months. */
export const dayText = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/** A share of expected days, as a whole percentage; "–" with none expected. */
export const shareText = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "–");

/**
 * Health → Standups this sprint (#321): per person, the days they were expected to post, how
 * many they posted (and late), and which they missed. Days before the team's first standup in
 * OpenRituals aren't counted. Shown for a sprint with dates.
 */
export function StandupHistoryCard({
  group,
  milestone,
  dated,
}: {
  group: string;
  milestone: string;
  /** The sprint has a start and due date (within the range the history covers). */
  dated: boolean;
}) {
  const [data, setData] = useState<StandupHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Standup days, deadlines and patterns changed elsewhere: count again, as Health does.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    window.addEventListener(SETTINGS_CHANGED, again);
    return () => window.removeEventListener(SETTINGS_CHANGED, again);
  }, []);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    if (!dated) return;
    const q = new URLSearchParams({ group, milestone, today: localToday() });
    fetchParsed(`/api/v1/standups/history?${q}`, (v) => StandupHistorySchema.parse(v))
      .then((v) => live && setData(v))
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [group, milestone, dated, tick]);
  // People asked for standups, who posted anyway, or who marked days not working.
  const people = (data?.people ?? []).filter(
    (p) => p.expected > 0 || p.posted + p.extra > 0 || p.notWorking > 0,
  );
  return (
    <section
      aria-labelledby="hl-standups-h"
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex flex-wrap items-baseline gap-2 border-b border-border px-5 py-4">
        <h3 id="hl-standups-h" className="text-base font-bold">
          Standups this sprint
        </h3>
        <span className="text-muted-foreground">
          Up to today, from when the team started posting standups here
        </span>
      </div>
      {!dated && (
        <p className="px-5 py-4 text-muted-foreground">
          Give the sprint a start and due date in GitLab to count its standups.
        </p>
      )}
      {error && (
        <p role="alert" className="px-5 py-4 text-warn-ink">
          Standups: {error}
        </p>
      )}
      {dated && !data && !error && (
        <p className="px-5 py-4 text-muted-foreground">Loading standups…</p>
      )}
      {data && people.length === 0 && (
        <p className="px-5 py-4 text-muted-foreground">No standups expected yet this sprint.</p>
      )}
      {data && people.length > 0 && (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-[13px] [&_td]:border-t [&_td]:border-line-soft [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-top [&_th[scope=row]]:border-t [&_th[scope=row]]:border-line-soft [&_th[scope=row]]:px-5 [&_th[scope=row]]:py-2.5">
            <thead>
              <tr className="text-left text-xs tracking-wide text-muted-foreground uppercase">
                <th scope="col" className="px-5 py-2.5 font-semibold">
                  Person
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Posted
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Late
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Missed
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Not working
                </th>
                <th scope="col" className="px-3 py-2.5 font-semibold">
                  Green · Amber · Red
                </th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.gitlabUserId}>
                  <th scope="row" className="text-left font-semibold">
                    <span className="flex items-center gap-2">
                      <Avatar name={p.name} url={p.avatarUrl} size={24} />
                      {p.name}
                    </span>
                  </th>
                  <td>
                    {p.expected
                      ? `${p.posted} of ${p.expected} (${shareText(p.posted, p.expected)})`
                      : "None expected yet"}
                    {p.extra > 0 && (
                      <span className="block text-muted-foreground">
                        {p.expected ? "and " : ""}
                        {p.extra} on {p.extra === 1 ? "a day" : "days"} not expected
                      </span>
                    )}
                  </td>
                  <td>
                    {p.postedLate}
                    {p.lateDays.length > 0 && (
                      <span className="block text-muted-foreground">
                        {p.lateDays.map(dayText).join(", ")}
                      </span>
                    )}
                  </td>
                  <td className={p.missed ? "font-semibold text-warn-ink" : undefined}>
                    {p.missed}
                    {p.missedDays.length > 0 && (
                      <span className="block font-normal text-muted-foreground">
                        {p.missedDays.map(dayText).join(", ")}
                      </span>
                    )}
                  </td>
                  <td>{p.notWorking}</td>
                  <td>
                    {p.rag.green} · {p.rag.amber} · {p.rag.red}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
