import {
  type CapacityPerson,
  type CapacityResponse,
  CapacityResponseSchema,
  toDays,
} from "@openrituals/shared";
import { useEffect, useRef, useState } from "react";
import { fetchParsed } from "./api.js";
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

  if (error) return <p role="alert">Capacity: {error}</p>;
  if (!data || data.milestone.id !== milestone) return <p>Loading capacity…</p>;
  const people = data.people.filter((p) => p.inGroup || p.items > 0);

  return (
    <section aria-labelledby="cap-h" className="cap">
      <h3 id="cap-h">Capacity</h3>
      {!data.range && (
        <p className="cap-note">
          Available days need a milestone with a start and due date, at most 186 days apart.
        </p>
      )}
      <div className="cap-scroll">
        <table className="cap-table">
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
                    {p.name}
                    {!p.inGroup && <span className="cap-tag">not in group</span>}
                  </th>
                  <td>{p.availableDays === null ? "–" : fmt(p.availableDays)}</td>
                  <td>{p.daysLeft === null ? "–" : fmt(p.daysLeft)}</td>
                  <td>{fmt(toDays(p.estimate))}</td>
                  <td>{fmt(toDays(p.spent))}</td>
                  <td>{fmt(toDays(p.remaining))}</td>
                  <td className={note?.over ? "cap-over" : undefined}>{note?.text ?? "–"}</td>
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
      <p className="cap-note">
        Days of {data.hoursPerDay} hours, from GitLab time tracking. Available days are working days
        less time off and public holidays; a ticket with several assignees counts a share for each.
      </p>
    </section>
  );
}
