import {
  type CheckedTicket,
  DEFAULT_TEAM_SETTINGS,
  type Person,
  type SprintItem,
  type StageRules,
  stageAdvice,
  stageName,
  type TicketChecks,
  TicketChecksSchema,
  ticketStage,
  type UnexplainedClosing,
} from "@openrituals/shared";
import { ChevronRight, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { fetchParsed } from "./api.js";
import { GuideLink } from "./GuideLink.js";
import { STATUS_LABEL, sameUser } from "./roadmapLayout.js";
import { CHIP } from "./roadmapLook.js";

const TAG = "shrink-0 rounded px-1.5 py-px text-[11px] font-semibold whitespace-nowrap";

/** A ticket's status in the team's own workflow, and Blocked or Waiting beside it. */
export function StageTags({
  item,
  rules = DEFAULT_TEAM_SETTINGS,
}: {
  item: Pick<SprintItem, "labels" | "state">;
  rules?: StageRules;
}) {
  const { stage, held } = ticketStage(item, rules);
  const look =
    stage === "in_progress" || stage === "review" || stage === "done"
      ? CHIP[stage]
      : stage === "closed"
        ? "border border-line-stronger bg-muted text-ink-2"
        : CHIP.not_started;
  return (
    <span className="flex shrink-0 flex-wrap gap-1">
      {/* Blocked or Waiting alone is the status, to a team that uses it so. */}
      {(stage || held.length === 0) && (
        <span className={cn(TAG, look)}>
          {stage
            ? stageName(stage, rules)
            : // Not held to one (or its settings aren't here yet): only what's known.
              rules.planning.checkStatuses
              ? "No status"
              : STATUS_LABEL.not_started}
        </span>
      )}
      {held.map((h) => (
        <span key={h} className={cn(TAG, CHIP[h])}>
          {STATUS_LABEL[h]}
        </span>
      ))}
    </span>
  );
}

/** The sprint's tickets whose status doesn't fit, worked out as the API does. */
export const toFix = (
  items: readonly SprintItem[],
  rules: StageRules,
  /** Those closed with nothing saying why, as the API found them. */
  closings: ReadonlyMap<string, UnexplainedClosing> = new Map(),
): CheckedTicket[] =>
  items.flatMap((i) => {
    const unexplained = closings.get(i.ref) ?? null;
    const advice = stageAdvice(i, rules, true, unexplained);
    return advice.length ? [{ ...i, stage: ticketStage(i, rules).stage, advice, unexplained }] : [];
  });

/**
 * The sprint's tickets to fix. On one person's roadmap, a comment that's missing is for whoever
 * closed the ticket: theirs are added whoever was assigned, and others' aren't asked of them.
 */
export function sprintFixes(
  items: readonly SprintItem[],
  found: readonly CheckedTicket[],
  rules: StageRules,
  only: Person | null,
): CheckedTicket[] {
  const asked = found.filter(
    (i) =>
      i.unexplained &&
      (!only || !i.unexplained.by || sameUser(i.unexplained.by.username, only.username)),
  );
  const closings = new Map(asked.flatMap((i) => (i.unexplained ? [[i.ref, i.unexplained]] : [])));
  const here = new Set(items.map((i) => i.ref));
  const closedByThem = only ? asked.filter((i) => i.unexplained?.by && !here.has(i.ref)) : [];
  return toFix([...items, ...closedByThem], rules, closings);
}

/** Above the chart: the tickets whose status doesn't fit where they are, and what to do. */
export function StatusFixes({
  group,
  milestone,
  current,
  syncedAt,
  items,
  rules,
  only = null,
}: {
  group: string;
  milestone: string;
  /** Whether the sprint is still open: tickets in no sprint say nothing about a closed one. */
  current: boolean;
  /** A refresh from GitLab reads those in no sprint again. */
  syncedAt: string;
  items: readonly SprintItem[];
  rules: StageRules;
  /** Whose roadmap it is, when it's one person's. */
  only?: Person | null;
}) {
  const on = rules.planning.checkStatuses;
  const [found, setFound] = useState<{ key: string; value: TicketChecks } | null>(null);
  const last = useRef({ key: "", at: 0 });
  const key = `${group}\n${milestone}`;
  useEffect(() => {
    if (!on) return;
    // The page shows its kept copy, then GitLab's seconds later: one read of these does for both.
    if (last.current.key === key && Date.now() - last.current.at < 15_000) return;
    last.current = { key, at: Date.now() };
    fetchParsed(`/api/v1/ticket-checks?${new URLSearchParams({ group, milestone })}`, (v) =>
      TicketChecksSchema.parse(v),
    )
      // Only for what's still shown.
      .then((value) => last.current.key === key && setFound({ key, value }))
      // An extra: the last good answer stays, and the next sync asks again.
      .catch(() => {
        if (last.current.key === key) last.current = { key: "", at: 0 };
      });
  }, [on, key, group, milestone, syncedAt]);

  if (!on) return null;
  const theirs = (xs: readonly CheckedTicket[]) =>
    only
      ? xs.filter((i) =>
          // A missing comment is for whoever closed it.
          (i.unexplained?.by ? [i.unexplained.by] : i.assignees).some((a) =>
            sameUser(a.username, only.username),
          ),
        )
      : xs;
  const shown = found?.key === key ? found.value : null;
  const inSprint = sprintFixes(items, shown?.sprint ?? [], rules, only);
  // One just moved into the sprint is there already.
  const here = new Set(items.map((i) => i.ref));
  const noSprint = theirs((current && shown?.outside) || []).filter((i) => !here.has(i.ref));
  const n = inSprint.length + noSprint.length;
  if (n === 0) return null;
  return (
    <details className="group/fix rounded-xl border-2 border-warn bg-card">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl px-4 py-2 font-semibold text-warn-ink [&::-webkit-details-marker]:hidden">
        <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
        {n === 1 ? "1 ticket's status needs fixing" : `${n} tickets' statuses need fixing`}
        <ChevronRight
          className="ml-auto size-4 shrink-0 transition-transform group-open/fix:rotate-90"
          aria-hidden="true"
        />
      </summary>
      <div className="flex flex-col gap-4 border-t border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
          <p>Change these in GitLab: OpenRituals only points them out.</p>
          <GuideLink ritual="issues" />
        </div>
        <FixList title="In this sprint" items={inSprint} rules={rules} />
        <FixList title="Not in a sprint" items={noSprint} rules={rules} />
        {current && shown?.truncated && (
          <p className="text-sm text-warn-ink">
            There are more tickets in no sprint than were read, so some may be missing here.
          </p>
        )}
      </div>
    </details>
  );
}

function FixList({
  title,
  items,
  rules,
}: {
  title: string;
  items: readonly CheckedTicket[];
  rules: StageRules;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className="font-bold">
        {title} <span className="font-normal text-muted-foreground">{items.length}</span>
      </h3>
      <ul className="divide-y divide-border">
        {items.map((i) => (
          <li key={i.ref} className="grid gap-x-6 gap-y-1 py-2 sm:grid-cols-2">
            <a
              href={i.webUrl}
              className="group flex min-h-11 min-w-0 flex-col justify-center gap-0.5 text-foreground no-underline"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-mono text-xs break-all text-primary group-hover:underline">
                  {i.ref}
                </span>
                <StageTags item={i} rules={rules} />
              </span>
              <span>{i.title}</span>
              <span className="text-xs text-muted-foreground">
                {i.assignees.map((a) => a.name).join(", ") || "Unassigned"}
              </span>
            </a>
            <ul className="flex flex-col justify-center gap-1 text-sm">
              {i.advice.map((a) => (
                <li key={a.problem}>
                  <span className="font-semibold text-warn-ink">{a.problem}.</span> {a.fix}.
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
