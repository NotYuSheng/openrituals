import {
  type CapacityPerson,
  type CapacityResponse,
  CapacityResponseSchema,
  toDays,
} from "@openrituals/shared";
import { useEffect, useRef, useState } from "react";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { listedPerson } from "./healthLayout.js";
import { localToday } from "./Roadmap.js";

/** Days to one decimal place, without a trailing ".0". */
export const fmt = (d: number) => String(Math.round(d * 10) / 10);

/**
 * How remaining work compares with the days someone has left, in words (never colour alone).
 * Null when there's nothing to compare.
 */
export function loadNote(p: Pick<CapacityPerson, "remaining" | "daysLeft">): {
  text: string;
  over: boolean;
} | null {
  if (p.daysLeft === null) return null;
  const remaining = toDays(p.remaining);
  if (remaining === 0 && p.daysLeft === 0) return null;
  // Rounded as shown, so a sliver over never reads "0 days over".
  const gap = Math.round((remaining - p.daysLeft) * 10) / 10;
  if (gap === 0) return { text: "on track", over: false };
  const days = (n: number) => `${fmt(n)} day${fmt(n) === "1" ? "" : "s"}`;
  if (gap > 0) return { text: `${days(gap)} over`, over: true };
  return { text: `${days(-gap)} spare`, over: false };
}

/** Capacity per person for the sprint (#19), from GET /api/v1/capacity. */
export function CapacitySection({
  group,
  milestone,
  syncedAt,
  onData,
}: {
  group: string;
  milestone: string;
  /** Reloads when the sprint is refreshed from GitLab. */
  syncedAt: string;
  /** Hands the loaded capacity to the page, so it isn't fetched twice. */
  onData?: (data: CapacityResponse) => void;
}) {
  const [data, setData] = useState<CapacityResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  // syncedAt is a dependency only so a refresh from GitLab reloads capacity too.
  useEffect(() => {
    const n = ++seq.current;
    setError(null);
    const q = new URLSearchParams({ group, milestone, today: localToday() });
    fetchParsed(`/api/v1/capacity?${q}`, (v) => CapacityResponseSchema.parse(v))
      .then((v) => {
        if (n !== seq.current) return;
        setData(v);
        onData?.(v);
      })
      .catch((err: Error) => n === seq.current && setError(err.message));
    // onData is a callback from the page; a new one mustn't refetch.
  }, [group, milestone, syncedAt]);

  if (error)
    return (
      <p role="alert" className="mt-4 text-warn-ink">
        Capacity: {error}
      </p>
    );
  if (!data || data.milestone.id !== milestone)
    return <p className="mt-4 text-muted-foreground">Loading capacity…</p>;
  // People whose days aren't counted (#313) only with work, as outsiders.
  const people = data.people.filter((p) => listedPerson(p));

  return (
    <section
      aria-labelledby="cap-h"
      className="mt-4 flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
    >
      <h3 id="cap-h" className="text-base font-bold">
        Capacity
      </h3>
      {!data.range && (
        <p className="text-sm text-muted-foreground">
          Available days need a milestone with a start and due date, at most 186 days apart.
        </p>
      )}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse whitespace-nowrap text-sm tabular-nums [&_td]:border-t [&_td]:border-muted [&_td]:px-2 [&_td]:py-2 [&_td]:text-right [&_th]:border-t [&_th]:border-muted [&_th]:px-2 [&_th]:py-2 [&_th]:text-left [&_th]:font-medium [&_thead_th]:border-0 [&_thead_th]:text-xs [&_thead_th]:font-semibold [&_thead_th]:tracking-wider [&_thead_th]:text-muted-foreground [&_thead_th]:uppercase [&_thead_th:not(:first-child)]:text-right [&_tfoot]:font-semibold">
          <caption className="sr-only">
            Days available and work per person for {data.milestone.title}, in days of{" "}
            {data.hoursPerDay} hours
          </caption>
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Available</th>
              <th scope="col">Left</th>
              <th scope="col">Estimate</th>
              <th scope="col">Spent</th>
              <th scope="col">Remaining</th>
              <th scope="col">Load</th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => {
              const note = loadNote(p);
              return (
                <tr key={p.username}>
                  <th scope="row">
                    <Avatar
                      name={p.name}
                      url={p.avatarUrl}
                      size={24}
                      className="mr-2 align-middle"
                    />
                    {p.name}
                    {!p.inGroup && (
                      <span className="ml-1.5 rounded bg-muted px-1.5 text-[11px] font-semibold text-ink-2">
                        not in group
                      </span>
                    )}
                    {p.inGroup && !p.counted && (
                      <span className="ml-1.5 rounded bg-muted px-1.5 text-[11px] font-semibold text-ink-2">
                        days not counted
                      </span>
                    )}
                  </th>
                  <td>{p.availableDays === null ? "–" : fmt(p.availableDays)}</td>
                  <td>{p.daysLeft === null ? "–" : fmt(p.daysLeft)}</td>
                  <td>{fmt(toDays(p.estimate))}</td>
                  <td>{fmt(toDays(p.spent))}</td>
                  <td>{fmt(toDays(p.remaining))}</td>
                  <td className={note?.over ? "font-bold text-warn-ink" : undefined}>
                    {note?.text ?? "–"}
                  </td>
                </tr>
              );
            })}
            {data.unassigned.items > 0 && (
              <tr>
                <th scope="row">Unassigned</th>
                <td>–</td>
                <td>–</td>
                <td>{fmt(toDays(data.unassigned.estimate))}</td>
                <td>{fmt(toDays(data.unassigned.spent))}</td>
                <td>{fmt(toDays(data.unassigned.remaining))}</td>
                <td>–</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Team</th>
              <td>{data.totals.availableDays === null ? "–" : fmt(data.totals.availableDays)}</td>
              <td>{data.totals.daysLeft === null ? "–" : fmt(data.totals.daysLeft)}</td>
              <td>{fmt(toDays(data.totals.estimate))}</td>
              <td>{fmt(toDays(data.totals.spent))}</td>
              <td>{fmt(toDays(data.totals.remaining))}</td>
              <td>–</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-sm text-muted-foreground">
        Days of {data.hoursPerDay} hours, from GitLab time tracking. Available days are working days
        less time off and public holidays; a ticket with several assignees counts a share for each.
      </p>
    </section>
  );
}
