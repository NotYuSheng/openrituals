import {
  AvailabilityResponseSchema,
  type DueDateMeans,
  MAX_RANGE_DAYS,
  type Person,
  plannedDue,
  type Sprint,
  type SprintItem,
  type StageRules,
  type Standup,
  StandupHistorySchema,
  StandupReferencesSchema,
  taggedTickets,
  tagWords,
} from "@openrituals/shared";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Avatar } from "./Avatar.js";
import { fetchParsed } from "./api.js";
import { Markdown } from "./Markdown.js";
import { type PersonDay, personDays, type ToCome, toComeFor } from "./personDaysLayout.js";
import { localToday } from "./Roadmap.js";
import { shortDate } from "./roadmapLayout.js";
import { StageTags } from "./StageTags.js";
import { dayText } from "./StandupHistory.js";
import { LinkedText, refContext } from "./StandupRefs.js";
import { UpdateLink } from "./StandupUpdate.js";
import { ticketRefChoices } from "./useTicketChoices.js";

/** A ticket as one 44 px link, with its dates if it has any. */
function TicketLink({
  item,
  means,
  rules,
}: {
  item: SprintItem;
  means: DueDateMeans;
  rules: StageRules | undefined;
}) {
  // Where the due date means finished (#533), it's no deadline.
  const due = plannedDue(item, means);
  const dates = [
    item.startDate && `starts ${shortDate(item.startDate)}`,
    due && `due ${shortDate(due)}`,
  ].filter(Boolean);
  return (
    <a
      href={item.webUrl}
      className="group flex min-h-11 min-w-0 flex-col justify-center py-1 text-foreground no-underline"
    >
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="font-mono text-xs break-all text-primary group-hover:underline">
          {item.ref}
        </span>
        <StageTags item={item} {...(rules && { rules })} />
      </span>
      <span>{item.title}</span>
      {dates.length > 0 && (
        <span className="text-xs text-muted-foreground">{dates.join(", ")}</span>
      )}
    </a>
  );
}

/** Under the chart (#575): every open ticket nobody has started, by person. */
export function StillToCome({
  groups,
  dueDateMeans,
  only = null,
  rules,
}: {
  rules?: StageRules;
  groups: readonly ToCome[];
  /** Whose roadmap it is, when it's one person's (#585). */
  only?: Person | null;
  dueDateMeans: DueDateMeans;
}) {
  const n = groups.reduce((sum, g) => sum + g.items.length, 0);
  return (
    <section
      aria-labelledby="to-come-h"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 id="to-come-h" className="text-base font-bold">
          Still to come
        </h3>
        <span className="text-muted-foreground">
          {n === 0
            ? only
              ? `${only.name} has no open tickets waiting to be started.`
              : "Every open ticket in this sprint has been started."
            : `${n} open ticket${n === 1 ? "" : "s"} nobody has started.`}
        </span>
      </div>
      {n > 0 && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3">
          {groups.map((g) => (
            <li
              key={g.person?.username ?? ""}
              className="flex min-w-0 flex-col gap-1 rounded-lg border border-border p-3"
            >
              <h4 className="flex items-center gap-2 font-semibold">
                {g.person && <Avatar name={g.person.name} url={g.person.avatarUrl} size={24} />}
                {g.person?.name ?? "Unassigned"}
                <span className="ml-auto text-sm font-normal text-muted-foreground">
                  {g.items.length}
                  <span className="sr-only"> ticket{g.items.length === 1 ? "" : "s"}</span>
                </span>
              </h4>
              <ul className="flex flex-col divide-y divide-border">
                {g.items.map((i) => (
                  <li key={i.ref}>
                    <TicketLink item={i} means={dueDateMeans} rules={rules} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type Loaded = { days: PersonDay[]; projects: string[]; people: string[]; posted: boolean };

/** Someone's sprint, day by day (#575): what each standup says they worked on. */
export function PersonDaysDialog({
  group,
  sprint,
  person,
  rules,
  dueDateMeans,
  onClose,
}: {
  group: string;
  sprint: Sprint;
  person: Person;
  rules: StageRules;
  dueDateMeans: DueDateMeans;
  onClose: () => void;
}) {
  // The name that opened it: focus goes back there (there's no Radix trigger to do it).
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { id: milestone, startDate, dueDate } = sprint.milestone;
  const today = localToday();
  const ahead = Boolean(startDate && startDate > today);
  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    if (!startDate || !dueDate) return;
    const history = new URLSearchParams({ group, milestone, today, entries: "true" });
    const range = new URLSearchParams({ group, from: startDate, to: dueDate });
    Promise.all([
      fetchParsed(`/api/v1/standups/history?${history}`, (v) => StandupHistorySchema.parse(v)),
      fetchParsed(`/api/v1/availability?${range}`, (v) => AvailabilityResponseSchema.parse(v)),
      // Only for links in what they wrote: without it, the sprint's own projects do.
      fetchParsed(`/api/v1/standups/references?group=${encodeURIComponent(group)}`, (v) =>
        StandupReferencesSchema.parse(v),
      ).catch(() => null),
    ])
      .then(([h, a, refs]) => {
        if (!live) return;
        const who = a.people.find((p) => p.username === person.username);
        const entries = h.entries ?? [];
        const missed = h.people.find((p) => p.username === person.username)?.missedDays ?? [];
        setData({
          days: who ? personDays(who, a, entries, missed, { from: startDate, to: dueDate }) : [],
          projects: refs?.projects ?? [],
          people: a.people.map((p) => p.username),
          posted: entries.some((e) => e.gitlabUserId === who?.gitlabUserId && !e.notWorking),
        });
      })
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [group, milestone, startDate, dueDate, today, person.username]);

  // Back or forward: the page under it changes, so it closes (#576 review).
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const gone = () => close.current();
    window.addEventListener("popstate", gone);
    return () => window.removeEventListener("popstate", gone);
  }, []);

  const todo = toComeFor(sprint.items, person.username, rules.statusLabels);
  const tooLong =
    startDate && dueDate && Date.parse(dueDate) - Date.parse(startDate) >= MAX_RANGE_DAYS * 864e5;
  const ctx = (e: Standup) =>
    refContext(
      {
        choices: ticketRefChoices(sprint.items, [], null),
        projects: data?.projects ?? [],
        groupPath: group,
        people: data?.people ?? [],
      },
      e.tickets,
    );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        onCloseAutoFocus={() => opener?.focus()}
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 p-4 sm:max-w-2xl sm:p-6"
      >
        <div className="flex items-center gap-3 pr-10">
          <Avatar name={person.name} url={person.avatarUrl} size={36} />
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle>{person.name}, day by day</DialogTitle>
            <DialogDescription>
              {sprint.milestone.title}: what their standups say, latest first
            </DialogDescription>
          </div>
        </div>
        {/* Scrolls by keyboard too. */}
        <section
          aria-label={`${person.name}'s sprint`}
          tabIndex={0}
          className="flex min-h-0 flex-col gap-4 overflow-y-auto"
        >
          {todo.length > 0 && (
            <div className="rounded-lg border border-border bg-card p-3">
              <h3 className="font-semibold">Still to come ({todo.length})</h3>
              <ul className="flex flex-col divide-y divide-border">
                {todo.map((i) => (
                  <li key={i.ref}>
                    <TicketLink item={i} means={dueDateMeans} rules={rules} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {!startDate || !dueDate ? (
            <p>This sprint has no start and due date, so its days can't be shown.</p>
          ) : tooLong ? (
            <p>This sprint is too long to show day by day.</p>
          ) : error ? (
            <p role="alert" className="text-warn-ink">
              {error}
            </p>
          ) : !data ? (
            <p role="status">Loading…</p>
          ) : (
            <>
              {!data.posted && (
                <p className="text-muted-foreground">
                  {ahead ? "This sprint hasn't started yet." : "No standups in this sprint."}
                </p>
              )}
              <ol className="flex flex-col divide-y divide-border">
                {data.days.map((d) => (
                  <li key={d.date} className="flex flex-col gap-1.5 py-3 first:pt-0">
                    <div className="flex flex-wrap items-center gap-x-3">
                      <h3 className="font-semibold">{dayText(d.date)}</h3>
                      {d.note && (
                        <span
                          className={
                            d.off || d.entry
                              ? "rounded bg-muted px-1.5 py-0.5 text-sm text-ink-2"
                              : "text-sm text-muted-foreground"
                          }
                        >
                          {d.note}
                        </span>
                      )}
                      {d.entry && (
                        <UpdateLink
                          group={group}
                          username={person.username}
                          date={d.date}
                          onOpened={onClose}
                          className="ml-auto inline-flex min-h-11 items-center text-sm text-primary underline"
                        >
                          Open update<span className="sr-only"> of {dayText(d.date)}</span>
                        </UpdateLink>
                      )}
                    </div>
                    {d.entry && <DayWork entry={d.entry} ctx={ctx(d.entry)} />}
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

function DayWork({ entry, ctx }: { entry: Standup; ctx: ReturnType<typeof refContext> }) {
  const tagged = taggedTickets(entry);
  return (
    <>
      {tagged.length > 0 && (
        <ul aria-label="Tickets" className="flex flex-col gap-1">
          {tagged.map((t) => (
            <li key={t.ref} className="min-w-0 text-sm break-words">
              <LinkedText text={t.ref} ctx={ctx} />
              {tagWords(t) && <span className="text-muted-foreground"> ({tagWords(t)})</span>}
            </li>
          ))}
        </ul>
      )}
      <dl className="flex flex-col gap-1.5 text-sm">
        {(
          [
            ["Done", entry.done],
            ["Next", entry.next],
          ] as const
        ).map(
          ([label, text]) =>
            text && (
              <div key={label}>
                <dt className="font-semibold">{label}</dt>
                <dd className="text-ink-2">
                  <Markdown text={text} ctx={ctx} />
                </dd>
              </div>
            ),
        )}
      </dl>
    </>
  );
}
