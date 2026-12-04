import {
  ADAPTERS_BUILT,
  EDITION_ROWS,
  type GitLabEdition,
  GitLabEditionSchema,
} from "@openrituals/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchParsed, send } from "./api.js";

const PLAN_NAME = { free: "Free", premium: "Premium", ultimate: "Ultimate" } as const;

/** "Premium (reported by GitLab)", "Free (Community Edition)" and so on. */
export function editionText(e: GitLabEdition): { plan: string; how: string } {
  const plan = PLAN_NAME[e.plan];
  if (e.source === "community") return { plan, how: "Community Edition" };
  if (e.source === "plan") {
    return {
      plan,
      how: e.plan === "free" ? "Enterprise Edition, no paid licence" : "reported by GitLab",
    };
  }
  if (e.source === "probe") return { plan, how: "found by trying a paid feature" };
  return { plan, how: "assumed" };
}

/** The instance's edition (#101): loaded once per group, detected again on request. */
export function useEdition(group: string) {
  const [edition, setEdition] = useState<GitLabEdition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const q = group ? `?group=${encodeURIComponent(group)}` : "";

  useEffect(() => {
    const n = ++seq.current;
    setError(null);
    fetchParsed(`/api/v1/gitlab/edition${q}`, (v) => GitLabEditionSchema.parse(v))
      .then((v) => n === seq.current && setEdition(v))
      .catch((err: Error) => n === seq.current && setError(err.message));
  }, [q]);

  const detectAgain = useCallback(async () => {
    const n = ++seq.current;
    setBusy(true);
    setError(null);
    try {
      const v = GitLabEditionSchema.parse(await send("POST", `/api/v1/gitlab/edition/detect${q}`));
      if (n === seq.current) setEdition(v);
    } catch (err) {
      if (n === seq.current) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [q]);

  return { edition, error, busy, detectAgain };
}

/** "Free fallback", or what a paid edition adds here. */
function here(e: GitLabEdition | null, feature: (typeof EDITION_ROWS)[number]["feature"]) {
  if (!e?.features[feature]) return { chip: "Free fallback", note: null };
  if (ADAPTERS_BUILT.includes(feature)) return { chip: "Paid feature in use", note: null };
  return { chip: "Free fallback", note: "Available here; OpenRituals doesn't use it yet" };
}

const CHIP =
  "rounded bg-accent px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-accent-foreground";

/** Settings → Edition features: what OpenRituals does on Free, and with a paid edition. */
export function EditionFeatures({ edition }: { edition: GitLabEdition | null }) {
  return (
    <section
      aria-labelledby="ed-h"
      className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 pt-4 pb-3">
        <h3 id="ed-h" className="font-bold">
          Edition features
        </h3>
        <p className="text-sm text-muted-foreground">
          Built for Free. When a paid edition is detected, OpenRituals can use its features as well.
        </p>
      </div>
      {/* Wide screens: the table, as drafted. */}
      <table className="hidden w-full border-t border-border text-sm md:table">
        <thead>
          <tr className="text-left text-xs font-semibold tracking-wide text-ink-2 uppercase">
            <th scope="col" className="px-4 py-2.5">
              Need
            </th>
            <th scope="col" className="px-4 py-2.5">
              On Free (default)
            </th>
            <th scope="col" className="px-4 py-2.5">
              On Premium / Ultimate
            </th>
            <th scope="col" className="px-4 py-2.5">
              Here
            </th>
          </tr>
        </thead>
        <tbody>
          {EDITION_ROWS.map((r) => {
            const h = here(edition, r.feature);
            return (
              <tr key={r.need} className="border-t border-muted align-top">
                <th scope="row" className="px-4 py-2.5 text-left font-semibold">
                  {r.need}
                </th>
                <td className="px-4 py-2.5">{r.free}</td>
                <td className="px-4 py-2.5">{r.paid}</td>
                <td className="px-4 py-2.5">
                  <span className={CHIP}>{h.chip}</span>
                  {h.note && <p className="mt-1 text-xs text-muted-foreground">{h.note}</p>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {/* Phones: one block per need, so nothing scrolls sideways. */}
      <ul className="flex flex-col border-t border-border md:hidden">
        {EDITION_ROWS.map((r) => {
          const h = here(edition, r.feature);
          return (
            <li
              key={r.need}
              className="flex flex-col gap-1.5 border-b border-muted px-4 py-3 last:border-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-semibold">{r.need}</h4>
                <span className={CHIP}>{h.chip}</span>
              </div>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Free</dt>
                <dd>{r.free}</dd>
                <dt className="text-muted-foreground">Paid</dt>
                <dd>{r.paid}</dd>
              </dl>
              {h.note && <p className="text-xs text-muted-foreground">{h.note}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
