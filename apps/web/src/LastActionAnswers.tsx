import {
  ACTION_ANSWER_NAMES,
  ACTION_ANSWERS,
  type ActionAnswer,
  type ActionCard,
  COLUMN_NAMES,
  cardTitle,
  type LastAction,
  type Prep,
  PrepSchema,
  type RefContext,
  type RetroActionAnswer,
} from "@openrituals/shared";
import { Check, CircleHelp, CircleSlash2, Contrast } from "lucide-react";
import { type ReactNode, useContext, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { Avatar } from "./Avatar.js";
import { send } from "./api.js";
import { GitLabUrlContext } from "./GuideLink.js";
import { Markdown } from "./Markdown.js";
import { COLUMN_LOOK, cardMarkdown } from "./retroLook.js";
import { refContext } from "./StandupRefs.js";

/** Each answer's mark and ink (#594): told apart by mark and word, not only by colour. */
const LOOK: Record<ActionAnswer, { Icon: typeof Check; ink: string }> = {
  done: { Icon: Check, ink: "text-ok-ink" },
  partly: { Icon: Contrast, ink: "text-amber-ink" },
  not_done: { Icon: CircleSlash2, ink: "text-warn-ink" },
  not_sure: { Icon: CircleHelp, ink: "text-ink-2" },
};

/**
 * Get ready (#594): did each of the last retro's actions get done? Everyone answers, with a note
 * if they like, so the retro starts from the answers instead of from memory.
 */
export function LastActionAnswers({
  check,
  milestone,
  group,
  today,
  tickPrep,
}: {
  check: NonNullable<Prep["items"][number]["check"]>;
  milestone: string;
  group: string;
  today: string;
  tickPrep: (save: () => Promise<Prep>) => Promise<void>;
}) {
  const gitlabUrl = useContext(GitLabUrlContext);
  const ctx = {
    ...refContext({ choices: [], projects: [], groupPath: group }, []),
    gitlabUrl,
  };
  // One save after another, whichever row it's from: each answer comes back with the whole
  // list, and one worked out before another was saved would show it unanswered.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = (save: () => Promise<void>) => {
    const mine = last.current.then(save);
    last.current = mine.catch(() => undefined);
    return mine;
  };
  return (
    <div className="mb-1.5 ml-7 flex flex-col gap-2 text-sm max-sm:ml-0">
      <div className="flex flex-col gap-0.5">
        <p
          aria-live="polite"
          className={cn("font-medium", check.state === "done" ? "text-ok-ink" : "text-warn-ink")}
        >
          {check.state === "done" && <span aria-hidden="true">✓ </span>}
          {check.summary}
        </p>
        <p className="text-muted-foreground">
          This is ticked once you've answered them all. Your team sees who answered what, in the
          retro.
        </p>
      </div>
      <ul className="flex flex-col gap-2">
        {(check.actions ?? []).map((a) => (
          <Row
            key={a.id}
            action={a}
            ctx={ctx}
            save={(answer, note) =>
              inTurn(() =>
                tickPrep(async () =>
                  PrepSchema.parse(
                    await send(
                      "PUT",
                      `/api/v1/prep/last-actions/${a.id}?${new URLSearchParams({
                        group,
                        today,
                        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                      })}`,
                      { milestone, answer, note },
                    ),
                  ),
                ),
              )
            }
          />
        ))}
      </ul>
    </div>
  );
}

function Row({
  action: a,
  ctx,
  save,
}: {
  action: LastAction;
  ctx: RefContext;
  save: (answer: ActionAnswer | null, note: string) => Promise<void>;
}) {
  const id = useId();
  const [note, setNote] = useState(a.note);
  // A note saved elsewhere (Today, a phone) shows here too, unless one is being written.
  const [known, setKnown] = useState(a.note);
  if (a.note !== known) {
    setKnown(a.note);
    if (note.trim() === known) setNote(a.note);
  }
  // What's being saved shows at once.
  const [pending, setPending] = useState<ActionAnswer | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const busy = pending !== undefined;
  const answer = busy ? pending : a.answer;
  const say = async (next: ActionAnswer | null) => {
    // Ignored while saving, not disabled: a disabled button drops keyboard focus.
    if (busy) return;
    setPending(next);
    setError(null);
    try {
      await save(next, next ? note.trim() : "");
      if (!next) setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that");
    } finally {
      setPending(undefined);
    }
  };
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3">
      <div className="flex flex-col gap-0.5">
        <ActionAndCard
          id={`${id}-t`}
          text={a.text}
          card={a.card}
          assignedTo={a.owner?.name ?? null}
          you={a.mine}
          ctx={ctx}
        />
        {(a.issue || a.carriedOverFrom) && (
          <p className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
            {a.carriedOverFrom && <span>Carried over from {a.carriedOverFrom}</span>}
            {a.issue && (
              <span>
                <a
                  href={a.issue.url}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="inline-flex min-h-11 items-center"
                >
                  {a.issue.ref}
                  <span className="sr-only"> (opens GitLab in a new tab)</span>
                </a>
                {a.issue.state && ` ${a.issue.state === "open" ? "still open" : "closed"}`}
              </span>
            )}
          </p>
        )}
      </div>
      <div
        role="group"
        aria-labelledby={`${id}-t`}
        className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap"
      >
        {ACTION_ANSWERS.map((x) => {
          const { Icon, ink } = LOOK[x];
          const on = answer === x;
          return (
            <button
              key={x}
              type="button"
              aria-pressed={on}
              onClick={() => void say(on ? null : x)}
              className={cn(
                "inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 font-semibold",
                on
                  ? "border-2 border-primary bg-accent text-accent-foreground"
                  : "border-input bg-card hover:bg-muted",
              )}
            >
              <Icon aria-hidden="true" className={cn("size-4 shrink-0", !on && ink)} />
              {ACTION_ANSWER_NAMES[x]}
            </button>
          );
        })}
      </div>
      {answer && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void say(answer);
          }}
        >
          <label htmlFor={`${id}-n`} className="sr-only">
            Note on: {a.text}
          </label>
          <Input
            id={`${id}-n`}
            value={note}
            maxLength={500}
            placeholder="Add a note (optional)"
            className="min-h-11 min-w-0 flex-1 bg-card"
            onChange={(e) => setNote(e.target.value)}
          />
          {note.trim() !== a.note && (
            <Button type="submit" variant="outline" className="min-h-11">
              Save note
            </Button>
          )}
        </form>
      )}
      {error && (
        <p role="alert" className="text-warn-ink">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * One of the last retro's actions with the whole card it was agreed on (#597), so it says what it
 * was about; then who wrote the card and who is to do it, each labelled.
 */
export function ActionAndCard({
  id,
  text,
  card,
  assignedTo,
  you,
  ctx,
  heading = false,
}: {
  /** Its title is a heading, to go from one action to the next by. */
  heading?: boolean;
  id?: string;
  text: string;
  card: ActionCard | null;
  /** Their name; null for the whole team. */
  assignedTo: string | null;
  you: boolean;
  ctx: RefContext;
}) {
  const { title, rest } = card ? cardTitle(card.text) : { title: null, rest: "" };
  return (
    <div className="flex flex-col gap-2">
      {card && (
        <div className="flex flex-col gap-1">
          <p
            className={cn(
              "text-xs font-semibold uppercase tracking-wide",
              COLUMN_LOOK[card.column].ink,
            )}
          >
            {COLUMN_NAMES[card.column]}
            <span className="sr-only"> card</span>
          </p>
          {title && (
            <div
              className="text-[15px] font-bold leading-snug"
              {...(heading && { role: "heading", "aria-level": 5 })}
            >
              <Markdown text={title} ctx={ctx} />
            </div>
          )}
          {rest.trim() && (
            <Markdown
              text={cardMarkdown(rest)}
              ctx={ctx}
              className="gap-1 text-ink-2 [&_li]:leading-normal [&_p]:leading-normal"
            />
          )}
        </div>
      )}
      <p id={id} className={cn(card ? "border-l-2 border-primary pl-2.5" : "text-[15px]")}>
        {card && <span className="font-semibold">Action agreed: </span>}
        <span
          className={cn(!card && "font-bold")}
          {...(heading && !title && { role: "heading", "aria-level": 5 })}
        >
          {text}
        </span>
      </p>
      <dl className="flex flex-wrap gap-x-4 gap-y-0.5">
        {card && <Labelled label="Created by">{card.author ?? "Anonymous"}</Labelled>}
        <Labelled label="Assigned to">
          {assignedTo ? `${assignedTo}${you ? " (you)" : ""}` : "Everyone in the team"}
        </Labelled>
      </dl>
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-1">
      <dt className="text-muted-foreground">{label}:</dt>
      <dd className="font-semibold">{children}</dd>
    </div>
  );
}

/** At the retro's Last actions step (#594): who said what about one action, and the totals. */
export function WhatPeopleSaid({ answers }: { answers: readonly RetroActionAnswer[] }) {
  if (!answers.length) {
    return <p className="text-muted-foreground">Nobody has answered for this one yet.</p>;
  }
  const totals = ACTION_ANSWERS.flatMap((x) => {
    const n = answers.filter((a) => a.answer === x).length;
    return n ? [`${n} ${ACTION_ANSWER_NAMES[x].toLowerCase()}`] : [];
  });
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-muted/60 px-3 py-2">
      <p className="font-semibold">{totals.join(" · ")}</p>
      <ul className="flex flex-col gap-1.5">
        {answers.map((a, i) => {
          const { Icon, ink } = LOOK[a.answer];
          const name = a.person?.name ?? "Someone who left";
          return (
            <li
              key={a.person?.username ?? `left-${i}`}
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
            >
              <Avatar name={name} url={a.person?.avatarUrl ?? null} size={20} />
              <span>{name}</span>
              <span className={cn("inline-flex items-center gap-1 font-semibold", ink)}>
                <Icon aria-hidden="true" className="size-3.5" />
                {ACTION_ANSWER_NAMES[a.answer]}
              </span>
              {a.note && <span className="basis-full pl-7 break-words text-ink-2">{a.note}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
