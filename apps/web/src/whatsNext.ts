import type { PlanningResponse } from "@openrituals/shared";

/** A ticket in What's next (#305): in priority order, with the running total against capacity. */
export interface NextRow {
  ref: string;
  title: string;
  webUrl: string;
  /** Remaining estimate, in days (rounded to a tenth). */
  days: number;
  /** It has any estimate left (a small one rounds to 0 days). */
  estimated: boolean;
  ready: boolean;
  /** Days of this and every ticket above it. */
  total: number;
  /** Within the team's capacity, counting from the top. */
  fits: boolean;
}

/**
 * The next sprint's proposed tickets in priority order (#305): its saved plan's order, else the
 * open tickets already in its milestone, each with the running total of their estimates, and
 * whether it fits the team's capacity (people's available days at the team's load limit).
 */
export function whatsNext(
  plan: Pick<PlanningResponse, "items" | "candidates" | "checks" | "hoursPerDay" | "saved">,
): { rows: NextRow[]; capacity: number | null; order: "plan" | "milestone" } {
  const byRef = new Map(plan.candidates.map((c) => [c.ref, c]));
  // A saved plan's order, even an empty one; without one, the milestone's open tickets.
  const order = plan.saved ? "plan" : "milestone";
  const tickets = plan.saved
    ? plan.items.map((i) => byRef.get(i.ref)).filter((c) => c !== undefined)
    : plan.candidates.filter((c) => c.inSprint);
  const known = plan.checks.people.filter((p) => p.availableDays !== null);
  const capacity = known.length
    ? Math.round(known.reduce((t, p) => t + (p.availableDays ?? 0), 0) * plan.checks.limit * 10) /
      10
    : null;
  let total = 0;
  const rows = tickets.map((c) => {
    const days = Math.round((c.remaining / (plan.hoursPerDay * 3600)) * 10) / 10;
    total = Math.round((total + days) * 10) / 10;
    return {
      ref: c.ref,
      title: c.title,
      webUrl: c.webUrl,
      days,
      estimated: c.remaining > 0,
      ready: c.ready,
      total,
      fits: capacity === null || total <= capacity,
    };
  });
  return { rows, capacity, order };
}

/** A list with the item at `from` moved by one place up (-1) or down (1). */
export function moved<T>(list: readonly T[], from: number, by: -1 | 1): T[] {
  const to = from + by;
  if (to < 0 || to >= list.length) return [...list];
  const out = [...list];
  const [it] = out.splice(from, 1);
  out.splice(to, 0, it as T);
  return out;
}
